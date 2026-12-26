/**
 * Wind curls: short painted strokes that ride the wind near the eye and curl
 * once at their end. The rules here are shared by the spawner and the
 * shader (`materials/nodes/wind-curls.ts` repeats `curlPoint` and
 * `curlSize`; change both together). No three.js, so `npm run test:weather`
 * checks them in Node.
 *
 * A curl's path lies in a plane facing the eye, in units of its own length:
 * a lead arc, bending a little either way or against the curl for an S,
 * then a spiral whose radius shrinks as it turns, so the end rolls in like
 * a brush flick and never closes on itself.
 */

export const CURL = {
  /** Most curls alive at once, one instanced draw. */
  max: 48,
  /** New curls per second at full wind on an exposed ridge. */
  rateMost: 24,
  /** Curls per second on a fully exposed ridge in calm air, so a still evening still shows a few. */
  rateCalm: 2,
  /** Curls that start together and travel along the wind as a loose group. */
  group: [2, 4] as const,
  /** Metres apart, at most, and seconds between starts within a group. */
  groupSpread: 4,
  groupStagger: 0.35,
  /** No curl starts nearer than this, metres; the shader fades any that drift closer out from `near` to `nearSoft`. */
  near: 4,
  nearSoft: 5.5,
  /** Metres ahead a curl may start. */
  spawn: [6, 50] as const,
  /** Metres from the eye over which a curl fades out. */
  fade: [45, 60] as const,
  /** Drawn length of the stroke along its path, in pixels at 1080 lines. */
  lengthPx: [70, 300] as const,
  /** Most length along the path, metres, wherever the stroke is. */
  lengthMost: 7,
  /** Width at the stroke's widest, pixels at 1080 lines, and its share of the drawn length before that clamp. */
  widthPx: [3, 8] as const,
  widthShare: 0.032,
  /** Share of the length the spiral takes; the lead arc takes the rest. */
  curlShare: 0.55,
  /** Radians the spiral turns, and the most a whole stroke may turn. */
  turn: [3.4, 5.76] as const,
  turnMost: (330 * Math.PI) / 180,
  /** Radians the lead arc bends: a little either way for a hook, more against the curl for an S, which `sShare` of the strokes are. */
  lead: [0.05, 0.25] as const,
  leadS: [0.35, 0.65] as const,
  sShare: 0.3,
  /** How fast the spiral tightens, per radian turned. */
  tighten: [0.3, 0.6] as const,
  /** Seconds a curl lives: drawn on, held, drawn off. */
  life: [1.1, 2] as const,
  /** Metres of path before the length clamps, picked per curl. */
  natural: [2.5, 5] as const,
  /** Alpha at the stroke's middle in full light. */
  opacity: 0.5,
  /** Life shares by which the head is drawn on, and from which the tail lifts. */
  drawnBy: 0.45,
  liftFrom: 0.55,
  /** Most tilt of the stroke off the wind's direction on screen, from the air rising or sinking, as a slope. */
  tiltMost: 0.3,
}

/** Pixels on screen are counted at this many lines, so a curl keeps its share of the frame at any resolution. */
export const CURL_REF_LINES = 1080

/** Radians one pixel at 1080 lines spans. @param fovDeg The camera's vertical field of view, degrees. */
export function refPixel(fovDeg: number): number {
  return (2 * Math.tan((fovDeg * Math.PI) / 360)) / CURL_REF_LINES
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi)
}

/**
 * Whether curls show in this weather: dry and no snowfall. In rain and a
 * storm the slanting streaks show the wind, and in snowfall the flakes do.
 * @param rain 0 dry, 1 rain, 1.5 storm. @param snow 0 to 1 snowfall.
 */
export function curlsShown(rain: number, snow: number): boolean {
  return rain < 0.5 && snow < 0.5
}

/**
 * Curls a second.
 * @param strength Wind, 0 calm to 1 storm.
 * @param exposure 0 in a sheltered valley to 1 on a ridge or pass (`windExposure`).
 * @param grey 0 clear to 1 overcast; a grey sky shows fewer.
 */
export function curlRate(strength: number, exposure: number, grey: number): number {
  const open = clamp(exposure, 0, 1)
  const windy = CURL.rateMost * smoothstep(0.06, 0.7, strength) * (0.35 + 0.65 * open)
  return Math.max(windy, CURL.rateCalm * open * open) * (1 - 0.6 * clamp(grey, 0, 1))
}

/**
 * 0 sheltered to 1 exposed.
 * @param relief Ground under the camera minus the mean ground 150 m around, metres.
 * @param elevation Metres above sea level.
 * @param above Camera height above the ground, metres.
 */
export function windExposure(relief: number, elevation: number, above: number): number {
  return Math.max(smoothstep(5, 60, relief), smoothstep(2200, 2900, elevation), 0.7 * smoothstep(60, 300, above))
}

/**
 * Upward over horizontal motion of air following the ground: positive on a
 * windward slope, negative on a lee slope, capped so a cliff does not send
 * a curl straight up.
 * @param gradX Ground rise per metre east (world +X). @param gradZ Per metre world +Z.
 * @param dirX Unit wind toward, x. @param dirZ Unit wind toward, z.
 */
export function windwardRise(gradX: number, gradZ: number, dirX: number, dirZ: number): number {
  return clamp(gradX * dirX + gradZ * dirZ, -0.35, 0.6)
}

/** One curl's shape: what `curlPoint` draws. */
export interface CurlShape {
  /** Radians the lead arc bends; its sign is the side it bends to. */
  lead: number
  /** Radians the spiral turns, positive. */
  turn: number
  /** Per radian; the spiral's radius falls by e^(-tighten * angle). */
  tighten: number
  /** 1 curls toward the plane's up, -1 toward its down. */
  sense: number
}

/** A shape from four random numbers in [0, 1) and a sense, written into `out` when given. */
export function curlShape(a: number, b: number, c: number, d: number, sense: number, out: CurlShape = { lead: 0, turn: 0, tighten: 0, sense: 1 }): CurlShape {
  // A negative lead bends against the curl, which makes an S.
  out.lead = d < CURL.sShare
    ? -(CURL.leadS[0] + (CURL.leadS[1] - CURL.leadS[0]) * a)
    : (CURL.lead[0] + (CURL.lead[1] - CURL.lead[0]) * a) * (d < (1 + CURL.sShare) / 2 ? -1 : 1)
  out.turn = Math.min(CURL.turn[0] + (CURL.turn[1] - CURL.turn[0]) * b, CURL.turnMost - Math.abs(out.lead))
  out.tighten = CURL.tighten[0] + (CURL.tighten[1] - CURL.tighten[0]) * c
  out.sense = sense < 0 ? -1 : 1
  return out
}

/** Radians the stroke's direction turns from start to end, both parts. */
export function curlTotalTurn(shape: CurlShape): number {
  return Math.abs(shape.lead) + shape.turn
}

/** The spiral's starting radius in stroke lengths, so the spiral takes `CURL.curlShare` of the length. */
export function curlRadius(shape: CurlShape): number {
  const c = shape.tighten
  return (CURL.curlShare * c) / (1 - Math.exp(-c * shape.turn))
}

/**
 * The point at `l` (0 start to 1 end, by length along the path) in the
 * curl's plane, in stroke lengths, before centring; x along the wind, y
 * toward the plane's up times `sense`. Writes x, y and the direction of
 * travel there (radians from +x) into `out`.
 */
export function curlPoint(shape: CurlShape, l: number, out: { x: number; y: number; angle: number }): void {
  const leadLength = 1 - CURL.curlShare
  const b = shape.lead
  const r1 = leadLength / b
  const t = (b * Math.min(l, leadLength)) / leadLength
  let x = r1 * Math.sin(t)
  let y = r1 * (1 - Math.cos(t))
  let angle = t
  if (l > leadLength) {
    const c = shape.tighten
    const rho = curlRadius(shape)
    const psi = -Math.log(Math.max(1 - (c * (l - leadLength)) / rho, 1e-6)) / c
    const k = rho / (1 + c * c)
    const e = Math.exp(-c * psi)
    const a = b + psi
    x += k * (e * (Math.sin(a) - c * Math.cos(a)) - (Math.sin(b) - c * Math.cos(b)))
    y += k * (e * (-c * Math.sin(a) - Math.cos(a)) - (-c * Math.sin(b) - Math.cos(b)))
    angle = a
  }
  out.x = x
  out.y = y * shape.sense
  out.angle = angle * shape.sense
}

/** Where the stroke's path is centred in its plane, in stroke lengths: the path is drawn less this point. */
export const CURL_CENTRE = { x: 0.45, y: 0 } as const

/**
 * The drawn length along the path and the widest width, metres, of a curl
 * whose natural length is `natural` metres at `dist` metres from the eye.
 * @param pixel Radians a pixel at 1080 lines spans (`refPixel`).
 */
export function curlSize(natural: number, dist: number, pixel: number): { length: number; width: number } {
  const metresPerPixel = Math.max(dist, 1e-3) * pixel
  const length = Math.min(clamp(natural, CURL.lengthPx[0] * metresPerPixel, CURL.lengthPx[1] * metresPerPixel), CURL.lengthMost)
  const widthPx = clamp((length / metresPerPixel) * CURL.widthShare, CURL.widthPx[0], CURL.widthPx[1])
  return { length, width: widthPx * metresPerPixel }
}

/** 0 to 1, how much of a curl shows at `dist` metres: none within `CURL.near`, none past `CURL.fade[1]`. */
export function curlDistanceFade(dist: number): number {
  return smoothstep(CURL.near, CURL.nearSoft, dist) * (1 - smoothstep(CURL.fade[0], CURL.fade[1], dist))
}

/**
 * The drawn part of the path at life share `k` (0 born to 1 gone): the
 * brush draws the head on from the start, then lifts the tail after it, so
 * the stroke ends wound into its curl.
 */
export function curlWindow(k: number): { tail: number; head: number } {
  return { tail: smoothstep(CURL.liftFrom, 1, k), head: smoothstep(0, CURL.drawnBy, k) }
}
