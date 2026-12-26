// A seat is built once per kind and handle side, then instanced. Local frame:
// the backrest foot at z = 0, the passenger facing +z, x across the seat
// from its middle, y up from the floor, metres.
import { BufferGeometry, CatmullRomCurve3, Matrix4, Vector2, Vector3 } from 'three'
import { SURFACE } from './surfaces'
import { palette } from '../../palette'
import { Pieces, profileSlab, roundedSlab } from './pieces'
import { seatDepth, seatTop, type SeatKind } from './plans'

interface Style {
  width: number
  cushion: number
  top: number
  depth: number
  recline: number
  fabric: number
  surface: number
  shell: number
  cover: boolean
  /** A separate dark head roll over the backrest, as on the Allegra's seats. */
  roll: boolean
  /** The aisle grab: a chrome loop, or a grey handle moulded into the shell. */
  loop: boolean
  /** Wings at the head, as on first class seats. */
  wings: boolean
  legs: boolean
}

const STYLES: Record<SeatKind, Style> = {
  second: { width: 0.47, cushion: 0.45, top: seatTop('second'), depth: seatDepth('second'), recline: 0.1, fabric: palette.seatBlue, surface: SURFACE.fabric, shell: palette.seatShell, cover: false, roll: true, loop: false, wings: false, legs: true },
  first: { width: 0.56, cushion: 0.45, top: seatTop('first'), depth: seatDepth('first'), recline: 0.12, fabric: palette.seatLeather, surface: SURFACE.leather, shell: palette.seatShell, cover: true, roll: false, loop: false, wings: true, legs: true },
  regional: { width: 0.47, cushion: 0.45, top: seatTop('regional'), depth: seatDepth('regional'), recline: 0.1, fabric: palette.seatBlue, surface: SURFACE.striped, shell: palette.panoramaSeat, cover: false, roll: false, loop: true, wings: false, legs: true },
  'panorama-second': { width: 0.47, cushion: 0.45, top: seatTop('panorama-second'), depth: seatDepth('panorama-second'), recline: 0.1, fabric: palette.panoramaSeat, surface: SURFACE.leather, shell: palette.seatShell, cover: true, roll: false, loop: true, wings: false, legs: true },
  'panorama-first': { width: 0.56, cushion: 0.45, top: seatTop('panorama-first'), depth: seatDepth('panorama-first'), recline: 0.12, fabric: palette.panoramaSeat, surface: SURFACE.leather, shell: palette.seatShell, cover: true, roll: false, loop: false, wings: true, legs: true },
  folding: { width: 0.46, cushion: 0.47, top: seatTop('folding'), depth: seatDepth('folding'), recline: 0, fabric: palette.seatBlue, surface: SURFACE.fabric, shell: palette.interiorTrim, cover: false, roll: false, loop: false, wings: false, legs: false },
}

/** A smooth closed loop through control points (z, y), counter-clockwise. */
function smoothLoop(controls: readonly (readonly [number, number])[], samples: number): Vector2[] {
  const curve = new CatmullRomCurve3(controls.map(([z, y]) => new Vector3(z, y, 0)), true, 'centripetal')
  return curve.getSpacedPoints(samples).slice(0, samples).map((p) => new Vector2(p.x, p.y))
}

/** Shears z by height over the cushion, so the backrest leans back from its foot. */
function reclineMatrix(style: Style): Matrix4 {
  const lean = -style.recline / (style.top - style.cushion)
  return new Matrix4().set(1, 0, 0, 0, 0, 1, 0, 0, 0, lean, 1, -lean * style.cushion, 0, 0, 0, 1)
}

/**
 * `handle` puts the chrome grab loop and the aisle armrest on the +x or -x
 * side; 0 is a window seat, with an armrest by the window only in first class.
 */
export function buildSeat(kind: SeatKind, handle: -1 | 0 | 1): BufferGeometry {
  const s = STYLES[kind]
  const p = new Pieces()
  const half = s.width / 2
  const h = s.cushion
  const d = s.depth - 0.14
  const recline = reclineMatrix(s)

  // Cushion: a soft front roll, a slight dish, thicker at the front.
  p.surface = s.surface
  const cushion = smoothLoop(
    [
      [0.1, h - 0.13],
      [d - 0.02, h - 0.12],
      [d + 0.1, h - 0.1],
      [d + 0.13, h - 0.04],
      [d + 0.09, h + 0.01],
      [d - 0.08, h - 0.005],
      [0.3, h - 0.015],
      [0.14, h],
      [0.1, h - 0.05],
    ],
    16,
  )
  p.addRound(profileSlab(cushion, half - 0.012, 0.035), s.fabric)

  // Backrest: lumbar bulge, shoulder, head roll.
  const top = s.top
  const back = smoothLoop(
    [
      [0.02, h - 0.06],
      [0.14, h - 0.02],
      [0.19, h + 0.2],
      [0.15, h + 0.42],
      [0.14, top - 0.22],
      [0.18, top - 0.1],
      [0.13, top - 0.005],
      [0.04, top],
      [0.0, top - 0.1],
      [-0.005, h + 0.3],
    ],
    20,
  )
  const backGeometry = profileSlab(back, half - 0.01, 0.04)
  backGeometry.applyMatrix4(recline)
  p.addRound(backGeometry, s.fabric)

  // The hard shell round the back, with a lip standing proud of the fabric at the sides and top.
  p.surface = SURFACE.plain
  const shell = smoothLoop(
    [
      [-0.035, h - 0.08],
      [0.03, h - 0.07],
      [0.02, top - 0.04],
      [0.07, top + 0.012],
      [-0.01, top + 0.016],
      [-0.045, top - 0.05],
    ],
    12,
  )
  const shellGeometry = profileSlab(shell, half, 0.03)
  shellGeometry.applyMatrix4(recline)
  p.addRound(shellGeometry, s.shell)

  if (s.wings) {
    for (const side of [-1, 1]) {
      const wing = roundedSlab(0.03, top - 0.34, top - 0.04, 0.02, 0.2, 0.025)
      wing.translate(side * (half - 0.035), 0, 0)
      wing.applyMatrix4(recline)
      p.surface = s.surface
      p.addRound(wing, s.fabric)
      p.surface = SURFACE.plain
    }
  }

  if (s.roll) {
    // A dark head roll sitting on the backrest, wider than the cloth below it.
    const roll = smoothLoop(
      [
        [0.03, top - 0.25],
        [0.2, top - 0.23],
        [0.215, top - 0.1],
        [0.17, top + 0.01],
        [0.04, top + 0.015],
        [0.0, top - 0.1],
      ],
      10,
    )
    const head = profileSlab(roll, half - 0.005, 0.045)
    head.applyMatrix4(recline)
    p.addRound(head, palette.panoramaSeat)
  }

  if (s.cover) {
    // The cloth hangs over the head roll front and folds over the top.
    const cover = smoothLoop(
      [
        [0.13, top - 0.26],
        [0.2, top - 0.1],
        [0.145, top + 0.01],
        [0.04, top + 0.018],
        [0.03, top - 0.01],
        [0.125, top - 0.06],
        [0.15, top - 0.12],
        [0.118, top - 0.25],
      ],
      12,
    )
    const cloth = profileSlab(cover, half * 0.62, 0.008)
    cloth.applyMatrix4(recline)
    p.addRound(cloth, palette.headrestCover)
    // A small sun logo on the cloth's front.
    const logo = new Matrix4().makeTranslation(-half * 0.35, top - 0.1, 0.205)
    logo.premultiply(recline)
    p.box(-0.018, 0.018, -0.018, 0.018, 0, 0.004, palette.larchOrange, logo)
  }

  // Armrests: on the aisle side, and on both sides in first class.
  const arms: number[] = []
  if (handle !== 0) arms.push(handle)
  if (s.wings) for (const side of [-1, 1]) if (!arms.includes(side)) arms.push(side)
  for (const side of arms) {
    const arm = roundedSlab(0.028, h + 0.17, h + 0.225, 0.1, d + 0.04, 0.024)
    arm.translate(side * (half + 0.012), 0, 0)
    p.addRound(arm, s.shell)
    const x = side * (half + 0.012)
    p.box(x - 0.018, x + 0.018, h - 0.05, h + 0.18, d - 0.06, d - 0.01, s.shell)
  }

  if (handle !== 0 && !s.loop && kind !== 'folding') {
    // A grey handle moulded into the shell's aisle edge, below the head roll.
    const x = handle * (half + 0.01)
    const grip = new Pieces()
    grip.tube([[x, top - 0.36, 0.02], [x + handle * 0.035, top - 0.3, 0.0], [x + handle * 0.035, top - 0.14, 0.0], [x, top - 0.08, 0.02]], 0.014, palette.interiorPanel, 6)
    const geometry = grip.build()
    geometry.applyMatrix4(recline)
    p.addRound(geometry, palette.interiorPanel)
  }

  if (handle !== 0 && s.loop && kind !== 'folding') {
    // The chrome loop at the back's aisle corner, for a hand walking down the aisle.
    const x0 = handle * (half - 0.2)
    const x1 = handle * (half - 0.015)
    const z = -0.02
    const loop: number[][] = [
      [x0, top - 0.03, z],
      [x0, top + 0.05, z - 0.005],
      [(x0 * 2 + x1) / 3, top + 0.085, z - 0.01],
      [(x0 + x1 * 2) / 3, top + 0.085, z - 0.01],
      [x1, top + 0.04, z - 0.005],
      [x1, top - 0.12, z],
    ]
    const tube = new Pieces()
    tube.tube(loop, 0.012, palette.interiorChrome, 6)
    const geometry = tube.build()
    geometry.applyMatrix4(recline)
    p.addRound(geometry, palette.interiorChrome)
  }

  if (s.legs) {
    // The seat frame: a pan under the cushion and a slanted leg on the aisle side.
    p.addRound(roundedSlab(half - 0.04, h - 0.2, h - 0.12, 0.06, d, 0.03), s.shell)
    const legX = handle !== 0 ? handle * (half - 0.08) : 0
    const leg = new Pieces()
    leg.tube([[legX, 0.02, d - 0.14], [legX, h * 0.5, d - 0.1], [legX, h - 0.16, d - 0.1]], 0.022, palette.interiorTrim, 6)
    p.merge(leg)
    p.box(legX - 0.06, legX + 0.06, 0, 0.012, d - 0.2, d - 0.08, palette.interiorTrim)
  } else {
    // A folding seat hangs from a plate on the wall behind it.
    p.addRound(roundedSlab(half - 0.02, h - 0.3, top + 0.02, -0.03, 0.0, 0.015), s.shell)
    for (const side of [-1, 1]) p.addRound(roundedSlab(0.015, h - 0.2, h - 0.08, 0.0, d, 0.01).translate(side * (half - 0.03), 0, 0), s.shell)
  }
  return p.build()
}

/**
 * The seat as seen through a window from outside: the same outline and
 * colours in four blocks, a cushion, a leaning back, the head and the shell's
 * back, about 50 triangles. Added to `p` at `matrix`.
 */
export function addLiteSeat(p: Pieces, kind: SeatKind, matrix: Matrix4): void {
  const s = STYLES[kind]
  const half = s.width / 2 - 0.01
  const h = s.cushion
  const lean = reclineMatrix(s)
  const back = new Matrix4().multiplyMatrices(matrix, lean)
  const head = s.cover ? palette.headrestCover : s.roll ? palette.panoramaSeat : s.fabric
  if (s.legs) p.box(-half + 0.04, half - 0.04, h - 0.2, h - 0.12, 0.08, s.depth - 0.14, s.shell, matrix)
  p.box(-half, half, h - 0.12, h, 0.08, s.depth - 0.01, s.fabric, matrix)
  p.box(-half, half, h - 0.06, s.top - 0.24, 0.0, 0.16, s.fabric, back)
  p.box(-half, half, s.top - 0.24, s.top, 0.0, 0.17, head, back)
  p.box(-half - 0.01, half + 0.01, h - 0.08, s.top + 0.012, -0.045, 0.0, s.shell, back)
}

/** How many triangles one seat of each kind costs, for the budget test. */
export function seatTriangles(kind: SeatKind, handle: -1 | 0 | 1): number {
  const g = buildSeat(kind, handle)
  const n = g.getAttribute('position').count / 3
  g.dispose()
  return n
}

