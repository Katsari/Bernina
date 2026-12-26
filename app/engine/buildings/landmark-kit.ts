/**
 * Drawing the landmark models with the house kit (`house-kit.ts`): walls of
 * rectangular blocks cut round real openings, stone footings and base
 * courses, cornices, pilasters, quoins, roofs, towers, domes, clocks and
 * raised letters. Every shape is written to one `HouseMesh` per landmark,
 * drawn by the house material.
 *
 * The landmark frame: x along the long axis of its OSM way, z to its right,
 * y up from the floor of the piece being built (`lift` above the landmark's
 * base), all in metres.
 */
import { FaceFrame, HouseKit, SURF, wallPieces, type RGB, type UV, type V3 } from './house-kit'
import { drawOpening, holeOf, wallBox, type Opening } from './house-openings'
import { drawRoof } from './house-roof'
import type { HouseMesh } from './house-mesh'
import { glyph, GLYPH_COLUMNS, GLYPH_ROWS } from './pixel-font'

export type Rect = readonly [x0: number, x1: number, z0: number, z1: number]

/** Wall faces of a block, numbered as the house kit numbers them. */
export const FACE = { pz: 0, nz: 1, px: 2, nx: 3 } as const
export type Face = (typeof FACE)[keyof typeof FACE]

export interface Colors {
  wall: RGB
  frame: RGB
  reveal: RGB
  /** Glass, door leaf or the dark of a belfry. */
  back: RGB
  sash: RGB
  shutter: RGB
}

export interface BlockSpec {
  rect: Rect
  /** Wall top, above the piece's floor. */
  eaves: number
  wall: RGB
  kind: number
  /** A base course of another stone up to this height; 0 for none. */
  base?: number
  baseColor?: RGB
  baseKind?: number
  /** Gable triangles on the x faces (ridge along x) or on the z faces, rising this much. */
  gable?: { along: 'x' | 'z'; rise: number }
  /** Openings per face, in that face's own `a` (see `along`). */
  openings?: Partial<Record<Face, Opening[]>>
  /** Faces left out, where another block stands against them. */
  hidden?: readonly Face[]
  seed?: number
}

export interface RoofOptions {
  rise: number
  /** Overhang at the eaves and at the gable ends, metres. */
  over: number
  /** 0 gable, 1 full hip with equal slopes on every side. */
  hip: number
  covering: number
  color: RGB
  soffit: RGB
  fascia: RGB
  timber?: boolean
  seed?: number
}

const FOOTING_OUT = 0.06

function shade(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k]
}

export class LandmarkKit {
  readonly kit: HouseKit
  /** Floor of the piece being built, above the landmark's base. */
  lift = 0
  /** Highest point drawn, above the landmark's base. */
  top = -Infinity
  private readonly c: number
  private readonly s: number

  /**
   * @param x World x of the landmark's centre.
   * @param y World height of the landmark's base.
   * @param angle Turn of the landmark's x axis from world +x toward +z, radians.
   */
  constructor(
    readonly mesh: HouseMesh,
    private readonly x: number,
    private readonly y: number,
    private readonly z: number,
    private readonly angle: number,
  ) {
    this.kit = new HouseKit(mesh)
    this.c = Math.cos(angle)
    this.s = Math.sin(angle)
    this.frame()
  }

  /** Sets the house numbers the material reads for what follows: eaves, base course and seed. */
  numbers(eaves: number, plinth: number, seed: number): void {
    this.mesh.setHouse({ x: this.x, z: this.z, eaves, plinth, seed })
  }

  /** Draws in the landmark frame of the current piece from here on. */
  frame(): void {
    this.kit.place(this.x, this.y + this.lift, this.z, this.angle)
  }

  /** Draws in a frame at landmark (lx, lz), turned `turn` radians further, until `frame()`. */
  private turned(lx: number, lz: number, turn: number): void {
    this.kit.place(this.x + this.c * lx - this.s * lz, this.y + this.lift, this.z + this.s * lx + this.c * lz, this.angle + turn)
  }

  private reach(y: number): void {
    if (y + this.lift > this.top) this.top = y + this.lift
  }

  /** Faces 0 to 3 of a rect: +z, -z, +x, -x. */
  faces([x0, x1, z0, z1]: Rect): FaceFrame[] {
    return [new FaceFrame(x0, z1, 1, 0, x1 - x0), new FaceFrame(x1, z0, -1, 0, x1 - x0), new FaceFrame(x1, z1, 0, -1, z1 - z0), new FaceFrame(x0, z0, 0, 1, z1 - z0)]
  }

  /** The `a` along face `face` of `rect` at landmark x (faces 0 and 1) or z (faces 2 and 3). */
  along(rect: Rect, face: Face, coord: number): number {
    const [x0, x1, z0, z1] = rect
    if (face === FACE.pz) return coord - x0
    if (face === FACE.nz) return x1 - coord
    if (face === FACE.px) return z1 - coord
    return coord - z0
  }

  /** A box in the piece frame. */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, rgb: RGB, kind: number, skip = '', w = 0): void {
    this.kit.box(x0, x1, y0, y1, z0, z1, rgb, kind, skip, w)
    this.reach(y1)
  }

  /** Rubble footings from `depth` below the floor up to it, a little proud. */
  footings(rects: readonly Rect[], depth: number, rgb: RGB): void {
    for (const [x0, x1, z0, z1] of rects) {
      const o = FOOTING_OUT
      this.kit.box(x0 - o, x1 + o, -depth, 0.02, z0 - o, z1 + o, rgb, SURF.rubble, 'b', 0)
    }
  }

  /** The walls of a block, cut round its openings, with a base course and gables. */
  block(spec: BlockSpec): void {
    const faces = this.faces(spec.rect)
    const base = spec.base ?? 0
    this.numbers(spec.eaves, base, spec.seed ?? 0.37)
    for (let f = 0 as Face; f < 4; f = (f + 1) as Face) {
      if (spec.hidden?.includes(f)) continue
      const face = faces[f]!
      const L = face.length
      const gable = spec.gable && ((spec.gable.along === 'x' && f >= 2) || (spec.gable.along === 'z' && f < 2)) ? spec.gable.rise : 0
      const outline: UV[] = gable > 0 ? [[0, 0], [L, 0], [L, spec.eaves], [L / 2, spec.eaves + gable], [0, spec.eaves]] : [[0, 0], [L, 0], [L, spec.eaves], [0, spec.eaves]]
      const openings = spec.openings?.[f] ?? []
      for (const piece of wallPieces(outline, openings.map(holeOf), base > 0 ? [base] : [])) {
        const low = (piece.v0 + piece.v1) / 2 < base
        const rgb = low ? (spec.baseColor ?? spec.wall) : spec.wall
        const kind = low ? (spec.baseKind ?? SURF.dressed) : spec.kind
        this.kit.poly(
          [face.at(piece.l0, piece.v0), face.at(piece.r0, piece.v0), face.at(piece.r1, piece.v1), face.at(piece.l1, piece.v1)],
          face.normal,
          rgb,
          kind,
          [[piece.l0, piece.v0], [piece.r0, piece.v0], [piece.r1, piece.v1], [piece.l1, piece.v1]],
          L,
        )
      }
      for (const o of openings) drawOpening(this.kit, face, o)
    }
    this.reach(spec.eaves + (spec.gable?.rise ?? 0))
  }

  /** A band round a rect standing `out` proud, from `y0` to `y1`: a cornice, string course or plinth. */
  band(rect: Rect, y0: number, y1: number, out: number, rgb: RGB, kind: number = SURF.dressed, skip: readonly Face[] = []): void {
    const [x0, x1, z0, z1] = rect
    for (let f = 0 as Face; f < 4; f = (f + 1) as Face) {
      if (skip.includes(f)) continue
      const face = this.faces(rect)[f]!
      wallBox(this.kit, face, { a0: -out, a1: face.length + out, v0: y0, v1: y1 }, out, 0, rgb, kind)
    }
    // Corner blocks fill the gap where two bands meet.
    for (const [cx, cz] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const) {
      this.kit.box(cx - out, cx + out, y0, y1, cz - out, cz + out, rgb, kind)
    }
    this.reach(y1)
  }

  /** A moulded cornice: a stepped profile of three bands under the eaves. */
  cornice(rect: Rect, y: number, out: number, rgb: RGB, skip: readonly Face[] = []): void {
    this.band(rect, y - 0.5, y - 0.36, out * 0.35, shade(rgb, 0.96), SURF.dressed, skip)
    this.band(rect, y - 0.36, y - 0.18, out * 0.6, rgb, SURF.dressed, skip)
    this.band(rect, y - 0.18, y, out, shade(rgb, 1.04), SURF.dressed, skip)
  }

  /** An upright strip on a face: pilaster, buttress or painted stripe. */
  pilaster(rect: Rect, face: Face, a: number, width: number, y0: number, y1: number, out: number, rgb: RGB, kind: number = SURF.dressed): void {
    wallBox(this.kit, this.faces(rect)[face]!, { a0: a - width / 2, a1: a + width / 2, v0: y0, v1: y1 }, out, 0, rgb, kind)
    this.reach(y1)
  }

  /** Dressed stone quoins on every corner of a rect, long and short in turn. */
  quoins(rect: Rect, y0: number, y1: number, rgb: RGB, course = 0.5): void {
    const faces = this.faces(rect)
    for (let y = y0, k = 0; y < y1 - 0.05; y += course, k++) {
      const top = Math.min(y + course - 0.03, y1)
      for (const face of faces) {
        const long = k % 2 === 0
        wallBox(this.kit, face, { a0: -0.03, a1: long ? 0.62 : 0.36, v0: y, v1: top }, 0.035, 0, shade(rgb, 0.94 + ((k * 7) % 5) * 0.03), SURF.dressed)
        wallBox(this.kit, face, { a0: face.length - (long ? 0.36 : 0.62), a1: face.length + 0.03, v0: y, v1: top }, 0.035, 0, shade(rgb, 0.94 + ((k * 3) % 5) * 0.03), SURF.dressed)
      }
    }
  }

  /** A roof over a rect, its ridge along `ridge`, by default the rect's longer side. */
  roof(rect: Rect, eaves: number, r: RoofOptions, ridge?: 'x' | 'z'): void {
    const [x0, x1, z0, z1] = rect
    const lx = x1 - x0
    const lz = z1 - z0
    const alongX = ridge ? ridge === 'x' : lx >= lz
    const length = (alongX ? lx : lz) + r.over * 2
    const width = (alongX ? lz : lx) + r.over * 2
    const drop = (r.over * r.rise) / ((alongX ? lz : lx) / 2)
    // A full hip pulls the ridge in by half the width, so every slope has the same pitch.
    const hip = Math.min(1, (r.hip * width) / length)
    if (alongX) this.turned(0, (z0 + z1) / 2, 0)
    else this.turned((x0 + x1) / 2, 0, Math.PI / 2)
    drawRoof(this.kit, {
      x: alongX ? (x0 + x1) / 2 : (z0 + z1) / 2,
      y: eaves - drop,
      length,
      rise: r.rise + drop,
      width,
      hip,
      covering: r.covering,
      seed: r.seed ?? 0.5,
      color: r.color,
      wallWidth: alongX ? lx : lz,
      wallDepth: alongX ? lz : lx,
      timber: r.timber ?? false,
      soffit: r.soffit,
      fascia: r.fascia,
    })
    this.frame()
    this.reach(eaves + r.rise)
  }

  /** A pyramid or spire over a square, from `y` up by `rise`, `over` beyond the walls. */
  spire(cx: number, cz: number, half: number, y: number, rise: number, over: number, r: Omit<RoofOptions, 'rise' | 'over' | 'hip'>): void {
    this.roof([cx - half, cx + half, cz - half, cz + half], y, { ...r, rise, over, hip: 1 })
  }

  /**
   * A surface of revolution round (cx, cz): `profile` is [radius, y] from
   * the bottom up; a radius of 0 closes it to a point. Faces point outward.
   */
  lathe(cx: number, cz: number, profile: readonly (readonly [number, number])[], sides: number, rgb: RGB, kind: number, w = 0): void {
    const p = (r: number, a: number, y: number): V3 => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r]
    let slant = 0
    for (let k = profile.length - 1; k > 0; k--) {
      const [r0, y0] = profile[k - 1]!
      const [r1, y1] = profile[k]!
      const step = Math.hypot(r1 - r0, y1 - y0)
      for (let i = 0; i < sides; i++) {
        const a0 = ((i + 0.5) / sides) * Math.PI * 2
        const a1 = ((i + 1.5) / sides) * Math.PI * 2
        const am = (a0 + a1) / 2
        const ny = r0 - r1
        const nr = y1 - y0
        const n: V3 = [Math.cos(am) * nr, ny, Math.sin(am) * nr]
        const arc0 = a0 * Math.max(r0, r1)
        const arc1 = a1 * Math.max(r0, r1)
        this.kit.poly([p(r0, a0, y0), p(r0, a1, y0), p(r1, a1, y1), p(r1, a0, y1)], n, rgb, kind, [[arc0, slant + step], [arc1, slant + step], [arc1, slant], [arc0, slant]], w)
      }
      slant += step
      this.reach(y1)
    }
  }

  /** Upright walls round a convex outline from `y0` to `y1`, with a flat top. */
  prism(outline: readonly (readonly [number, number])[], y0: number, y1: number, rgb: RGB, kind: number, cap = true): void {
    let run = 0
    for (let i = 0; i < outline.length; i++) {
      const [ax, az] = outline[i]!
      const [bx, bz] = outline[(i + 1) % outline.length]!
      const l = Math.hypot(bx - ax, bz - az)
      // Outlines in the order of `ring` face outward with this normal.
      const n: V3 = [bz - az, 0, ax - bx]
      this.kit.poly([[ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az]], n, rgb, kind, [[0, y0], [l, y0], [l, y1], [0, y1]], l)
      run += l
    }
    if (cap) this.kit.poly(outline.map(([x, z]) => [x, y1, z] as V3), [0, 1, 0], rgb, kind, outline.map(([x, z]) => [x, z] as UV))
    this.reach(y1)
  }

  ring(cx: number, cz: number, r: number, sides: number): [number, number][] {
    return Array.from({ length: sides }, (_, i) => {
      const a = ((i + 0.5) / sides) * Math.PI * 2
      return [cx + Math.cos(a) * r, cz + Math.sin(a) * r] as [number, number]
    })
  }

  /** A clock face with a dark iron rim, `r` metres across the dial. */
  clock(rect: Rect, face: Face, a: number, v: number, r: number, rim: RGB = [0.04, 0.04, 0.045]): void {
    const f = this.faces(rect)[face]!
    const steps = 20
    const dial: UV[] = []
    const unit: UV[] = []
    for (let k = 0; k < steps; k++) {
      const t = (k / steps) * Math.PI * 2
      dial.push([a + Math.cos(t) * r, v + Math.sin(t) * r])
      unit.push([Math.cos(t), Math.sin(t)])
    }
    this.kit.poly(dial.map((p) => f.at(p[0], p[1], -0.07)), f.normal, [0.86, 0.84, 0.79], SURF.clock, unit)
    for (let k = 0; k < steps; k++) {
      const j = (k + 1) % steps
      const out = (p: UV, depth: number, grow: number): V3 => f.at(a + (p[0] - a) * grow, v + (p[1] - v) * grow, depth)
      this.kit.quad(out(dial[k]!, -0.07, 1), out(dial[j]!, -0.07, 1), out(dial[j]!, -0.07, 1.1), out(dial[k]!, -0.07, 1.1), rim, SURF.iron, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, f.normal)
      this.kit.quad(out(dial[k]!, 0, 1.1), out(dial[j]!, 0, 1.1), out(dial[j]!, -0.07, 1.1), out(dial[k]!, -0.07, 1.1), rim, SURF.iron, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, [unit[k]![0] * f.ax, unit[k]![1], unit[k]![0] * f.az])
    }
  }

  /** Raised letters on a face of a rect; see `drawLetters`. */
  letters(rect: Rect, face: Face, a: number, v: number, text: string, height: number, rgb: RGB, out = 0.04, front = 0): void {
    drawLetters(this.kit, this.faces(rect)[face]!, a, v, text, height, rgb, out, front)
  }

  /** An enamel name board on a face of a rect; see `drawNameBoard`. */
  nameBoard(rect: Rect, face: Face, a: number, v: number, name: string, height = 0.55): void {
    drawNameBoard(this.kit, this.faces(rect)[face]!, a, v, name, height)
  }
}

/**
 * Raised letters on a wall face, centred on `a` with their foot at `v`, each
 * `height` metres tall, from `front` to `front + out` metres proud of the wall.
 */
export function drawLetters(kit: HouseKit, f: FaceFrame, a: number, v: number, text: string, height: number, rgb: RGB, out = 0.04, front = 0): void {
  const cell = height / GLYPH_ROWS
  const advance = cell * (GLYPH_COLUMNS + 1)
  const width = text.length * advance - cell
  let left = a - width / 2
  for (const ch of text) {
    const rows = glyph(ch)
    for (let r = 0; r < GLYPH_ROWS; r++) {
      // Runs of set pixels in a row become one bar.
      let c = 0
      while (c < GLYPH_COLUMNS) {
        if (!(rows[r]! & (1 << (GLYPH_COLUMNS - 1 - c)))) {
          c++
          continue
        }
        let e = c
        while (e < GLYPH_COLUMNS && rows[r]! & (1 << (GLYPH_COLUMNS - 1 - e))) e++
        const top = v + (GLYPH_ROWS - r) * cell
        wallBox(kit, f, { a0: left + c * cell, a1: left + e * cell, v0: top - cell, v1: top }, front + out, front, rgb, SURF.sash)
        c = e
      }
    }
    left += advance
  }
}

/**
 * An RhB enamel name board on a wall face: a dark blue plate with a white
 * rim, the name in white capitals and the red RhB mark at its left end,
 * `height` metres tall with its foot at `v`, centred on `a`.
 */
export function drawNameBoard(kit: HouseKit, f: FaceFrame, a: number, v: number, name: string, height = 0.55): void {
  const text = name.toUpperCase()
  const letter = height * 0.5
  const width = text.length * (letter / GLYPH_ROWS) * (GLYPH_COLUMNS + 1) + height * 2.2
  const a0 = a - width / 2
  const a1 = a + width / 2
  wallBox(kit, f, { a0, a1, v0: v, v1: v + height }, 0.06, 0, [0.85, 0.85, 0.83], SURF.sash)
  wallBox(kit, f, { a0: a0 + 0.03, a1: a1 - 0.03, v0: v + 0.03, v1: v + height - 0.03 }, 0.07, 0.06, [0.012, 0.035, 0.12], SURF.sash)
  wallBox(kit, f, { a0: a0 + 0.08, a1: a0 + 0.08 + height * 1.1, v0: v + height * 0.2, v1: v + height * 0.8 }, 0.075, 0.07, [0.6, 0.02, 0.025], SURF.sash)
  drawLetters(kit, f, (a0 + 0.08 + height * 1.1 + a1) / 2, v + (height - letter) / 2, text, letter, [0.9, 0.9, 0.88], 0.01, 0.07)
}

/** Width of the board `drawNameBoard` makes for `name`, metres. */
export function nameBoardWidth(name: string, height = 0.55): number {
  return name.length * ((height * 0.5) / GLYPH_ROWS) * (GLYPH_COLUMNS + 1) + height * 2.2
}

/** A window with a stone or painted frame, glass behind a sash, and shutters when given colours say so. */
export function windowAt(c: Colors, a: number, sill: number, w: number, h: number, extra: Partial<Opening> = {}): Opening {
  return {
    a0: a - w / 2,
    a1: a + w / 2,
    v0: sill,
    v1: sill + h,
    shape: 'rect',
    door: false,
    depth: 0.32,
    splay: 0.03,
    sill: 0.03,
    frame: 'stone',
    band: 0.12,
    back: 'glass',
    lit: false,
    shutters: false,
    grille: false,
    lintel: false,
    bars: w > 0.5,
    revealKind: SURF.reveal,
    colors: c,
    ...extra,
  }
}

/** A door from the floor, its leaf of planks unless `extra` says otherwise. */
export function doorAt(c: Colors, a: number, w: number, h: number, extra: Partial<Opening> = {}): Opening {
  return windowAt(c, a, 0, w, h, { door: true, back: 'wood', sill: 0, depth: 0.4, bars: false, ...extra })
}

/** Openings spaced evenly from `a0` to `a1`. */
export function row(n: number, a0: number, a1: number, make: (a: number, k: number) => Opening): Opening[] {
  return Array.from({ length: n }, (_, k) => make(a0 + ((k + 0.5) * (a1 - a0)) / n, k))
}
