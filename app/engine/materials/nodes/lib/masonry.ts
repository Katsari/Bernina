/**
 * Stone patterns shared by the track, bridges, portals and tunnels: coursed
 * granite blocks and arch rings with dark mortar and lime bloom, crushed
 * ballast, and a bump from any height pattern. Every derivative is taken
 * outside any branch, since a 2 by 2 pixel quad can straddle two surfaces.
 */
import { Fn, abs, cross, dFdx, dFdy, dot, faceDirection, floor, float, fract, fwidth, length, max, min, mix, normalView, normalize, positionView, sign, smoothstep, step, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { BLOCK_LENGTH, COURSE_HEIGHT, VOUSSOIR_WIDTH } from '../track-surfaces'

/** 0 to 1 from a 2D cell, stable across frames. */
export const masonryHash = Fn(([p]: [Node<'vec2'>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar()
  p3.addAssign(dot(p3, p3.yzx.add(33.33)))
  return fract(p3.x.add(p3.y).mul(p3.z))
}).setLayout({ name: 'masonryHash', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] })

export interface StoneFace {
  /** Per-block colour multiplier. */
  tint: Node<'vec3'>
  /** 1 in a mortar joint, widened to a pixel so the line never breaks up. */
  joint: Node<'float'>
  /** 0 at a block's edge to 1 a few centimetres in: the rounded arris. */
  bevel: Node<'float'>
  /** Pale lime washed down from the bed joint above, 0 to 1. */
  lime: Node<'float'>
  /** 1 where blocks are several pixels tall, 0 where they are under one and the pattern would shimmer. */
  detail: Node<'float'>
}

/**
 * @param uv Face coordinates in metres: along the face and up it, or along the intrados and out from it on a ring.
 * @param ring 1 on an arch ring, 0 on a coursed wall.
 * @param ringWidth Ring thickness in metres.
 */
export function coursedStone(uv: Node<'vec2'>, ring: Node<'float'>, ringWidth: Node<'float'>): StoneFace {
  const fw = max(fwidth(uv), vec2(1e-4))
  const wall = float(1).sub(ring)
  const rowHeight = mix(float(COURSE_HEIGHT), max(ringWidth, 0.2), ring)
  const row = floor(uv.y.div(rowHeight))
  const rowHash = masonryHash(vec2(row, 3.7))
  const blockLength = mix(rowHash.mul(0.5).add(0.75).mul(BLOCK_LENGTH), float(VOUSSOIR_WIDTH), ring)
  const x = uv.x.div(blockLength).add(rowHash.mul(5).add(row.mul(0.5)).mul(wall))
  const column = floor(x)
  const id = masonryHash(vec2(column, row).add(0.37))
  const id2 = masonryHash(vec2(row, column).add(11.1))
  const fy = fract(uv.y.div(rowHeight))
  const fx = fract(x)
  const dy = min(fy, fy.oneMinus()).mul(rowHeight)
  const dx = min(fx, fx.oneMinus()).mul(blockLength)
  const jointAcross = float(1).sub(smoothstep(0.022, fw.x.add(0.022), dx))
  const jointAlong = float(1).sub(smoothstep(0.022, fw.y.add(0.022), dy)).mul(wall)
  const warm = id2.sub(0.5).mul(0.08)
  const tint = vec3(warm.add(1), 1, warm.oneMinus()).mul(id.sub(0.5).mul(mix(0.2, 0.12, ring)).add(1))
  const streaks = smoothstep(0.35, 0.8, masonryHash(vec2(floor(uv.x.mul(6)), row.add(5.3))))
  return {
    tint,
    joint: max(jointAcross, jointAlong),
    bevel: smoothstep(0, 0.09, min(dx, dy)),
    lime: smoothstep(0.55, 0.98, fy).mul(step(0.45, id2)).mul(streaks).mul(wall),
    detail: float(1).sub(smoothstep(0.05, 0.16, max(fw.x, fw.y))),
  }
}

export interface Ballast {
  /** Colour multiplier per stone, about 0.75 to 1.2. */
  tone: Node<'float'>
  /** 0 on a stone's face to 1 in the dark gap between stones. */
  gap: Node<'float'>
  /** 1 near, 0 where the 3 to 6 cm stones are under a pixel. */
  detail: Node<'float'>
}

/** Crushed granite of 3 to 6 cm at world `xz`, metres. */
export function ballastStones(xz: Node<'vec2'>): Ballast {
  const q = xz.mul(22)
  const cell = floor(q)
  const a = masonryHash(cell)
  const b = masonryHash(floor(q.mul(0.53).add(17.3)))
  const centre = vec2(a, masonryHash(cell.add(7.1))).mul(0.5).add(0.25)
  const d = length(fract(q).sub(centre))
  const speck = a.sub(0.5).mul(0.26).add(b.sub(0.5).mul(0.16)).sub(step(0.93, a).mul(0.22)).add(step(a, 0.05).mul(0.12))
  const pixel = max(length(fwidth(xz)), 1e-4)
  return {
    tone: speck.add(1),
    gap: smoothstep(0.38, 0.62, d),
    detail: float(1).sub(smoothstep(0.6, 1.6, pixel.mul(22))),
  }
}

/**
 * The view-space normal bent by the screen-space slope of `height` (Mikkelsen,
 * "Bump Mapping Unparametrized Surfaces on the GPU"), for `normalNode`.
 * @param scale Metres of relief per unit of `height`.
 */
export function bumpedNormal(height: Node<'float'>, scale: number | Node<'float'>): Node<'vec3'> {
  const slope = vec2(dFdx(height), dFdy(height)).mul(scale)
  const sigmaX = dFdx(positionView)
  const sigmaY = dFdy(positionView)
  const r1 = cross(sigmaY, normalView)
  const r2 = cross(normalView, sigmaX)
  const det = dot(sigmaX, r1).mul(faceDirection)
  const gradient = sign(det).mul(r1.mul(slope.x).add(r2.mul(slope.y)))
  return normalize(abs(det).mul(normalView).sub(gradient))
}
