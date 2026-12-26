/**
 * A small test world for the flown eagle in Node, shared by `test:bird` and
 * the motion review: ground from a height function, fixed landing spots,
 * and one train car running along +Z whose roof the eagle can land on.
 */
import { PerspectiveCamera } from 'three/webgpu'
import { FlightControls } from '../../app/engine/flight/flyer'
import { EaglePlay } from '../../app/engine/systems/bird/play'
import type { CarrierPose, PerchWorld } from '../../app/engine/systems/bird/perch-world'
import { standingSurface, type Cover, type PerchGround, type PerchSpot } from '../../app/engine/bird/perch'
import type { Surface } from '../../app/engine/bird/walk'

export const BIRD_DT = 1 / 60
/** Roof height of the test train over its frame's origin, metres. */
export const TEST_ROOF = 3.6

export interface TestWorld {
  height(x: number, z: number): number
  /** The drawn surface (roofs as drawn) and flight's floor (roofs with a margin); both default to `height`. */
  surface?(x: number, z: number): number
  floor?(x: number, z: number): number
  cover?(x: number, z: number): Cover
  spots: PerchSpot[]
  /** A car along x = 0 starting at `z0` and running toward +Z at `speed` m/s; blocked ahead within 20 m of `tunnelAt`. */
  train: { z0: number; speed: number; tunnelAt: number } | null
  /** Pylon arms: the spot's surface is a box 1.6 m along Z and `across` either side in X. */
  across?: number
  time: number
}

export function testPerchWorld(w: TestWorld): PerchWorld {
  const carrierPose = (out: CarrierPose): boolean => {
    if (!w.train) return false
    out.x = 0
    out.y = 0
    out.z = w.train.z0 + w.train.speed * w.time
    out.yaw = 0
    out.pitch = 0
    out.vx = 0
    out.vz = w.train.speed
    return true
  }
  const ground: PerchGround = {
    groundAt: (x: number, z: number) => w.height(x, z),
    surfaceAt: (x: number, z: number) => (w.surface ?? w.height)(x, z),
    coverAt: (x: number, z: number): Cover => w.cover?.(x, z) ?? 'open',
  }
  const fake = {
    ...ground,
    tick: () => false,
    stillGood: () => true,
    spotsNear: (_x: number, _z: number, out: PerchSpot[]) => {
      out.length = 0
      out.push(...w.spots)
      if (w.train) {
        const c: CarrierPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vz: 0 }
        carrierPose(c)
        out.push({ kind: 'train', x: 0, y: TEST_ROOF, z: c.z, vx: 0, vz: c.vz, approach: NaN, carrier: 0, room: 1 })
      }
    },
    carrier: (_id: number, out: CarrierPose) => carrierPose(out),
    blockedAhead: (pose: CarrierPose) => (w.train ? pose.z > w.train.tunnelAt - 20 : false),
    surfaceFor: (spot: PerchSpot): Surface => {
      if (spot.kind === 'train') return { heightAt: (x, z) => (Math.abs(x) < 0.55 && Math.abs(z) < 7 ? TEST_ROOF : NaN), blocked: () => false }
      if (spot.kind === 'pylon') return { heightAt: (x, z) => (Math.abs(x - spot.x) < (w.across ?? 3) && Math.abs(z - spot.z) < 0.8 ? spot.y : NaN), blocked: () => false }
      if (spot.kind === 'tree') return { heightAt: (x, z) => (Math.hypot(x - spot.x, z - spot.z) < 0.3 ? spot.y : NaN), blocked: () => false }
      return standingSurface(ground, spot)
    },
    pointOfInterest: () => false,
  }
  return fake as unknown as PerchWorld
}

export interface TestPlay {
  play: EaglePlay
  controls: FlightControls
  camera: PerspectiveCamera
  /** Steps `n` frames of `BIRD_DT`. */
  step(n?: number): void
}

export function testPlay(w: TestWorld, windStrength = 0): TestPlay {
  const play = new EaglePlay({
    heightAt: w.height,
    floorAt: (x, z) => (w.floor ?? w.height)(x, z),
    solidAt: (x, z) => (w.floor ?? w.height)(x, z),
    waterAt: () => -Infinity,
    canopyAt: () => -Infinity,
    obstacles: () => null,
    surfaceAt: (x, z) => (w.surface ?? w.height)(x, z),
    sun: () => ({ x: 0, y: 0.8, z: 0.6 }),
    wind: () => ({ x: 1, z: 0, strength: windStrength }),
    elevationOffset: 2000,
    half: 1e5,
  })
  play.perches = testPerchWorld(w)
  const controls = new FlightControls()
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1e5)
  const step = (n = 1): void => {
    for (let i = 0; i < n; i++) {
      w.time += BIRD_DT
      play.update(BIRD_DT, controls, camera)
    }
  }
  return { play, controls, camera, step }
}
