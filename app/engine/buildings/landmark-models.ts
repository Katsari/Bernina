/**
 * The nine landmark models, drawn with the landmark kit on their OSM
 * footprints. `centre` and `axis` are read off each landmark's OSM way: x
 * runs along the axis, z to its right. Sizes, storeys, openings and colours
 * come from the photos in `assets/reference/landmarks/` (sources in its
 * `SOURCES.md`), judged against doors and people, so about 20 % either way;
 * what the photos do not show follows the local style.
 */
import { SURF, type RGB } from './house-kit'
import { drawCanopy } from './house-roof'
import { linearColor } from './layout'
import { doorAt, FACE, row, windowAt, type Colors, type Face, type LandmarkKit, type Rect } from './landmark-kit'
import type { Opening } from './house-openings'
import { ROOF } from './styles'
import { palette as P } from '../palette'

export type { Rect } from './landmark-kit'

export interface LandmarkPiece {
  osm: number
  /** Its `idHash` in the buildings data: the first 31 bits of the SHA-1 of the way id. */
  hash: number
  boxes: readonly Rect[]
  yards?: readonly Rect[]
  /** `footing`: depth of the lowest ground below the floor, plus a margin. */
  build: (k: LandmarkKit, footing: number) => void
}

export interface LandmarkSpec {
  name: string
  centre: readonly [lat: number, lon: number]
  axis: readonly [lat: number, lon: number]
  pieces: readonly LandmarkPiece[]
}

function lin(hex: number, scale = 1): RGB {
  const out = new Float32Array(3)
  linearColor(hex, out, 0, scale)
  return [out[0]!, out[1]!, out[2]!]
}

/** True for about `share` of the windows, the same ones on every build. */
function lit(n: number, share: number): boolean {
  return ((Math.imul(n + 17, 2654435761) >>> 0) / 4294967296) < share
}

const GLASS = lin(P.coachWindow)
const GRANITE = lin(P.graniteRubble)
const GRANITE_DARK = lin(P.rubbleDark)
const DRESSED = lin(P.stoneFrame)
const SLATE = lin(P.slate)
const METAL = lin(P.roofMetal, 0.85)
const LARCH = lin(P.larchTimber)
const IRON: RGB = [0.035, 0.035, 0.04]
const RHB_RED = lin(0xb3261e)
const WHITE = lin(P.wallWhite)

function colors(wall: RGB, frame: RGB, shutter: RGB, back: RGB = GLASS, sash: RGB = lin(P.sashWhite)): Colors {
  return { wall, frame, reveal: wall, back, sash, shutter }
}

function bench(k: LandmarkKit, x: number, z: number, facing: 1 | -1, length = 1.8): void {
  const h = length / 2
  for (const s of [-h + 0.15, h - 0.15]) {
    k.box(x + s - 0.03, x + s + 0.03, 0, 0.44, z - 0.22, z + 0.22, IRON, SURF.iron)
    k.box(x + s - 0.03, x + s + 0.03, 0.44, 0.88, z - facing * 0.26, z - facing * 0.2, IRON, SURF.iron)
  }
  for (const dz of [-0.15, 0, 0.15]) k.box(x - h, x + h, 0.42, 0.46, z + dz - 0.06, z + dz + 0.06, LARCH, SURF.wood)
  for (const y of [0.58, 0.76]) k.box(x - h, x + h, y, y + 0.1, z - facing * 0.27, z - facing * 0.23, LARCH, SURF.wood)
}

function parasol(k: LandmarkKit, x: number, z: number, cloth: RGB): void {
  k.box(x - 0.35, x + 0.35, 0.72, 0.76, z - 0.35, z + 0.35, WHITE, SURF.sash)
  k.box(x - 0.03, x + 0.03, 0, 0.72, z - 0.03, z + 0.03, IRON, SURF.iron)
  k.box(x - 0.025, x + 0.025, 0.76, 2.5, z - 0.025, z + 0.025, lin(P.wallPaleGrey), SURF.iron)
  k.lathe(x, z, [[1.6, 2.05], [1.55, 2.12], [0, 2.6]], 8, cloth, SURF.boards)
  k.lathe(x, z, [[0, 2.04], [1.6, 2.04]], 8, cloth, SURF.boards)
}

function chimney(k: LandmarkKit, x: number, z: number, y0: number, y1: number, side: number, rgb: RGB, kind: number): void {
  const s = side / 2
  k.box(x - s, x + s, y0, y1, z - s, z + s, rgb, kind, 'b', y1 - y0)
  k.box(x - s - 0.08, x + s + 0.08, y1, y1 + 0.12, z - s - 0.08, z + s + 0.08, lin(P.rubbleDark), SURF.slab)
}

/** Every face of a block gets the same row of windows. */
function ring(k: LandmarkKit, rect: Rect, faces: readonly Face[], make: (face: Face, L: number) => Opening[]): Partial<Record<Face, Opening[]>> {
  const out: Partial<Record<Face, Opening[]>> = {}
  for (const f of faces) {
    const L = k.faces(rect)[f]!.length
    out[f] = make(f, L)
  }
  return out
}

const OSPIZIO_MAIN: Rect = [-11, 10.8, -5.3, 5.3]
const OSPIZIO_ANNEX_W: Rect = [-13.1, -11, -0.3, 5.3]
const OSPIZIO_ANNEX_E: Rect = [10.8, 13.1, -0.8, 5.3]
const OSPIZIO_HOUSE: Rect = [35.6, 50.5, -0.5, 13.0]

// Photos 01 and 02: coursed granite, a low gable roof of grey slabs, a stone
// cornice round the eaves and up the gables, bright red shutters and doors.
// The platform is on -z.
function ospizioStation(k: LandmarkKit, footing: number): void {
  const rect = OSPIZIO_MAIN
  const [x0, x1, , ] = rect
  const eaves = 6.8
  const rise = 2.4
  const red = colors(GRANITE, DRESSED, RHB_RED)
  const doorC = colors(GRANITE, DRESSED, RHB_RED, RHB_RED)
  k.footings([OSPIZIO_MAIN, OSPIZIO_ANNEX_W, OSPIZIO_ANNEX_E], footing, GRANITE_DARK)
  let n = 0
  const upper = (L: number, count: number) => row(count, 0.8, L - 0.8, (a) => windowAt(red, a, 3.9, 0.85, 1.3, { shutters: true, lit: lit(n++, 0.45) }))
  const platform: Opening[] = [
    ...[-8.4, -2.2, 4.2, 8.6].map((x) => doorAt(doorC, x1 - x, 1.1, 2.35, { band: 0.16, back: 'glass', lit: lit(n++, 0.5), bars: true })),
    ...[-5.4, 1.0, 6.4].map((x) => windowAt(red, x1 - x, 0.95, 0.9, 1.35, { lit: lit(n++, 0.6) })),
    ...upper(x1 - x0, 7),
  ]
  const back: Opening[] = [...row(6, 0.8, x1 - x0 - 0.8, (a) => windowAt(red, a, 1.0, 0.85, 1.2, { lit: lit(n++, 0.4) })), ...upper(x1 - x0, 6)]
  const ends = (L: number) => [...row(2, 0.9, L - 0.9, (a) => windowAt(red, a, 3.9, 0.85, 1.3, { shutters: true, lit: lit(n++, 0.4) })), windowAt(red, L / 2, eaves + 0.35, 0.6, 0.8, { shutters: true })]
  k.block({ rect, eaves, wall: GRANITE, kind: SURF.rubble, gable: { along: 'x', rise }, openings: { [FACE.nz]: platform, [FACE.pz]: back, [FACE.px]: ends(10.6), [FACE.nx]: ends(10.6) } })
  k.band(rect, eaves - 0.3, eaves, 0.12, DRESSED, SURF.dressed, [FACE.px, FACE.nx])
  k.quoins(rect, 0, eaves, DRESSED, 0.42)
  k.roof(rect, eaves, { rise, over: 0.55, hip: 0, covering: ROOF.slate, color: lin(P.piode, 0.9), soffit: GRANITE, fascia: METAL })
  chimney(k, -1.9, 1.0, eaves + 1, eaves + 3.4, 0.9, GRANITE, SURF.rubble)
  chimney(k, 6.5, -1.2, eaves + 1, eaves + 2.6, 0.55, lin(P.wallPaleGrey), SURF.plaster)
  for (const annex of [OSPIZIO_ANNEX_W, OSPIZIO_ANNEX_E]) {
    const west = annex === OSPIZIO_ANNEX_W
    const L = annex[3] - annex[2]
    k.block({ rect: annex, eaves: 3.7, wall: GRANITE, kind: SURF.rubble, hidden: [west ? FACE.px : FACE.nx], openings: { [west ? FACE.nx : FACE.px]: [windowAt(red, L / 2, 1.2, 1.4, 1.1, { back: 'shutters' })] } })
    k.roof(annex, 3.7, { rise: 0.5, over: 0.3, hip: 0, covering: ROOF.metal, color: METAL, soffit: GRANITE, fascia: METAL })
  }
  k.nameBoard(rect, FACE.nz, k.along(rect, FACE.nz, -4.9), 3.0, 'Ospizio Bernina', 0.5)
  k.clock(rect, FACE.nz, k.along(rect, FACE.nz, 2.6), 3.3, 0.3)
  bench(k, -5.4, -6.1, -1)
  bench(k, 6.6, -6.1, -1)
}

// Photo 02, behind the station: the old hospice, three storeys of granite.
function ospizioHouse(k: LandmarkKit, footing: number): void {
  const rect = OSPIZIO_HOUSE
  const eaves = 9.4
  const red = colors(GRANITE, DRESSED, RHB_RED)
  k.footings([rect], footing, GRANITE_DARK)
  let n = 40
  const storeys = (L: number, count: number) => [1.2, 4.2, 7.1].flatMap((sill) => row(count, 0.7, L - 0.7, (a) => windowAt(red, a, sill, 0.85, 1.25, { shutters: true, lit: lit(n++, 0.35) })))
  const W = rect[1] - rect[0]
  const D = rect[3] - rect[2]
  const ends = (L: number) => [...storeys(L, 3), windowAt(red, L / 2, eaves + 0.6, 0.6, 0.85, { shutters: true })]
  k.block({ rect, eaves, wall: GRANITE, kind: SURF.rubble, gable: { along: 'x', rise: 3.2 }, openings: { [FACE.pz]: storeys(W, 5), [FACE.nz]: storeys(W, 5), [FACE.px]: ends(D), [FACE.nx]: [...ends(D).filter((o) => o.a1 < D / 2 - 1.2 || o.a0 > D / 2 + 1.2 || o.v0 > 3), doorAt(colors(GRANITE, DRESSED, RHB_RED, lin(P.doorWood)), D / 2, 1.3, 2.5, { shape: 'arch' })] } })
  k.band(rect, eaves - 0.3, eaves, 0.12, DRESSED, SURF.dressed, [FACE.px, FACE.nx])
  k.quoins(rect, 0, eaves, DRESSED, 0.45)
  k.roof(rect, eaves, { rise: 3.2, over: 0.55, hip: 0, covering: ROOF.slate, color: lin(P.piode, 0.9), soffit: GRANITE, fascia: METAL })
  chimney(k, 41.9, 7.6, eaves + 1.5, eaves + 4.4, 0.9, GRANITE, SURF.rubble)
}

const GRUM_MAIN: Rect = [-11.4, 11.4, -6.5, 6.5]
const GRUM_ANNEX: Rect = [11.4, 22.5, -2.6, 3.8]
const GRUM_TERRACE: Rect = [-11.4, 6, -13, -6.5]
const GRUM_TOWER: Rect = [7.6, 11.4, -6.5, -2.7]

// Photos 03 and 04: two storeys of granite with dressed arches over the
// waiting-room doors, red shutters, red letters, a hipped slate roof and a
// small belvedere with a pyramid roof at the east corner. The platform is on
// +z; the restaurant terrace looks down the valley on -z.
function grumStation(k: LandmarkKit, footing: number): void {
  const rect = GRUM_MAIN
  const [x0, x1] = rect
  const W = x1 - x0
  const eaves = 7.6
  const red = colors(GRANITE, DRESSED, RHB_RED)
  const doorC = colors(GRANITE, DRESSED, RHB_RED, lin(0x9c3a26))
  k.footings([rect], footing, GRANITE_DARK)
  let n = 80
  const upper = (L: number, count: number) => row(count, 0.8, L - 0.8, (a) => windowAt(red, a, 4.3, 0.95, 1.35, { shutters: true, lit: lit(n++, 0.5) }))
  const platform: Opening[] = [
    doorAt(doorC, -4 - x0, 2.3, 3.3, { shape: 'arch', band: 0.3, depth: 0.55 }),
    doorAt(doorC, 3.6 - x0, 2.2, 3.2, { shape: 'arch', band: 0.3, depth: 0.55, back: 'glass', lit: true }),
    ...[-9.2, -0.2, 8.6].map((x) => windowAt(red, x - x0, 1.0, 1.0, 1.6, { lit: lit(n++, 0.7) })),
    ...upper(W, 6),
  ]
  const valley: Opening[] = [...row(5, 0.8, W - 0.8, (a) => windowAt(red, a, 0.75, 1.5, 1.9, { lit: lit(n++, 0.8) })), ...upper(W, 6)]
  const ends = (L: number) => [...row(2, 1.2, L - 1.2, (a) => windowAt(red, a, 1.0, 0.95, 1.5, { lit: lit(n++, 0.5) })), ...upper(L, 3)]
  k.block({ rect, eaves, wall: GRANITE, kind: SURF.rubble, openings: { [FACE.pz]: platform, [FACE.nz]: valley, [FACE.px]: ends(13), [FACE.nx]: ends(13) } })
  k.quoins(rect, 0, eaves, DRESSED, 0.5)
  k.band(rect, 3.45, 3.62, 0.08, DRESSED)
  k.band(rect, eaves - 0.25, eaves, 0.1, DRESSED)
  k.roof(rect, eaves, { rise: 3.3, over: 0.65, hip: 1, covering: ROOF.slate, color: SLATE, soffit: GRANITE, fascia: METAL })
  for (const [x, z, h] of [[3.9, -1.2, 3.4], [-4.7, 1.2, 3.1]] as const) chimney(k, x, z, eaves + 1.4, eaves + h + 1.2, 0.9, GRANITE, SURF.rubble)
  const red2 = lin(0xa8321f)
  k.letters(rect, FACE.pz, 0.4 - x0, 3.75, 'WARTSAAL', 0.36, red2)
  k.letters(rect, FACE.pz, 8.6 - x0, 6.3, 'ALP GRÜM', 0.42, red2)
  k.clock(rect, FACE.pz, -0.2 - x0, 2.85, 0.32)
  bench(k, -8.2, 7.3, 1)
  bench(k, 7.2, 7.3, 1)

  // The belvedere rises a storey over the roof at the valley corner.
  const [t0, t1, u0, u1] = GRUM_TOWER
  const top = eaves + 3.4
  k.block({ rect: GRUM_TOWER, eaves: top, wall: GRANITE, kind: SURF.rubble, openings: ring(k, GRUM_TOWER, [0, 1, 2, 3], (_, L) => [windowAt(red, L / 2, eaves + 1.1, 0.8, 1.2, { shutters: true, lit: lit(n++, 0.5) })]) })
  k.quoins(GRUM_TOWER, eaves, top, DRESSED, 0.5)
  k.spire((t0 + t1) / 2, (u0 + u1) / 2, (t1 - t0) / 2, top, 2.2, 0.5, { covering: ROOF.slate, color: SLATE, soffit: GRANITE, fascia: METAL })

  const [tx0, tx1, tz0, tz1] = GRUM_TERRACE
  k.box(tx0, tx1, -footing, -0.15, tz0, tz1, GRANITE, SURF.rubble, 't')
  k.box(tx0, tx1, -0.3, -0.15, tz0, tz1, lin(P.mortar, 0.85), SURF.dressed, 'b')
  for (const [ax, az, bx, bz] of [[tx0, tz0, tx1, tz0], [tx0, tz0, tx0, tz1], [tx1, tz0, tx1, tz1]] as const) {
    const l = Math.hypot(bx - ax, bz - az)
    const posts = Math.max(1, Math.round(l / 1.8))
    for (let p = 0; p <= posts; p++) {
      const x = ax + ((bx - ax) * p) / posts
      const z = az + ((bz - az) * p) / posts
      k.box(x - 0.03, x + 0.03, -0.15, 0.9, z - 0.03, z + 0.03, IRON, SURF.iron)
    }
    k.box(Math.min(ax, bx) - 0.03, Math.max(ax, bx) + 0.03, 0.88, 0.94, Math.min(az, bz) - 0.03, Math.max(az, bz) + 0.03, IRON, SURF.iron)
    k.box(Math.min(ax, bx) - 0.02, Math.max(ax, bx) + 0.02, 0.45, 0.48, Math.min(az, bz) - 0.02, Math.max(az, bz) + 0.02, IRON, SURF.iron)
  }
  k.lift -= 0.15
  k.frame()
  for (const [x, z] of [[-8.3, -9.6], [-4.2, -10.6], [-0.1, -9.5], [3.4, -10.8]] as const) parasol(k, x, z, RHB_RED)
  k.lift += 0.15
  k.frame()
}

function grumAnnex(k: LandmarkKit, footing: number): void {
  const rect = GRUM_ANNEX
  const W = rect[1] - rect[0]
  const red = colors(GRANITE, DRESSED, RHB_RED)
  k.footings([rect], footing, GRANITE_DARK)
  let n = 120
  const win = (L: number) => row(3, 0.7, L - 0.7, (a) => windowAt(red, a, 1.1, 0.85, 1.2, { shutters: true, lit: lit(n++, 0.4) }))
  k.block({ rect, eaves: 4.1, wall: GRANITE, kind: SURF.rubble, hidden: [FACE.nx], openings: { [FACE.pz]: win(W), [FACE.nz]: win(W), [FACE.px]: [doorAt(colors(GRANITE, DRESSED, RHB_RED, lin(P.doorWood)), 3.2, 1.1, 2.2)] } })
  k.quoins(rect, 0, 4.1, DRESSED, 0.5)
  k.roof(rect, 4.1, { rise: 2.0, over: 0.5, hip: 1, covering: ROOF.slate, color: SLATE, soffit: GRANITE, fascia: METAL })
}

const VITTORE_NAVE: Rect = [-11, 16.1, -7.2, 7.0]
const VITTORE_AISLE: Rect = [-6.2, 15.6, 7.0, 9.3]
const VITTORE_SACRISTY: Rect = [-11.1, -4.6, -10.0, -7.2]
const VITTORE_APSE: Rect = [-15.8, -11, -0.7, 3.4]
/** Round the apse with the angle growing, so its walls face out. */
const VITTORE_APSE_OUTLINE: readonly (readonly [number, number])[] = [[-11, 6.8], [-11.7, 6.8], [-14.1, 5.8], [-15.9, 3.4], [-15.9, -0.8], [-13.4, -3.5], [-11, -4.6]]
const VITTORE_TOWER: Rect = [-10.8, -5.2, 1.2, 6.8]

// Photo 05: a late Gothic church, grey-white plaster between granite
// buttresses, tall pointed windows, a steep slate roof; the tower of dressed
// granite with stacked belfry arches, four clocks and a tall slate spire. The
// front faces the piazza on +x.
function sanVittore(k: LandmarkKit, footing: number): void {
  const rect = VITTORE_NAVE
  const [x0, x1, z0, z1] = rect
  const eaves = 12
  const wall = lin(P.churchPlaster)
  const stone = lin(0xb9b3a6)
  const church = colors(wall, stone, stone, lin(0x2a3442, 1.3), lin(P.rubbleDark))
  k.footings([VITTORE_NAVE, VITTORE_AISLE, VITTORE_SACRISTY, VITTORE_APSE], footing, GRANITE_DARK)
  const tall = (a: number, sill: number, w: number, h: number) => windowAt(church, a, sill, w, h, { shape: 'pointed', band: 0.16, depth: 0.5, splay: 0.12, sill: 0.15, bars: false, lit: false })
  k.block({
    rect,
    eaves,
    wall,
    kind: SURF.plaster,
    base: 0.9,
    baseColor: stone,
    gable: { along: 'x', rise: 7.4 },
    openings: {
      [FACE.nz]: [-1.7, 4.5, 10.5].map((x) => tall(k.along(rect, FACE.nz, x), 3.6, 1.7, 6.2)),
      [FACE.pz]: [-1.7, 4.5, 10.5].map((x) => tall(x - x0, 6.9, 1.4, 4.4)),
      [FACE.px]: [
        doorAt(colors(wall, stone, stone, lin(P.doorWood)), z1 - -0.1, 2.2, 4.1, { shape: 'pointed', band: 0.34, depth: 0.7 }),
        ...[-4.3, 4.1].map((z) => tall(z1 - z, 5.0, 1.3, 4.6)),
        windowAt(church, z1 - -0.1, eaves + 1.0, 2.8, 2.8, { shape: 'round', band: 0.3, depth: 0.4, bars: false }),
      ],
    },
    hidden: [FACE.nx],
  })
  for (const x of [-4.8, 1.4, 7.6, 13.4]) k.pilaster(rect, FACE.nz, k.along(rect, FACE.nz, x), 0.85, 0, eaves - 0.3, 0.45, stone)
  for (const z of [z0 + 0.45, z1 - 0.45]) k.pilaster(rect, FACE.px, z1 - z, 0.9, 0, eaves + 0.6, 0.5, stone)
  // Pinnacles on the front buttresses.
  for (const z of [z0 + 0.45, z1 - 0.45]) k.spire(x1 + 0.25, z, 0.42, eaves + 0.6, 2.4, 0.04, { covering: ROOF.plain, color: stone, soffit: stone, fascia: stone })
  k.cornice(rect, eaves, 0.25, stone, [FACE.px, FACE.nx])
  k.roof(rect, eaves, { rise: 7.4, over: 0.45, hip: 0, covering: ROOF.slate, color: SLATE, soffit: wall, fascia: stone })
  k.block({ rect: VITTORE_AISLE, eaves: 6, wall, kind: SURF.plaster, base: 0.9, baseColor: stone, hidden: [FACE.nz], openings: { [FACE.pz]: row(3, 1, VITTORE_AISLE[1] - VITTORE_AISLE[0] - 1, (a) => windowAt(church, a, 2.4, 1.0, 2.3, { shape: 'arch', bars: false })) } })
  k.roof(VITTORE_AISLE, 6, { rise: 1.2, over: 0.3, hip: 0, covering: ROOF.slate, color: SLATE, soffit: wall, fascia: stone })
  k.block({ rect: VITTORE_SACRISTY, eaves: 4.6, wall, kind: SURF.plaster, base: 0.9, baseColor: stone, hidden: [FACE.pz], openings: { [FACE.nz]: [windowAt(church, 3.3, 1.6, 0.8, 1.3, { lit: true })] } })
  k.roof(VITTORE_SACRISTY, 4.6, { rise: 1.6, over: 0.3, hip: 1, covering: ROOF.slate, color: SLATE, soffit: wall, fascia: stone })

  k.numbers(10, 0.9, 0.6)
  k.prism(VITTORE_APSE_OUTLINE, 0, 0.9, stone, SURF.dressed, false)
  k.prism(VITTORE_APSE_OUTLINE, 0.9, 10, wall, SURF.plaster, false)
  const apex: [number, number, number] = [-11, 14.6, 1.1]
  for (let i = 0; i + 1 < VITTORE_APSE_OUTLINE.length; i++) {
    const [ax, az] = VITTORE_APSE_OUTLINE[i]!
    const [bx, bz] = VITTORE_APSE_OUTLINE[i + 1]!
    const out = (x: number, z: number): [number, number, number] => {
      const dx = x + 11
      const dz = z - 1.1
      const l = Math.hypot(dx, dz) || 1
      return [x + (dx / l) * 0.45, 9.75, z + (dz / l) * 0.45]
    }
    const a = out(ax, az)
    const b = out(bx, bz)
    const mid: [number, number, number] = [(a[0] + b[0]) / 2 - apex[0], 2, (a[2] + b[2]) / 2 - apex[2]]
    k.kit.poly([a, b, apex], mid, SLATE, SURF.roof + ROOF.slate, [[0, 4.9], [Math.hypot(b[0] - a[0], b[2] - a[2]), 4.9], [0, 0]])
  }
  for (const [x, z] of [[-14.9, -2.0], [-15.95, 1.3], [-12.9, 6.3]] as const) k.box(x - 0.4, x + 0.4, 3, 7.6, z - 0.4, z + 0.4, lin(0x2a3442, 1.3), SURF.glass, '', 0)

  const tower = VITTORE_TOWER
  const [t0, t1, u0, u1] = tower
  const shaft = 31
  const tc: [number, number] = [(t0 + t1) / 2, (u0 + u1) / 2]
  const dark = colors(stone, stone, stone, [0.015, 0.015, 0.018])
  const belfry = (L: number, sill: number, h: number, count: number) =>
    row(count, L / 2 - count * 0.55, L / 2 + count * 0.55, (a) => windowAt(dark, a, sill, 0.62, h, { shape: 'arch', back: 'void', band: 0.1, depth: 0.7, bars: false }))
  k.block({
    rect: tower,
    eaves: shaft,
    wall: lin(P.wallStoneGrey),
    kind: SURF.dressed,
    openings: ring(k, tower, [0, 1, 2, 3], (_, L) => [...belfry(L, 15.5, 1.7, 2), ...belfry(L, 20.5, 2.1, 3), ...belfry(L, 25.6, 2.6, 3)]),
  })
  for (const y of [14.6, 19.6, 24.8]) k.band(tower, y, y + 0.28, 0.12, stone)
  k.cornice(tower, shaft, 0.3, stone)
  for (const f of [FACE.px, FACE.pz, FACE.nz, FACE.nx] as const) k.clock(tower, f, (t1 - t0) / 2, 18.4, 0.75)
  k.spire(tc[0], tc[1], (t1 - t0) / 2, shaft, 12.5, 0.3, { covering: ROOF.slate, color: SLATE, soffit: stone, fascia: stone })
}

const ALBRICI_MAIN: Rect = [-10.2, 1.8, -11.4, 10.3]
const ALBRICI_WING: Rect = [1.9, 9.3, 0.5, 10.4]

// Photo 05, left: a Valposchiavo palazzo turned hotel. Cream plaster over a
// dark red ground floor, white surrounds with small pediments, green shutters,
// an iron balcony over the door and a low hipped roof.
function albrici(k: LandmarkKit, footing: number): void {
  k.footings([ALBRICI_MAIN, ALBRICI_WING], footing, GRANITE_DARK)
  const cream = lin(P.hotelCream)
  const red = lin(0x8e3f33)
  const style = colors(cream, WHITE, lin(P.shutterGreen))
  let n = 160
  for (const [rect, eaves, rise] of [[ALBRICI_MAIN, 12.2, 3.6], [ALBRICI_WING, 9.3, 2.8]] as const) {
    const wing = rect === ALBRICI_WING
    const sills = wing ? [4.2, 7.0] : [4.3, 7.4, 10.2]
    const make = (_: Face, L: number) => [
      ...sills.flatMap((sill) => row(Math.max(1, Math.round(L / 3)), 0.4, L - 0.4, (a) => windowAt(style, a, sill, 0.9, 1.5, { shutters: true, frame: 'stone', band: 0.15, lit: lit(n++, 0.45) }))),
      ...row(Math.max(1, Math.round(L / 3)), 0.4, L - 0.4, (a) => windowAt(colors(red, WHITE, lin(P.shutterGreen)), a, 0.8, 1.2, 1.7, { lit: lit(n++, 0.7), grille: true })),
    ]
    const faces: Face[] = wing ? [FACE.pz, FACE.nz, FACE.px] : [FACE.pz, FACE.nz, FACE.px, FACE.nx]
    let openings = ring(k, rect, faces, make)
    if (!wing) {
      const L = rect[3] - rect[2]
      // The main door in the middle of the square side.
      const list = (openings[FACE.nx] ?? []).filter((o) => o.v0 > 3 || Math.abs((o.a0 + o.a1) / 2 - (L / 2 - 0.5)) > 1.5)
      openings = { ...openings, [FACE.nx]: [...list, doorAt(colors(red, WHITE, lin(P.shutterGreen), lin(P.doorWood)), L / 2 - 0.5, 1.8, 2.9, { shape: 'arch', back: 'glass', lit: true, band: 0.2 })] }
    }
    k.block({ rect, eaves, wall: cream, kind: SURF.plaster, base: 3.3, baseColor: red, baseKind: SURF.plaster, openings, hidden: wing ? [FACE.nx] : [] })
    k.band(rect, 3.3, 3.5, 0.08, WHITE)
    k.band(rect, 3.5, 3.55, 0.12, WHITE)
    k.cornice(rect, eaves, 0.35, WHITE)
    // Small pediments over the first-floor windows.
    for (const f of faces) {
      for (const o of openings[f] ?? []) {
        if (Math.abs(o.v0 - sills[0]!) > 0.05) continue
        k.pilaster(rect, f, (o.a0 + o.a1) / 2, o.a1 - o.a0 + 0.6, o.v1 + 0.15, o.v1 + 0.32, 0.12, WHITE)
      }
    }
    k.roof(rect, eaves, { rise, over: 0.75, hip: 1, covering: ROOF.slate, color: lin(P.slate, 1.05), soffit: cream, fascia: WHITE })
  }
  chimney(k, -6, -6, 14.2, 16.6, 0.8, cream, SURF.plaster)
  chimney(k, -2, 6, 14, 16.4, 0.8, cream, SURF.plaster)
  // The iron balcony over the door.
  const [x0, , z0, z1] = ALBRICI_MAIN
  const zm = (z0 + z1) / 2 - 0.5
  k.box(x0 - 0.9, x0, 4.0, 4.15, zm - 1.6, zm + 1.6, lin(P.stoneFrame), SURF.slab)
  for (let i = 0; i <= 12; i++) {
    const z = zm - 1.55 + (3.1 * i) / 12
    k.box(x0 - 0.88, x0 - 0.85, 4.15, 5.1, z - 0.012, z + 0.012, IRON, SURF.iron)
  }
  for (const z of [zm - 1.55, zm + 1.55]) for (let i = 0; i <= 5; i++) k.box(x0 - 0.88 + (0.85 * i) / 5, x0 - 0.86 + (0.85 * i) / 5, 4.15, 5.1, z - 0.012, z + 0.012, IRON, SURF.iron)
  k.box(x0 - 0.9, x0, 5.08, 5.14, zm - 1.6, zm + 1.6, IRON, SURF.iron, 'b')
  k.letters(ALBRICI_MAIN, FACE.nx, (z1 - z0) / 2 - 0.5, 2.95, 'HOTEL ALBRICI', 0.24, lin(0x1c1a17), 0.03, 0)
}

const MADONNA_BODY: Rect = [-14.9, 14.9, -7.7, 7.7]
const MADONNA_TOWER: Rect = [-1.9, 3.4, -30.5, -25.2]

// Photo 06: the Renaissance front of white stone, two orders of pilasters
// under full cornices, round windows and a rose, the portal with its
// columns and a round pediment; behind it a nave, the octagonal drum with a
// lead dome and lantern. The front faces the square on +x.
function madonna(k: LandmarkKit, footing: number): void {
  const [x0, x1, z0, z1] = MADONNA_BODY
  const front = x1 - 0.6
  const nave = 4.4
  const stone = lin(P.basilicaStone)
  const grey = lin(P.basilicaGrey)
  const lead = lin(P.leadGrey)
  const glassy = colors(stone, grey, grey, lin(0x2a3442, 1.3), grey)
  k.footings([MADONNA_BODY], footing, lin(P.basilicaGrey, 0.8))
  const aisles: Rect = [x0, front, z0, z1]
  const L = front - x0
  k.block({
    rect: aisles,
    eaves: 11,
    wall: stone,
    kind: SURF.dressed,
    base: 0.8,
    baseColor: grey,
    hidden: [FACE.px],
    openings: {
      [FACE.pz]: row(4, 1, L - 1, (a) => windowAt(glassy, a, 5.0, 1.4, 3.3, { shape: 'arch', band: 0.2, bars: false })),
      [FACE.nz]: row(4, 1, L - 1, (a) => windowAt(glassy, a, 5.0, 1.4, 3.3, { shape: 'arch', band: 0.2, bars: false })),
    },
  })
  k.cornice(aisles, 11, 0.3, grey, [FACE.px])
  const clerestory: Rect = [x0, front, -nave, nave]
  k.block({ rect: clerestory, eaves: 17, wall: stone, kind: SURF.dressed, hidden: [FACE.px], openings: ring(k, clerestory, [FACE.pz, FACE.nz], (_, l) => row(4, 1, l - 1, (a) => windowAt(glassy, a, 12.6, 1.1, 2.4, { shape: 'round', band: 0.18 }))) })
  k.cornice(clerestory, 17, 0.3, grey, [FACE.px])
  k.roof(clerestory, 17, { rise: 3.0, over: 0.4, hip: 0, covering: ROOF.tile, color: lin(P.roofTerracotta), soffit: stone, fascia: grey })
  for (const [zA, zB] of [[nave, z1], [z0, -nave]] as const) {
    k.roof([x0, front, zA, zB], 11, { rise: 1.4, over: 0.3, hip: 0, covering: ROOF.tile, color: lin(P.roofTerracotta), soffit: stone, fascia: grey })
  }

  // The front: a lower order to 12.6 m, an upper one to 19.6 m and a round pediment.
  const lower: Rect = [front, x1, z0, z1]
  const upper: Rect = [front, x1, -nave - 0.4, nave + 0.4]
  const D = z1 - z0
  k.block({
    rect: lower,
    eaves: 12.6,
    wall: stone,
    kind: SURF.dressed,
    base: 0.8,
    baseColor: grey,
    hidden: [FACE.nx],
    openings: {
      [FACE.px]: [
        doorAt(colors(stone, grey, grey, lin(P.doorWood)), D / 2, 2.6, 5.2, { shape: 'arch', band: 0.3, depth: 0.8 }),
        ...[-5.6, 5.6].map((z) => windowAt(glassy, z1 - z, 4.9, 1.1, 2.4, { shape: 'arch', band: 0.25, bars: false })),
        ...[-6.6, -2.6, 2.6, 6.6].map((z) => windowAt(glassy, z1 - z, 10.4, 0.9, 0.9, { shape: 'round', band: 0.2, bars: false })),
      ],
    },
  })
  k.block({ rect: upper, eaves: 19.6, wall: stone, kind: SURF.dressed, hidden: [FACE.nx], openings: { [FACE.px]: [windowAt(glassy, (2 * nave + 0.8) / 2, 14.6, 2.8, 2.8, { shape: 'round', band: 0.35, lit: true, bars: false }), ...[-3.3, 3.3].map((z) => windowAt(glassy, nave + 0.4 - z, 17.4, 0.9, 0.9, { shape: 'round', band: 0.18 }))] } })
  for (const z of [-7.3, -3.9, 3.9, 7.3]) k.pilaster(lower, FACE.px, z1 - z, 0.75, 0.8, 12.1, 0.22, grey)
  for (const z of [-3.9, 3.9]) k.pilaster(upper, FACE.px, nave + 0.4 - z, 0.6, 12.9, 19.2, 0.2, grey)
  k.cornice(lower, 12.9, 0.4, grey, [FACE.nx])
  k.cornice(upper, 19.9, 0.35, grey, [FACE.nx])
  // The portal: two columns and a pediment.
  for (const z of [-1.9, 1.9]) k.lathe(x1 + 0.45, z, [[0.24, 0.8], [0.22, 5.6], [0.3, 5.75], [0, 5.76]], 10, grey, SURF.dressed)
  k.box(x1, x1 + 0.75, 5.75, 6.2, -2.3, 2.3, grey, SURF.dressed)
  k.kit.poly([[x1 + 0.7, 6.2, -2.3], [x1 + 0.7, 6.2, 2.3], [x1 + 0.7, 7.3, 0]], [1, 0, 0], grey, SURF.dressed, [[0, 0], [4.6, 0], [2.3, 1.1]])
  // The round pediment over the upper order, its rim standing out.
  {
    const arc = (x: number, r: number) => Array.from({ length: 13 }, (_, i) => {
      const t = (i / 12) * Math.PI
      return [x, 19.9 + Math.sin(t) * r, Math.cos(t) * (nave + 0.4) * (r / 3.2)] as [number, number, number]
    })
    const outer = arc(x1, 3.2)
    k.kit.poly(outer, [1, 0, 0], stone, SURF.dressed, outer.map((p) => [p[2], p[1]] as [number, number]))
    k.kit.poly(arc(front, 3.2), [-1, 0, 0], stone, SURF.dressed, outer.map((p) => [p[2], p[1]] as [number, number]))
    const rim = arc(x1 + 0.25, 3.35)
    const inner = arc(x1 + 0.25, 3.05)
    for (let i = 0; i + 1 < rim.length; i++) {
      k.kit.poly([inner[i]!, inner[i + 1]!, rim[i + 1]!, rim[i]!], [1, 0, 0], grey, SURF.dressed, [[0, 0], [1, 0], [1, 0.3], [0, 0.3]])
      k.kit.quad(outer[i]!, outer[i + 1]!, arc(front, 3.2)[i + 1]!, arc(front, 3.2)[i]!, grey, SURF.dressed, [[0, 0], [1, 0], [1, 0.6], [0, 0.6]], 0, [0, 1, (outer[i]![2] + outer[i + 1]![2]) * 0.1])
    }
    k.lathe((front + x1) / 2, 0, [[0.35, 23.1], [0.35, 23.8], [0.12, 24.7], [0, 24.8]], 6, grey, SURF.dressed)
  }
  for (const z of [-7.1, 7.1]) k.spire((front + x1) / 2, z, 0.4, 12.9, 2.6, 0.02, { covering: ROOF.plain, color: grey, soffit: grey, fascia: grey })

  // The drum and dome over the crossing.
  const dx = -7.5
  k.numbers(23, 0, 0.3)
  k.prism(k.ring(dx, 0, 4.3, 8), 16.5, 22.6, stone, SURF.dressed, false)
  k.lathe(dx, 0, [[4.55, 22.6], [4.55, 23.0], [0, 23.0]], 8, grey, SURF.dressed)
  k.lathe(dx, 0, [[4.0, 23.0], [3.75, 24.6], [3.0, 26.1], [1.8, 27.2], [0.9, 27.6]], 16, lead, SURF.roof + ROOF.metal)
  k.prism(k.ring(dx, 0, 0.9, 8), 27.6, 29.3, stone, SURF.dressed, false)
  k.lathe(dx, 0, [[1.1, 29.3], [0.8, 29.9], [0.3, 30.4], [0, 30.6]], 12, lead, SURF.roof + ROOF.metal)
  k.box(dx - 0.04, dx + 0.04, 30.5, 31.6, -0.04, 0.04, IRON, SURF.iron)
  k.box(dx - 0.04, dx + 0.04, 31.2, 31.28, -0.3, 0.3, IRON, SURF.iron)
}

// Photo 06, left: the bell tower, dressed granite quoins up a pale shaft,
// string courses, paired then triple arched belfry openings, a balustrade,
// an octagonal lantern under a small lead dome.
function madonnaTower(k: LandmarkKit, footing: number): void {
  const rect = MADONNA_TOWER
  const [x0, x1, z0, z1] = rect
  const cx = (x0 + x1) / 2
  const cz = (z0 + z1) / 2
  const shaft = 33
  const stone = lin(P.basilicaStone)
  const grey = lin(P.basilicaGrey)
  const lead = lin(P.leadGrey)
  const dark = colors(stone, grey, grey, [0.015, 0.015, 0.018])
  k.footings([rect], footing, lin(P.basilicaGrey, 0.8))
  const pair = (L: number, sill: number, w: number, h: number, count: number) => row(count, L / 2 - count * (w * 0.75), L / 2 + count * (w * 0.75), (a) => windowAt(dark, a, sill, w, h, { shape: 'arch', back: 'void', band: 0.1, depth: 0.6, bars: false }))
  k.block({ rect, eaves: shaft, wall: stone, kind: SURF.quoined, openings: ring(k, rect, [0, 1, 2, 3], (_, L) => [...pair(L, 15.4, 0.5, 2.0, 2), ...pair(L, 21.6, 0.55, 2.4, 2), ...pair(L, 27.3, 0.6, 2.9, 3)]) })
  k.quoins(rect, 0, shaft, grey, 0.55)
  for (const y of [8, 14.5, 20.8, 26.6]) k.band(rect, y, y + 0.32, 0.14, grey)
  k.cornice(rect, shaft + 0.4, 0.35, grey)
  // The balustrade round the top.
  for (const f of [0, 1, 2, 3] as const) {
    const L = k.faces(rect)[f]!.length
    for (let a = 0.2; a < L - 0.1; a += 0.32) k.pilaster(rect, f, a, 0.1, shaft + 0.4, shaft + 1.2, 0.3, grey)
  }
  k.band(rect, shaft + 1.2, shaft + 1.36, 0.36, grey)
  k.numbers(shaft + 4.6, 0, 0.7)
  k.prism(k.ring(cx, cz, 1.9, 8), shaft + 0.4, shaft + 4.6, stone, SURF.dressed, false)
  for (let i = 0; i < 8; i++) {
    const t = ((i + 1) / 8) * Math.PI * 2
    k.box(cx + Math.cos(t) * 1.95 - 0.08, cx + Math.cos(t) * 1.95 + 0.08, shaft + 0.4, shaft + 4.6, cz + Math.sin(t) * 1.95 - 0.08, cz + Math.sin(t) * 1.95 + 0.08, grey, SURF.dressed)
  }
  k.lathe(cx, cz, [[2.2, shaft + 4.6], [2.2, shaft + 5.0], [0, shaft + 5.0]], 8, grey, SURF.dressed)
  k.lathe(cx, cz, [[1.95, shaft + 5.0], [1.75, shaft + 6.1], [1.1, shaft + 7.0], [0.5, shaft + 7.4]], 16, lead, SURF.roof + ROOF.metal)
  k.prism(k.ring(cx, cz, 0.5, 8), shaft + 7.3, shaft + 8.4, stone, SURF.dressed, false)
  k.lathe(cx, cz, [[0.62, shaft + 8.4], [0.3, shaft + 9.1], [0, shaft + 9.6]], 10, lead, SURF.roof + ROOF.metal)
  k.box(cx - 0.035, cx + 0.035, shaft + 9.5, shaft + 10.6, cz - 0.035, cz + 0.035, IRON, SURF.iron)
  k.box(cx - 0.035, cx + 0.035, shaft + 10.15, shaft + 10.22, cz - 0.28, cz + 0.28, IRON, SURF.iron)
}

const MORITZ_MAIN: Rect = [-25.5, 30.8, -8.9, 8.8]
const MORITZ_WEST: Rect = [-30.9, -25.6, -8.9, 0.3]
const MORITZ_TOWER: Rect = [-3.5, 3.5, -8.9, -1.9]

// Photo 08: two storeys of taupe plaster with wine-red shutters over a
// glazed ground floor, a hipped roof of dark sheet metal on deep eaves, and
// the clock tower, rubble granite below and plaster above, two large clocks
// under a low hipped roof. Tracks on +z, the street on -z.
function stMoritz(k: LandmarkKit, footing: number): void {
  const rect = MORITZ_MAIN
  const [x0, x1, z0, z1] = rect
  const W = x1 - x0
  const D = z1 - z0
  const eaves = 10.4
  const wall = lin(0xc2b29d)
  const shut = lin(0x7c2a2a)
  const style = colors(wall, lin(0xe9e1d2), shut)
  const shop = colors(wall, lin(P.wallStoneGrey), shut, GLASS, lin(0x2c2f31))
  k.footings([MORITZ_MAIN, MORITZ_WEST], footing, GRANITE_DARK)
  let n = 200
  const storeys = (L: number, count: number, skip: (a: number) => boolean = () => false) =>
    [4.6, 7.6].flatMap((sill) => row(count, 0.6, L - 0.6, (a) => windowAt(style, a, sill, 0.95, 1.45, { shutters: true, frame: 'paint', band: 0.12, lit: lit(n++, 0.45) })).filter((o) => !skip((o.a0 + o.a1) / 2)))
  const ground = (L: number, count: number) => row(count, 0.5, L - 0.5, (a) => windowAt(shop, a, 0.5, 2.6, 2.7, { frame: 'stone', band: 0.15, lit: lit(n++, 0.8), bars: true }))
  const tower = (a: number) => Math.abs(a - k.along(rect, FACE.nz, 0)) < 4.6
  k.block({
    rect,
    eaves,
    wall,
    kind: SURF.plaster,
    base: 3.5,
    baseColor: lin(P.wallStoneGrey),
    baseKind: SURF.dressed,
    openings: {
      [FACE.pz]: [...ground(W, 14), ...storeys(W, 18)],
      [FACE.nz]: [...ground(W, 14).filter((o) => !tower((o.a0 + o.a1) / 2)), ...storeys(W, 18, tower)],
      [FACE.px]: [...ground(D, 4), ...storeys(D, 5)],
      [FACE.nx]: storeys(D, 5).filter((o) => (o.a0 + o.a1) / 2 > 9.4),
    },
  })
  k.band(rect, 3.5, 3.72, 0.1, lin(P.wallStoneGrey))
  k.roof(rect, eaves, { rise: 3.6, over: 1.1, hip: 1, covering: ROOF.metal, color: lin(0x4c5156), soffit: lin(0x3a2c25), fascia: lin(0x2e2f31), timber: true })
  for (const x of [-18, -6, 10, 24]) chimney(k, x, 2.5, eaves + 1.5, eaves + 4.3, 0.8, wall, SURF.plaster)
  // The glazed hall along the street, under a flat roof.
  const hall: Rect = [x0 + 3, x1 - 3, z0 - 3.2, z0]
  k.box(hall[0], hall[1], 3.35, 3.65, hall[2] - 0.3, hall[3], lin(0x2e2f31), SURF.fascia)
  for (let x = hall[0] + 0.2; x < hall[1]; x += 3.1) k.box(x - 0.12, x + 0.12, 0, 3.35, hall[2] - 0.12, hall[2] + 0.12, lin(P.wallStoneGrey), SURF.dressed)
  k.box(hall[0], hall[1], 0, 3.35, hall[2] - 0.02, hall[2] + 0.02, lin(0x2a3442, 1.2), SURF.glass, 'tb')
  k.nameBoard(hall, FACE.nz, W / 2 + 4, 3.75, 'Rhätische Bahn', 0.42)
  k.nameBoard(rect, FACE.pz, W / 2 - 6, 3.8, 'St. Moritz', 0.6)

  const [wx0, wx1, wz0, wz1] = MORITZ_WEST
  k.block({ rect: MORITZ_WEST, eaves: 5, wall, kind: SURF.plaster, base: 1.0, baseColor: lin(P.wallStoneGrey), hidden: [FACE.px], openings: { [FACE.nx]: row(3, 0.5, wz1 - wz0 - 0.5, (a) => windowAt(shop, a, 1.2, 1.2, 2.0, { lit: lit(n++, 0.6) })) } })
  k.box(wx0 - 0.2, wx1, 5, 5.3, wz0 - 0.2, wz1 + 0.2, lin(0x2e2f31), SURF.fascia)

  const [t0, t1] = MORITZ_TOWER
  const top = 27
  const stone = 13.8
  const L = t1 - t0
  const towerWin = colors(wall, lin(0xe9e1d2), shut)
  k.block({
    rect: MORITZ_TOWER,
    eaves: top,
    wall,
    kind: SURF.plaster,
    base: stone,
    baseColor: lin(P.graniteRubble, 0.95),
    baseKind: SURF.rubble,
    openings: {
      [FACE.nz]: [doorAt(colors(lin(P.graniteRubble), lin(P.stoneFrame), shut, lin(P.doorWood)), L / 2, 2.2, 3.6, { shape: 'arch', band: 0.3, back: 'glass', lit: true }), ...[6.2, 9.4].map((y) => windowAt(towerWin, L / 2, y, 0.55, 0.9, { lit: lit(n++, 0.3) })), windowAt(towerWin, L / 2, 16.5, 0.5, 0.7)],
      [FACE.px]: [12.5, 16.5].map((y) => windowAt(towerWin, L / 2, y, 0.5, 0.7)),
      [FACE.nx]: [12.5, 16.5].map((y) => windowAt(towerWin, L / 2, y, 0.5, 0.7)),
    },
  })
  for (const f of [FACE.nz, FACE.px, FACE.nx, FACE.pz] as const) {
    const fl = k.faces(MORITZ_TOWER)[f]!.length
    if (f === FACE.pz) continue
    k.clock(MORITZ_TOWER, f, fl / 2, 23.4, Math.min(1.6, fl * 0.3))
    for (const d of [-1.2, 0, 1.2]) k.pilaster(MORITZ_TOWER, f, fl / 2 + d, 0.35, 20.6, 21.1, 0.02, [0.03, 0.03, 0.035], SURF.void)
  }
  k.band(MORITZ_TOWER, stone - 0.1, stone + 0.15, 0.08, lin(P.stoneFrame))
  k.roof(MORITZ_TOWER, top, { rise: 1.9, over: 0.9, hip: 1, covering: ROOF.metal, color: lin(0x4c5156), soffit: lin(0x3a2c25), fascia: lin(0x2e2f31), timber: true })
  k.letters(MORITZ_TOWER, FACE.nz, L / 2, 18.6, 'ST. MORITZ', 0.3, lin(0x7a6c5c), 0.02)
}

const PONTRESINA_MAIN: Rect = [-21.5, 21.5, -6.6, 6.6]
const PONTRESINA_MIDDLE: Rect = [-6.5, 6.5, -6.6, 6.6]

// Photo 09 (from above) and photo 07 (the platform at night): salmon pink
// plaster on a granite base course, two storeys with a third under a cross
// gable in the middle, red shutters, dark hipped roofs and a platform
// canopy. The platform is on -z.
function pontresina(k: LandmarkKit, footing: number): void {
  const rect = PONTRESINA_MAIN
  const [x0, x1, z0, z1] = rect
  const [m0, m1] = PONTRESINA_MIDDLE
  const D = z1 - z0
  const eaves = 7.4
  const midEaves = 10.4
  const wall = lin(0xcf8f7b)
  const trim = lin(0xeee3d3)
  const style = colors(wall, trim, lin(0x7c2a2a))
  const roof = { covering: ROOF.slate, color: lin(0x55595d), soffit: lin(0x6b4a3a), fascia: lin(0x3a3b3d), timber: true }
  k.footings([rect], footing, GRANITE_DARK)
  let n = 260
  const upper = (L: number, count: number, sill: number) => row(count, 0.7, L - 0.7, (a) => windowAt(style, a, sill, 0.9, 1.35, { shutters: true, frame: 'paint', band: 0.12, lit: lit(n++, 0.45) }))
  const ground = (L: number, count: number) => row(count, 0.7, L - 0.7, (a) => windowAt(style, a, 1.0, 1.0, 1.7, { shape: 'arch', lit: lit(n++, 0.6) }))
  const door = (a: number) => doorAt(colors(wall, lin(P.stoneFrame), RHB_RED, lin(P.doorWood)), a, 1.6, 2.8, { shape: 'arch', back: 'glass', lit: lit(n++, 0.6), band: 0.18 })
  const base = { wall, kind: SURF.plaster, base: 0.9, baseColor: GRANITE, baseKind: SURF.rubble }
  // Two wings of two storeys either side of the middle, which rises a storey higher under a cross gable.
  for (const wing of [[x0, m0, z0, z1], [m1, x1, z0, z1]] as Rect[]) {
    const west = wing[0] === x0
    const L = wing[1] - wing[0]
    const platform = [...ground(L, 4).filter((_, i) => i !== (west ? 1 : 2)), door(L * (west ? 0.375 : 0.625)), ...upper(L, 5, 4.3)]
    k.block({ rect: wing, eaves, ...base, hidden: [west ? FACE.px : FACE.nx], openings: { [FACE.nz]: platform, [FACE.pz]: [...ground(L, 4), ...upper(L, 5, 4.3)], [west ? FACE.nx : FACE.px]: [...ground(D, 3), ...upper(D, 3, 4.3)] } })
    k.band(wing, 3.4, 3.6, 0.08, trim, SURF.dressed, [west ? FACE.px : FACE.nx])
    k.cornice(wing, eaves, 0.3, trim, [west ? FACE.px : FACE.nx])
    k.roof(wing, eaves, { ...roof, rise: 4.0, over: 0.8, hip: 1 })
    chimney(k, (wing[0] + wing[1]) / 2, west ? 1.5 : -1.5, eaves + 2, eaves + 4.6, 0.75, wall, SURF.plaster)
  }
  const mid = PONTRESINA_MIDDLE
  const M = m1 - m0
  const middle = (front: boolean) => [
    ...ground(M, 4).filter((_, i) => !front || (i !== 1 && i !== 2)),
    ...(front ? [door(M / 2)] : []),
    ...upper(M, 4, 4.3),
    ...upper(M, 4, 7.3),
    windowAt(style, M / 2, midEaves + 0.9, 0.9, 1.1, { shape: 'arch', lit: lit(n++, 0.3) }),
  ]
  k.block({ rect: mid, eaves: midEaves, ...base, gable: { along: 'z', rise: 3.6 }, openings: { [FACE.nz]: middle(true), [FACE.pz]: middle(false) } })
  k.band(mid, 3.4, 3.6, 0.08, trim, SURF.dressed, [FACE.px, FACE.nx])
  k.band(mid, eaves - 0.3, eaves, 0.1, trim, SURF.dressed, [FACE.px, FACE.nx])
  k.roof(mid, midEaves, { ...roof, rise: 3.6, over: 0.8, hip: 0 }, 'z')
  drawCanopy(k.kit, k.faces(rect)[FACE.nz]!, 0, lin(0x4a4f53))
  k.nameBoard(rect, FACE.nz, k.along(rect, FACE.nz, -10.5), 3.95, 'Pontresina', 0.5)
  k.clock(rect, FACE.nz, k.along(rect, FACE.nz, 10.5), 2.9, 0.32)
  bench(k, -17, -7.9, -1)
  bench(k, 14.5, -7.9, -1)
}

const TIRANO_MAIN: Rect = [-12, 12, -9, 9]

// Photo 11: two storeys of pale stone render with dark red strips at the
// corners and between the bays, grouped windows with iron grilles on the
// ground floor, and a low hipped roof on very deep eaves with a dark red
// soffit on brackets. The street front is on +x.
function tiranoStation(k: LandmarkKit, footing: number): void {
  const rect = TIRANO_MAIN
  const [x0, x1, z0, z1] = rect
  const W = x1 - x0
  const D = z1 - z0
  const eaves = 9.2
  const wall = lin(0xe7e1d3)
  const red = lin(0x86302a)
  const style = colors(wall, lin(0xd9d2c2), red, GLASS, lin(0xe9e5da))
  k.footings([rect], footing, GRANITE_DARK)
  let n = 300
  // Bays of three tall windows, barred on the ground floor.
  const bays = (L: number, count: number, skipMiddle: boolean): Opening[] => {
    const out: Opening[] = []
    for (let b = 0; b < count; b++) {
      if (skipMiddle && b === Math.floor(count / 2)) continue
      const a = 0.8 + ((b + 0.5) * (L - 1.6)) / count
      for (const d of [-0.72, 0, 0.72]) {
        out.push(windowAt(style, a + d, 1.15, 0.58, 2.3, { grille: true, lit: lit(n++, 0.5), band: 0.08 }))
        out.push(windowAt(style, a + d, 5.4, 0.58, 1.9, { lit: lit(n++, 0.45), band: 0.08 }))
      }
    }
    return out
  }
  const front = [...bays(D, 4, true), doorAt(colors(wall, lin(0xd9d2c2), red, lin(0x3a4a52)), D / 2, 2.0, 3.0, { back: 'glass', lit: true, band: 0.2 }), ...[-0.72, 0, 0.72].map((d) => windowAt(style, D / 2 + d, 5.4, 0.58, 1.9, { band: 0.08, lit: lit(n++, 0.5) }))]
  k.block({
    rect,
    eaves,
    wall,
    kind: SURF.dressed,
    base: 0.7,
    baseColor: lin(P.stoneFrame),
    openings: { [FACE.px]: front, [FACE.nx]: bays(D, 4, false), [FACE.pz]: bays(W, 5, false), [FACE.nz]: bays(W, 5, false) },
  })
  for (const f of [0, 1, 2, 3] as const) {
    const L = k.faces(rect)[f]!.length
    const count = f < 2 ? 5 : 4
    for (let b = 0; b <= count; b++) k.pilaster(rect, f, 0.4 + ((L - 0.8) * b) / count, 0.32, 0.7, eaves - 0.6, 0.05, red, SURF.plaster)
  }
  k.band(rect, 4.6, 4.85, 0.1, lin(0xd9d2c2))
  k.band(rect, eaves - 0.6, eaves, 0.08, red, SURF.plaster)
  // Brackets under the deep eaves.
  for (const f of [0, 1, 2, 3] as const) {
    const L = k.faces(rect)[f]!.length
    for (let a = 0.6; a < L - 0.3; a += 1.5) k.pilaster(rect, f, a, 0.16, eaves - 1.0, eaves - 0.55, 1.1, lin(0x5a2420), SURF.wood)
  }
  k.roof(rect, eaves, { rise: 2.6, over: 1.45, hip: 1, covering: ROOF.tile, color: lin(0x6e4a3a), soffit: lin(0x6a2621), fascia: lin(0x3a1c18), timber: false })
  k.nameBoard(rect, FACE.px, D / 2 - 5.5, 3.5, 'Ferrovia retica', 0.42)
  k.box(x1 + 0.1, x1 + 0.2, 6.6, 8.9, 3.5, 3.55, IRON, SURF.iron)
  k.box(x1 + 0.2, x1 + 0.22, 7.9, 8.85, 3.55, 4.3, lin(0x1d8a3b), SURF.sash)
}

const MORTERATSCH_MAIN: Rect = [-14.1, 14.1, -3.4, 3.4]

// Photos 12 and 13: a modern halt, a flat concrete roof over an open shelter
// and a closed room clad in larch boards, a blue name board on the fascia.
function morteratsch(k: LandmarkKit, footing: number): void {
  const [x0, x1, z0, z1] = MORTERATSCH_MAIN
  const room: Rect = [0.5, x1 - 0.6, z0 + 0.4, z1 - 0.4]
  const concrete = lin(0xb4b0a7)
  const larch = lin(0x9a6a48)
  k.footings([MORTERATSCH_MAIN], footing, lin(0x8f8c86))
  k.box(x0, x1, -0.15, 0.05, z0, z1, concrete, SURF.dressed, 'b')
  k.numbers(3.2, 0, 0.4)
  const doors = (L: number) => [doorAt(colors(larch, larch, larch, lin(0x6f4c34)), L * 0.35, 2.6, 2.4, { frame: 'timber', band: 0.08, depth: 0.12, splay: 0 }), doorAt(colors(larch, larch, larch, lin(0x7d8a91)), L * 0.82, 1.0, 2.2, { frame: 'none', band: 0, depth: 0.08, splay: 0 })]
  k.block({ rect: room, eaves: 3.6, wall: larch, kind: SURF.boards, openings: { [FACE.pz]: doors(room[1] - room[0]), [FACE.nz]: [windowAt(colors(larch, larch, larch), 3, 1.1, 2.4, 1.2, { frame: 'timber', band: 0.06, lit: true })] } })
  for (const x of [x0 + 0.6, -4.6, 0.3]) for (const z of [z0 + 0.6, z1 - 0.6]) k.box(x - 0.12, x + 0.12, 0, 3.6, z - 0.12, z + 0.12, concrete, SURF.dressed)
  k.box(x0 - 0.5, x1 + 0.5, 3.6, 4.0, z0 - 0.6, z1 + 0.6, concrete, SURF.dressed)
  k.box(x0 - 0.52, x1 + 0.52, 4.0, 4.05, z0 - 0.62, z1 + 0.62, lin(0x7a7d80), SURF.iron)
  const fascia: Rect = [x0 - 0.5, x1 + 0.5, z0 - 0.6, z1 + 0.6]
  k.nameBoard(fascia, FACE.pz, (x1 - x0) / 2 - 6.5, 3.59, 'Morteratsch', 0.42)
  k.nameBoard(fascia, FACE.nz, (x1 - x0) / 2 + 6.5, 3.59, 'Morteratsch', 0.42)
  for (const x of [x0 + 2, -8]) {
    k.box(x - 0.9, x + 0.9, 0.42, 0.46, z0 + 0.7, z0 + 1.1, LARCH, SURF.wood)
    k.box(x - 0.9, x + 0.9, 0.46, 0.9, z0 + 0.6, z0 + 0.66, LARCH, SURF.wood)
  }
}

export const LANDMARKS: readonly LandmarkSpec[] = [
  {
    name: 'Ospizio Bernina',
    centre: [46.4087581, 10.0198797],
    axis: [46.4089146, 10.0197518],
    pieces: [
      { osm: 308896964, hash: 2092946898, boxes: [OSPIZIO_MAIN, OSPIZIO_ANNEX_W, OSPIZIO_ANNEX_E], build: ospizioStation },
      { osm: 308896966, hash: 260256885, boxes: [OSPIZIO_HOUSE], build: ospizioHouse },
    ],
  },
  {
    name: 'Alp Grüm',
    centre: [46.3745156, 10.0312228],
    axis: [46.3746644, 10.0310768],
    pieces: [
      { osm: 208557178, hash: 1287499226, boxes: [GRUM_MAIN], yards: [GRUM_TERRACE], build: grumStation },
      { osm: 991860360, hash: 1237905411, boxes: [GRUM_ANNEX], build: grumAnnex },
    ],
  },
  {
    name: 'San Vittore, Poschiavo',
    centre: [46.326011, 10.0583311],
    axis: [46.326052, 10.0580778],
    pieces: [{ osm: 305869045, hash: 549765174, boxes: [VITTORE_NAVE, VITTORE_AISLE, VITTORE_SACRISTY, VITTORE_APSE], build: sanVittore }],
  },
  {
    name: 'Hotel Albrici, Poschiavo',
    centre: [46.3262555, 10.0579174],
    axis: [46.3262749, 10.0576587],
    pieces: [{ osm: 306013790, hash: 86211931, boxes: [ALBRICI_MAIN, ALBRICI_WING], build: albrici }],
  },
  {
    name: 'Madonna di Tirano',
    centre: [46.217942, 10.1552656],
    axis: [46.2180099, 10.155506],
    pieces: [
      { osm: 131521507, hash: 877926560, boxes: [MADONNA_BODY], build: madonna },
      { osm: 416721502, hash: 1784106444, boxes: [MADONNA_TOWER], build: madonnaTower },
    ],
  },
  {
    name: 'St. Moritz station',
    centre: [46.4979589, 9.8457675],
    axis: [46.4980739, 9.845968],
    pieces: [{ osm: 1151491965, hash: 1174055826, boxes: [MORITZ_MAIN, MORITZ_WEST], build: stMoritz }],
  },
  {
    name: 'Pontresina station',
    centre: [46.4907554, 9.8963366],
    axis: [46.490904, 9.8961899],
    pieces: [{ osm: 208047415, hash: 284296440, boxes: [PONTRESINA_MAIN], build: pontresina }],
  },
  {
    name: 'Tirano RhB station',
    centre: [46.2157391, 10.1666633],
    axis: [46.2157743, 10.1664087],
    pieces: [{ osm: 170701953, hash: 1998151663, boxes: [TIRANO_MAIN], build: tiranoStation }],
  },
  {
    name: 'Morteratsch station',
    centre: [46.4507489, 9.940422],
    axis: [46.4507539, 9.9406827],
    pieces: [{ osm: 210605388, hash: 643330573, boxes: [MORTERATSCH_MAIN], build: morteratsch }],
  },
]

/** The `idHash` of every building part a landmark replaces. */
export const LANDMARK_HASHES: ReadonlySet<number> = new Set(LANDMARKS.flatMap((l) => l.pieces.map((p) => p.hash)))
