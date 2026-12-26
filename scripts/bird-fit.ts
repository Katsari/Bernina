/**
 * Silhouette fit of the eagle against a reference photo: the eagle's outline
 * is masked out of the photo, ours is drawn from the skinned near model in a
 * named pose, the camera angle that matches best is searched, both masks are
 * scaled to the same height, and their overlap is printed as intersection
 * over union (IoU, 0 to 1). An overlay is written: red the photo only, blue
 * ours only, white both.
 *
 *   npx tsx scripts/bird-fit.ts --photo=<png> [--pose=perched] [--mask=fill|colour]
 *     [--crop=x,y,w,h] [--clear=x,y,w,h;...] [--part=all|head] [--yaw=0:80] [--elev=-10:15]
 *     [--facing=left|right] [--edges=top,bottom,left,right] [--out=renders/fit.png]
 *
 *   npx tsx scripts/bird-fit.ts --blueprint [--pose=perched] [--lean=alert]
 *     [--views=side,front,back,top,standing] [--out=renders/b7/blueprint-fit.png]
 *
 * `--blueprint` measures against the reference blueprint instead
 * (`scripts/lib/bird-blueprint.ts`): `--pose` for the side, front, back and
 * top views, `--lean` for the leaning-forward "standing" view. The side view is
 * compared with the model turned to side2's angle (searched, printed).
 *
 * `fill` masks by flood filling the photo's blurred background from its
 * edges; `colour` keeps pixels whose green is not well above their blue
 * (a brown, grey or yellow bird on green or olive). Both are approximate:
 * the IoU is a guide for the fit, not a measurement of the bird.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PNG } from 'pngjs'
import { buildEagleMesh } from '../app/engine/bird/model'
import { POSES, clonePose, forwardKinematics, solvePose, type BirdPose, type PoseName } from '../app/engine/bird/pose'
import { jointIndex } from '../app/engine/bird/skeleton'
import { skinMesh } from '../app/engine/bird/skinning'
import { BLUEPRINT_VIEWS, fitView, fitWingGroups, turnEagle, loadBlueprint, loadWingGroups, poseEagle, writeGroupSheet, writeOverlaySheet, type BlueprintView, type PosedEagle } from './lib/bird-blueprint'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const poseFlag = flags.get('pose')

if (flags.has('blueprint')) await blueprintFit()
else {
  const photoPath = flags.get('photo')
  if (!photoPath) throw new Error('--photo=<png> or --blueprint is required')
  photoFit(photoPath)
}

/** Every blueprint view against the eagle: perched for side, front, back and top, the leaning pose for standing. */
async function blueprintFit(): Promise<void> {
  const outlines = loadBlueprint()
  const views = (flags.get('views') ?? BLUEPRINT_VIEWS.join(',')).split(',') as BlueprintView[]
  const perched = POSES[(poseFlag ?? 'perched') as PoseName]
  const leaning = POSES[(flags.get('lean') ?? 'alert') as PoseName]
  const mesh = buildEagleMesh(2)
  const posed = new Map<BirdPose, PosedEagle>()
  const eagleIn = (pose: BirdPose) => posed.get(pose) ?? posed.set(pose, poseEagle(pose, mesh)).get(pose)!
  // side2 was taken a little from behind, so the perched side view is compared with the model turned to the photo's angle, searched here.
  const turns = new Map<BlueprintView, number>()
  const posedFor = (view: BlueprintView) => {
    const eagle = eagleIn(view === 'standing' ? leaning : perched)
    if (view !== 'side') return eagle
    if (!turns.has(view)) {
      let best = { iou: -1, deg: 0 }
      for (let deg = -30; deg <= 30; deg += 3) {
        const iou = fitView(turnEagle(eagle, deg), outlines[view], view).iou
        if (iou > best.iou) best = { iou, deg }
      }
      turns.set(view, best.deg)
    }
    return turnEagle(eagle, turns.get(view)!)
  }
  const fits = views.map((view) => fitView(posedFor(view), outlines[view], view))
  const out = flags.get('out') ?? 'renders/b7/blueprint-fit.png'
  mkdirSync(dirname(out), { recursive: true })
  await writeOverlaySheet(fits, outlines, out, `Pose ${poseFlag ?? 'perched'}, standing view ${flags.get('lean') ?? 'alert'}. Side view turned ${turns.get('side') ?? 0} degrees, as side2 was taken a little from behind.`)
  const wing = loadWingGroups()
  const panels = fits.filter((fit) => wing[fit.view]).map((fit) => {
    const groups = wing[fit.view]!
    const measured = fitWingGroups(posedFor(fit.view), fit, groups)
    return { fit, groups, code: measured.code, result: measured.groups, wristOff: measured.wristOff }
  })
  if (panels.length) await writeGroupSheet(panels, outlines, out.replace(/\.png$/, '-groups.png'))
  const groupScores = (panel: (typeof panels)[number]) => ({
    ...Object.fromEntries(panel.result.map((g) => [g.name, Number(g.iou.toFixed(2))])),
    wristCm: panel.wristOff === null ? null : Number((panel.wristOff * 100).toFixed(1)),
  })
  console.log(JSON.stringify({
    ...Object.fromEntries(fits.map((f) => [f.view, Number(f.iou.toFixed(3))])),
    groups: Object.fromEntries(panels.map((panel) => [panel.fit.view, groupScores(panel)])),
    sideTurnDegrees: turns.get('side') ?? null,
    overlay: out,
  }))
}

function photoFit(photoPath: string): void {
  const poseName = (poseFlag ?? 'perched') as PoseName
  const part = flags.get('part') ?? 'all'
  const facing = flags.get('facing') ?? 'left'
  const range = (key: string, fallback: string) => (flags.get(key) ?? fallback).split(':').map(Number) as [number, number]

  interface Mask { w: number; h: number; m: Uint8Array }

  /** The photo's eagle as a mask, after cropping and clearing the given rectangles. */
  function photoMask(): Mask {
    const src = PNG.sync.read(readFileSync(photoPath))
    const [cx, cy, cw, ch] = (flags.get('crop') ?? `0,0,${src.width},${src.height}`).split(',').map(Number) as [number, number, number, number]
    const w = cw
    const h = ch
    const px = (x: number, y: number) => ((cy + y) * src.width + cx + x) * 4
    const m = new Uint8Array(w * h)
    if ((flags.get('mask') ?? 'fill') === 'colour') {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = px(x, y)
          const r = src.data[o]! / 255, g = src.data[o + 1]! / 255, b = src.data[o + 2]! / 255
          m[y * w + x] = g - b < 0.23 || r > 0.8 ? 1 : 0
        }
      }
    } else {
      // Flood fill from every edge pixel through neighbours within a colour distance of that edge pixel's colour, as ImageMagick's floodfill with a fuzz does.
      const background = new Uint8Array(w * h)
      const stack: number[] = []
      const seedColour = new Float32Array(w * h * 3)
      const push = (x: number, y: number, r: number, g: number, b: number) => {
        const k = y * w + x
        if (background[k]) return
        const o = px(x, y)
        const d = Math.hypot(src.data[o]! - r, src.data[o + 1]! - g, src.data[o + 2]! - b)
        if (d > 40) return
        background[k] = 1
        seedColour.set([r, g, b], k * 3)
        stack.push(k)
      }
      // Edges to start from: leave out one the bird stands on, or the fill can climb up its legs.
      const edges = flags.get('edges') ?? 'top,bottom,left,right'
      const rows = [edges.includes('top') ? 0 : -1, edges.includes('bottom') ? h - 1 : -1].filter((y) => y >= 0)
      const columns = [edges.includes('left') ? 0 : -1, edges.includes('right') ? w - 1 : -1].filter((x) => x >= 0)
      for (let x = 0; x < w; x++) for (const y of rows) { const o = px(x, y); push(x, y, src.data[o]!, src.data[o + 1]!, src.data[o + 2]!) }
      for (let y = 0; y < h; y++) for (const x of columns) { const o = px(x, y); push(x, y, src.data[o]!, src.data[o + 1]!, src.data[o + 2]!) }
      while (stack.length) {
        const k = stack.pop()!
        const x = k % w, y = (k - x) / w
        const [r, g, b] = [seedColour[k * 3]!, seedColour[k * 3 + 1]!, seedColour[k * 3 + 2]!]
        if (x > 0) push(x - 1, y, r, g, b)
        if (x < w - 1) push(x + 1, y, r, g, b)
        if (y > 0) push(x, y - 1, r, g, b)
        if (y < h - 1) push(x, y + 1, r, g, b)
      }
      for (let k = 0; k < w * h; k++) m[k] = background[k] ? 0 : 1
    }
    for (const rect of (flags.get('clear') ?? '').split(';').filter(Boolean)) {
      const [rx, ry, rw, rh] = rect.split(',').map(Number) as [number, number, number, number]
      for (let y = ry; y < Math.min(h, ry + rh); y++) for (let x = rx; x < Math.min(w, rx + rw); x++) m[y * w + x] = 0
    }
    return { w, h, m }
  }

  const photo = photoMask()

  function box(mask: Mask) {
    let x0 = mask.w, x1 = 0, y0 = mask.h, y1 = 0, n = 0, sx = 0
    for (let y = 0; y < mask.h; y++) for (let x = 0; x < mask.w; x++) if (mask.m[y * mask.w + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); n++; sx += x }
    return { x0, x1, y0, y1, cx: sx / Math.max(1, n), n }
  }
  const pb = box(photo)

  const mesh = buildEagleMesh(1)
  const pose = clonePose(POSES[poseName])
  const pos = skinMesh(mesh, forwardKinematics(solvePose(pose)), undefined, [pose.wingL.fold, pose.wingR.fold])
  const count = pos.length / 3
  const keep = new Uint8Array(count).fill(1)
  if (part === 'head') {
    const head = jointIndex('head'), jaw = jointIndex('jaw')
    for (let v = 0; v < count; v++) {
      let w = 0
      for (let k = 0; k < 4; k++) { const j = mesh.skinIndices[v * 4 + k]; if (j === head || j === jaw) w += mesh.skinWeights[v * 4 + k]! }
      keep[v] = w > 0.5 ? 1 : 0
    }
  }

  /** Our mask, seen from `yaw` degrees round from the bird's left side and `elev` degrees above, `scale` pixels a metre. */
  function ours(yaw: number, elev: number, scale: number): Mask {
    const a = (yaw * Math.PI) / 180, e = (elev * Math.PI) / 180
    const cy = Math.cos(a), sy = Math.sin(a), ce = Math.cos(e), se = Math.sin(e)
    const sign = facing === 'left' ? -1 : 1
    const px = new Float32Array(count), py = new Float32Array(count)
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity
    for (let v = 0; v < count; v++) {
      const x = pos[v * 3]!, y = pos[v * 3 + 1]!, z = pos[v * 3 + 2]!
      const xr = x * cy + z * sy, zr = -x * sy + z * cy
      px[v] = sign * zr * scale
      py[v] = -(y * ce - xr * se) * scale
      if (!keep[v]) continue
      minx = Math.min(minx, px[v]!); maxx = Math.max(maxx, px[v]!); miny = Math.min(miny, py[v]!); maxy = Math.max(maxy, py[v]!)
    }
    const w = Math.ceil(maxx - minx) + 3, h = Math.ceil(maxy - miny) + 3
    const m = new Uint8Array(w * h)
    const idx = mesh.indices
    for (let t = 0; t < idx.length; t += 3) {
      const i = idx[t]!, j = idx[t + 1]!, k = idx[t + 2]!
      if (!keep[i] || !keep[j] || !keep[k]) continue
      const ax = px[i]! - minx + 1, ay = py[i]! - miny + 1, bx = px[j]! - minx + 1, by = py[j]! - miny + 1, qx = px[k]! - minx + 1, qy = py[k]! - miny + 1
      const area = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax)
      if (Math.abs(area) < 1e-9) continue
      for (let y = Math.max(0, Math.floor(Math.min(ay, by, qy))); y <= Math.min(h - 1, Math.ceil(Math.max(ay, by, qy))); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(ax, bx, qx))); x <= Math.min(w - 1, Math.ceil(Math.max(ax, bx, qx))); x++) {
          const cx = x + 0.5, cyy = y + 0.5
          const w0 = ((bx - cx) * (qy - cyy) - (by - cyy) * (qx - cx)) / area
          const w1 = ((qx - cx) * (ay - cyy) - (qy - cyy) * (ax - cx)) / area
          if (w0 >= 0 && w1 >= 0 && 1 - w0 - w1 >= 0) m[y * w + x] = 1
        }
      }
    }
    return { w, h, m }
  }

  interface Fit { iou: number; yaw: number; elev: number; ox: number; oy: number; mask: Mask }

  function fit(yaw: number, elev: number): Fit {
    const first = ours(yaw, elev, 1000)
    const fb = box(first)
    const mask = ours(yaw, elev, ((pb.y1 - pb.y0) / Math.max(1, fb.y1 - fb.y0)) * 1000)
    const b = box(mask)
    let best: Fit = { iou: 0, yaw, elev, ox: 0, oy: 0, mask }
    for (let dy = -6; dy <= 6; dy += 2) {
      for (let dx = -10; dx <= 10; dx += 2) {
        const ox = Math.round(pb.cx - b.cx) + dx, oy = Math.round(pb.y0 - b.y0) + dy
        let both = 0
        for (let y = 0; y < mask.h; y++) for (let x = 0; x < mask.w; x++) {
          if (!mask.m[y * mask.w + x]) continue
          const X = x + ox, Y = y + oy
          if (X >= 0 && Y >= 0 && X < photo.w && Y < photo.h && photo.m[Y * photo.w + X]) both++
        }
        const iou = both / (pb.n + b.n - both)
        if (iou > best.iou) best = { iou, yaw, elev, ox, oy, mask }
      }
    }
    return best
  }

  const [y0, y1] = range('yaw', '0:80')
  const [e0, e1] = range('elev', '-10:15')
  let best = fit(y0, e0)
  for (let yaw = y0; yaw <= y1; yaw += 10) for (let elev = e0; elev <= e1; elev += 5) { const f = fit(yaw, elev); if (f.iou > best.iou) best = f }
  for (let yaw = best.yaw - 8; yaw <= best.yaw + 8; yaw += 2) for (let elev = Math.max(e0, best.elev - 4); elev <= Math.min(e1, best.elev + 4); elev += 2) { const f = fit(yaw, elev); if (f.iou > best.iou) best = f }

  const out = flags.get('out') ?? 'renders/fit.png'
  const png = new PNG({ width: photo.w, height: photo.h })
  for (let y = 0; y < photo.h; y++) for (let x = 0; x < photo.w; x++) {
    const o = (y * photo.w + x) * 4, X = x - best.ox, Y = y - best.oy
    const ourPixel = X >= 0 && Y >= 0 && X < best.mask.w && Y < best.mask.h && best.mask.m[Y * best.mask.w + X] === 1
    const photoPixel = photo.m[y * photo.w + x] === 1
    png.data[o] = photoPixel ? 255 : 0
    png.data[o + 1] = photoPixel && ourPixel ? 255 : 0
    png.data[o + 2] = ourPixel ? 255 : 0
    png.data[o + 3] = 255
  }
  writeFileSync(out, PNG.sync.write(png))
  console.log(JSON.stringify({ pose: poseName, part, iou: Number(best.iou.toFixed(3)), yaw: best.yaw, elev: best.elev, overlay: out }))
}
