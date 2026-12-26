/**
 * The track along the whole line in chunks of `TRACK_CHUNK_METRES`: the
 * ballast bed, widened under the passing loops, retaining walls where the
 * ground falls away under it, the rails of the main track and the loops, and
 * near the camera the sleepers and the rails' full profile. Each
 * chunk's bridges are one more mesh, which casts shadows. Deep in a tunnel
 * the chunks leave the track to the tube.
 *
 * Heights over the curve, metres: rail head at 0.2 (`RAIL_TOP`, where the
 * trains' wheels run), ballast top at 0.05 so the sleepers are half bedded,
 * ballast foot at -0.45. Metre gauge: 1.00 m between the rails' inner faces.
 */
import { Box3, Color, Mesh, Vector3, type BufferGeometry, type Material } from 'three'
import { SURFACE_BALLAST, SURFACE_RAIL, SURFACE_SLEEPER, SURFACE_STONE } from '../../materials/nodes/track-surfaces'
import { palette } from '../../palette'
import type { Heightfield } from '../../terrain/heightfield'
import type { TrackLine } from '../../track/line'
import { portalFaces, type PortalFace } from '../../track/portal-faces'
import { MeshBuilder } from '../mesh-builder'
import { BridgeColors, designBridge, writeBridge, type BridgeDesign } from './bridges'
import { RAIL_TOP } from '../../track/heights'
import { BALLAST_FOOT_V, BALLAST_SLOPE_RUN, BALLAST_TOP_V, BED_HALF, SLEEPER_ACROSS, WALL_FOOTING, WALL_MIN_GAP } from '../../track/ballast'
import { LOOP_CLEAR } from '../../track/loops'
import { staticGroup } from '../static-group'
import { hasVertices } from '../../render/warm'

export const TRACK_CHUNK_METRES = 500
/** Spacing of cross-sections along the curve near the camera, in metres. The tightest Bernina curve is 45 m radius. */
export const SECTION_STEP = 2
/** Far chunks keep every third section: a 6 m chord on the 45 m curves sags 10 cm, unseen past `NEAR_DISTANCE`. */
const FAR_STRIDE = 3
/** Chunks nearer than this, in metres, draw sleepers and the rails' whole profile. A 24 cm sleeper is under a pixel past about 250 m. */
export const NEAR_DISTANCE = 300
/** Track chunks further than this are not drawn at all, in metres. 2.5 m of ballast is under half a scene pixel there on High. */
export const TRACK_DISTANCE = 4000

export { RAIL_TOP }
/** Top of the base plate under the rail foot, on the sleeper. */
const RAIL_BASE = 0.075
/** Half the gauge between the rails' inner faces. */
const RAIL_INNER = 0.5
const RAIL_HEAD_HALF = 0.03
const RAIL_HEAD_DEPTH = 0.035
const RAIL_WEB_HALF = 0.008
/** Sleepers: every 0.65 m, 0.24 m along the track, from 8 cm under the curve to the base plates. */
const SLEEPER_SPACING = 0.65
const SLEEPER_ALONG = 0.24
const SLEEPER_BOTTOM = -0.08
const TUNNEL_COVER = 3
const PORTAL_OVERLAP = 3

interface ProfileEdge {
  a: [number, number]
  b: [number, number]
  n: [number, number]
  color: Color
  kind: number
  /** `aMasonry.y`: 1 on a rail's worn head. */
  flag: number
}

/** Edges listed so the outside is on their left walking from a to b in (u, v); the normal points there. */
function edge(a: [number, number], b: [number, number], color: Color, kind: number, flag = 0): ProfileEdge {
  const du = b[0] - a[0]
  const dv = b[1] - a[1]
  const len = Math.hypot(du, dv)
  return { a, b, n: [-dv / len, du / len], color, kind, flag }
}

/**
 * The two rails as profile edges. Near: web and head, the head's top and
 * gauge face worn bright; the 12 mm foot hides between the sleepers. Far:
 * the head's top alone.
 */
function railEdges(near: boolean): ProfileEdge[] {
  const head = new Color(palette.railHead)
  const side = new Color(palette.railSide)
  const edges: ProfileEdge[] = []
  const top = RAIL_TOP
  const under = RAIL_TOP - RAIL_HEAD_DEPTH
  for (const sign of [-1, 1]) {
    const centre = sign * (RAIL_INNER + RAIL_HEAD_HALF)
    // Offsets toward the track's middle are negative on the right rail, positive on the left.
    const inward = -sign
    const at = (d: number, v: number): [number, number] => [centre - inward * d, v]
    // Walking up the inner web, over the head and down the outer web, outside on the left for the right rail.
    const outline: [number, number, number][] = near
      ? [
          [RAIL_WEB_HALF, RAIL_BASE, 0],
          [RAIL_WEB_HALF, under - 0.008, 0],
          [RAIL_HEAD_HALF, under, 1],
          [RAIL_HEAD_HALF, top, 1],
          [-RAIL_HEAD_HALF, top, 0],
          [-RAIL_HEAD_HALF, under, 0],
          [-RAIL_WEB_HALF, under - 0.008, 0],
          [-RAIL_WEB_HALF, RAIL_BASE, 0],
        ]
      : [
          [RAIL_HEAD_HALF, top, 1],
          [-RAIL_HEAD_HALF, top, 0],
        ]
    for (let k = 0; k + 1 < outline.length; k++) {
      const [d0, v0, worn] = outline[k]!
      const [d1, v1] = outline[k + 1]!
      const e = edge(at(d0, v0), at(d1, v1), worn ? head : side, SURFACE_RAIL, worn)
      // On the left rail the walk runs the other way round, which puts the outside on the right.
      edges.push(sign < 0 ? { ...e, n: [-e.n[0], -e.n[1]] } : e)
    }
  }
  return edges
}

interface Section {
  x: number
  y: number
  z: number
  sx: number
  sz: number
  side: number
}

interface TrackChunk {
  index: number
  box: Box3
  mesh: Mesh
  bridges: Mesh | null
  near: BufferGeometry | null
  far: BufferGeometry | null
  state: 'hidden' | 'far' | 'near'
  /** The ground under a drawn chunk changed: it keeps drawing its old geometry until the new one is built. */
  stale: boolean
  /** Geometry built for the chunk and not yet shown, while its bridges wait for a later call. */
  next: { geometry: BufferGeometry; near: boolean } | null
}

/** Metres to the right facing Tirano of a passing loop's track (`track/loops.ts`); 0 where there is none. */
export type SideTrack = (chainage: number) => number

export class TrackChunks {
  readonly group = staticGroup()
  private readonly chunks: TrackChunk[] = []
  private readonly nearRails = railEdges(true)
  private readonly farRails = railEdges(false)
  private readonly bridgeColors = new BridgeColors()
  private readonly bridgeChunk: number[]
  /** Indices of the chunks that hold a bridge. */
  private readonly bridged: Set<number>
  /** Per bridge: its world box, piers and all, as x0, z0, x1, z1. */
  private readonly bridgeBoxes: Float32Array
  private drawn: Uint8Array
  private faces: PortalFace[]
  designs: BridgeDesign[] = []
  /** Every chunk wanted at the camera's distance is built. */
  complete = false
  /** Goes up each time the portal faces and the drawn track are worked out again. */
  revision = 0

  constructor(
    private readonly line: TrackLine,
    private readonly field: Heightfield,
    private readonly material: Material,
    private readonly sideTrack: SideTrack = () => 0,
  ) {
    this.group.name = 'track'
    this.faces = portalFaces(line, field)
    this.drawn = this.markDrawn()
    this.designs = line.bridges.map((span) => designBridge(line, field, span))
    const count = Math.ceil(line.chainageLength / TRACK_CHUNK_METRES)
    this.bridgeChunk = line.bridges.map((b) => Math.min(Math.floor((b.start + b.end) / 2 / TRACK_CHUNK_METRES), count - 1))
    this.bridged = new Set(this.bridgeChunk)
    const p = new Vector3()
    this.bridgeBoxes = new Float32Array(line.bridges.length * 4)
    line.bridges.forEach((b, i) => {
      const box = new Box3()
      for (let s = b.start - 5; s <= b.end + 5; s += 5) box.expandByPoint(line.pointAtChainage(s, p))
      box.expandByScalar(10)
      this.bridgeBoxes.set([box.min.x, box.min.z, box.max.x, box.max.z], i * 4)
    })
    for (let index = 0; index < count; index++) {
      const box = new Box3()
      const s0 = index * TRACK_CHUNK_METRES
      const s1 = Math.min(s0 + TRACK_CHUNK_METRES, line.chainageLength)
      for (let s = s0; s <= s1; s += 25) box.expandByPoint(line.pointAtChainage(s, p))
      box.expandByPoint(line.pointAtChainage(s1, p))
      // A bridge drawn by this chunk may reach past its stretch of line, and
      // its piers go down to the valley floor under it.
      line.bridges.forEach((b, i) => {
        if (this.bridgeChunk[i] !== index) return
        for (let s = b.start - 5; s <= b.end + 5; s += 5) {
          box.expandByPoint(line.pointAtChainage(s, p))
          p.y -= 60
          box.expandByPoint(p)
        }
      })
      box.expandByScalar(5)
      const mesh = new Mesh(undefined, material)
      mesh.name = `track-${index}`
      mesh.visible = false
      mesh.receiveShadow = true
      box.getCenter(mesh.position)
      mesh.matrixAutoUpdate = false
      mesh.updateMatrix()
      this.group.add(mesh)
      this.chunks.push({ index, box, mesh, bridges: null, near: null, far: null, state: 'hidden', stale: false, next: null })
    }
  }

  /** Whether the chunks draw rails and ballast at a chainage. Deep in a tunnel they leave them to the tube. */
  drawsTrackAt(chainage: number): boolean {
    return this.drawn[Math.round(chainage / SECTION_STEP)] !== 0
  }

  /** Chainages where the last `heightsChanged` moved a face or changed where track is drawn. */
  movedChainages: readonly number[] = []

  get faceList(): readonly PortalFace[] {
    return this.faces
  }

  /** Also draws tunnel track where the ground is not over it, so a rib the DEM smooths away leaves no gap. */
  private markDrawn(): Uint8Array {
    const line = this.line
    const n = Math.floor(line.chainageLength / SECTION_STEP) + 1
    const flags = new Uint8Array(n).fill(1)
    const p = new Vector3()
    for (let f = 0; f + 1 < this.faces.length; f += 2) {
      const from = this.faces[f]!.chainage + PORTAL_OVERLAP
      const to = this.faces[f + 1]!.chainage - PORTAL_OVERLAP
      for (let k = Math.ceil(from / SECTION_STEP); k * SECTION_STEP <= to && k < n; k++) {
        line.pointAtChainage(k * SECTION_STEP, p)
        if (this.field.sampleHeight(p.x, p.z) > p.y + TUNNEL_COVER) flags[k] = 0
      }
    }
    return flags
  }

  /**
   * The ground in the world box changed height: the chunks there are dropped
   * to be rebuilt, the bridges there designed again, and the portal faces and
   * drawn track worked out again. Returns true when the faces or the drawn
   * track moved, which moves everything placed on them.
   */
  heightsChanged(x0: number, z0: number, x1: number, z1: number): boolean {
    const box = new Box3(new Vector3(x0, -1e4, z0), new Vector3(x1, 1e4, z1))
    // Most tiles hold no track.
    if (!this.chunks.some((chunk) => box.intersectsBox(chunk.box))) return false
    const b = this.bridgeBoxes
    this.line.bridges.forEach((span, i) => {
      if (b[i * 4]! <= x1 && b[i * 4 + 2]! >= x0 && b[i * 4 + 1]! <= z1 && b[i * 4 + 3]! >= z0) this.designs[i] = designBridge(this.line, this.field, span)
    })
    for (const chunk of this.chunks) {
      if (box.intersectsBox(chunk.box)) this.invalidate(chunk)
    }
    const faces = portalFaces(this.line, this.field)
    const drawn = this.markDrawn()
    // Chainages where a face moved or the track changed hands with a tube: their chunks are rebuilt too.
    const moved: number[] = []
    faces.forEach((f, i) => {
      const was = this.faces[i]!.chainage
      if (Math.abs(f.chainage - was) > 1e-3) moved.push(f.chainage, was)
    })
    for (let k = 0; k < drawn.length; k++) if (drawn[k] !== this.drawn[k]) moved.push(k * SECTION_STEP)
    this.faces = faces
    this.drawn = drawn
    this.movedChainages = moved
    if (moved.length === 0) return false
    for (const s of moved) {
      const chunk = this.chunks[Math.min(Math.floor(s / TRACK_CHUNK_METRES), this.chunks.length - 1)]
      if (chunk) this.invalidate(chunk)
    }
    this.revision++
    return true
  }

  /** A drawn chunk is rebuilt in place by `update`; a hidden one just loses its geometry. */
  private invalidate(chunk: TrackChunk): void {
    chunk.next?.geometry.dispose()
    chunk.next = null
    if (chunk.state === 'hidden') this.drop(chunk)
    else chunk.stale = true
  }

  private drop(chunk: TrackChunk): void {
    chunk.next?.geometry.dispose()
    chunk.next = null
    chunk.near?.dispose()
    chunk.near = null
    chunk.far?.dispose()
    chunk.far = null
    if (chunk.bridges) {
      chunk.bridges.geometry.dispose()
      chunk.bridges.removeFromParent()
      chunk.bridges = null
    }
    chunk.state = 'hidden'
    chunk.stale = false
    chunk.mesh.visible = false
  }

  /** Frees a stale chunk's geometry and bridges once their replacement is built. */
  private retire(chunk: TrackChunk): void {
    chunk.near?.dispose()
    chunk.near = null
    chunk.far?.dispose()
    chunk.far = null
    if (chunk.bridges) {
      chunk.bridges.geometry.dispose()
      chunk.bridges.removeFromParent()
      chunk.bridges = null
    }
    chunk.stale = false
  }

  /**
   * Builds or hides chunks for a camera at `camera`. A chunk's track and its
   * bridges are built as two pieces of work, and a new piece starts only
   * while `budgetMs` lasts, the first always; a chunk shows once both are
   * built, so nothing appears half made.
   */
  update(camera: Vector3, budgetMs: number): void {
    this.complete = true
    const end = performance.now() + budgetMs
    let built = false
    const room = () => !built || performance.now() < end
    for (const chunk of this.chunks) {
      const d = chunk.box.distanceToPoint(camera)
      const wanted = d < NEAR_DISTANCE ? 'near' : d < TRACK_DISTANCE ? 'far' : 'hidden'
      if (wanted === chunk.state && !chunk.stale) continue
      if (wanted === 'hidden') {
        // Geometry for a chunk this far away is dropped; it is quick to rebuild.
        this.drop(chunk)
        continue
      }
      const has = chunk.stale ? null : wanted === 'near' ? chunk.near : chunk.far
      if (!has) {
        const near = wanted === 'near'
        if (!chunk.next || chunk.next.near !== near) {
          if (!room()) {
            this.complete = false
            continue
          }
          built = true
          chunk.next?.geometry.dispose()
          chunk.next = { geometry: this.buildChunk(chunk, near), near }
        }
        let bridges: Mesh | null = null
        if (this.bridged.has(chunk.index) && (chunk.stale || !chunk.bridges)) {
          if (!room()) {
            this.complete = false
            continue
          }
          built = true
          bridges = this.buildBridges(chunk)
        }
        if (chunk.stale) this.retire(chunk)
        if (bridges) {
          chunk.bridges = bridges
          this.group.add(bridges)
        }
        if (near) chunk.near = chunk.next.geometry
        else chunk.far = chunk.next.geometry
        chunk.next = null
      }
      chunk.mesh.geometry = (wanted === 'near' ? chunk.near : chunk.far)!
      // Deep in a tunnel a chunk draws nothing; the tube draws the bed there.
      chunk.mesh.visible = hasVertices(chunk.mesh)
      if (chunk.bridges) chunk.bridges.visible = true
      chunk.state = wanted
    }
  }

  /** The chunk's bridges as one mesh, not yet added; null when it has none to draw. */
  private buildBridges(chunk: TrackChunk): Mesh | null {
    const origin = chunk.mesh.position
    const builder = new MeshBuilder(origin.x, origin.y, origin.z)
    this.designs.forEach((design, i) => {
      if (this.bridgeChunk[i] === chunk.index) writeBridge(builder, this.line, design, this.bridgeColors, true)
    })
    if (builder.vertexCount === 0) return null
    const mesh = new Mesh(builder.build(), this.material)
    mesh.name = `bridges-${chunk.index}`
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.position.copy(origin)
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    return mesh
  }

  /** The indices of the sections a chunk keeps: every one near, every `FAR_STRIDE`th far, and always both sides of a change. */
  private keeps(k: number, near: boolean, first: number, last: number): boolean {
    if (near || k === first || k === last || k % FAR_STRIDE === 0) return true
    const drawn = this.drawn
    const bridge = (j: number) => this.line.kindAt(j * SECTION_STEP) === 'bridge'
    return drawn[k - 1] !== drawn[k] || drawn[k + 1] !== drawn[k] || bridge(k - 1) !== bridge(k) || bridge(k + 1) !== bridge(k)
  }

  private buildChunk(chunk: TrackChunk, near: boolean): BufferGeometry {
    const line = this.line
    const origin = chunk.mesh.position
    const builder = new MeshBuilder(origin.x, origin.y, origin.z)
    const s0 = chunk.index * TRACK_CHUNK_METRES
    const s1 = Math.min(s0 + TRACK_CHUNK_METRES, line.chainageLength)
    const k0 = Math.round(s0 / SECTION_STEP)
    const k1 = Math.min(Math.round(s1 / SECTION_STEP), this.drawn.length - 1)
    const rails = near ? this.nearRails : this.farRails

    const p = new Vector3()
    const t = new Vector3()
    let run: Section[] = []
    let loop: Section[] = []
    let runBridge = false
    const flushLoop = () => {
      if (loop.length >= 2) this.writeStrip(builder, loop, rails)
      loop = []
    }
    const flush = () => {
      if (run.length >= 2) {
        // A bridge's own deck carries its ballast, between the parapets.
        if (!runBridge) {
          this.writeBed(builder, run)
          this.writeWalls(builder, run)
        }
        this.writeStrip(builder, run, rails)
      }
      run = []
    }
    for (let k = k0; k <= k1; k++) {
      const s = k * SECTION_STEP
      if (!this.drawn[k]) {
        flush()
        flushLoop()
        continue
      }
      if (!this.keeps(k, near, k0, k1)) continue
      const bridge = line.kindAt(s) === 'bridge'
      if (run.length > 0 && bridge !== runBridge) {
        // Share the boundary section so the two strips meet without a gap.
        const last = run[run.length - 1]!
        flush()
        run.push(last)
      }
      runBridge = bridge
      line.pointAtChainage(s, p)
      line.tangentAtChainage(s, t)
      const len = Math.hypot(t.x, t.z) || 1
      const side = bridge ? 0 : this.sideTrack(s)
      const sx = -t.z / len
      const sz = t.x / len
      run.push({ x: p.x, y: p.y, z: p.z, sx, sz, side })
      // The loop's rails on the widened bed, once they have left the main track's.
      if (Math.abs(side) >= LOOP_CLEAR) loop.push({ x: p.x + sx * side, y: p.y, z: p.z + sz * side, sx, sz, side: 0 })
      else flushLoop()
    }
    flush()
    flushLoop()
    if (near) this.writeSleepers(builder, chunk, s0, s1)
    return builder.build()
  }

  private writeSleepers(builder: MeshBuilder, chunk: TrackChunk, s0: number, s1: number): void {
    const line = this.line
    const top = new Color(palette.sleeper)
    const side = new Color(palette.sleeperShade)
    const halfW = SLEEPER_ACROSS / 2
    const halfL = SLEEPER_ALONG / 2
    const p = new Vector3()
    const t = new Vector3()
    const first = Math.ceil(s0 / SLEEPER_SPACING)
    const last = Math.floor(s1 / SLEEPER_SPACING)
    for (let m = first; m <= last; m++) {
      const s = m * SLEEPER_SPACING
      if (s >= s1 && chunk.index < this.chunks.length - 1) continue
      if (!this.drawn[Math.round(s / SECTION_STEP)]) continue
      line.pointAtChainage(s, p)
      line.tangentAtChainage(s, t)
      const len = Math.hypot(t.x, t.z) || 1
      const ax = -t.z / len
      const az = t.x / len
      const bx = t.x / len
      const bz = t.z / len
      const y0 = p.y + SLEEPER_BOTTOM
      const y1 = p.y + RAIL_BASE
      const loop = line.kindAt(s) === 'bridge' ? 0 : this.sideTrack(s)
      for (const offset of Math.abs(loop) >= LOOP_CLEAR ? [0, loop] : [0]) {
        const c = (u: number, w: number, y: number) => [p.x + ax * (u + offset) + bx * w, y, p.z + az * (u + offset) + bz * w]
        builder.quad(c(-halfW, -halfL, y1), c(halfW, -halfL, y1), c(halfW, halfL, y1), c(-halfW, halfL, y1), [0, 1, 0], top, SURFACE_SLEEPER)
        builder.quad(c(-halfW, halfL, y0), c(halfW, halfL, y0), c(halfW, halfL, y1), c(-halfW, halfL, y1), [bx, 0, bz], side, SURFACE_SLEEPER)
        builder.quad(c(-halfW, -halfL, y0), c(halfW, -halfL, y0), c(halfW, -halfL, y1), c(-halfW, -halfL, y1), [-bx, 0, -bz], side, SURFACE_SLEEPER)
        builder.quad(c(halfW, -halfL, y0), c(halfW, halfL, y0), c(halfW, halfL, y1), c(halfW, -halfL, y1), [ax, 0, az], side, SURFACE_SLEEPER)
        builder.quad(c(-halfW, -halfL, y0), c(-halfW, halfL, y0), c(-halfW, halfL, y1), c(-halfW, -halfL, y1), [-ax, 0, -az], side, SURFACE_SLEEPER)
      }
    }
  }

  // Where two passes share terrain corners, or a tunnel or bridge end meets the bench,
  // the ground can fall away under the ballast; the real line has walls there too.
  private writeWalls(builder: MeshBuilder, run: Section[]): void {
    const field = this.field
    const stone = new Color(palette.pierStone)
    for (const sign of [-1, 1]) {
      const footU = (q: Section) => sign * (BED_HALF + BALLAST_SLOPE_RUN) + (q.side * sign > 0 ? q.side : 0)
      const bottoms: number[] = []
      let deepest = 0
      for (const q of run) {
        const u = footU(q)
        const foot = q.y + BALLAST_FOOT_V
        const ground = field.sampleHeight(q.x + q.sx * u, q.z + q.sz * u)
        const gap = foot - ground
        deepest = Math.max(deepest, gap)
        bottoms.push(gap > 0 ? ground - WALL_FOOTING : foot)
      }
      if (deepest < WALL_MIN_GAP) continue
      const start = builder.vertexCount
      let along = 0
      for (let k = 0; k < run.length; k++) {
        const q = run[k]!
        const u = footU(q)
        const x = q.x + q.sx * u
        const z = q.z + q.sz * u
        if (k > 0) along += Math.hypot(q.x - run[k - 1]!.x, q.z - run[k - 1]!.z)
        const top = q.y + BALLAST_FOOT_V
        builder.vertex(x, top, z, q.sx * sign, 0, q.sz * sign, stone, SURFACE_STONE, along * sign, top)
        builder.vertex(x, bottoms[k]!, z, q.sx * sign, 0, q.sz * sign, stone, SURFACE_STONE, along * sign, bottoms[k]!)
      }
      // The wall faces outward, +u on the right side and -u on the left:
      // (a0, b0, a1) has the normal down cross forward, which is (-tz, 0, tx).
      const q0 = run[0]!
      const q1 = run[1]!
      const forward = (-(q1.z - q0.z) * q0.sx + (q1.x - q0.x) * q0.sz) * sign > 0
      for (let k = 0; k + 1 < run.length; k++) {
        const a0 = start + k * 2
        if (forward) {
          builder.triangle(a0, a0 + 1, a0 + 2)
          builder.triangle(a0 + 1, a0 + 3, a0 + 2)
        } else {
          builder.triangle(a0, a0 + 2, a0 + 1)
          builder.triangle(a0 + 1, a0 + 2, a0 + 3)
        }
      }
    }
  }

  private writeBed(builder: MeshBuilder, run: Section[]): void {
    const ballast = new Color(palette.ballast)
    const drop = BALLAST_TOP_V - BALLAST_FOOT_V
    const slope = Math.hypot(drop, BALLAST_SLOPE_RUN)
    // Profile points left to right: left foot, left top, right top, right foot.
    const profile = (q: Section): [number, number][] => {
      const left = -BED_HALF + Math.min(q.side, 0)
      const right = BED_HALF + Math.max(q.side, 0)
      return [
        [left - BALLAST_SLOPE_RUN, BALLAST_FOOT_V],
        [left, BALLAST_TOP_V],
        [right, BALLAST_TOP_V],
        [right + BALLAST_SLOPE_RUN, BALLAST_FOOT_V],
      ]
    }
    const normals: [number, number][] = [
      [-drop / slope, BALLAST_SLOPE_RUN / slope],
      [0, 1],
      [drop / slope, BALLAST_SLOPE_RUN / slope],
    ]
    const profiles = run.map(profile)
    for (let e = 0; e < 3; e++) {
      const [nu, nv] = normals[e]!
      const start = builder.vertexCount
      for (let k = 0; k < run.length; k++) {
        const q = run[k]!
        const a = profiles[k]![e]!
        const b = profiles[k]![e + 1]!
        const nx = q.sx * nu
        const nz = q.sz * nu
        builder.vertex(q.x + q.sx * a[0], q.y + a[1], q.z + q.sz * a[0], nx, nv, nz, ballast, SURFACE_BALLAST)
        builder.vertex(q.x + q.sx * b[0], q.y + b[1], q.z + q.sz * b[0], nx, nv, nz, ballast, SURFACE_BALLAST)
      }
      // (a0, b0, a1) runs left to right across the bed and then forward,
      // and right cross forward points up, the way the bed faces.
      for (let k = 0; k + 1 < run.length; k++) {
        const a0 = start + k * 2
        builder.triangle(a0, a0 + 1, a0 + 2)
        builder.triangle(a0 + 1, a0 + 3, a0 + 2)
      }
    }
  }

  private writeStrip(builder: MeshBuilder, run: Section[], edges: ProfileEdge[]): void {
    for (const e of edges) {
      const [nu, nv] = e.n
      const start = builder.vertexCount
      for (const q of run) {
        const nx = q.sx * nu
        const nz = q.sz * nu
        builder.vertex(q.x + q.sx * e.a[0], q.y + e.a[1], q.z + q.sz * e.a[0], nx, nv, nz, e.color, e.kind, e.flag)
        builder.vertex(q.x + q.sx * e.b[0], q.y + e.b[1], q.z + q.sz * e.b[0], nx, nv, nz, e.color, e.kind, e.flag)
      }
      // Pick the winding once from the first quad; the frame turns smoothly,
      // so it holds for the whole strip.
      const q0 = run[0]!
      const q1 = run[1]!
      const ex = q0.sx * (e.b[0] - e.a[0])
      const ey = e.b[1] - e.a[1]
      const ez = q0.sz * (e.b[0] - e.a[0])
      const tx = q1.x - q0.x
      const ty = q1.y - q0.y
      const tz = q1.z - q0.z
      const cx = ey * tz - ez * ty
      const cy = ez * tx - ex * tz
      const cz = ex * ty - ey * tx
      const forward = cx * q0.sx * nu + cy * nv + cz * q0.sz * nu > 0
      for (let k = 0; k + 1 < run.length; k++) {
        const a0 = start + k * 2
        if (forward) {
          builder.triangle(a0, a0 + 1, a0 + 2)
          builder.triangle(a0 + 1, a0 + 3, a0 + 2)
        } else {
          builder.triangle(a0, a0 + 2, a0 + 1)
          builder.triangle(a0 + 1, a0 + 2, a0 + 3)
        }
      }
    }
  }

  /** Triangles in the chunks and bridges now visible. */
  triangles(): number {
    let sum = 0
    for (const chunk of this.chunks) {
      if (!chunk.mesh.visible) continue
      sum += (chunk.mesh.geometry.getIndex()?.count ?? 0) / 3
      if (chunk.bridges) sum += (chunk.bridges.geometry.getIndex()?.count ?? 0) / 3
    }
    return sum
  }

  /** Chunks drawn near and far, and the bridge meshes drawn with them. */
  counts(): { near: number; far: number; bridges: number } {
    let near = 0
    let far = 0
    let bridges = 0
    for (const chunk of this.chunks) {
      if (chunk.state === 'near') near++
      else if (chunk.state === 'far') far++
      if (chunk.state !== 'hidden' && chunk.bridges) bridges++
    }
    return { near, far, bridges }
  }

  dispose(): void {
    for (const chunk of this.chunks) this.drop(chunk)
    this.group.removeFromParent()
  }
}
