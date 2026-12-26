/**
 * Where every feather card goes: the wing's leading edge and lesser coverts
 * as one lofted surface, then primaries, secondaries, tertials, the covert
 * rows, scapulars, alula, tail and tail coverts, the golden hackles of the
 * nape, the flank feathers and the trousers. Each card is fixed to the
 * joint that carries it, so a pose moves it without bending it.
 *
 * `detail` 2 is the near model, 1 the follow distance, 0 far away. Far
 * away the primaries lose their notches and widen, so the slots between
 * the "fingers" close before they would be thinner than a pixel.
 */
import { EAGLE } from './anatomy'
import { writeFeather, type FeatherBend, type FeatherShape } from './feather-card'
import { hash01, type MeshWriter, type Skin } from './mesh-writer'
import { PRIMARY_BIND_ANGLE, SIDES, SKELETON, TERTIALS, WING, featherBindDirection, jointIndex, rectrixBindAngle, secondaryBindAngle, sideName, tertialBindAngle, tertialRoot, type Side } from './skeleton'
import { SURFACE } from './surfaces'
import { DEG, normalize, type Vec3 } from './vec'

export type Detail = 0 | 1 | 2

/** Share of a secondary's length over which its root rides with the covert shell; a tertial, close against the body, rides with it all along. */
const ROOT_REACH = 0.9
const TERTIAL_REACH = 1.3

const UP: Vec3 = [0, 1, 0]

function shape(partial: Partial<FeatherShape> & Pick<FeatherShape, 'length' | 'width'>): FeatherShape {
  return { leadShare: 0.5, tip: 'round', tipStart: 0.7, quill: 0.06, notch: 0, notchAt: 0.6, finger: 1, ...partial }
}

function bend(partial: Partial<FeatherBend> = {}): FeatherBend {
  return { droop: 0, cup: 0.002, twist: 0, sweep: 0, lean: 0.06, ...partial }
}

/** Skin weights for a point on the wing at `x` metres out from the midline: shoulder, arm, hand and digit blended near their joints. */
function wingSkin(side: Side, x: number): Skin {
  const s = sideName(side)
  const stops: [number, string][] = [
    [0.035, 'chest'], [WING.shoulderX + 0.01, `shoulder${s}`], [WING.humerusX + 0.03, `humerus${s}`],
    [WING.elbowX - 0.012, `humerus${s}`], [WING.elbowX + 0.025, `ulna${s}`], [WING.wristX - 0.045, `ulna${s}`],
    [WING.wristX + 0.05, `hand${s}`], [WING.digitX - 0.006, `hand${s}`], [WING.digitX + 0.012, `digit${s}`],
  ]
  if (x <= stops[0]![0]) return [[jointIndex(stops[0]![1]), 1]]
  for (let i = 1; i < stops.length; i++) {
    const [x1, j1] = stops[i]!
    if (x <= x1) {
      const [x0, j0] = stops[i - 1]!
      const t = (x - x0) / (x1 - x0)
      return j0 === j1 ? [[jointIndex(j1), 1]] : [[jointIndex(j0), 1 - t], [jointIndex(j1), t]]
    }
  }
  return [[jointIndex(stops[stops.length - 1]![1]), 1]]
}

/** The flight feathers of one wing ordered out from the body, by their roots' distance from the midline. */
export function featherRoots(side: Side): { x: number; joint: number }[] {
  return SKELETON.map((joint, i) => ({ joint, i }))
    .filter(({ joint }) => joint.side === side && (joint.group === 'tertial' || joint.group === 'secondary' || joint.group === 'primary'))
    .map(({ joint, i }) => ({ x: Math.abs(joint.head[0]), joint: i }))
    .sort((a, b) => a.x - b.x)
}

/** The two flight feathers whose roots bracket `x`, blended by distance. */
function featherSkin(roots: { x: number; joint: number }[], x: number): [number, number][] {
  if (x <= roots[0]!.x) return [[roots[0]!.joint, 1]]
  for (let i = 1; i < roots.length; i++) {
    if (x <= roots[i]!.x) {
      const t = (x - roots[i - 1]!.x) / (roots[i]!.x - roots[i - 1]!.x)
      return [[roots[i - 1]!.joint, 1 - t], [roots[i]!.joint, t]]
    }
  }
  return [[roots[roots.length - 1]!.joint, 1]]
}

function smoothstep01(t: number): number {
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}

/**
 * Skin for a point on the wing's upper surface `x` metres out and
 * `chordShare` of the way from the leading edge back. Out from the shoulder
 * the surface rides mostly on the flight feathers under it, so a folded wing
 * lies flat on the flank instead of following the arm's zigzag and twist.
 */
export function wingSurfaceSkin(side: Side, roots: { x: number; joint: number }[], x: number, chordShare: number): [number, number][] {
  const s = sideName(side)
  // The front of the wing is a skin fold (the propatagium) stretched straight from the shoulder to the wrist, across the elbow's angle: folded, it fills the wing's front down to the chest. So the leading part rides on the shoulder and the hand, by its place between them, not on the arm bones.
  const span = Math.min(1, Math.max(0, (x - WING.shoulderX) / (WING.wristX - WING.shoulderX)))
  const front = 1 - smoothstep01((chordShare - 0.08) / 0.4)
  const propatagium: [number, number][] = [[jointIndex(`shoulder${s}`), 1 - span], [jointIndex(`hand${s}`), span]]
  // Toward the back edge the surface rides on the flight feathers so it lies flat; past the wrist the hand folds 160 degrees, so there everything follows the feathers.
  const handward = Math.min(1, Math.max(0, (x - (WING.wristX - 0.01)) / 0.04))
  const rear = smoothstep01((chordShare - 0.12) / 0.6)
  const onFeathers = Math.min(1, rear * 0.95 + handward) * smoothstep01((x - 0.06) / 0.14)
  const onFront = front * (1 - handward) * (1 - onFeathers)
  const onBones = Math.max(0, 1 - onFeathers - onFront)
  return [
    ...wingSkin(side, x).map(([j, w]): [number, number] => [j, w * onBones]),
    ...propatagium.map(([j, w]): [number, number] => [j, w * onFront]),
    ...featherSkin(roots, x).map(([j, w]): [number, number] => [j, w * onFeathers]),
  ]
}

/** The shell's chord at `x` metres out: how far its leading edge reaches in front of the wing's line and its trailing edge behind it, metres. */
export function shellChord(x: number): { front: number; back: number } {
  const x0 = 0.03
  const arm = Math.min(1, (x - x0) / (WING.wristX - x0))
  const hand = Math.max(0, (x - WING.wristX) / (WING.tipX - WING.wristX))
  // Near the body the leading edge tucks in, so the shell never reaches past the chest into the neck.
  const front = (0.036 - 0.01 * arm - 0.018 * hand + 0.005 * Math.exp(-(((x - WING.elbowX) / 0.08) ** 2))) * smoothstep01((x - 0.05) / 0.09) - 0.02 * (1 - smoothstep01((x - 0.05) / 0.09))
  // Back over the covert rows to well behind the flight feathers' roots: the coverts are drawn on this surface, not as cards.
  const back = 0.2 - 0.05 * arm - 0.08 * hand
  return { front, back }
}

/**
 * Skin for a flight feather's card: near its root it rides with the covert
 * shell over it, fading to the feather's own joint by `reach` of its
 * length, so the root stays under the coverts whatever the arm does and the
 * feather flexes a little toward its stiff tip.
 */
function rootSkin(side: Side, roots: { x: number; joint: number }[], joint: number, reach: number): (u: number, position: Vec3) => Skin {
  return (u, position) => {
    const w = 1 - smoothstep01(u / reach)
    if (w <= 0) return [[joint, 1]]
    const x = Math.abs(position[0])
    const { front, back } = shellChord(x)
    const chordShare = Math.min(1, Math.max(0, (WING.z + front - position[2]) / (front + back)))
    const merged = new Map<number, number>([[joint, 1 - w]])
    for (const [j, weight] of wingSurfaceSkin(side, roots, x, chordShare)) merged.set(j, (merged.get(j) ?? 0) + weight * w)
    return [...merged.entries()]
  }
}

/** Height of the shell's upper side at `x` out and `chordShare` back from its leading edge, bind frame, metres. */
function shellTop(x: number, chordShare: number): number {
  const arm = Math.min(1, (x - 0.03) / (WING.wristX - 0.03))
  const thick = 0.034 - 0.016 * arm
  const c = Math.min(1, Math.max(0, chordShare))
  return WING.y + 0.004 + 0.3 * thick * Math.sin(Math.PI * c) + 0.5 * thick * (1 - c) ** 1.1 * Math.sqrt(Math.max(0, Math.sin(Math.PI * Math.min(1, c * 1.02 + 0.0001))))
}

/**
 * Greater coverts over the arm as real cards along the shell's trailing
 * edge: each rounded tip lies over the secondaries' roots, so the folded
 * wing's lower edge is a row of overlapping, pale-edged feathers instead of
 * the shell's straight end. They ride the shell and grow out only as the
 * wing folds: on the open wing the shell's painted greater coverts show,
 * and the cards would only draw every pixel twice.
 */
function writeGreaterCoverts(writer: MeshWriter, side: Side, detail: Detail): void {
  const roots = featherRoots(side)
  const count = detail === 2 ? 16 : 9
  for (let k = 0; k < count; k++) {
    const t = (k + 0.5) / count
    const x = 0.075 + t * (WING.wristX - 0.035 - 0.075)
    const r = hash01(k, 71 + side)
    const { front, back } = shellChord(x)
    const startShare = 0.62 + 0.06 * r
    const root: Vec3 = [side * x, shellTop(x, startShare) + 0.0015, WING.z + front - (front + back) * startShare]
    const length = (0.07 + 0.02 * Math.sin(Math.PI * t)) * (0.9 + 0.2 * r)
    const along = (u: number) => Math.min(1, startShare + (u * length) / (front + back))
    writeFeather(writer,
      shape({ length, width: 0.045 + 0.01 * Math.sin(Math.PI * t), leadShare: 0.45, tipStart: 0.5, quill: 0.03 }),
      bend({ droop: 0.004, cup: 0.003, twist: (r - 0.5) * 0.1, lean: 0.03 }),
      { root, axis: featherBindDirection(side, 86 + (r - 0.5) * 8), up: UP, hand: side, shadeAs: UP },
      {
        surface: SURFACE.covert, seed: hash01(k, 73 + side), share: 0.97, skin: [],
        skinAt: (u, position) => wingSurfaceSkin(side, roots, Math.abs(position[0]), along(u)),
        foldAt: () => 1,
        foldedOnly: true,
      }, detail)
  }
}

/**
 * The wing's leading edge and its blanket of lesser coverts as one airfoil
 * loft along the span, from inside the body to the digit tip.
 */
function writeWingBase(writer: MeshWriter, side: Side, detail: Detail): void {
  const spans = detail === 2 ? 36 : detail === 1 ? 16 : 7
  const around = detail === 2 ? 24 : detail === 1 ? 12 : 6
  const x0 = 0.03
  // The surface ends just past the wrist; the hand's coverts are cards (above).
  const x1 = WING.wristX + 0.035
  const roots = featherRoots(side)
  writer.grid(spans + 1, around, (r, c) => {
    const t = r / spans
    const x = x0 + (x1 - x0) * t
    const arm = Math.min(1, (x - x0) / (WING.wristX - x0))
    const hand = Math.max(0, (x - WING.wristX) / (WING.tipX - WING.wristX))
    // Chord from the leading edge back over the flight feathers' roots; thick over the arm, thin over the hand.
    const chord = shellChord(x)
    // The end rounds off under the carpal coverts instead of stopping in a straight cut.
    const close = Math.sqrt(Math.max(0.04, 1 - ((x - (x1 - 0.03)) / 0.03) ** 2 * (x > x1 - 0.03 ? 1 : 0)))
    const front = chord.front * close
    const back = chord.back * close
    const thick = (0.034 - 0.016 * arm - 0.012 * hand) * close
    const a = (c / around) * Math.PI * 2
    // A round leading edge that thins to a sharp trailing edge, upper side domed more than the lower.
    const chordShare = (1 - Math.cos(a)) / 2
    const z = WING.z + front - (front + back) * chordShare
    const camber = 0.3 * thick * Math.sin(Math.PI * chordShare)
    const half = 0.5 * thick * (1 - chordShare) ** 1.1 * Math.sqrt(Math.max(0, Math.sin(Math.PI * Math.min(1, chordShare * 1.02 + 0.0001)))) * (Math.sin(a) >= 0 ? 1 : 0.7)
    const y = WING.y + 0.004 + camber + Math.sign(Math.sin(a)) * half
    const blend = 1 - Math.min(1, (x - x0) / 0.04)
    const skin = wingSurfaceSkin(side, roots, x, chordShare)
    return {
      position: [side * x, y - blend * 0.01, z] as Vec3,
      skin,
      surface: [SURFACE.wingBase, hash01(r, side), 0, hand],
      // The thin back edge wears the upper side's paint on both faces, so its underside never shows as a dark rim from above.
      uv: [x, (front + back) * chordShare * (Math.sin(a) >= 0 || chordShare > 0.8 ? 1 : -1), hand],
      fold: 1,
    }
  }, { wrap: true, flip: side < 0 })
}

function writeWing(writer: MeshWriter, side: Side, detail: Detail): void {
  const s = sideName(side)
  writeWingBase(writer, side, detail)
  if (detail > 0) writeGreaterCoverts(writer, side, detail)
  const roots = featherRoots(side)
  const far = detail === 0
  // Primaries: narrow leading vanes, the outer six notched into fingers.
  for (let i = 1; i <= 10; i++) {
    if (far && i % 2 === 1) continue
    const joint = jointIndex(`primary${s}${i}`)
    const head = SKELETON[joint]!.head
    const length = EAGLE.primaries[i - 1]!
    const notch = i >= 5 ? 1 : i === 4 ? 0.35 : 0
    const width = (0.064 + i * 0.0014) * (far ? 1.6 : 1)
    writeFeather(writer,
      shape({ length, width, leadShare: i >= 5 ? 0.24 : 0.32, tipStart: notch ? 0.78 : 0.72, quill: 0.24, notch: far ? 0 : notch, notchAt: 0.56 + (10 - i) * 0.008, finger: i === 10 ? 0.7 : 0.6 }),
      bend({ droop: 0.012, cup: 0.003, twist: -(i >= 5 ? 5 : 2) * DEG, sweep: 0.012 + i * 0.002, lean: 0.07 }),
      { root: head, axis: featherBindDirection(side, PRIMARY_BIND_ANGLE[i - 1]!), up: UP, hand: side },
      { surface: SURFACE.primary, seed: hash01(i, 11 + side), share: (i - 1) / 9, skin: [[joint, 1]] }, detail)
  }
  // Secondaries: broad, with a wider trailing vane; each a little above the next one out, as they overlap.
  for (let i = 1; i <= EAGLE.secondaryCount; i++) {
    if (far && i % 2 === 0) continue
    const joint = jointIndex(`secondary${s}${i}`)
    const head = SKELETON[joint]!.head
    const share = (i - 1) / (EAGLE.secondaryCount - 1)
    const length = EAGLE.secondaryOuter + (EAGLE.secondaryInner - EAGLE.secondaryOuter) * share - (share > 0.85 ? (share - 0.85) * 0.25 : 0)
    writeFeather(writer,
      shape({ length, width: 0.072 * (far ? 1.9 : 1), leadShare: 0.4, tipStart: 0.8, quill: 0.2 }),
      bend({ droop: 0.008, cup: 0.003, sweep: -0.006, lean: 0.05 }),
      { root: [head[0], head[1] + i * 0.0005, head[2]], axis: featherBindDirection(side, secondaryBindAngle(i)), up: UP, hand: side },
      { surface: SURFACE.secondary, seed: hash01(i, 21 + side), share, skin: [[joint, 1]], skinAt: rootSkin(side, roots, joint, ROOT_REACH), foldAt: (u) => 1 - smoothstep01(u / ROOT_REACH) }, detail)
  }
  // Tertials: three broad feathers on the arm's inner end that cover the folded wing's gap over the back.
  for (let i = 1; i <= TERTIALS; i++) {
    if (far && i % 2 === 0) continue
    writeFeather(writer,
      shape({ length: 0.21 - i * 0.01, width: 0.09 - (i - 1) * 0.01, leadShare: 0.45, tipStart: 0.72, quill: 0.12 }),
      bend({ droop: 0.012, cup: 0.004 }),
      { root: tertialRoot(side, i), axis: featherBindDirection(side, tertialBindAngle(i)), up: UP, hand: side },
      { surface: SURFACE.scapular, seed: hash01(i, 31 + side), share: (i - 1) / (TERTIALS - 1), skin: [[jointIndex(`tertial${s}${i}`), 1]], skinAt: rootSkin(side, roots, jointIndex(`tertial${s}${i}`), TERTIAL_REACH), foldAt: (u) => 1 - smoothstep01(u / TERTIAL_REACH) }, detail)
  }
  if (far) return
  // Primary coverts: cards riding their own primaries, so they lie flat when the hand folds (a surface there would twist up). As on the arm, two rows: the greater primary coverts over the primaries' bases, continuing the greater coverts' row outward, and a shorter median row over them, each card a little longer and wider toward the wrist so the rows run on from the arm's without a step.
  for (const row of [0, 1]) {
    for (let i = 1; i <= 10; i++) {
      const joint = jointIndex(`primary${s}${i}`)
      const head = SKELETON[joint]!.head
      const inner = 1 - (i - 1) / 9
      const length = row === 0 ? 0.12 + i * 0.004 + inner * 0.02 : 0.06 + inner * 0.025
      const r = hash01(i * 7 + row, 51 + side)
      writeFeather(writer,
        shape({ length: length * (0.92 + 0.16 * r), width: row === 0 ? 0.05 + inner * 0.012 : 0.042, leadShare: 0.38, tipStart: 0.55, quill: 0.05 }),
        bend({ droop: 0.004, cup: 0.003, twist: (r - 0.5) * 0.12 }),
        { root: [head[0] - side * 0.004, head[1] + 0.012 + row * 0.003, head[2] + 0.014 + row * 0.012], axis: featherBindDirection(side, PRIMARY_BIND_ANGLE[i - 1]! + 3 + row * 4), up: UP, hand: side, shadeAs: UP },
        { surface: SURFACE.covert, seed: hash01(i * 3 + row, 53 + side), share: row === 0 ? 0.97 : 0.6, skin: [[joint, 1]] }, detail)
    }
  }
  // Carpal coverts: a few short coverts at the wrist lying back over the end of the covert shell, where the arm's rows meet the hand's, so the seam is covered by feathers as on a real wing. They ride the innermost primary and outermost secondary, which lie back along the body when folded.
  const p1 = jointIndex(`primary${s}1`)
  const s1 = jointIndex(`secondary${s}1`)
  for (let k = 0; k < 6; k++) {
    const t = k / 5
    const r = hash01(k, 57 + side)
    const x = WING.wristX - 0.035 + t * 0.07
    const chordAt = 0.015 + t * 0.07
    writeFeather(writer,
      shape({ length: 0.05 + 0.04 * t + 0.01 * r, width: 0.034 + 0.01 * t, leadShare: 0.45, tipStart: 0.5, quill: 0.04 }),
      bend({ droop: 0.003, cup: 0.003, twist: (r - 0.5) * 0.15 }),
      { root: [side * x, WING.y + 0.012 + 0.006 * (1 - t), WING.z - chordAt], axis: featherBindDirection(side, 70 + t * 10), up: UP, hand: side, shadeAs: UP },
      { surface: SURFACE.covert, seed: hash01(k, 59 + side), share: t < 0.5 ? 0.6 : 0.97, skin: [[p1, 0.5 + 0.5 * t], [s1, 0.5 - 0.5 * t]] }, detail)
  }
  // Alula: three short stiff feathers at the wrist's leading edge.
  const alula = jointIndex(`alula${s}`)
  for (let i = 0; i < 3; i++) {
    writeFeather(writer,
      shape({ length: 0.095 - i * 0.016, width: 0.024, leadShare: 0.3, tipStart: 0.65, quill: 0.1 }),
      bend({ droop: 0.004 }),
      // Lying in the coverts along the leading edge, shaded with them, so it reads as part of the edge until raised.
      { root: [side * (WING.wristX + 0.01), WING.y + 0.005 + i * 0.0015, WING.z + 0.016 - i * 0.006], axis: featherBindDirection(side, -12 + i * 7), up: UP, hand: side, shadeAs: UP },
      { surface: SURFACE.alula, seed: hash01(i, 61 + side), share: 0, skin: [[alula, 1]] }, detail)
  }
}

function writeTail(writer: MeshWriter, detail: Detail): void {
  const tail = jointIndex('tail')
  const far = detail === 0
  for (const side of SIDES) {
    const s = sideName(side)
    for (let i = 1; i <= EAGLE.rectrixCount / 2; i++) {
      if (far && i % 2 === 0) continue
      const joint = jointIndex(`rectrix${s}${i}`)
      const head = SKELETON[joint]!.head
      const share = (i - 1) / (EAGLE.rectrixCount / 2 - 1)
      const angle = rectrixBindAngle(i) * DEG
      // Central feathers lie on top; each outer pair a little lower, so the closed tail overlaps cleanly.
      writeFeather(writer,
        shape({ length: EAGLE.tailCentral + (EAGLE.tailOuter - EAGLE.tailCentral) * share, width: 0.06 * (far ? 1.9 : 1), leadShare: 0.5 - 0.1 * share, tipStart: 0.8, quill: 0.12, ragged: 0.05 }),
        // The closed tail arches like a roof: each outer feather turned down a little more, so from behind it reads round, not as a flat plate.
        bend({ droop: 0.008, cup: 0.006, lean: 0.03, twist: -side * 0.45 * share }),
        { root: head, axis: [side * Math.sin(angle), -0.04 * share, -Math.cos(angle)], up: UP, hand: side },
        { surface: SURFACE.rectrix, seed: hash01(i, 91 + side), share, skin: [[joint, 1]] }, detail)
    }
  }
  if (far) return
  const covers = detail === 2 ? 9 : 4
  for (let i = 0; i < covers; i++) {
    const t = (i / (covers - 1)) * 2 - 1
    const upper: Vec3 = [t * 0.026, 0.032 - Math.abs(t) * 0.006, -0.118 - Math.abs(t) * 0.01]
    writeFeather(writer,
      shape({ length: 0.13, width: 0.055, tipStart: 0.55, quill: 0.04 }),
      bend({ droop: -0.004, cup: 0.003 }),
      { root: upper, axis: normalize([t * 0.14, -0.12, -1]), up: normalize([t * 0.4, 1, 0]), hand: 1 },
      { surface: SURFACE.tailCovert, seed: hash01(i, 101), share: 0, skin: [[tail, 0.8], [jointIndex('root'), 0.2]] }, detail)
    // Undertail coverts: long and soft, hanging below the tail's base as the lower body's rounded end.
    // Wrapped round the tail's underside, so from behind they read as the body's rounded end, not a shelf.
    const lower: Vec3 = [t * 0.024, -0.03 - (1 - Math.abs(t)) * 0.01 + Math.abs(t) * 0.008, -0.11 - Math.abs(t) * 0.012]
    writeFeather(writer,
      shape({ length: 0.18, width: 0.055, tipStart: 0.5, quill: 0.04 }),
      bend({ droop: -0.01, cup: -0.004 }),
      { root: lower, axis: normalize([t * 0.1, -0.18, -1]), up: normalize([t * 0.8, -1, 0]), hand: 1 },
      { surface: SURFACE.tailCovert, seed: hash01(i, 111), share: 1, skin: [[tail, 0.8], [jointIndex('root'), 0.2]] }, detail)
  }
}

/**
 * The flank curtain: long soft feathers that fall from the lower flank over
 * the top of the trousers, so the legs come out from under the body's
 * feathering with no seam, and the lower body has the full, hanging outline
 * of the photos. They ride partly on the thigh, so in flight they swing
 * back with the tucked legs instead of hanging under the body.
 */
function writeFlanks(writer: MeshWriter, side: Side, detail: Detail): void {
  if (detail === 0) return
  const rows = detail === 2 ? 4 : 1
  const count = detail === 2 ? 13 : 4
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < count; i++) {
      const t = (i + (r % 2) * 0.5) / count
      const root: Vec3 = [side * (0.08 - r * (detail === 2 ? 0.007 : 0.012)), -0.035 - r * (detail === 2 ? 0.016 : 0.028) - Math.sin(t * Math.PI) * 0.01, 0.075 - t * 0.2]
      // Up close, four rows of small soft feathers, each row over the next, so the curtain reads as layered plumage, not cards.
      const length = detail === 2 ? 0.075 + 0.03 * Math.sin(t * Math.PI) : (0.13 + 0.04 * Math.sin(t * Math.PI)) * 1.2
      writeFeather(writer,
        shape({ length: length * (0.85 + 0.3 * hash01(r * 20 + i, 133 + side)), width: detail === 2 ? 0.038 : 0.086, tipStart: 0.5, quill: 0.03 }),
        bend({ droop: 0.012, cup: 0.004, lean: 0, twist: (hash01(r * 20 + i, 137 + side) - 0.5) * 0.3 }),
        { root, axis: normalize([side * 0.18, -0.75, -0.62]), up: normalize([side, -0.15, 0]), hand: side, shadeAs: normalize([side, -0.35, 0]) },
        { surface: SURFACE.contour, seed: hash01(r * 20 + i, 131 + side), share: 0, skin: [[jointIndex('root'), 0.45], [jointIndex(`femur${sideName(side)}`), 0.55]] }, 1)
    }
  }
}

export function writePlumage(writer: MeshWriter, detail: Detail): void {
  for (const side of SIDES) {
    writeWing(writer, side, detail)
    writeFlanks(writer, side, detail)
  }
  writeTail(writer, detail)
}
