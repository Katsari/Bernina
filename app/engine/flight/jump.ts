import { FEEL } from './flyer'

export const JUMP_BACK = 450
const OVER_PLACE = 140
const OVER_PATH = 60
const PATH_SAMPLES = 12

export interface JumpPose {
  x: number
  y: number
  z: number
  /** Radians, the flyer's convention: 0 looks along -Z (north), positive turns west. */
  heading: number
  pitch: number
}

export function jumpPose(x: number, z: number, heading: number, floorAt: (x: number, z: number) => number): JumpPose {
  const fx = -Math.sin(heading)
  const fz = -Math.cos(heading)
  const px = x - fx * JUMP_BACK
  const pz = z - fz * JUMP_BACK
  const ground = floorAt(x, z)
  let y = ground + OVER_PLACE
  for (let i = 0; i <= PATH_SAMPLES; i++) {
    const t = i / PATH_SAMPLES
    y = Math.max(y, floorAt(px + (x - px) * t, pz + (z - pz) * t) + OVER_PATH)
  }
  const pitch = Math.max(-FEEL.maxPitch, Math.min(0, Math.atan2(ground + 20 - y, JUMP_BACK)))
  return { x: px, y, z: pz, heading, pitch }
}
