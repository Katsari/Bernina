/**
 * What a dive looks like: light shafts under the surface, bubbles and churn
 * going in, the waterline sweeping over the view, and drops running off it
 * coming out. Three draws at most, none while the eye is dry and the view
 * has dried.
 */
import { BufferGeometry, Float32BufferAttribute, Mesh, PlaneGeometry, Vector3, type MeshBasicNodeMaterial, type PerspectiveCamera } from 'three/webgpu'
import {
  createBubbleMaterial, createLensMaterial, createShaftMaterial, createUnderwaterUniforms, SHAFT_FIELD, UNDERWATER_ATTRIBUTES, type UnderwaterUniforms,
} from '../../materials/nodes/underwater'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { BUBBLE_LIFE, type UnderwaterView } from '../../underwater/view'
import { staticGroup } from '../static-group'
import { InstancedDraw } from './instanced'

const SHAFTS = 24
const BUBBLES = 55
const PUFFS = 5

function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export class DiveEffects {
  readonly group = staticGroup()
  readonly uniforms: UnderwaterUniforms = createUnderwaterUniforms()
  private readonly shafts: InstancedDraw
  private readonly bubbles: InstancedDraw
  private readonly lens: Mesh
  private readonly materials: MaterialHandle<MeshBasicNodeMaterial>[]
  private readonly ahead = new Vector3()

  constructor(frame: FrameUniforms) {
    this.group.name = 'underwater'
    const shaft = createShaftMaterial(frame, this.uniforms)
    const bubble = createBubbleMaterial(this.uniforms)
    const lens = createLensMaterial(this.uniforms)
    this.materials = [shaft, bubble, lens]

    const column = new PlaneGeometry(1, 1)
    // From the top of the column (y 0) down to its end (y 1).
    column.translate(0, 0.5, 0)
    column.deleteAttribute('normal')
    column.deleteAttribute('uv')
    this.shafts = new InstancedDraw(column, shaft.material, [[UNDERWATER_ATTRIBUTES.shaft, 4]], SHAFTS, 'underwater-shafts')
    const rand = random(17)
    const a = this.shafts.buffer.array as Float32Array
    for (let k = 0; k < SHAFTS; k++) a.set([rand() * SHAFT_FIELD, rand() * SHAFT_FIELD, 0.5 + 1.1 * rand(), rand()], k * 4)
    this.shafts.finish(SHAFTS)

    const disc = new PlaneGeometry(2, 2)
    disc.deleteAttribute('normal')
    disc.deleteAttribute('uv')
    const n = BUBBLES + PUFFS
    this.bubbles = new InstancedDraw(disc, bubble.material, [[UNDERWATER_ATTRIBUTES.bubble, 4], [UNDERWATER_ATTRIBUTES.bubbleKind, 3]], n, 'underwater-bubbles')
    const b = this.bubbles.buffer.array as Float32Array
    const r2 = random(29)
    for (let k = 0; k < n; k++) {
      const puff = k >= BUBBLES
      // Bubbles spread round and ahead of the eye, mostly below it; puffs close in.
      const spread = puff ? 1.2 : 2.2
      const x = (r2() - 0.5) * 2 * spread
      const y = puff ? -r2() * 0.6 : -0.3 - r2() * 2.2
      const z = (r2() - 0.5) * 2 * spread
      // Most bubbles are small; a few are a couple of centimetres.
      const radius = puff ? 0.25 + 0.25 * r2() : 0.005 + 0.015 * r2() ** 3
      b.set([x, y, z, radius, r2(), puff ? 1 : 0, puff ? r2() * 0.15 : r2() * 0.5], k * 7)
    }
    this.bubbles.finish(n)

    const screen = new BufferGeometry()
    // One triangle over the whole screen, in clip space.
    screen.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    this.lens = new Mesh(screen, lens.material)
    this.lens.name = 'underwater-lens'
    this.lens.frustumCulled = false
    this.lens.matrixAutoUpdate = false
    // Over everything the scene draws.
    this.lens.renderOrder = 1000
    this.shafts.mesh.renderOrder = 2
    this.bubbles.mesh.renderOrder = 3
    this.group.add(this.shafts.mesh, this.bubbles.mesh, this.lens)
    this.shafts.mesh.visible = false
    this.bubbles.mesh.visible = false
    this.lens.visible = false
  }

  /** Every frame, after the view's `update`. Allocates nothing. @param now Milliseconds; `time` game seconds. */
  update(view: UnderwaterView, camera: PerspectiveCamera, now: number, time: number, bedBelow: number): void {
    const u = this.uniforms
    if (view.entered) {
      // The bubbles are left where the eye went in, a little ahead of it, since it keeps moving.
      camera.getWorldDirection(this.ahead).multiplyScalar(1.5).add(camera.position)
      u.dive.value.set(this.ahead.x, this.ahead.y, this.ahead.z, 0)
    }
    const sinceIn = (now - view.enteredAt) / 1000
    u.dive.value.w = Math.min(sinceIn, 100)
    const under = view.underwater > 0.5
    this.bubbles.mesh.visible = under && sinceIn >= 0 && sinceIn < BUBBLE_LIFE + 0.5
    this.shafts.mesh.visible = under && view.shafts > 0.01
    if (under) {
      u.surfaceY.value = view.surfaceY
      u.shaftStrength.value = view.shafts
      u.shaftLength.value = view.shaftReach(bedBelow)
      u.refracted.value.fromArray(view.refracted)
      u.light.value.setRGB(view.light[0], view.light[1], view.light[2])
    }
    this.lens.visible = view.wet > 0.001 || view.sweep > 0
    if (this.lens.visible) {
      u.lens.value.set(view.wet, view.sweep, time, camera.aspect)
      u.lensSide.value = view.goingIn ? 1 : 0
    }
  }

  get draws(): number {
    return (this.shafts.mesh.visible ? 1 : 0) + (this.bubbles.mesh.visible ? 1 : 0) + (this.lens.visible ? 1 : 0)
  }

  /** Which effects show now, for scripted checks. */
  shown(): { shafts: boolean; bubbles: boolean; lens: boolean } {
    return { shafts: this.shafts.mesh.visible, bubbles: this.bubbles.mesh.visible, lens: this.lens.visible }
  }

  dispose(): void {
    this.shafts.dispose()
    this.bubbles.dispose()
    this.lens.geometry.dispose()
    for (const handle of this.materials) handle.dispose()
    this.group.removeFromParent()
  }
}
