/**
 * The tunnels of the line as numbers, no scene: where each tube runs, its
 * avalanche galleries and their open side, the cross-section, and how much
 * daylight reaches each point inside. Chainages are the ones `track.bin`
 * uses; `u` runs across the track toward `side`, `v` up from the curve.
 */
import { Vector3 } from 'three'
import type { TrackLine } from './line'
import galleryData from './galleries.json'

/** Metres. Single track horseshoe, wide enough for a 2.65 m car and the contact wire at 5.7 m. */
export const TUBE = {
  halfWidth: 2.5,
  springline: 3.6,
  floor: -0.45,
  /** Top of the ballast bed, as the track meshes draw it. */
  ballastTop: 0.05,
} as const
export const CROWN = TUBE.springline + TUBE.halfWidth

/** Metres into the hill over which daylight from a mouth falls to a third. */
export const MOUTH_FADE = 9
/** Share of daylight inside an avalanche gallery, through its open side. */
export const GALLERY_LIGHT = 0.6
/** Metres past a gallery's end over which its light fades into the rock tunnel. */
export const GALLERY_EDGE = 10
/** Metres from a mouth where the tube is lined with masonry, as most portals are. */
export const LINED_MOUTH = 12
/** Metres between refuge niches, alternating sides. */
export const NICHE_SPACING = 50
/** Metres between catenary brackets on the crown. */
export const BRACKET_SPACING = 25
/** Metres between gallery pillars. */
export const PILLAR_SPACING = 4.5
/** A gallery pillar, metres: half its length along the track, how far it stands out past the tube's wall, and the lintel and roof slab over it, over the track curve. */
export const GALLERY_PILLAR = { half: 0.42, out: 0.55, lintel: 4.85, slabTop: 6.5 } as const
/** A gallery's roof slab, metres: half its width across the track, and how thick it is under `GALLERY_PILLAR.slabTop`. */
export const GALLERY_SLAB = { halfWidth: TUBE.halfWidth + 0.8, depth: 1 } as const

export interface GallerySpan {
  start: number
  end: number
  /** +1 when the valley, and so the open side, is toward `side`, -1 the other way. */
  open: 1 | -1
}

export interface TunnelPlan {
  index: number
  name: string
  /** Chainages of the two portal faces, as `portalFaces` found them. */
  start: number
  end: number
  galleries: GallerySpan[]
  /** Centre and radius of a sphere round the whole tube, world metres. */
  centre: Vector3
  radius: number
  /** x, y, z of the curve every `SAMPLE_STEP` metres from `start`, for point queries. */
  samples: Float32Array
  /** Unit horizontal x, z across the track at each sample. */
  sides: Float32Array
}

/** Metres between the centreline samples a point query walks. */
export const SAMPLE_STEP = 2

interface GalleryRecord {
  start: number
  end: number
  name: string
}

const GALLERIES: GalleryRecord[] = (galleryData as { galleries: GalleryRecord[] }).galleries

/** Every gallery's chainage range as mapped, before the tunnels' portal faces clip it. */
export const GALLERY_SPANS: readonly { start: number; end: number }[] = GALLERIES

/** Metres from a gallery's end within which a tunnel's mapped portal is that gallery's own mouth. */
const GALLERY_MOUTH = 12

/** True when chainage `s` is within `GALLERY_MOUTH` of a gallery's end: a portal there opens into the gallery, not the hill. */
export function atGalleryEnd(s: number): boolean {
  return GALLERY_SPANS.some((g) => Math.abs(s - g.start) <= GALLERY_MOUTH || Math.abs(s - g.end) <= GALLERY_MOUTH)
}

/**
 * Metres out from the track at which the valley side is judged. Far enough
 * that the ground stamped round the line (the bed, and the cover over a
 * tunnel) does not decide it, so the raw slope does.
 */
const VALLEY_PROBE = 40

/** +1 when the valley lies toward `sideAt` along chainages `start` to `end`, -1 the other way. */
export function valleySide(line: TrackLine, start: number, end: number, groundAt: (x: number, z: number) => number): 1 | -1 {
  const p = new Vector3()
  const t = new Vector3()
  const side = new Vector3()
  let right = 0
  for (let s = start; s <= end; s += 10) {
    line.pointAtChainage(s, p)
    sideAt(line, s, t, side)
    right += groundAt(p.x - side.x * VALLEY_PROBE, p.z - side.z * VALLEY_PROBE) - groundAt(p.x + side.x * VALLEY_PROBE, p.z + side.z * VALLEY_PROBE)
  }
  return right >= 0 ? 1 : -1
}

/** Across the track at a chainage: the horizontal unit vector right of the way to Tirano. */
export function sideAt(line: TrackLine, s: number, tangent: Vector3, out: Vector3): Vector3 {
  line.tangentAtChainage(s, tangent)
  const l = Math.hypot(tangent.x, tangent.z) || 1
  return out.set(-tangent.z / l, 0, tangent.x / l)
}

/**
 * @param faces Chainage of each portal face, two per tunnel in line order, as `portalFaces` returns them.
 * @param groundAt Ground height at world x, z, to find which side of a gallery faces the valley.
 */
export function planTunnels(line: TrackLine, faces: readonly { chainage: number }[], groundAt: (x: number, z: number) => number): TunnelPlan[] {
  const p = new Vector3()
  const t = new Vector3()
  const side = new Vector3()
  return line.tunnels.map((span, index) => {
    // From face to face: a tube that started at the mapped end would stand out in front of the portal.
    const start = faces[2 * index]?.chainage ?? span.start
    const end = faces[2 * index + 1]?.chainage ?? span.end
    const galleries: GallerySpan[] = []
    for (const g of GALLERIES) {
      const a = Math.max(g.start, start)
      const b = Math.min(g.end, end)
      if (b - a < 5) continue
      galleries.push({ start: a, end: b, open: valleySide(line, g.start, g.end, groundAt) })
    }
    const count = Math.max(2, Math.ceil((end - start) / SAMPLE_STEP) + 1)
    const samples = new Float32Array(count * 3)
    const sides = new Float32Array(count * 2)
    const centre = new Vector3()
    for (let i = 0; i < count; i++) {
      const s = Math.min(start + i * SAMPLE_STEP, end)
      line.pointAtChainage(s, p)
      sideAt(line, s, t, side)
      samples.set([p.x, p.y, p.z], i * 3)
      sides.set([side.x, side.z], i * 2)
      centre.add(p)
    }
    centre.divideScalar(count)
    let radius = 0
    for (let i = 0; i < count; i++) {
      radius = Math.max(radius, Math.hypot(samples[i * 3]! - centre.x, samples[i * 3 + 1]! - centre.y, samples[i * 3 + 2]! - centre.z))
    }
    return { index, name: span.name, start, end, galleries, centre, radius: radius + CROWN, samples, sides }
  })
}

function smooth01(x: number): number {
  const c = Math.min(Math.max(x, 0), 1)
  return c * c * (3 - 2 * c)
}

/** 0 to 1: how far into a gallery, with its light eased out over `GALLERY_EDGE` past each end. */
export function galleryShare(plan: TunnelPlan, s: number): number {
  let share = 0
  for (const g of plan.galleries) {
    const outside = Math.max(g.start - s, s - g.end, 0)
    share = Math.max(share, 1 - smooth01(outside / GALLERY_EDGE))
  }
  return share
}

/** Share of open daylight at chainage `s`, 1 outside the tube or at a mouth, near 0 deep in rock. */
export function daylightAt(plan: TunnelPlan, s: number): number {
  if (s <= plan.start || s >= plan.end) return 1
  const mouths = Math.exp(-(s - plan.start) / MOUTH_FADE) + Math.exp(-(plan.end - s) / MOUTH_FADE)
  return Math.min(1, mouths + GALLERY_LIGHT * galleryShare(plan, s))
}

/** The gallery's open side at `s`, or 0 in rock. */
export function openSideAt(plan: TunnelPlan, s: number): number {
  for (const g of plan.galleries) if (s >= g.start && s <= g.end) return g.open
  return 0
}

/** The tunnel whose tube holds chainage `s`, or null. */
export function planAtChainage(plans: readonly TunnelPlan[], s: number): TunnelPlan | null {
  for (const plan of plans) if (s > plan.start && s < plan.end) return plan
  return null
}

/** Daylight share at a chainage anywhere on the line. */
export function daylightOnLine(plans: readonly TunnelPlan[], s: number): number {
  const plan = planAtChainage(plans, s)
  return plan ? daylightAt(plan, s) : 1
}

export interface TubeHit {
  plan: TunnelPlan
  chainage: number
  /** Metres across the track, toward `side`. */
  u: number
  /** Metres above the curve. */
  v: number
}

/**
 * The tube a world point is inside, or null. Walks the centreline samples of
 * each tunnel whose bounding sphere holds the point, so it costs a few
 * hundred distance checks at most, and none out in the open.
 */
export function tubeAt(plans: readonly TunnelPlan[], x: number, y: number, z: number, out: TubeHit, margin = 0.3): TubeHit | null {
  for (const plan of plans) {
    const dx = x - plan.centre.x
    const dy = y - plan.centre.y
    const dz = z - plan.centre.z
    if (dx * dx + dy * dy + dz * dz > plan.radius * plan.radius) continue
    const n = plan.samples.length / 3
    let best = -1
    let bestD = Infinity
    for (let i = 0; i < n; i++) {
      const ex = x - plan.samples[i * 3]!
      const ez = z - plan.samples[i * 3 + 2]!
      const d = ex * ex + ez * ez
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    if (best < 0 || bestD > (TUBE.halfWidth + margin + SAMPLE_STEP) ** 2) continue
    const sx = plan.sides[best * 2]!
    const sz = plan.sides[best * 2 + 1]!
    const ex = x - plan.samples[best * 3]!
    const ez = z - plan.samples[best * 3 + 2]!
    const u = ex * sx + ez * sz
    // Along the track is the side turned a quarter.
    const along = ex * sz - ez * sx
    const v = y - plan.samples[best * 3 + 1]!
    if (Math.abs(u) > TUBE.halfWidth + margin || v < TUBE.floor - 1 || v > CROWN + margin) continue
    const s = plan.start + best * SAMPLE_STEP + along
    if (s <= plan.start || s >= plan.end) continue
    out.plan = plan
    out.chainage = s
    out.u = u
    out.v = v
    return out
  }
  return null
}
