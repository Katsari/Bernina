/**
 * Compares the skinned eagle against the reference blueprint (`scripts/bird-blueprint.json`)
 * orthographically and reports silhouette intersection over union (IoU).
 *
 * Blueprint frame: metres, origin on the perch under the middle of the feet,
 * y up, z toward the bill. Side views are (z, y); front and back (x, y) as
 * seen; top (x, z). Our origin is found the same way: the middle of the toe
 * joints across, the lowest point of the toes down.
 */
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { buildEagleMesh } from '../../app/engine/bird/model'
import { neckFullness } from '../../app/engine/bird/fold-morph'
import type { BirdMeshData } from '../../app/engine/bird/mesh-writer'
import { forwardKinematics, solvePose, type BirdPose } from '../../app/engine/bird/pose'
import type { Quat } from '../../app/engine/bird/vec'
import { SKELETON, jointIndex } from '../../app/engine/bird/skeleton'
import { SURFACE } from '../../app/engine/bird/surfaces'
import { skinMesh } from '../../app/engine/bird/skinning'

export const BLUEPRINT_VIEWS = ['side', 'front', 'back', 'top', 'standing'] as const
export type BlueprintView = (typeof BLUEPRINT_VIEWS)[number]

type Outline = readonly (readonly [number, number])[]

/** Per view: which bird axes make the picture's across and up (0 x, 1 y, 2 z), and the sign of across. Front is mirrored because it faces the viewer. */
const PROJECTION: Record<BlueprintView, readonly [number, number, number]> = {
  side: [2, 1, 1], standing: [2, 1, 1], front: [0, 1, -1], back: [0, 1, 1], top: [0, 2, -1],
}

/** Pixels a metre: one pixel is a millimetre. */
const SCALE = 1000
const MARGIN = 0.03

export function loadBlueprint(path = 'scripts/bird-blueprint.json'): Record<BlueprintView, Outline> {
  const json = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  const views = {} as Record<BlueprintView, Outline>
  for (const view of BLUEPRINT_VIEWS) views[view] = json[view] as Outline
  return views
}

/** The blueprint's folded wing feather groups per side view, by name: polygons, or a small ring for a point mark (`wrist`, `primary tips`). */
export function loadWingGroups(path = 'scripts/bird-blueprint.json'): Partial<Record<BlueprintView, Record<string, Outline>>> {
  const json = JSON.parse(readFileSync(path, 'utf8')) as { wing?: Partial<Record<BlueprintView, Record<string, Outline>>> }
  return json.wing ?? {}
}

/** Our part for each blueprint wing group, by surface code. */
const GROUP_SURFACES: Record<string, readonly number[]> = {
  coverts: [SURFACE.covert, SURFACE.wingBase, SURFACE.alula],
  tertials: [SURFACE.scapular],
  secondaries: [SURFACE.secondary],
  'primaries (10)': [SURFACE.primary],
  tail: [SURFACE.rectrix],
}

export interface GroupFit {
  name: string
  /** Overlap of our visible part with the blueprint's group, 0 to 1. */
  iou: number
  /** Centroids, ours and the blueprint's, (across, up) metres. */
  ours: [number, number]
  target: [number, number]
}

const centroid = (m: Uint8Array, f: Frame): [number, number] => {
  let sx = 0, sy = 0, n = 0
  for (let k = 0; k < m.length; k++) if (m[k]) { sx += k % f.w; sy += Math.floor(k / f.w); n++ }
  return n ? [f.u0 + (sx / n + 0.5) / SCALE, f.v1 - (sy / n + 0.5) / SCALE] : [NaN, NaN]
}

/** Which part is seen at each pixel of a side view, nearest the viewer (the bird's right side, -x) winning: a surface code per pixel, 255 for none. */
function visibleSurfaces(eagle: PosedEagle, view: BlueprintView, f: Frame): Uint8Array {
  const [a, b, s] = PROJECTION[view]
  const code = new Uint8Array(f.w * f.h).fill(255)
  const depth = new Float32Array(f.w * f.h).fill(Infinity)
  const p = eagle.positions, idx = eagle.indices
  for (let t = 0; t < idx.length; t += 3) {
    const i = idx[t]!, j = idx[t + 1]!, k = idx[t + 2]!
    const [ax, ay] = toPixel(f, s * p[i * 3 + a]!, p[i * 3 + b]!), [bx, by] = toPixel(f, s * p[j * 3 + a]!, p[j * 3 + b]!), [cx, cy] = toPixel(f, s * p[k * 3 + a]!, p[k * 3 + b]!)
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) continue
    const c = Math.round(eagle.surfaces[i * 4]!)
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(f.h - 1, Math.ceil(Math.max(ay, by, cy))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(f.w - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
        const w0 = ((bx - x - 0.5) * (cy - y - 0.5) - (by - y - 0.5) * (cx - x - 0.5)) / area
        const w1 = ((cx - x - 0.5) * (ay - y - 0.5) - (cy - y - 0.5) * (ax - x - 0.5)) / area
        const w2 = 1 - w0 - w1
        if (w0 < 0 || w1 < 0 || w2 < 0) continue
        const d = w0 * p[i * 3]! + w1 * p[j * 3]! + w2 * p[k * 3]!
        if (d >= depth[y * f.w + x]!) continue
        depth[y * f.w + x] = d
        code[y * f.w + x] = c
      }
    }
  }
  return code
}

/** Our visible wing groups in a side view against the blueprint's, and the wrist's distance from the blueprint's wrist mark, metres. */
export function fitWingGroups(eagle: PosedEagle, fit: ViewFit, groups: Record<string, Outline>): { groups: GroupFit[]; wristOff: number | null; code: Uint8Array } {
  const code = visibleSurfaces(eagle, fit.view, fit.frame)
  const result: GroupFit[] = []
  for (const [name, outline] of Object.entries(groups)) {
    const surfaces = GROUP_SURFACES[name]
    if (!surfaces) continue
    const target = outlineMask(outline, fit.frame)
    const ours = new Uint8Array(code.length)
    for (let k = 0; k < code.length; k++) ours[k] = surfaces.includes(code[k]!) ? 1 : 0
    let both = 0, either = 0
    for (let k = 0; k < ours.length; k++) { both += ours[k]! & target[k]!; either += ours[k]! | target[k]! }
    result.push({ name, iou: both / Math.max(1, either), ours: centroid(ours, fit.frame), target: centroid(target, fit.frame) })
  }
  const mark = groups.wrist
  const wristOff = mark ? Math.hypot(eagle.wrist[2] - mark.reduce((t, q) => t + q[0], 0) / mark.length, eagle.wrist[1] - mark.reduce((t, q) => t + q[1], 0) / mark.length) : null
  return { groups: result, wristOff, code }
}

const GROUP_COLOURS: Record<string, [number, number, number]> = {
  coverts: [215, 170, 100], tertials: [70, 170, 80], secondaries: [70, 110, 220], 'primaries (10)': [210, 70, 70], tail: [120, 120, 120],
}

/**
 * One panel per side view: our visible wing groups in the blueprint's
 * colours (other parts grey), the blueprint's group boundaries and the
 * outline over them, with each group's IoU. Written as PNG to `out`.
 */
export async function writeGroupSheet(panels: readonly { fit: ViewFit; code: Uint8Array; groups: Record<string, Outline>; result: GroupFit[]; wristOff: number | null }[], outlines: Record<BlueprintView, Outline>, out: string): Promise<void> {
  const width = panels.reduce((sum, q) => sum + q.fit.frame.w + PAD, PAD)
  const height = Math.max(...panels.map((q) => q.fit.frame.h)) + TITLE + PAD * 2 + 22 * 6
  const pixels = Buffer.alloc(width * height * 4)
  for (let k = 0; k < width * height; k++) pixels.set([248, 245, 238, 255], k * 4)
  const svg: string[] = []
  let x0 = PAD
  for (const { fit, code, groups, result, wristOff } of panels) {
    const { w, h } = fit.frame
    const top = TITLE + PAD
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = code[y * w + x]!
        const group = Object.entries(GROUP_SURFACES).find(([, list]) => list.includes(c))?.[0]
        const colour = c === 255 ? [255, 253, 248] : group ? GROUP_COLOURS[group]! : [175, 170, 165]
        pixels.set([...colour, 255], ((y + top) * width + x0 + x) * 4)
      }
    }
    const px = (u: number, v: number) => toPixel(fit.frame, u, v).map((n, i) => (i === 0 ? n + x0 : n + top).toFixed(1)).join(',')
    svg.push(`<polygon points="${outlines[fit.view].map(([u, v]) => px(u, v)).join(' ')}" fill="none" stroke="rgb(230,110,10)" stroke-width="3"/>`)
    for (const [name, outline] of Object.entries(groups)) {
      const colour = GROUP_COLOURS[name] ?? [20, 20, 20]
      svg.push(`<polygon points="${outline.map(([u, v]) => px(u, v)).join(' ')}" fill="none" stroke="rgb(${colour.map((c) => Math.round(c * 0.55)).join(',')})" stroke-width="2.5" stroke-dasharray="7 4"/>`)
    }
    svg.push(`<text x="${x0}" y="${PAD + 24}" font-size="24" font-family="DejaVu Sans" fill="rgb(40,30,20)">${fit.view.toUpperCase()} wing groups</text>`)
    const lines = result.map((g) => `${g.name}: IoU ${g.iou.toFixed(2)}, centre off ${(Math.hypot(g.ours[0] - g.target[0], g.ours[1] - g.target[1]) * 100).toFixed(1)} cm`)
    if (wristOff !== null) lines.push(`wrist ${(wristOff * 100).toFixed(1)} cm from the mark`)
    lines.forEach((line, i) => svg.push(`<text x="${x0}" y="${top + h + 24 + i * 22}" font-size="16" font-family="DejaVu Sans" fill="rgb(40,30,20)">${line}</text>`))
    x0 += w + PAD
  }
  svg.push(`<text x="${PAD}" y="${height - 12}" font-size="15" font-family="DejaVu Sans" fill="rgb(40,30,20)">Fill: our visible parts (coverts tan, tertials green, secondaries blue, primaries red, tail grey, the rest pale grey). Dashed: the blueprint's groups. Orange: its outline.</text>`)
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg.join('')}</svg>`)
  await sharp(pixels, { raw: { width, height, channels: 4 } }).composite([{ input: overlay }]).png().toFile(out)
}

export interface PosedEagle {
  /** Skinned vertex positions with the blueprint's origin subtracted, metres. */
  positions: Float32Array
  indices: Uint32Array
  /** The mesh's surface code per vertex (`SURFACE`). */
  surfaces: Float32Array
  /** The left wrist (the folded wing's front) in the same frame. */
  wrist: [number, number, number]
  /** The bird's frame point that became the origin. */
  origin: [number, number, number]
}

/** `mesh` (the near model unless given) skinned in `pose`, with folded feathers laid by `foldFrames` when given, and moved so the feet stand on the blueprint's origin. */
export function poseEagle(pose: BirdPose, mesh: BirdMeshData = buildEagleMesh(2), foldFrames?: readonly (Quat | null)[]): PosedEagle {
  const world = forwardKinematics(foldFrames ? solvePose(pose, undefined, foldFrames) : solvePose(pose))
  const positions = skinMesh(mesh, world, undefined, [pose.wingL.fold, pose.wingR.fold, neckFullness(pose)])
  let sx = 0, sz = 0, n = 0
  SKELETON.forEach((joint, j) => {
    if (joint.group !== 'toe') return
    sx += world.positions[j * 3]!
    sz += world.positions[j * 3 + 2]!
    n++
  })
  let floor = Infinity
  for (let v = 0; v < positions.length / 3; v++) {
    let toe = 0
    for (let k = 0; k < 4; k++) if (SKELETON[mesh.skinIndices[v * 4 + k]!]!.group === 'toe') toe += mesh.skinWeights[v * 4 + k]!
    if (toe > 0.5) floor = Math.min(floor, positions[v * 3 + 1]!)
  }
  const origin: [number, number, number] = [sx / n, floor, sz / n]
  for (let v = 0; v < positions.length; v += 3) {
    positions[v] -= origin[0]!
    positions[v + 1] -= origin[1]!
    positions[v + 2] -= origin[2]!
  }
  const hand = jointIndex('handL')
  const wrist: [number, number, number] = [world.positions[hand * 3]! - origin[0]!, world.positions[hand * 3 + 1]! - origin[1]!, world.positions[hand * 3 + 2]! - origin[2]!]
  return { positions, indices: mesh.indices, surfaces: mesh.surfaces, wrist, origin }
}

/**
 * `eagle` turned `degrees` about the vertical line through the blueprint's
 * origin, positive turning its back toward a viewer on its right: a photo
 * taken a little from behind is matched by turning the model the same way.
 */
export function turnEagle(eagle: PosedEagle, degrees: number): PosedEagle {
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  const positions = new Float32Array(eagle.positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const x = eagle.positions[i]!, z = eagle.positions[i + 2]!
    positions[i] = x * c + z * s
    positions[i + 1] = eagle.positions[i + 1]!
    positions[i + 2] = -x * s + z * c
  }
  const [wx, wy, wz] = eagle.wrist
  return { ...eagle, positions, wrist: [wx * c + wz * s, wy, -wx * s + wz * c] }
}

/** A view's picture: its extent in metres (across `u`, up `v`) and size in pixels. */
interface Frame { u0: number; v1: number; w: number; h: number }

function frameFor(outline: Outline, eagle: PosedEagle, view: BlueprintView): Frame {
  const [a, b, s] = PROJECTION[view]
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
  for (const [u, v] of outline) { u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v) }
  for (let i = 0; i < eagle.positions.length; i += 3) {
    const u = s * eagle.positions[i + a]!, v = eagle.positions[i + b]!
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v)
  }
  u0 -= MARGIN; u1 += MARGIN; v0 -= MARGIN; v1 += MARGIN
  return { u0, v1, w: Math.ceil((u1 - u0) * SCALE), h: Math.ceil((v1 - v0) * SCALE) }
}

const toPixel = (f: Frame, u: number, v: number): [number, number] => [(u - f.u0) * SCALE, (f.v1 - v) * SCALE]

function fillTriangle(m: Uint8Array, f: Frame, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (Math.abs(area) < 1e-9) return
  const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(f.h - 1, Math.ceil(Math.max(ay, by, cy)))
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(f.w - 1, Math.ceil(Math.max(ax, bx, cx)))
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5
      const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area
      const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area
      if (w0 >= 0 && w1 >= 0 && w0 + w1 <= 1) m[y * f.w + x] = 1
    }
  }
}

function eagleMask(eagle: PosedEagle, view: BlueprintView, f: Frame): Uint8Array {
  const [a, b, s] = PROJECTION[view]
  const m = new Uint8Array(f.w * f.h)
  const p = eagle.positions, idx = eagle.indices
  const at = (i: number) => toPixel(f, s * p[i * 3 + a]!, p[i * 3 + b]!)
  for (let t = 0; t < idx.length; t += 3) {
    const [ax, ay] = at(idx[t]!), [bx, by] = at(idx[t + 1]!), [cx, cy] = at(idx[t + 2]!)
    fillTriangle(m, f, ax, ay, bx, by, cx, cy)
  }
  return m
}

/** Even-odd scanline fill of a closed outline. */
function outlineMask(outline: Outline, f: Frame): Uint8Array {
  const m = new Uint8Array(f.w * f.h)
  const pts = outline.map(([u, v]) => toPixel(f, u, v))
  for (let y = 0; y < f.h; y++) {
    const py = y + 0.5
    const xs: number[] = []
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i]!, [x1, y1] = pts[(i + 1) % pts.length]!
      if ((y0 <= py) !== (y1 <= py)) xs.push(x0 + ((py - y0) / (y1 - y0)) * (x1 - x0))
    }
    xs.sort((p, q) => p - q)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k]! - 0.5)); x <= Math.min(f.w - 1, Math.floor(xs[k + 1]! - 0.5)); x++) m[y * f.w + x] = 1
    }
  }
  return m
}

export interface ViewFit {
  view: BlueprintView
  iou: number
  frame: Frame
  ours: Uint8Array
  target: Uint8Array
}

export function fitView(eagle: PosedEagle, outline: Outline, view: BlueprintView): ViewFit {
  const frame = frameFor(outline, eagle, view)
  const ours = eagleMask(eagle, view, frame)
  const target = outlineMask(outline, frame)
  let both = 0, either = 0
  for (let k = 0; k < ours.length; k++) { both += ours[k]! & target[k]!; either += ours[k]! | target[k]! }
  return { view, iou: both / Math.max(1, either), frame, ours, target }
}

const PAD = 40
const TITLE = 44

/**
 * One sheet with a panel per fit: both silhouettes in blue, a miss (one
 * silhouette only) in red, pale when it is ours only, the blueprint outline
 * in orange, a 5 cm grid and the view's IoU over it. Written as PNG to `out`.
 */
export async function writeOverlaySheet(fits: readonly ViewFit[], outlines: Record<BlueprintView, Outline>, out: string, caption = ''): Promise<void> {
  const width = fits.reduce((sum, f) => sum + f.frame.w + PAD, PAD)
  const height = Math.max(...fits.map((f) => f.frame.h)) + TITLE + PAD * 2
  const pixels = Buffer.alloc(width * height * 4)
  for (let k = 0; k < width * height; k++) pixels.set([248, 245, 238, 255], k * 4)
  const svg: string[] = []
  let x0 = PAD
  for (const fit of fits) {
    const { w, h } = fit.frame
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = y * w + x, o = ((y + TITLE + PAD) * width + x0 + x) * 4
        const ours = fit.ours[k] === 1, target = fit.target[k] === 1
        const colour = ours && target ? [80, 110, 190] : target ? [220, 40, 40] : ours ? [240, 160, 160] : [255, 253, 248]
        pixels.set([...colour, 255], o)
      }
    }
    const top = TITLE + PAD
    const px = (u: number, v: number) => toPixel(fit.frame, u, v).map((n, i) => (i === 0 ? n + x0 : n + top).toFixed(1)).join(',')
    const uMax = fit.frame.u0 + w / SCALE, vMin = fit.frame.v1 - h / SCALE
    for (let g = Math.ceil(fit.frame.u0 * 20) / 20; g < uMax; g += 0.05) svg.push(`<line x1="${px(g, fit.frame.v1).split(',')[0]}" y1="${top}" x2="${px(g, fit.frame.v1).split(',')[0]}" y2="${top + h}" stroke="rgb(0,60,120)" stroke-opacity="${Math.abs(g) < 1e-6 ? 0.5 : 0.18}"/>`)
    for (let g = Math.ceil(vMin * 20) / 20; g < fit.frame.v1; g += 0.05) {
      const y = px(fit.frame.u0, g).split(',')[1]
      svg.push(`<line x1="${x0}" y1="${y}" x2="${x0 + w}" y2="${y}" stroke="rgb(0,60,120)" stroke-opacity="${Math.abs(g) < 1e-6 ? 0.5 : 0.18}"/>`)
      svg.push(`<text x="${x0 + 3}" y="${y}" font-size="13" fill="rgb(0,60,120)">${Math.round(g * 100)}</text>`)
    }
    svg.push(`<polygon points="${outlines[fit.view].map(([u, v]) => px(u, v)).join(' ')}" fill="none" stroke="rgb(230,110,10)" stroke-width="3"/>`)
    svg.push(`<rect x="${x0}" y="${top}" width="${w}" height="${h}" fill="none" stroke="rgb(180,170,150)"/>`)
    svg.push(`<text x="${x0}" y="${PAD + 24}" font-size="24" font-family="DejaVu Sans" fill="rgb(40,30,20)">${fit.view.toUpperCase()}  IoU ${fit.iou.toFixed(3)}</text>`)
    x0 += w + PAD
  }
  svg.push(`<text x="${PAD}" y="${height - 12}" font-size="15" font-family="DejaVu Sans" fill="rgb(40,30,20)">Orange: blueprint outline. Blue: both. Red: blueprint only. Pale red: ours only. Grid 5 cm, numbers in cm. ${caption}</text>`)
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg.join('')}</svg>`)
  await sharp(pixels, { raw: { width, height, channels: 4 } }).composite([{ input: overlay }]).png().toFile(out)
}
