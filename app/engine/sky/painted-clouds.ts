/**
 * Where the painted cloud sprites stand: one sprite on each cell of a grid
 * that drifts with the clouds, wherever the volumetric clouds' coverage
 * (the same noise and the same formula as `lighting/cloud-volume.ts`) puts
 * a cloud, and one on each summit that holds cloud. So the painted clouds
 * sit where the cloud shadows fall and the god rays break through.
 *
 * Each cell picks one sprite from each set (noon, golden, overcast) and
 * draws those whose set the time and weather call for, crossfading as the
 * mix changes. No three.js, so Node tests check it.
 */
import { AIR_LOOK } from '../painterly/look/air'
import { CLOUD_SPRITES, type CloudSet } from './cloud-atlas'
import { CLOUD_NOISE_SIZE } from './cloud-noise'
import { CLOUD_TILES } from './cloud-layer'
import type { CloudPeak } from './cloud-peaks'

/** Most sprites drawn at once; the nearest are kept. */
export const PAINTED_CLOUDS = 48
/** Metres across a grid cell, in the clouds' drifted space; divides the drift's wrap so cells keep their sprite. */
const CELL = 4096
const CELLS_PER_WRAP = 5
/** Metres to the farthest sprite, and where sprites start to fade out toward it. */
const REACH = 30_000
const FADE_FROM = 21_000
/** Share of the opacity a set needs before its sprite is drawn. */
const LEAST_SHARE = 0.02
/** Most sprites one cloud is split into when it is near. */
const MOST_PIECES = 4

const look = AIR_LOOK.clouds
const mostAngle = (look.spriteMostAngle * Math.PI) / 180
const SETS: readonly CloudSet[] = ['noon', 'golden', 'overcast']
const spritesOf = SETS.map((set) => CLOUD_SPRITES.flatMap((s, i) => (s.set === set ? [i] : [])))

export interface CloudLayerNow {
  coverage: number
  baseY: number
  topY: number
  towers: number
}

export interface CloudView {
  /** Eye, world metres. */
  x: number
  y: number
  z: number
  /** Horizontal unit vector the camera looks along. */
  forwardX: number
  forwardZ: number
  /** Half the horizontal field of view, radians. */
  halfFov: number
}

/**
 * Sprites as two vec4 each: (x, y, z, half width) in world metres, then
 * (half height, sprite index into `CLOUD_SPRITES`, opacity, cosine of the
 * angle the sprite spans round its middle seen from the eye).
 */
export interface PaintedCloudList {
  data: Float32Array
  count: number
}

export function newPaintedCloudList(): PaintedCloudList {
  return { data: new Float32Array(PAINTED_CLOUDS * 8), count: 0 }
}

/** How the painted clouds take the light this frame; `lighting/painted-clouds.ts` applies it. */
export interface PaintedCloudLight {
  /** Linear paint lightness below which a texel takes only the shade's light, and above which only the sun's. */
  bandFrom: number
  bandTo: number
  /** Share of the sun's light on the lit side. */
  sun: number
  /** Share of the sun's light scattered into the shaded side. */
  scatter: number
  /** How far the sun and shade colours tint the clouds. */
  tint: number
  /** Share of the paint's own hue turned grey. */
  grey: number
}

export function newPaintedCloudLight(): PaintedCloudLight {
  return { bandFrom: look.spriteBandFrom, bandTo: look.spriteBandTo, sun: look.spriteSun, scatter: 0, tint: look.spriteTint, grey: 0 }
}

/**
 * 0 to 1: how far the clouds take the high sun's fair light. Only a high
 * sun in fair weather by day gets it; grey and wet decks keep their gloom.
 * @param solarSine Sine of the sun's elevation, negative below the horizon.
 * @param gloom The cloud layer's gloom, 0 white to 1 a rain deck.
 * @param night 0 by day to 1 at full night.
 */
export function highSunShare(solarSine: number, gloom: number, night: number): number {
  const toSine = (degrees: number): number => Math.sin((degrees * Math.PI) / 180)
  const fair = 1 - smoothstep(0.05, look.spriteFairGloom, gloom)
  return smoothstep(toSine(look.spriteHighFrom), toSine(look.spriteHighTo), solarSine) * fair * (1 - Math.min(Math.max(night, 0), 1))
}

/** The clouds' light for one moment, with `highSunShare`'s arguments. Allocates nothing. */
export function paintedCloudLight(solarSine: number, gloom: number, night: number, out: PaintedCloudLight): PaintedCloudLight {
  const high = highSunShare(solarSine, gloom, night)
  const mix = (a: number, b: number): number => a + (b - a) * high
  out.bandFrom = mix(look.spriteBandFrom, look.spriteBandFromHigh)
  out.bandTo = mix(look.spriteBandTo, look.spriteBandToHigh)
  out.sun = mix(look.spriteSun, look.spriteSunHigh)
  out.scatter = look.spriteScatterHigh * high
  out.tint = mix(look.spriteTint, look.spriteTintHigh)
  out.grey = look.spritePaintGreyHigh * high
  return out
}

type Vec3 = readonly [number, number, number]

/**
 * Where a unit view `direction` lands on a sprite, in its own half sizes
 * (-1 to 1 across and up inside it), as `lighting/painted-clouds.ts` works
 * it out. The sprite faces the eye and keeps its right edge level. It
 * depends on the eye's position only, never on where the camera looks, so
 * a cloud stays put in the world as the view turns. `toward` runs from the
 * eye to the sprite's middle, metres. Null when the direction misses the
 * sprite's plane.
 */
export function spriteCoordinates(direction: Vec3, toward: Vec3, halfWidth: number, halfHeight: number): [number, number] | null {
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const distance = Math.hypot(...toward)
  const middle: Vec3 = [toward[0] / distance, toward[1] / distance, toward[2] / distance]
  const facing = dot(direction, middle)
  if (facing <= 0) return null
  const along = distance / facing
  const offset: Vec3 = [direction[0] * along - toward[0], direction[1] * along - toward[1], direction[2] * along - toward[2]]
  const rightLength = Math.max(Math.hypot(middle[2], middle[0]), 1e-6)
  const right: Vec3 = [-middle[2] / rightLength, 0, middle[0] / rightLength]
  const up: Vec3 = [right[1] * middle[2] - right[2] * middle[1], right[2] * middle[0] - right[0] * middle[2], right[0] * middle[1] - right[1] * middle[0]]
  return [dot(offset, right) / halfWidth, dot(offset, up) / halfHeight]
}

function hash(i: number, j: number, k: number): number {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 1440662683)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Trilinear, repeating read of the cloud noise cube at texture coordinates (u, v, w), one channel. */
export function noiseAt(noise: Uint8Array, u: number, v: number, w: number, channel: number): number {
  const n = CLOUD_NOISE_SIZE
  const at = (t: number): [number, number, number] => {
    const x = t * n - 0.5
    const i = Math.floor(x)
    return [((i % n) + n) % n, (((i + 1) % n) + n) % n, x - i]
  }
  const [x0, x1, fx] = at(u)
  const [y0, y1, fy] = at(v)
  const [z0, z1, fz] = at(w)
  const t = (x: number, y: number, z: number): number => noise[((z * n + y) * n + x) * 4 + channel]! / 255
  const lo = (t(x0, y0, z0) * (1 - fx) + t(x1, y0, z0) * fx) * (1 - fy) + (t(x0, y1, z0) * (1 - fx) + t(x1, y1, z0) * fx) * fy
  const hi = (t(x0, y0, z1) * (1 - fx) + t(x1, y0, z1) * fx) * (1 - fy) + (t(x0, y1, z1) * (1 - fx) + t(x1, y1, z1) * fx) * fy
  return lo * (1 - fz) + hi * fz
}

/** 0 to 1: how much cloud the volumetric field allows at drifted point (dx, dz), as `cloud-volume.ts` works it out. */
export function coverageAt(noise: Uint8Array, dx: number, dz: number, evolve: number, layer: CloudLayerNow): number {
  const tile = CLOUD_TILES.coverage
  const u = dx / tile
  const v = (evolve * 0.25) / tile
  const w = dz / tile
  const r = noiseAt(noise, u, v, w, 0)
  const g = noiseAt(noise, u, v, w, 1)
  const b = noiseAt(noise, u, v, w, 2)
  const even = Math.min(Math.max((r * 0.45 + b * 0.55 - 0.38) / 0.38, 0), 1)
  const threshold = 1 - layer.coverage
  const local = smoothstep(threshold, threshold + look.coverSoft, even)
  const cell = smoothstep(0.52, 0.66, g) * smoothstep(0.1, 0.4, layer.coverage)
  return local + (cell - local) * layer.towers
}

interface Candidate {
  x: number
  y: number
  z: number
  halfWidth: number
  halfHeight: number
  sprite: number
  opacity: number
  distance: number
}

/**
 * Who uses a set's sprites: `sets` is the share of noon, golden and
 * overcast, adding up to 1. Rewrites `out`, sorted farthest first, so they
 * can be laid over each other in order.
 */
export class PaintedCloudField {
  private readonly candidates: Candidate[] = []

  constructor(private readonly noise: Uint8Array) {}

  update(view: CloudView, drift: { x: number; z: number; evolve: number }, layer: CloudLayerNow, peaks: readonly CloudPeak[], wind: { x: number; z: number }, sets: readonly number[], out: PaintedCloudList): PaintedCloudList {
    const list = this.candidates
    list.length = 0
    const add = (x: number, y: number, z: number, halfWidth: number, cover: number, seed: number): void => {
      const dx = x - view.x
      const dz = z - view.z
      const flat = Math.hypot(dx, dz)
      if (flat > REACH) return
      // Off the side of the view, with room for the sprite's own width and a turn of the camera.
      const angle = Math.acos(Math.min(Math.max((dx * view.forwardX + dz * view.forwardZ) / Math.max(flat, 1), -1), 1))
      if (flat > halfWidth * 2 && angle - Math.atan(halfWidth / flat) > view.halfFov + 0.35) return
      const fade = 1 - smoothstep(FADE_FROM, REACH, flat)
      for (let s = 0; s < SETS.length; s++) {
        const share = sets[s]! * cover * fade
        if (share < LEAST_SHARE) continue
        const pool = spritesOf[s]!
        const sprite = pool[Math.floor(hash(seed, s, 7) * pool.length)]!
        const aspect = CLOUD_SPRITES[sprite]!.height / CLOUD_SPRITES[sprite]!.width
        // A near cloud would span so much of the view that the lens stretches its ends, so it is drawn as up to four smaller sprites side by side, overlapping.
        const whole = Math.hypot(halfWidth, halfWidth * aspect)
        const eyeDistance = Math.hypot(flat, y + halfWidth * aspect * 0.8 - view.y)
        const shrink = Math.min(1, (Math.tan(mostAngle) * eyeDistance) / whole)
        const pieces = Math.min(MOST_PIECES, Math.ceil(0.75 / shrink))
        const across = flat > 1 ? [-dz / flat, dx / flat] : [1, 0]
        for (let p = 0; p < pieces; p++) {
          const piece = pieces === 1 ? sprite : pool[Math.floor(hash(seed, s, 11 + p) * pool.length)]!
          const along = pieces === 1 ? 0 : (p / (pieces - 1) - 0.5) * 2 * halfWidth * (1 - shrink)
          const px = x + across[0]! * along
          const pz = z + across[1]! * along
          const pieceAspect = CLOUD_SPRITES[piece]!.height / CLOUD_SPRITES[piece]!.width
          let pieceHalfWidth = halfWidth * shrink
          // A taller piece than the one sized above is held to the same angle.
          const reach = Math.hypot(px - view.x, pz - view.z, y + pieceHalfWidth * pieceAspect * 0.8 - view.y)
          pieceHalfWidth = Math.min(pieceHalfWidth, (Math.tan(mostAngle) * reach) / Math.hypot(1, pieceAspect) * 0.97)
          const halfHeight = pieceHalfWidth * pieceAspect
          // The base sits a little under the layer's base, as a painted cloud's soft underside.
          const middle = y + halfHeight * 0.8
          list.push({ x: px, y: middle, z: pz, halfWidth: pieceHalfWidth, halfHeight, sprite: piece, opacity: Math.min(share, 1), distance: Math.hypot(px - view.x, pz - view.z, middle - view.y) })
        }
      }
    }

    const reach = Math.ceil(REACH / CELL) + 1
    const centreI = Math.floor((view.x - drift.x) / CELL)
    const centreJ = Math.floor((view.z - drift.z) / CELL)
    const span = layer.topY - layer.baseY
    for (let j = centreJ - reach; j <= centreJ + reach; j++) {
      for (let i = centreI - reach; i <= centreI + reach; i++) {
        const wi = ((i % CELLS_PER_WRAP) + CELLS_PER_WRAP) % CELLS_PER_WRAP
        const wj = ((j % CELLS_PER_WRAP) + CELLS_PER_WRAP) % CELLS_PER_WRAP
        const seed = wi + wj * CELLS_PER_WRAP
        const px = (i + 0.2 + 0.6 * hash(wi, wj, 1)) * CELL
        const pz = (j + 0.2 + 0.6 * hash(wi, wj, 2)) * CELL
        const cover = coverageAt(this.noise, px, pz, drift.evolve, layer)
        if (cover < 0.05) continue
        const halfWidth = (CELL / 2) * (0.6 + 0.8 * cover) * (0.85 + 0.3 * hash(wi, wj, 3))
        // A strongly covered cell heaps higher.
        const y = layer.baseY + span * (0.15 + 0.25 * cover)
        add(px + drift.x, y, pz + drift.z, halfWidth, smoothstep(0.05, 0.45, cover), seed)
      }
    }
    // Clouds caught on the summits, a little downwind of each.
    for (let k = 0; k < peaks.length; k++) {
      const peak = peaks[k]!
      if (peak.hold < 0.05) continue
      const trail = look.peakRadius * look.peakTrail
      add(peak.x + wind.x * trail, peak.y + look.peakRadius * 0.15, peak.z + wind.z * trail, look.peakRadius, peak.hold * look.peakCover, 100 + k)
    }

    list.sort((a, b) => a.distance - b.distance)
    const count = Math.min(list.length, PAINTED_CLOUDS)
    const data = out.data
    for (let n = 0; n < count; n++) {
      // Farthest first, so each is laid over the ones behind it.
      const c = list[count - 1 - n]!
      const radius = Math.hypot(c.halfWidth, c.halfHeight)
      const o = n * 8
      data[o] = c.x
      data[o + 1] = c.y
      data[o + 2] = c.z
      data[o + 3] = c.halfWidth
      data[o + 4] = c.halfHeight
      data[o + 5] = c.sprite
      data[o + 6] = c.opacity
      data[o + 7] = Math.cos(Math.min(Math.atan(radius / Math.max(c.distance, 1)) * 1.05, Math.PI))
    }
    out.count = count
    return out
  }
}
