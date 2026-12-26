/**
 * Bakes the far trees' impostor atlases once, when the foliage starts: every
 * atlas variant of a species drawn from each view of the hemi-octahedral
 * grid (`foliage/impostor-grid.ts`) into an albedo and a normal atlas. The
 * system that calls `bakeImpostors` owns the atlases and disposes them.
 */
import {
  BufferAttribute, BufferGeometry, Color, LinearMipmapLinearFilter, LinearFilter, Mesh, NoColorSpace, OrthographicCamera, RenderTarget, Scene,
  UnsignedByteType, Vector3, Vector4, type Texture, type WebGPURenderer,
} from 'three/webgpu'
import { IMPOSTOR_ATLAS, IMPOSTOR_CELLS, IMPOSTOR_FRAME_PX, IMPOSTOR_FRAMES, frameDirection } from '../../foliage/impostor-grid'
import { VERTEX_FLOATS, type PlantShape } from '../../foliage/plants/kit'
import { createImpostorBakeMaterial, type ImpostorSpecies } from '../../materials/nodes/foliage-impostors'

export interface ImpostorAtlas {
  albedo: Texture
  normal: Texture
  /** Per atlas cell: the view's centre height and half size, metres at scale 1, and the shares of that half the crown's width and the tree's height fill. */
  frames: Vector4[]
  dispose(): void
}

/** A plant as plain attributes for the bake: position, normal, colour, pattern and light. */
export function bakeGeometry(shape: PlantShape): BufferGeometry {
  const count = shape.triangles * 3
  const position = new Float32Array(count * 3)
  const normal = new Float32Array(count * 3)
  const shapeData = new Float32Array(count * 4)
  const light = new Float32Array(count)
  for (let v = 0; v < count; v++) {
    const o = v * VERTEX_FLOATS
    position.set(shape.data.subarray(o, o + 3), v * 3)
    normal.set(shape.data.subarray(o + 4, o + 7), v * 3)
    shapeData.set([shape.data[o + 8]!, shape.data[o + 9]!, shape.flags[v * 4 + 3]!, shape.flags[v * 4]!], v * 4)
    light[v] = shape.data[o + 11]!
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('normal', new BufferAttribute(normal, 3))
  geometry.setAttribute('color', new BufferAttribute(shape.colours.slice(0, count * 3), 3))
  geometry.setAttribute('aShape', new BufferAttribute(shapeData, 4))
  geometry.setAttribute('aLight', new BufferAttribute(light, 1))
  return geometry
}

function atlasTarget(): RenderTarget {
  const target = new RenderTarget(IMPOSTOR_ATLAS[0], IMPOSTOR_ATLAS[1], { type: UnsignedByteType, depthBuffer: true, generateMipmaps: true })
  const t = target.texture
  t.colorSpace = NoColorSpace
  t.minFilter = LinearMipmapLinearFilter
  t.magFilter = LinearFilter
  t.generateMipmaps = true
  return target
}

/**
 * Draws `shapes` (one per atlas cell, in cell order) into a new pair of
 * atlases, one cell per call of `yieldFrame`, so the bake spreads over
 * frames. Between cells it leaves the renderer's target, clear colour and
 * auto clear as it found them, since the game renders in between.
 */
export async function bakeImpostors(
  renderer: WebGPURenderer, shapes: PlantShape[], species: ImpostorSpecies, yieldFrame: () => Promise<void>,
): Promise<ImpostorAtlas> {
  const name = species
  const albedoTarget = atlasTarget()
  const normalTarget = atlasTarget()
  albedoTarget.texture.name = `${name}-impostor-albedo`
  normalTarget.texture.name = `${name}-impostor-normal`
  const albedoMaterial = createImpostorBakeMaterial('albedo', `${name}-impostor-bake-albedo`)
  const normalMaterial = createImpostorBakeMaterial('normal', `${name}-impostor-bake-normal`)
  const scene = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
  const frames: Vector4[] = []
  const geometries: BufferGeometry[] = []
  const targets = [albedoTarget, normalTarget]
  // Mipmaps are made once, after the last view: three would otherwise remake the chain after every view.
  for (const target of targets) target.texture.generateMipmaps = false
  const centre = new Vector3()
  const eye = new Vector3()
  const clear = new Color()
  const inState = (draw: () => void) => {
    const previousTarget = renderer.getRenderTarget()
    renderer.getClearColor(clear)
    const previousAlpha = renderer.getClearAlpha()
    const previousAutoClear = renderer.autoClear
    try {
      renderer.autoClear = false
      renderer.setClearColor(0x000000, 0)
      draw()
    } finally {
      renderer.setRenderTarget(previousTarget)
      renderer.setClearColor(clear, previousAlpha)
      renderer.autoClear = previousAutoClear
    }
  }
  try {
    inState(() => {
      for (const target of targets) {
        renderer.setRenderTarget(target)
        renderer.clear()
      }
    })
    for (let cell = 0; cell < shapes.length; cell++) {
      const shape = shapes[cell]!
      await yieldFrame()
      const geometry = bakeGeometry(shape)
      geometries.push(geometry)
      const mesh = new Mesh(geometry, albedoMaterial.material)
      mesh.frustumCulled = false
      scene.add(mesh)
      const half = Math.max(shape.height * 0.5, shape.reach) * 1.06
      centre.set(0, shape.height * 0.5, 0)
      frames.push(new Vector4(centre.y, half, Math.min(1, (shape.reach * 1.1) / half), Math.min(1, (shape.height * 0.53) / half)))
      camera.left = -half
      camera.right = half
      camera.top = half
      camera.bottom = -half
      camera.near = 0.1
      camera.far = half * 4
      camera.updateProjectionMatrix()
      const cx = cell % IMPOSTOR_CELLS[0]
      const cy = Math.floor(cell / IMPOSTOR_CELLS[0])
      const last = cell === shapes.length - 1
      inState(() => {
        for (let i = 0; i < IMPOSTOR_FRAMES; i++) {
          for (let j = 0; j < IMPOSTOR_FRAMES; j++) {
            const [dx, dy, dz] = frameDirection(i, j)
            eye.set(dx, dy, dz).multiplyScalar(half * 2).add(centre)
            camera.position.copy(eye)
            // Looking straight down, world up is along the view; any horizontal up works there.
            camera.up.set(0, 1, 0)
            if (dy > 0.999) camera.up.set(0, 0, -1)
            camera.lookAt(centre)
            camera.updateMatrixWorld()
            const x = (cx * IMPOSTOR_FRAMES + i) * IMPOSTOR_FRAME_PX
            const y = (cy * IMPOSTOR_FRAMES + j) * IMPOSTOR_FRAME_PX
            const final = last && i === IMPOSTOR_FRAMES - 1 && j === IMPOSTOR_FRAMES - 1
            for (const [target, material] of [[albedoTarget, albedoMaterial], [normalTarget, normalMaterial]] as const) {
              mesh.material = material.material
              target.texture.generateMipmaps = final
              target.viewport.set(x, y, IMPOSTOR_FRAME_PX, IMPOSTOR_FRAME_PX)
              target.scissor.set(x, y, IMPOSTOR_FRAME_PX, IMPOSTOR_FRAME_PX)
              renderer.setRenderTarget(target)
              renderer.render(scene, camera)
            }
          }
        }
      })
      scene.remove(mesh)
    }
  } finally {
    for (const geometry of geometries) geometry.dispose()
    albedoMaterial.dispose()
    normalMaterial.dispose()
  }
  return {
    albedo: albedoTarget.texture,
    normal: normalTarget.texture,
    frames,
    dispose: () => {
      albedoTarget.dispose()
      normalTarget.dispose()
    },
  }
}
