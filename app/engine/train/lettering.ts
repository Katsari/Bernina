import { DataTexture, RGBAFormat, type Texture } from 'three'

export const WIDTH = 1024
export const HEIGHT = 512

/** Where each piece lies in the atlas, as u0, v0, u1, v1 with v up. */
export const DECALS = {
  rhb: [0, 0.875, 1, 1],
  /** The same in Italian, "Ferrovia retica", for the left side, as the real cars carry two languages. */
  retica: [0, 0.75, 1, 0.875],
  express: [0, 0.5, 1, 0.75],
  number: [0, 0.375, 0.375, 0.5],
  /** The ABe 4/4 III's running number. */
  number56: [0.625, 0.375, 0.8125, 0.5],
  arms: [0.375, 0.25, 0.5, 0.5],
  first: [0.5, 0.375, 0.5625, 0.5],
  second: [0.5625, 0.375, 0.625, 0.5],
  unesco: [0, 0.25, 0.375, 0.375],
} as const

export type DecalName = keyof typeof DECALS

export function decalAspect(name: DecalName): number {
  const [u0, v0, u1, v1] = DECALS[name]
  return ((u1 - u0) * WIDTH) / ((v1 - v0) * HEIGHT)
}

export function blankLettering(): Texture {
  const blank = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat)
  blank.needsUpdate = true
  return blank
}
