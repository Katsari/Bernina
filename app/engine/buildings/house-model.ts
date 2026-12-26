/**
 * The near model of one building part, made from the same numbers its far
 * box is drawn with (`layout.ts`), so both stand on the same footprint at the
 * same heights. Walls get real openings: deep splayed windows with painted
 * frames in the Engadin, stone-framed windows with shutters in the south,
 * small lintelled windows in stone houses, arched doorways and barn doors,
 * tall arched church windows, belfries and clocks. Then oriels, the stone
 * plinth, the roof slab with its eaves, chimneys, balconies and a station's
 * platform canopy.
 */
import { linearColor, type BuildingLayout } from './layout'
import { boxFaces, FaceFrame, HouseKit, overlaps, spanAt, SURF, wallPieces, type Rect, type RGB, type UV, type V3 } from './house-kit'
import { drawOpening, holeOf, shutterSpan, wallBox, type Opening } from './house-openings'
import { drawBalcony, drawCanopy, drawChimney, drawRoof } from './house-roof'
import { drawNameBoard, nameBoardWidth } from './landmark-kit'
import type { HouseMesh } from './house-mesh'
import { KIND, mix, ROOF, WALL, windowColumns, type Region } from './styles'
import { SHED, type TrackShed } from './track-clear'
import { windowBay } from './windows'
import { palette } from '../palette'

export interface HouseExtras {
  /** True when the far plan lights this window of the part's walls at night; columns wrap. */
  lit(face: number, col: number, row: number): boolean
  /** The wall face of a station building that looks onto its platform, or -1. */
  platformFace: number
  /** The station's name for its board on the platform wall; null for none. */
  stationName?: string | null
}

const CORNER = 0.05
const PLINTH_OUT = 0.05
/** Engadin windows: the reveal widens this much each side from glass to wall face, metres. */
const ENGADIN_SPLAY = 0.3
const ENGADIN_DEPTH = 0.5
/** The barn at the -x end of a long Engadin house starts here, as a share of the width from the middle. */
const BARN_END = -0.15

/**
 * Share of the wall's colour a deep stone reveal takes. The opening's own
 * top and sides shade it, which no shadow map resolves at 0.4 m, so lit in
 * full it reads as a pale piece standing off the wall.
 */
const DEEP_REVEAL_SHADE = 0.45

function shaded(rgb: RGB, share: number): RGB {
  return [rgb[0] * share, rgb[1] * share, rgb[2] * share]
}

function lin(hex: number, scale = 1): RGB {
  const out = new Float32Array(3)
  linearColor(hex, out, 0, scale)
  return [out[0]!, out[1]!, out[2]!]
}

function rgbAt(data: Float32Array, k: number): RGB {
  return [data[k * 3]!, data[k * 3 + 1]!, data[k * 3 + 2]!]
}

function pick<T>(h: number, salt: number, values: readonly T[]): T {
  return values[Math.floor(mix(h, salt) * values.length) % values.length]!
}

interface Body {
  k: number
  x: number
  y: number
  z: number
  angle: number
  w: number
  h: number
  d: number
  style: number
  doorFace: number
  seed: number
  plinth: number
  rise: number
  spacing: number
  ww: number
  wh: number
  fh: number
  wall: RGB
}

function bodyOf(layout: BuildingLayout, k: number): Body {
  const { place, size, color, extra } = layout.walls
  const build = extra.aBuild!.data
  const facade = extra.aFacade!.data
  const o = k * 4
  return {
    k,
    x: place[o]!,
    y: place[o + 1]!,
    z: place[o + 2]!,
    angle: place[o + 3]!,
    w: size[o]!,
    h: size[o + 1]!,
    d: size[o + 2]!,
    style: build[o]! % 16,
    doorFace: Math.floor(build[o]! / 16 + 0.01),
    seed: build[o + 1]!,
    plinth: build[o + 2]!,
    rise: build[o + 3]!,
    spacing: facade[o]!,
    ww: facade[o + 1]!,
    wh: facade[o + 2]!,
    fh: facade[o + 3]!,
    wall: rgbAt(color, k),
  }
}

/** Colours a house picks once from its hash. */
interface Look {
  sash: RGB
  shutter: RGB
  door: RGB
  frame: RGB
  soffit: RGB
  stone: RGB
  timber: RGB
  shutters: boolean
}

function lookOf(hash: number, region: Region, kind: number, style: number): Look {
  const south = region !== 'engadin'
  const shutter =
    kind === KIND.station
      ? pick(hash, 60, [palette.shutterOxblood, palette.shutterOxblood, palette.shutterGreen])
      : south
        ? pick(hash, 60, [palette.shutterGreen, palette.shutterGreen, palette.shutterBrown, palette.shutterGrey, palette.shutterOxblood])
        : pick(hash, 60, [palette.shutterGreen, palette.shutterBrown, palette.shutterGrey])
  return {
    sash: lin(pick(hash, 61, south ? [palette.sashWhite, palette.sashWhite, palette.shutterBrown] : [palette.sashWhite, palette.larchTimber, palette.sashWhite])),
    shutter: lin(shutter),
    door: lin(pick(hash, 62, [palette.doorWood, palette.larchTimber, palette.doorGreen, palette.doorOxblood, palette.doorWood])),
    frame: lin(region === 'tirano' ? palette.wallWhite : palette.stoneFrame),
    soffit: lin(palette.soffitLarch, 0.9 + mix(hash, 63) * 0.2),
    stone: lin(palette.rubble, 0.9 + mix(hash, 64) * 0.2),
    timber: lin(mix(hash, 65) < 0.6 ? palette.larchTimber : palette.larchTimberDark),
    shutters:
      kind === KIND.station ||
      (style === WALL.southPlaster && mix(hash, 66) < 0.85) ||
      (style === WALL.plain && south && mix(hash, 66) < 0.5) ||
      (style === WALL.engadin && mix(hash, 66) < 0.35),
  }
}

export function buildHouse(layout: BuildingLayout, i: number, extras: HouseExtras, mesh: HouseMesh, region: Region): void {
  const parts = layout.parts
  if (layout.walls.size[i * 4]! <= 0 || layout.landmarkOf[i]! >= 0) return
  const hash = parts.hashes[i]! >>> 0
  const kind = parts.flags[i]! & 7
  const kit = new HouseKit(mesh)
  const main = bodyOf(layout, i)
  const look = lookOf(hash, region, kind, main.style)
  const centre = { x: parts.centres[i * 2]!, z: parts.centres[i * 2 + 1]! }
  const bodies = [main]
  const t = layout.towerOf[i]!
  if (t >= 0) bodies.push(bodyOf(layout, t))
  for (const body of bodies) {
    mesh.setHouse({ x: centre.x, z: centre.z, eaves: body.h, plinth: body.plinth, seed: body.seed })
    kit.place(body.x, body.y, body.z, body.angle)
    const clearance = [parts.clearance[i * 4]!, parts.clearance[i * 4 + 1]!, parts.clearance[i * 4 + 2]!, parts.clearance[i * 4 + 3]!]
    drawBody(kit, layout, body, look, hash, kind, region, body === main ? extras : { lit: () => false, platformFace: -1 }, clearance)
    drawRoofOf(kit, layout, body, look, region)
  }
  mesh.setHouse({ x: centre.x, z: centre.z, eaves: main.h, plinth: main.plinth, seed: main.seed })
  const c0 = layout.chimneyOf[i]!
  for (let n = 0; n < layout.chimneyCount[i]!; n++) {
    const k = c0 + n
    const { place, size, color } = layout.chimneys
    if (size[k * 4]! <= 0) continue
    drawChimney(kit, { x: place[k * 4]!, y: place[k * 4 + 1]!, z: place[k * 4 + 2]!, angle: place[k * 4 + 3]! }, {
      side: size[k * 4]!,
      height: size[k * 4 + 1]!,
      color: rgbAt(color, k),
      pitched: region !== 'engadin',
    })
  }
  const b = layout.balconyOf[i]!
  if (b >= 0) {
    const { place, size } = layout.balconies
    if (size[b * 4]! > 0) drawBalcony(kit, { x: place[b * 4]!, y: place[b * 4 + 1]!, z: place[b * 4 + 2]!, angle: place[b * 4 + 3]! }, size[b * 4]!, size[b * 4 + 2]!, look.timber)
  }
}

function drawRoofOf(kit: HouseKit, layout: BuildingLayout, body: Body, look: Look, region: Region): void {
  const { place, size, color, extra } = layout.roofs
  const k = body.k
  if (size[k * 4]! <= 0) return
  const c = Math.cos(body.angle)
  const s = Math.sin(body.angle)
  const dx = place[k * 4]! - body.x
  const dz = place[k * 4 + 2]! - body.z
  const info = extra.aRoof!.data
  const covering = Math.round(info[k * 4]!)
  const timber = body.style !== WALL.tower && body.style !== WALL.church && body.style !== WALL.plain
  drawRoof(kit, {
    x: dx * c + dz * s,
    y: place[k * 4 + 1]! - body.y,
    length: size[k * 4]!,
    rise: size[k * 4 + 1]!,
    width: size[k * 4 + 2]!,
    hip: info[k * 4 + 2]!,
    covering,
    seed: info[k * 4 + 1]!,
    color: rgbAt(color, k),
    wallWidth: body.w,
    wallDepth: body.d,
    timber,
    soffit: timber ? look.soffit : body.wall,
    fascia: timber ? lin(palette.larchTimberDark) : lin(region === 'tirano' ? palette.wallWhite : palette.wallPaleGrey, 0.85),
  })
}

/** Which surface the wall is at a point of a face, from the house's style. */
function wallKind(body: Body, face: number, a: number, v: number, length: number): number {
  const top = body.h
  switch (body.style) {
    case WALL.engadin: {
      if (barnAt(body, face, a, length) && v > body.plinth + 3) return SURF.boards
      return SURF.sgraffito
    }
    case WALL.southStone:
    case WALL.hut:
      return SURF.rubble
    case WALL.barn:
      if (v < body.plinth + 1.4 + body.seed * 1.2) return SURF.rubble
      return v > top ? SURF.boards : SURF.logs
    case WALL.shed: {
      const [r, , b] = body.wall
      if (r > b * 1.25) return SURF.boards
      return r < 0.4 ? SURF.rubble : SURF.plaster
    }
    case WALL.church:
    case WALL.tower:
      return SURF.quoined
    default:
      return SURF.plaster
  }
}

function hasBarnEnd(body: Body): boolean {
  return body.style === WALL.engadin && body.seed > 0.45 && body.w > 13
}

/** True where the face lies on the timber barn of a long Engadin house. */
function barnAt(body: Body, face: number, a: number, length: number): boolean {
  if (!hasBarnEnd(body) || face === 2) return false
  if (face === 3) return true
  const x = face === 0 ? a / length - 0.5 : 0.5 - a / length
  return x < BARN_END
}

function barnBreak(body: Body, face: number): number[] {
  if (!hasBarnEnd(body)) return []
  if (face === 0) return [(BARN_END + 0.5) * body.w]
  if (face === 1) return [(0.5 - BARN_END) * body.w]
  return []
}

/** Metres of a track shed's walls, from the outer face to the inner one. */
const SHED_WALL = 0.45
/** Least share of the track's direction across a wall for the track to pass through it; under it the wall runs along the track. */
const SHED_CROSSING = 0.3

/** Where the track goes through each face of a track shed: the doorway's span along the face and its top, in face metres. */
function shedDoors(body: Body, faces: readonly FaceFrame[], shed: TrackShed | undefined): Rect[][] {
  return faces.map((face) => {
    if (!shed) return []
    const [nx, , nz] = face.normal
    const across = shed.du * nx + shed.dv * nz
    if (Math.abs(across) < SHED_CROSSING) return []
    const t = ((face.ox - shed.u) * nx + (face.oz - shed.v) * nz) / across
    const a = (shed.u + shed.du * t - face.ox) * face.ax + (shed.v + shed.dv * t - face.oz) * face.az
    const half = SHED.doorHalfWidth / Math.abs(across)
    if (a + half < 0 || a - half > face.length) return []
    return [{ a0: Math.max(0.05, a - half), a1: Math.min(face.length - 0.05, a + half), v0: body.plinth, v1: Math.min(body.h - 0.3, shed.railY - body.y + SHED.doorHeight) }]
  })
}

/** The inside of a track shed: inner wall faces round the doorways, the doorways' reveals and lintels, and the ceiling. */
function drawShedInside(kit: HouseKit, body: Body, faces: readonly FaceFrame[], doors: readonly Rect[][], look: Look): void {
  const T = SHED_WALL
  const inner = shaded(body.wall, 0.55)
  const lintel = lin(palette.stoneFrame, 0.8)
  for (let f = 0; f < 4; f++) {
    const face = faces[f]!
    const L = face.length
    const [nx, , nz] = face.normal
    const back: V3 = [-nx, 0, -nz]
    for (const piece of wallPieces([[0, 0], [L, 0], [L, body.h], [0, body.h]], doors[f]!.map((d) => ({ ...d, v0: 0 })))) {
      kit.poly([face.at(piece.l0, piece.v0, T), face.at(piece.r0, piece.v0, T), face.at(piece.r1, piece.v1, T), face.at(piece.l1, piece.v1, T)], back, inner, SURF.rubble, [[piece.l0, piece.v0], [piece.r0, piece.v0], [piece.r1, piece.v1], [piece.l1, piece.v1]], L)
    }
    for (const door of doors[f]!) {
      const reveal = shaded(look.stone, DEEP_REVEAL_SHADE)
      const left: V3 = [face.ax, 0, face.az]
      const right: V3 = [-face.ax, 0, -face.az]
      kit.poly([face.at(door.a0, 0, 0), face.at(door.a0, 0, T), face.at(door.a0, door.v1, T), face.at(door.a0, door.v1, 0)], left, reveal, SURF.rubble, [[0, 0], [T, 0], [T, door.v1], [0, door.v1]], T)
      kit.poly([face.at(door.a1, 0, 0), face.at(door.a1, 0, T), face.at(door.a1, door.v1, T), face.at(door.a1, door.v1, 0)], right, reveal, SURF.rubble, [[0, 0], [T, 0], [T, door.v1], [0, door.v1]], T)
      kit.poly([face.at(door.a0, door.v1, 0), face.at(door.a1, door.v1, 0), face.at(door.a1, door.v1, T), face.at(door.a0, door.v1, T)], [0, -1, 0], lintel, SURF.dressed, [[door.a0, 0], [door.a1, 0], [door.a1, T], [door.a0, T]], 0)
      // A concrete lintel beam over the doorway, a little proud of the stone.
      wallBox(kit, face, { a0: door.a0 - 0.35, a1: door.a1 + 0.35, v0: door.v1, v1: Math.min(body.h - 0.05, door.v1 + 0.5) }, 0.06, 0, lin(palette.stoneFrame, 0.9), SURF.dressed)
    }
  }
  const x = body.w / 2 - T
  const z = body.d / 2 - T
  const y = body.h - 0.02
  kit.poly([[-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]], [0, -1, 0], shaded(body.wall, 0.4), SURF.plaster, [[-x, -z], [x, -z], [x, z], [-x, z]], 0)
}

function drawBody(kit: HouseKit, layout: BuildingLayout, body: Body, look: Look, hash: number, kind: number, region: Region, extras: HouseExtras, clearance: number[]): void {
  const faces = boxFaces(body.w, body.d)
  const shed = layout.parts.sheds?.get(body.k)
  const doors = shedDoors(body, faces, shed)
  const P = body.plinth
  const gableRise = body.rise
  const corner = body.style === WALL.barn || body.style === WALL.shed ? 0 : CORNER
  // The stone plinth, a little proud of the wall, with a bevelled top.
  const stone = look.stone
  faces.forEach((face, f) => {
    const L = face.length
    const out = (a: number, v: number, o: number) => face.at(a, v, -o)
    // The plinth in runs between the doorways a track goes through.
    const cuts = [...doors[f]!].sort((p, q) => p.a0 - q.a0)
    let from = -PLINTH_OUT
    for (const [k, to] of [...cuts.map((d) => d.a0), L + PLINTH_OUT].entries()) {
      if (to - from > 0.05) {
        kit.poly([out(from, 0, PLINTH_OUT), out(to, 0, PLINTH_OUT), out(to, P, PLINTH_OUT), out(from, P, PLINTH_OUT)], face.normal, stone, SURF.rubble, [[from, 0], [to, 0], [to, P], [from, P]], L)
        kit.quad(out(from, P, PLINTH_OUT), out(to, P, PLINTH_OUT), out(Math.min(to, L), P + PLINTH_OUT, 0), out(Math.max(from, 0), P + PLINTH_OUT, 0), stone, SURF.dressed, [[from, 0], [to, 0], [to, 0.07], [from, 0.07]], 0, [face.normal[0], 1, face.normal[2]])
      }
      from = cuts[k]?.a1 ?? to
    }
  })
  const blocks: Rect[][] = faces.map(() => [])
  const openings: Opening[][] = faces.map(() => [])
  const oriel = orielFor(body, hash, faces, clearance)
  if (oriel) blocks[oriel.face]!.push(oriel.block)
  for (let f = 0; f < 4; f++) {
    const face = faces[f]!
    const L = face.length
    const gable = f >= 2 && gableRise > 0.05
    const outline: UV[] = gable
      ? [[corner, P], [L - corner, P], [L - corner, body.h], [L / 2, body.h + gableRise], [corner, body.h]]
      : [[corner, P], [L - corner, P], [L - corner, body.h], [corner, body.h]]
    const fits = (o: Opening): boolean => {
      const hole = holeOf(o)
      const span = shutterSpan(o) ?? hole
      if (hole.a0 < corner + 0.12 || hole.a1 > L - corner - 0.12 || span.a0 < corner + 0.08 || span.a1 > L - corner - 0.08) return false
      if (hole.v0 < P - 1e-6 || (!o.door && hole.v0 < P + 0.25)) return false
      if (hole.v1 > body.h - 0.12) {
        if (!gable) return false
        const [lo, hi] = spanAt(outline, hole.v1 + 0.1)
        if (hole.a0 < lo + 0.1 || hole.a1 > hi - 0.1 || hole.v1 > body.h + gableRise - 0.3) return false
      }
      for (const other of openings[f]!) {
        if (overlaps(span, shutterSpan(other) ?? holeOf(other), 0.08)) return false
      }
      for (const block of blocks[f]!) if (overlaps(span, block, 0.05)) return false
      return true
    }
    const add = (o: Opening | null) => {
      if (!o) return
      if (fits(o)) openings[f]!.push(o)
      else if (o.shutters && fits({ ...o, shutters: false })) openings[f]!.push({ ...o, shutters: false })
    }
    // A track shed has only its doorways.
    if (!shed) {
      for (const o of doorsFor(body, f, L, look, kind)) add(o)
      if (body.style === WALL.church) for (const o of churchWindows(body, f, L, gable, look)) add(o)
      else if (body.style === WALL.tower) add(belfry(body, L, look))
      else for (const o of windowsFor(layout, body, f, L, look, extras, hash)) add(o)
      if (gable && (body.style === WALL.engadin || body.style === WALL.southPlaster || body.style === WALL.southStone || body.style === WALL.plain) && gableRise > 2.4 && !barnAt(body, f, L / 2, L)) {
        add(windowAt(body, look, L / 2, body.h + gableRise * 0.3, 0.5, 0.6, false, false, region))
      }
    }

    // The wall itself, round the holes.
    const pieces = wallPieces(outline, [...openings[f]!.map(holeOf), ...doors[f]!], body.style === WALL.barn ? [P + 1.4 + body.seed * 1.2] : hasBarnEnd(body) ? [P + 3] : [], barnBreak(body, f))
    for (const piece of pieces) {
      const ka = (piece.l0 + piece.l1 + piece.r0 + piece.r1) / 4
      const kv = (piece.v0 + piece.v1) / 2
      const surf = wallKind(body, f, ka, kv, L)
      const rgb = surf === SURF.rubble && body.style !== WALL.southStone && body.style !== WALL.hut ? look.stone : surf === SURF.boards && body.style === WALL.engadin ? look.timber : body.wall
      kit.poly(
        [face.at(piece.l0, piece.v0), face.at(piece.r0, piece.v0), face.at(piece.r1, piece.v1), face.at(piece.l1, piece.v1)],
        face.normal,
        rgb,
        surf,
        [[piece.l0, piece.v0], [piece.r0, piece.v0], [piece.r1, piece.v1], [piece.l1, piece.v1]],
        L,
      )
    }
    for (const o of openings[f]!) drawOpening(kit, face, o)
    if (body.style === WALL.tower) drawClock(kit, face, body)
    if (body.style === WALL.church || body.style === WALL.tower || (body.style === WALL.plain && kind === KIND.large)) {
      wallBox(kit, face, { a0: -0.1, a1: L + 0.1, v0: body.h - 0.32, v1: body.h - 0.1 }, 0.1, 0, lin(palette.stoneFrame, 0.95), SURF.dressed)
    }
    if (f === extras.platformFace && L >= 8) {
      drawCanopy(kit, face, P, lin(palette.canopyGreen))
      if (extras.stationName && nameBoardWidth(extras.stationName, 0.42) < L - 2) drawHangingBoard(kit, face, P, extras.stationName)
    }
  }
  if (shed) drawShedInside(kit, body, faces, doors, look)
  // Bevelled corners between faces 0, 2, 1 and 3.
  if (corner > 0) {
    const order = [0, 2, 1, 3]
    for (let n = 0; n < 4; n++) {
      const fa = faces[order[n]!]!
      const fb = faces[order[(n + 1) % 4]!]!
      const a = fa.length - corner
      const surf = wallKind(body, order[n]!, fa.length, body.h / 2, fa.length)
      const rgb = surf === SURF.boards || surf === SURF.rubble ? (surf === SURF.boards ? look.timber : look.stone) : body.wall
      const quad = [fa.at(a, P), fb.at(corner, P), fb.at(corner, body.h), fa.at(a, body.h)] as const
      const n0 = fa.normal
      const n1 = fb.normal
      kit.poly([...quad], [n0[0] + n1[0], 0, n0[2] + n1[2]], rgb, surf, [[fa.length, P], [fa.length + 0.07, P], [fa.length + 0.07, body.h], [fa.length, body.h]], fa.length)
    }
  } else if (body.style === WALL.barn) {
    // Log ends crossing at the corners.
    const e = 0.22
    const top = body.h
    const base = P + 1.4 + body.seed * 1.2
    if (top > base + 0.5) {
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const x = (sx * body.w) / 2
        const z = (sz * body.d) / 2
        kit.box(Math.min(x, x + sx * e), Math.max(x, x + sx * e), base, top, z - 0.12, z + 0.12, look.timber, SURF.logs, 'b')
        kit.box(x - 0.12, x + 0.12, base, top, Math.min(z, z + sz * e), Math.max(z, z + sz * e), look.timber, SURF.logs, 'b')
      }
    }
  }
  if (oriel) drawOriel(kit, faces[oriel.face]!, oriel, body, look)
}

function windowAt(body: Body, look: Look, along: number, up: number, ww: number, wh: number, lit: boolean, closed: boolean, region: Region, grille = false): Opening {
  const base = { door: false, lit, grille: false, lintel: false, bars: ww > 0.45, shutters: false }
  if (body.style === WALL.engadin) {
    const s = ENGADIN_SPLAY
    return {
      ...base,
      a0: along - ww / 2 - s,
      a1: along + ww / 2 + s,
      v0: up - wh / 2 - s,
      v1: up + wh / 2 + s,
      shape: 'rect',
      depth: ENGADIN_DEPTH,
      splay: s,
      sill: s,
      frame: 'paint',
      band: 0.13,
      back: 'glass',
      grille,
      shutters: look.shutters && !grille,
      revealKind: SURF.reveal,
      colors: { wall: body.wall, frame: body.wall, reveal: body.wall, back: lin(palette.coachWindow), sash: look.sash, shutter: look.shutter },
    }
  }
  if (body.style === WALL.southStone || body.style === WALL.hut) {
    return {
      ...base,
      a0: along - ww / 2 - 0.03,
      a1: along + ww / 2 + 0.03,
      v0: up - wh / 2 - 0.03,
      v1: up + wh / 2 + 0.03,
      shape: 'rect',
      depth: 0.42,
      splay: 0.03,
      sill: 0.03,
      frame: 'none',
      band: 0,
      back: closed ? 'wood' : 'glass',
      lintel: true,
      revealKind: SURF.rubble,
      colors: { wall: body.wall, frame: look.timber, reveal: shaded(body.wall, DEEP_REVEAL_SHADE), back: closed ? look.timber : lin(palette.coachWindow), sash: look.timber, shutter: look.shutter },
    }
  }
  const stoneFrame = region !== 'engadin' || body.style === WALL.southPlaster
  return {
    ...base,
    a0: along - ww / 2 - 0.03,
    a1: along + ww / 2 + 0.03,
    v0: up - wh / 2 - 0.03,
    v1: up + wh / 2 + 0.03,
    shape: 'rect',
    depth: 0.26,
    splay: 0.03,
    sill: 0.03,
    frame: stoneFrame ? 'stone' : 'paint',
    band: stoneFrame ? 0.11 : 0.1,
    back: closed ? 'shutters' : 'glass',
    shutters: look.shutters && !closed,
    revealKind: SURF.reveal,
    colors: { wall: body.wall, frame: stoneFrame ? look.frame : body.wall, reveal: body.wall, back: lin(palette.coachWindow), sash: look.sash, shutter: look.shutter },
  }
}

function windowsFor(layout: BuildingLayout, body: Body, f: number, L: number, look: Look, extras: HouseExtras, hash: number): Opening[] {
  const windowed = body.style === WALL.engadin || body.style === WALL.southPlaster || body.style === WALL.southStone || body.style === WALL.hut || body.style === WALL.plain
  if (!windowed) return []
  const out: Opening[] = []
  const walls = layout.wallFrames()
  const build = layout.walls.extra.aBuild!.data
  const facade = layout.walls.extra.aFacade!.data
  const cols = windowColumns(L, body.spacing)
  const region: Region = body.style === WALL.engadin ? 'engadin' : 'south'
  for (let row = 0; row * body.fh + body.fh * 0.3 + body.wh <= body.h; row++) {
    for (let col = 0; col < cols; col++) {
      const bay = windowBay(walls, build, facade, body.k, f, col, row)
      if (!bay) continue
      const sill = bay.up - body.wh / 2
      const grille = body.style === WALL.engadin && sill < body.plinth + 1.9 && mix(hash, 70 + col) < 0.45
      out.push(windowAt(body, look, bay.along, bay.up, body.ww, body.wh, extras.lit(f, col, row), bay.closed, region, grille))
    }
  }
  return out
}

function doorsFor(body: Body, f: number, L: number, look: Look, kind: number): Opening[] {
  const P = body.plinth
  const wood = look.door
  const base = { lit: false, grille: false, lintel: false, bars: false, shutters: false, sill: 0, back: 'wood' as const }
  const colors = { wall: body.wall, frame: look.frame, reveal: body.wall, back: wood, sash: look.sash, shutter: look.shutter }
  if (body.style === WALL.church) {
    // The east end: a tower may stand in the west corner.
    if (f !== 2) return []
    return [{ ...base, door: true, a0: L / 2 - 0.9, a1: L / 2 + 0.9, v0: P, v1: P + 3.1, shape: 'arch', depth: 0.55, splay: 0.06, frame: 'stone', band: 0.2, revealKind: SURF.reveal, colors }]
  }
  if (f !== body.doorFace || body.style === WALL.tower) return []
  const cols = windowColumns(L, body.spacing)
  const ac = (Math.floor(body.seed * cols) + 0.5) * (L / cols)
  switch (body.style) {
    case WALL.engadin: {
      const gates: Opening[] = []
      const span = (BARN_END + 0.5) * body.w
      if (hasBarnEnd(body) && f < 2 && span > 3.4) {
        // The barn's arched gate, in the middle of its stretch of wall.
        const gc = f === 0 ? span / 2 : L - span / 2
        const gh = Math.min(1.6, span / 2 - 0.6)
        gates.push({ ...base, door: true, a0: gc - gh, a1: gc + gh, v0: P, v1: P + 2.2 + gh, shape: 'arch', depth: 0.45, splay: 0.04, frame: 'paint', band: 0.2, revealKind: SURF.reveal, colors: { ...colors, frame: body.wall, back: look.timber } })
      }
      if (barnAt(body, f, ac, L)) return gates
      const half = 1.15
      const top = 3
      return [
        ...gates,
        { ...base, door: true, a0: ac - half, a1: ac + half, v0: P, v1: P + top, shape: 'arch', depth: 0.5, splay: 0.06, frame: 'paint', band: 0.2, revealKind: SURF.reveal, colors: { ...colors, frame: body.wall } },
        { ...base, door: true, a0: ac - 0.55, a1: ac + 0.55, v0: P, v1: P + 2.15, shape: 'rect', depth: 0.3, splay: 0.02, frame: 'stone', band: 0.12, revealKind: SURF.reveal, colors },
      ]
    }
    case WALL.barn:
      return [{ ...base, door: true, a0: L / 2 - 1.2, a1: L / 2 + 1.2, v0: P, v1: P + 2.5, shape: 'rect', depth: 0.14, splay: 0, frame: 'timber', band: 0.1, revealKind: SURF.wood, colors: { ...colors, frame: look.timber, back: lin(palette.larchTimberDark, 1.1) } }]
    case WALL.shed:
      return L > 2.4 ? [{ ...base, door: true, a0: L / 2 - 0.5, a1: L / 2 + 0.5, v0: P, v1: P + 1.9, shape: 'rect', depth: 0.06, splay: 0, frame: 'none', band: 0, revealKind: SURF.wood, colors: { ...colors, back: look.timber } }] : []
    case WALL.southStone:
    case WALL.hut:
      return [{ ...base, door: true, a0: ac - 0.5, a1: ac + 0.5, v0: P, v1: P + 1.95, shape: 'rect', depth: 0.4, splay: 0, frame: 'none', band: 0, lintel: true, revealKind: SURF.rubble, colors: { ...colors, frame: look.timber, reveal: shaded(body.wall, DEEP_REVEAL_SHADE) } }]
    default: {
      const half = kind === KIND.station || kind === KIND.large ? 0.8 : 0.55
      return [{ ...base, door: true, a0: ac - half, a1: ac + half, v0: P, v1: P + 2.2, shape: 'rect', depth: 0.28, splay: 0.02, frame: 'stone', band: 0.12, revealKind: SURF.reveal, colors }]
    }
  }
}

function churchWindows(body: Body, f: number, L: number, gable: boolean, look: Look): Opening[] {
  const out: Opening[] = []
  const colors = { wall: body.wall, frame: look.frame, reveal: body.wall, back: lin(palette.coachWindow, 1.4), sash: lin(palette.rubbleDark), shutter: look.shutter }
  const base = { door: false, lit: false, grille: false, lintel: false, bars: false, shutters: false, back: 'glass' as const, frame: 'stone' as const, revealKind: SURF.reveal, colors }
  if (f < 2) {
    const cols = windowColumns(L, body.spacing)
    const sp = L / cols
    const mid = body.h * 0.55
    for (let c = 0; c < cols; c++) {
      const a = (c + 0.5) * sp
      out.push({ ...base, a0: a - 0.55, a1: a + 0.55, v0: mid - 1.4, v1: mid + 1.55, shape: 'arch', depth: 0.45, splay: 0.12, sill: 0.15, band: 0.14 })
    }
  } else if (f === 2 && gable) {
    out.push({ ...base, a0: L / 2 - 0.55, a1: L / 2 + 0.55, v0: body.h + 1.05, v1: body.h + 2.15, shape: 'round', depth: 0.35, splay: 0.08, sill: 0, band: 0.14 })
  }
  return out
}

function belfry(body: Body, L: number, look: Look): Opening {
  const half = Math.min(0.7, L * 0.18)
  return {
    door: false, lit: false, grille: false, lintel: false, bars: false, shutters: false,
    a0: L / 2 - half,
    a1: L / 2 + half,
    v0: body.h - 3.6,
    v1: body.h - 1,
    shape: 'arch',
    depth: 0.7,
    splay: 0,
    sill: 0,
    frame: 'stone',
    band: 0.14,
    back: 'void',
    revealKind: SURF.quoined,
    colors: { wall: body.wall, frame: look.frame, reveal: body.wall, back: [0.02, 0.02, 0.02], sash: look.sash, shutter: look.shutter },
  }
}

function drawClock(kit: HouseKit, face: FaceFrame, body: Body): void {
  const r = Math.min(0.9, face.length * 0.2)
  const v = body.h - 5.2
  if (v - r < body.plinth + 2) return
  const a = face.length / 2
  const steps = 16
  const rim: UV[] = []
  const disc: UV[] = []
  for (let k = 0; k < steps; k++) {
    const t = (k / steps) * Math.PI * 2
    rim.push([a + Math.cos(t) * r, v + Math.sin(t) * r])
    disc.push([Math.cos(t), Math.sin(t)])
  }
  kit.poly(rim.map((p) => face.at(p[0], p[1], -0.05)), face.normal, [0.85, 0.83, 0.78], SURF.clock, disc)
  for (let k = 0; k < steps; k++) {
    const j = (k + 1) % steps
    kit.quad(face.at(rim[k]![0], rim[k]![1], 0), face.at(rim[j]![0], rim[j]![1], 0), face.at(rim[j]![0], rim[j]![1], -0.05), face.at(rim[k]![0], rim[k]![1], -0.05), [0.3, 0.25, 0.12], SURF.iron, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, [disc[k]![0] * face.ax, disc[k]![1], disc[k]![0] * face.az])
  }
}

interface Oriel {
  face: number
  /** Middle along the face, width, bottom and top heights, and how far it stands out, metres. */
  a: number
  width: number
  v0: number
  v1: number
  depth: number
  block: Rect
}

/** An oriel on the door face of some Engadin houses: a bay window over two storeys. */
function orielFor(body: Body, hash: number, faces: FaceFrame[], clearance: number[]): Oriel | null {
  if (body.style !== WALL.engadin || mix(hash, 80) > 0.38 || body.w < 8) return null
  const f = body.doorFace
  if (clearance[2 + f]! < 1.6) return null
  const L = faces[f]!.length
  const cols = windowColumns(L, body.spacing)
  const sp = L / cols
  const doorCol = Math.floor(body.seed * cols)
  const width = Math.min(sp - 0.3, 2.6)
  const v1 = body.h - 0.45
  const v0 = Math.max(body.plinth + 2.7, v1 - 2 * body.fh + 0.2)
  if (width < 1.8 || v1 - v0 < 2.2 || cols < 2) return null
  for (let n = 0; n < cols; n++) {
    const col = (doorCol + 1 + Math.floor(mix(hash, 81) * (cols - 1)) + n) % cols
    if (col === doorCol) continue
    const a = (col + 0.5) * sp
    if (barnAt(body, f, a - width, L) || a - width / 2 < 0.5 || a + width / 2 > L - 0.5) continue
    return { face: f, a, width, v0, v1, depth: 0.78, block: { a0: a - width / 2 - 0.1, a1: a + width / 2 + 0.1, v0: v0 - 1.2, v1: body.h } }
  }
  return null
}

function drawOriel(kit: HouseKit, wall: FaceFrame, o: Oriel, body: Body, look: Look): void {
  const n = wall.normal
  const left = o.a - o.width / 2
  const right = o.a + o.width / 2
  const [lx, , lz] = wall.at(left, 0, -o.depth)
  const front = new FaceFrame(lx, lz, wall.ax, wall.az, o.width)
  const [sx, , sz] = wall.at(left, 0, 0)
  const leftSide = new FaceFrame(sx, sz, n[0], n[2], o.depth)
  const [rx, , rz] = wall.at(right, 0, -o.depth)
  const rightSide = new FaceFrame(rx, rz, -n[0], -n[2], o.depth)
  const storeys = Math.max(1, Math.round((o.v1 - o.v0) / body.fh))
  const tall = (o.v1 - o.v0) / storeys
  const glassH = Math.min(body.wh, tall - 0.75)
  for (const [face, glassW] of [[front, Math.min(o.width - 0.9, 1.0)], [leftSide, 0.32], [rightSide, 0.32]] as const) {
    const L = face.length
    const holes: Opening[] = []
    if (glassH > 0.4) {
      for (let s = 0; s < storeys; s++) {
        const up = o.v1 - (s + 0.5) * tall
        holes.push({
          door: false, lit: false, grille: false, lintel: false, bars: glassW > 0.45, shutters: false,
          a0: L / 2 - glassW / 2 - 0.06,
          a1: L / 2 + glassW / 2 + 0.06,
          v0: up - glassH / 2 - 0.06,
          v1: up + glassH / 2 + 0.06,
          shape: 'rect', depth: 0.16, splay: 0.06, sill: 0.06, frame: 'paint', band: 0.1, back: 'glass', revealKind: SURF.reveal,
          colors: { wall: body.wall, frame: body.wall, reveal: body.wall, back: lin(palette.coachWindow), sash: look.sash, shutter: look.shutter },
        })
      }
    }
    for (const piece of wallPieces([[0, o.v0], [L, o.v0], [L, o.v1], [0, o.v1]], holes.map(holeOf))) {
      kit.poly([face.at(piece.l0, piece.v0), face.at(piece.r0, piece.v0), face.at(piece.r1, piece.v1), face.at(piece.l1, piece.v1)], face.normal, body.wall, SURF.sgraffito, [[piece.l0, piece.v0], [piece.r0, piece.v0], [piece.r1, piece.v1], [piece.l1, piece.v1]], L)
    }
    for (const h of holes) drawOpening(kit, face, h)
  }
  // Corbel below, sloping back into the wall.
  const drop = 0.9
  kit.quad(wall.at(left, o.v0 - drop), wall.at(right, o.v0 - drop), wall.at(right, o.v0, -o.depth), wall.at(left, o.v0, -o.depth), body.wall, SURF.sgraffito, [[left, o.v0 - drop], [right, o.v0 - drop], [right, o.v0], [left, o.v0]], wall.length, [n[0], -1, n[2]])
  for (const [a, side] of [[left, -1], [right, 1]] as const) {
    kit.poly([wall.at(a, o.v0 - drop), wall.at(a, o.v0, -o.depth), wall.at(a, o.v0)], [wall.ax * side, 0, wall.az * side], body.wall, SURF.sgraffito, [[0, o.v0 - drop], [o.depth, o.v0], [0, o.v0]], wall.length)
  }
  // A small shingled roof leaning on the wall.
  const e = 0.12
  const top = o.v1 + 0.55
  const roof = lin(palette.shingle)
  const a0 = left - e
  const a1 = right + e
  kit.quad(wall.at(a0, o.v1, -o.depth - e), wall.at(a1, o.v1, -o.depth - e), wall.at(a1, top, 0), wall.at(a0, top, 0), roof, SURF.roof + ROOF.shingle, [[a0, o.depth + e], [a1, o.depth + e], [a1, 0], [a0, 0]], 0, [n[0], 2, n[2]])
  kit.quad(wall.at(a0, o.v1 - 0.06, -o.depth - e), wall.at(a1, o.v1 - 0.06, -o.depth - e), wall.at(a1, top - 0.06, 0), wall.at(a0, top - 0.06, 0), look.soffit, SURF.soffit, [[a0, 0], [a1, 0], [a1, 1], [a0, 1]], 0, [0, -1, 0])
  kit.quad(wall.at(a0, o.v1 - 0.06, -o.depth - e), wall.at(a1, o.v1 - 0.06, -o.depth - e), wall.at(a1, o.v1, -o.depth - e), wall.at(a0, o.v1, -o.depth - e), lin(palette.larchTimberDark), SURF.fascia, [[a0, 0], [a1, 0], [a1, 0.06], [a0, 0.06]], 0, n)
  for (const [a, side] of [[a0, -1], [a1, 1]] as const) {
    kit.poly([wall.at(a, o.v1 - 0.06, -o.depth - e), wall.at(a, top - 0.06, 0), wall.at(a, top, 0), wall.at(a, o.v1, -o.depth - e)], [wall.ax * side, 0, wall.az * side], lin(palette.larchTimberDark), SURF.fascia, [[0, 0], [1, 0], [1, 0.06], [0, 0.06]])
  }
}

/** The station's name on a board hung under the front edge of the platform canopy, readable from both sides. */
function drawHangingBoard(kit: HouseKit, face: FaceFrame, floor: number, name: string): void {
  const out = 2.4
  const [nx, , nz] = face.normal
  const v = floor + 2.5
  const front = new FaceFrame(face.ox + nx * out, face.oz + nz * out, face.ax, face.az, face.length)
  const back = new FaceFrame(face.ox + nx * out + face.ax * face.length, face.oz + nz * out + face.az * face.length, -face.ax, -face.az, face.length)
  drawNameBoard(kit, front, face.length / 2, v, name, 0.42)
  drawNameBoard(kit, back, face.length / 2, v, name, 0.42)
  const half = nameBoardWidth(name, 0.42) / 2 - 0.15
  for (const a of [face.length / 2 - half, face.length / 2 + half]) {
    wallBox(kit, face, { a0: a - 0.015, a1: a + 0.015, v0: v + 0.4, v1: floor + 3.08 }, out + 0.02, out - 0.02, [0.07, 0.11, 0.09], SURF.iron)
  }
}
