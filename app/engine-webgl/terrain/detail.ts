/**
 * Under a drawn patch the coarse chunk vertices are sunk by the terrain
 * shader, so the patch is what shows. A tile is fetched and built only once the
 * heightmap tiles under it are in; the main thread uploads at most one patch per frame.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Group,
  Mesh,
  NearestFilter,
  Raycaster,
  RedFormat,
  Triangle,
  UnsignedByteType,
  Vector3,
  Vector4,
  type MeshToonMaterial,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three'
import { TERRAIN_ATTRIBUTE, TERRAIN_ITEM_SIZE } from '../../engine/terrain/attributes'
import type { ChunkBuilder } from '../../engine/terrain/builder'
import { DETAIL_STEPS, type DetailArrays } from '../../engine/terrain/detail-build'
import { DetailField, detailTilePath, FADE_METRES, type DetailIndex } from '../../engine/terrain/detail-field'
import type { FetchBytes, Heightfield } from '../../engine/terrain/heightfield'

/** Heightmap pixels along a detail tile side. `index.json` must agree. */
export const DETAIL_TILE_PIXELS = 32
/** Detail samples per heightmap pixel. `index.json` must agree. */
export const DETAIL_PER_PIXEL = 4
export const DETAIL_ATTRIBUTE = 'detailRelief'

/** Metres. At 450 m a 5 m facet is about 7 pixels at 1080p; past 1100 m the coarse grid says the same. */
const FINE_DISTANCE = 450
const HALF_DISTANCE = 1100
const PREFETCH_DISTANCE = 1700
const HYSTERESIS = 1.12
const MAX_FETCHES = 3
const MAX_BUILDS = 2
/** While the loading screen covers the game and no frame rate is watched. */
const HURRY_FETCHES = 12
const HURRY_BUILDS = 6
/** Coarse vertices under a drawn patch sink this far, in metres, well under any relief. */
const SINK_METRES = 200

const TRIANGLE_CAP = {
  desktop: { high: 150_000, medium: 120_000, low: 70_000 },
  phone: { high: 45_000, medium: 35_000, low: 0 },
} as const

const LEVEL_TRIANGLES = DETAIL_STEPS.map((step) => {
  const quads = (DETAIL_TILE_PIXELS * DETAIL_PER_PIXEL) / step
  return quads * quads * 2 + 8 * quads
})

export interface DetailUniforms {
  /** Per tile: 0 not drawn, 0.5 drawn next to a tile that is not, 1 drawn with its whole 3 by 3 block. */
  uDetailMask: { value: DataTexture }
  uDetailMap: { value: Vector4 }
  uDetailBounds: { value: Vector4 }
  uDetailFade: { value: number }
}

export function createDetailUniforms(field: Heightfield): DetailUniforms {
  const grid = field.size / DETAIL_TILE_PIXELS
  const mask = new DataTexture(new Uint8Array(grid * grid), grid, grid, RedFormat, UnsignedByteType)
  mask.magFilter = NearestFilter
  mask.minFilter = NearestFilter
  mask.needsUpdate = true
  return {
    uDetailMask: { value: mask },
    uDetailMap: { value: new Vector4(field.half, field.pixelsPerMetre, DETAIL_TILE_PIXELS, grid) },
    uDetailBounds: { value: new Vector4(0, 0, -1, -1) },
    uDetailFade: { value: FADE_METRES / field.metresPerPixel },
  }
}

const DETAIL_VERTEX_PARS = /* glsl */ `
uniform sampler2D uDetailMask;
uniform vec4 uDetailMap;
uniform vec4 uDetailBounds;
uniform float uDetailFade;
uniform float uDetailSink;
attribute float ${DETAIL_ATTRIBUTE};
float detailOn(vec2 t) {
  if (t.x < 0.0 || t.y < 0.0 || t.x >= uDetailMap.w || t.y >= uDetailMap.w) return 0.0;
  return texelFetch(uDetailMask, ivec2(t), 0).r;
}
`

// The same sums as DetailField.fadeAt, in heightmap pixel coordinates.
const DETAIL_VERTEX = /* glsl */ `
{
  vec3 detailWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vec2 detailP = (detailWorld.xz + uDetailMap.x) * uDetailMap.y - 0.5;
  vec2 detailT = detailP / uDetailMap.z;
  if (detailT.x > uDetailBounds.x - 0.1 && detailT.y > uDetailBounds.y - 0.1
      && detailT.x < uDetailBounds.z + 0.1 && detailT.y < uDetailBounds.w + 0.1) {
    vec2 inTile = fract(detailT);
    if (uDetailSink > 0.5) {
      // Sunk only when every tile touching the vertex is drawn, so a vertex
      // on the border of the patches keeps its height and the seam holds.
      // Away from a tile border that is the one tile under it.
      float e = 0.01 / uDetailMap.z;
      float on = step(0.25, detailOn(floor(detailT)));
      if (on > 0.5 && (min(inTile.x, inTile.y) < e || max(inTile.x, inTile.y) > 1.0 - e)) {
        on = step(0.25, detailOn(floor(detailT + vec2(-e, -e)))) * step(0.25, detailOn(floor(detailT + vec2(e, -e))))
          * step(0.25, detailOn(floor(detailT + vec2(-e, e)))) * step(0.25, detailOn(floor(detailT + vec2(e, e))));
      }
      transformed.y -= ${SINK_METRES.toFixed(1)} * on;
    } else {
      // A vertex further than the fade from this tile's border, or in a tile
      // whose whole block is drawn (mask 1.0), is at full relief.
      vec2 cell = floor(detailT);
      vec2 toBorder = min(inTile, 1.0 - inTile) * uDetailMap.z;
      float nearest = 1e9;
      if (min(toBorder.x, toBorder.y) < uDetailFade && detailOn(cell) < 0.75) {
        for (int r = -1; r <= 1; r++) {
          for (int c = -1; c <= 1; c++) {
            vec2 t = cell + vec2(float(c), float(r));
            if (detailOn(t) < 0.25) {
              vec2 lo = t * uDetailMap.z;
              vec2 off = max(max(lo - detailP, detailP - lo - uDetailMap.z), 0.0);
              nearest = min(nearest, length(off));
            }
          }
        }
      }
      transformed.y -= ${DETAIL_ATTRIBUTE} * (1.0 - smoothstep(0.0, uDetailFade, nearest));
    }
  }
}
`

const SHARED_UNIFORMS: [string, string][] = [
  ['uSnowline', 'snowline'],
  ['uLakeSurface', 'lakeSurface'],
  ['uLakeMap', 'lakeMap'],
  ['uLakeTint', 'lakeTint'],
  ['uShoreBox', 'shoreBox'],
  ['uNight', 'night'],
  ['uWet', 'wet'],
]

/** The chunk and patch materials compile to one program, so the first patch costs no shader compile. */
export function installDetail(material: MeshToonMaterial, uniforms: DetailUniforms, sink: boolean, share?: MeshToonMaterial): void {
  const base = material.onBeforeCompile
  const baseKey = material.customProgramCacheKey
  const sinkUniform = { value: sink ? 1 : 0 }
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => {
    base.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.uniforms.uDetailSink = sinkUniform
    if (share) {
      for (const [name, key] of SHARED_UNIFORMS) {
        if (share.userData[key]) shader.uniforms[name] = share.userData[key]
      }
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${DETAIL_VERTEX_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${DETAIL_VERTEX}`)
  }
  material.customProgramCacheKey = () => `${baseKey.call(material)}-detail`
  // The chunks carry no relief attribute. Without a default, a disabled
  // attribute reads whatever constant another program left at its location.
  ;(material as unknown as { defaultAttributeValues: Record<string, number[]> }).defaultAttributeValues = {
    [DETAIL_ATTRIBUTE]: [0],
  }
}

interface Tile {
  t: number
  tr: number
  tc: number
  min: Vector3
  max: Vector3
  /** 0 not fetched, 1 fetching, 2 handed to the builder, 3 failed. */
  bytes: number
  /** Level wanted and drawn: -1 none, 0 full spacing, 1 half. */
  wanted: number
  drawn: number
  drawnVersion: number
  pending: boolean
  mesh: Mesh | null
  distance: number
}

interface Finished {
  tile: Tile
  level: number
  version: number
  arrays: DetailArrays
}

function toDetailGeometry(arrays: DetailArrays): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(arrays.position, 3))
  geometry.setAttribute('normal', new BufferAttribute(arrays.normal, 3, true))
  geometry.setAttribute('color', new BufferAttribute(arrays.color, 3, true))
  geometry.setAttribute(TERRAIN_ATTRIBUTE, new BufferAttribute(arrays.terrain, TERRAIN_ITEM_SIZE, true))
  geometry.setAttribute(DETAIL_ATTRIBUTE, new BufferAttribute(arrays.relief, 1))
  geometry.computeBoundingSphere()
  return geometry
}

export type HeightsChanged = (x0: number, z0: number, x1: number, z1: number) => void

export class DetailLayer {
  readonly group = new Group()
  readonly field: DetailField
  private readonly tiles: Tile[] = []
  private readonly order: Tile[] = []
  private readonly finished: Finished[] = []
  private readonly removals: Tile[] = []
  private readonly mask: Uint8Array
  private fetching = 0
  private building = 0
  private version = 0
  private cap: number = TRIANGLE_CAP.desktop.medium
  private triangles = 0
  private error = ''
  private hurry = false

  constructor(
    private readonly heights: Heightfield,
    private readonly builder: ChunkBuilder,
    private readonly index: DetailIndex,
    private readonly fetchBytes: FetchBytes,
    private readonly uniforms: DetailUniforms,
    private readonly material: MeshToonMaterial,
    private readonly changed: HeightsChanged,
    /** True once the heightmap pixels from (px0, pz0) to (px1, pz1), inclusive, hold their final heights. */
    private readonly heightsReady: (px0: number, pz0: number, px1: number, pz1: number) => boolean = () => true,
  ) {
    if (index.tilePixels !== DETAIL_TILE_PIXELS || index.perPixel !== DETAIL_PER_PIXEL) {
      throw new Error(`detail index is ${index.tilePixels} px by ${index.perPixel}, the engine expects ${DETAIL_TILE_PIXELS} by ${DETAIL_PER_PIXEL}`)
    }
    this.group.name = 'terrain-detail'
    this.field = new DetailField(index.grid, index.tilePixels, index.perPixel, heights.metresPerPixel)
    this.mask = uniforms.uDetailMask.value.image.data as Uint8Array
    const tp = index.tilePixels
    for (const [tr, tc] of index.tiles) {
      const tile: Tile = {
        t: tr * index.grid + tc, tr, tc,
        min: new Vector3(heights.worldX(tc * tp), 0, heights.worldZ(tr * tp)),
        max: new Vector3(heights.worldX((tc + 1) * tp), 0, heights.worldZ((tr + 1) * tp)),
        bytes: 0, wanted: -1, drawn: -1, drawnVersion: -1, pending: false, mesh: null, distance: Infinity,
      }
      this.measure(tile)
      this.tiles.push(tile)
      this.order.push(tile)
    }
    heights.detail = this.field
  }

  private measure(tile: Tile): void {
    const tp = this.index.tilePixels
    let low = Infinity
    let high = -Infinity
    for (let j = tile.tr * tp; j <= (tile.tr + 1) * tp; j++) {
      for (let i = tile.tc * tp; i <= (tile.tc + 1) * tp; i++) {
        const h = this.heights.at(i, j)
        if (h < low) low = h
        if (h > high) high = h
      }
    }
    tile.min.y = low - 30
    tile.max.y = high + 30
  }

  /** Call when the final heights of the pixels from (px0, pz0) to (px1, pz1) are in, so the boxes the distances use follow. */
  heightsArrived(px0: number, pz0: number, px1: number, pz1: number): void {
    const tp = this.index.tilePixels
    for (const tile of this.tiles) {
      if ((tile.tc + 1) * tp < px0 || tile.tc * tp > px1 || (tile.tr + 1) * tp < pz0 || tile.tr * tp > pz1) continue
      this.measure(tile)
    }
  }

  /** More fetches and builds at once, for while nothing on screen needs the frame. */
  setHurry(on: boolean): void {
    this.hurry = on
  }

  /** A patch reads one pixel past its own edge. */
  private ready(tile: Tile): boolean {
    const tp = this.index.tilePixels
    return this.heightsReady(tile.tc * tp - 1, tile.tr * tp - 1, (tile.tc + 1) * tp + 1, (tile.tr + 1) * tp + 1)
  }

  setQuality(level: 'low' | 'medium' | 'high', mobile: boolean): void {
    this.cap = (mobile ? TRIANGLE_CAP.phone : TRIANGLE_CAP.desktop)[level]
  }

  invalidate(): void {
    this.version++
  }

  private distance(tile: Tile, p: Vector3): number {
    const dx = Math.max(tile.min.x - p.x, 0, p.x - tile.max.x)
    const dy = Math.max(tile.min.y - p.y, 0, p.y - tile.max.y)
    const dz = Math.max(tile.min.z - p.z, 0, p.z - tile.max.z)
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }

  update(camera: Vector3): void {
    for (const tile of this.tiles) tile.distance = this.distance(tile, camera)
    this.order.sort(byDistance)
    let budget = this.cap
    const fetches = this.hurry ? HURRY_FETCHES : MAX_FETCHES
    const builds = this.hurry ? HURRY_BUILDS : MAX_BUILDS
    for (const tile of this.order) {
      const d = tile.distance
      let wanted = -1
      if (d < FINE_DISTANCE * (tile.drawn === 0 ? HYSTERESIS : 1)) wanted = 0
      else if (d < HALF_DISTANCE * (tile.drawn >= 0 ? HYSTERESIS : 1)) wanted = 1
      if (wanted === 0 && LEVEL_TRIANGLES[0]! > budget) wanted = 1
      if (wanted === 1 && LEVEL_TRIANGLES[1]! > budget) wanted = -1
      if (wanted >= 0) budget -= LEVEL_TRIANGLES[wanted]!
      tile.wanted = wanted
      if (wanted < 0 && tile.drawn >= 0 && !this.removals.includes(tile)) this.removals.push(tile)
      if (tile.bytes === 0 && d < PREFETCH_DISTANCE && this.fetching < fetches && this.cap > 0 && this.ready(tile)) this.fetch(tile)
    }
    for (const tile of this.order) {
      if (this.building >= builds) break
      if (tile.pending || tile.bytes !== 2 || tile.wanted < 0) continue
      if (tile.drawn === tile.wanted && tile.drawnVersion === this.version) continue
      this.send(tile)
    }
  }

  private fetch(tile: Tile): void {
    tile.bytes = 1
    this.fetching++
    this.fetchBytes(detailTilePath(tile.tr, tile.tc))
      .then((buffer) => {
        this.builder.detailData(tile.t, buffer, this.index.encoding, this.index.samples)
        tile.bytes = 2
      })
      .catch((error: unknown) => {
        tile.bytes = 3
        this.error = error instanceof Error ? error.message : String(error)
        console.error(`detail tile r${tile.tr}c${tile.tc}: ${this.error}`)
      })
      .finally(() => {
        this.fetching--
      })
  }

  private send(tile: Tile): void {
    const level = tile.wanted
    const version = this.version
    const tp = this.index.tilePixels
    tile.pending = true
    this.building++
    this.builder
      .buildDetail({
        tr: tile.tr,
        tc: tile.tc,
        level,
        perPixel: this.index.perPixel,
        tilePixels: tp,
        centreX: (tile.min.x + tile.max.x) / 2,
        centreZ: (tile.min.z + tile.max.z) / 2,
      })
      .then((arrays) => {
        this.finished.push({ tile, level, version, arrays })
      })
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error)
        console.error(`detail patch r${tile.tr}c${tile.tc}: ${this.error}`)
      })
      .finally(() => {
        tile.pending = false
        this.building--
      })
  }

  frame(): boolean {
    const gone = this.removals.pop()
    if (gone) {
      if (gone.wanted < 0 && gone.mesh) this.remove(gone)
      return true
    }
    const done = this.finished.shift()
    if (!done) return false
    const tile = done.tile
    if (done.level !== tile.wanted || (tile.mesh && done.version < tile.drawnVersion)) return true
    const geometry = toDetailGeometry(done.arrays)
    const appeared = !tile.mesh
    if (tile.mesh) {
      tile.mesh.geometry.dispose()
      tile.mesh.geometry = geometry
      this.triangles -= LEVEL_TRIANGLES[tile.drawn]!
    } else {
      const mesh = new Mesh(geometry, this.material)
      mesh.name = `terrain-detail-${tile.tr}-${tile.tc}`
      mesh.position.set((tile.min.x + tile.max.x) / 2, 0, (tile.min.z + tile.max.z) / 2)
      mesh.matrixAutoUpdate = false
      // Drawn before the chunks, so the sunk chunk faces under a patch fail
      // the depth test before their fragment shader runs. Drawn after, they
      // cost a second full terrain shade over the patch's screen area.
      mesh.renderOrder = -1
      mesh.updateMatrix()
      this.group.add(mesh)
      tile.mesh = mesh
    }
    this.triangles += LEVEL_TRIANGLES[done.level]!
    tile.drawn = done.level
    tile.drawnVersion = done.version
    this.field.set(tile.t, done.arrays.grid, DETAIL_STEPS[done.level])
    if (appeared) this.maskChanged(tile)
    return true
  }

  private remove(tile: Tile): void {
    tile.mesh!.removeFromParent()
    tile.mesh!.geometry.dispose()
    tile.mesh = null
    this.triangles -= LEVEL_TRIANGLES[tile.drawn]!
    tile.drawn = -1
    tile.drawnVersion = -1
    this.field.set(tile.t, null)
    this.maskChanged(tile)
  }

  private maskChanged(tile: Tile): void {
    const g = this.index.grid
    let c0 = g
    let r0 = g
    let c1 = -1
    let r1 = -1
    this.mask.fill(0)
    for (const t of this.tiles) {
      if (!t.mesh) continue
      this.mask[t.t] = 128
      if (t.tc < c0) c0 = t.tc
      if (t.tr < r0) r0 = t.tr
      if (t.tc > c1) c1 = t.tc
      if (t.tr > r1) r1 = t.tr
    }
    for (const t of this.tiles) {
      if (!t.mesh) continue
      let whole = true
      for (let dr = -1; dr <= 1 && whole; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const r = t.tr + dr
          const c = t.tc + dc
          if (r < 0 || c < 0 || r >= g || c >= g || !this.mask[r * g + c]) {
            whole = false
            break
          }
        }
      }
      if (whole) this.mask[t.t] = 255
    }
    this.uniforms.uDetailMask.value.needsUpdate = true
    // An empty range turns the shader's test off for every vertex.
    if (c1 < 0) this.uniforms.uDetailBounds.value.set(0, 0, -1, -1)
    else this.uniforms.uDetailBounds.value.set(c0, r0, c1 + 1, r1 + 1)
    const pad = FADE_METRES + this.heights.metresPerPixel
    this.changed(tile.min.x - pad, tile.min.z - pad, tile.max.x + pad, tile.max.z + pad)
  }

  settled(): boolean {
    if (this.finished.length > 0 || this.removals.length > 0 || this.fetching > 0 || this.building > 0) return false
    for (const tile of this.tiles) {
      if (tile.bytes === 3) continue
      if (tile.wanted !== tile.drawn) return false
      if (tile.drawn >= 0 && tile.drawnVersion !== this.version) return false
    }
    return true
  }

  patchAt(tr: number, tc: number): { geometry: BufferGeometry; level: number; centre: Vector3 } | null {
    const tile = this.tiles.find((t) => t.tr === tr && t.tc === tc)
    if (!tile?.mesh) return null
    return { geometry: tile.mesh.geometry, level: tile.drawn, centre: tile.mesh.position }
  }

  stats(): Record<string, number | string> {
    let full = 0
    let half = 0
    for (const tile of this.tiles) {
      if (tile.drawn === 0) full++
      if (tile.drawn === 1) half++
    }
    return {
      detailTiles: this.tiles.length,
      detailFull: full,
      detailHalf: half,
      detailTriangles: this.triangles,
      detailCap: this.cap,
      detailError: this.error,
    }
  }

  dispose(): void {
    for (const tile of this.tiles) tile.mesh?.geometry.dispose()
    this.heights.detail = null
    this.group.removeFromParent()
  }
}

const probe = new Raycaster()
const corner = [new Vector3(), new Vector3(), new Vector3()] as const
const weights = new Vector3()
const face = new Triangle()

/**
 * Height of the drawn patch surface at (x, z), read from the patch meshes
 * with the shader's edge fade applied at each corner, or null where no
 * patch is drawn. Independent of `sampleHeight`, so tests can check it.
 */
export function patchSurfaceAt(layer: DetailLayer, field: Heightfield, x: number, z: number): number | null {
  probe.set(new Vector3(x, 10000, z), new Vector3(0, -1, 0))
  const hit = probe.intersectObject(layer.group, true)[0]
  if (!hit?.face || !(hit.object instanceof Mesh)) return null
  const geometry = hit.object.geometry as BufferGeometry
  const position = geometry.getAttribute('position')
  const relief = geometry.getAttribute(DETAIL_ATTRIBUTE)
  const tp = DETAIL_TILE_PIXELS
  const ids = [hit.face.a, hit.face.b, hit.face.c]
  const drawn = [0, 0, 0]
  ids.forEach((id, k) => {
    const p = corner[k]!.fromBufferAttribute(position, id).applyMatrix4(hit.object.matrixWorld)
    const px = field.pixelX(p.x)
    const pz = field.pixelZ(p.z)
    const fade = layer.field.fadeAt(px, pz, Math.floor(pz / tp), Math.floor(px / tp))
    drawn[k] = p.y - relief.getX(id) * (1 - fade)
  })
  face.set(corner[0], corner[1], corner[2]).getBarycoord(hit.point, weights)
  return drawn[0]! * weights.x + drawn[1]! * weights.y + drawn[2]! * weights.z
}

function byDistance(a: Tile, b: Tile): number {
  return a.distance - b.distance
}

/** 1 per heightmap pixel the corridor, lakes and rivers stamp, so the relief fades out around them. */
export function shapedPixels(
  size: number,
  stamps: Iterable<{ indices: Int32Array } | undefined>,
  extra: Iterable<number>,
): Uint8Array {
  const out = new Uint8Array(size * size)
  for (const s of stamps) {
    if (!s) continue
    for (let n = 0; n < s.indices.length; n++) out[s.indices[n]!] = 1
  }
  for (const index of extra) out[index] = 1
  return out
}
