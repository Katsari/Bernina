/**
 * Look values (`painterly/look/`) as uniforms read every frame, so an edit
 * from the live tuning panel, which changes the look object in place, shows
 * without rebuilding a material.
 */
import { Color, type Node } from 'three/webgpu'
import { uniform, vec3 } from 'three/tsl'
import { perFrame } from './per-frame'

/** A number from a look file. */
export function lookNumber(read: () => number): Node<'float'> {
  return perFrame(uniform(read()).onFrameUpdate(read))
}

/** A display sRGB '#rrggbb' colour from a look file, as linear RGB. */
export function lookColour(read: () => string): Node<'vec3'> {
  const colour = new Color(read())
  const node = perFrame(uniform(colour).onFrameUpdate(() => colour.set(read())))
  return vec3(1).mul(node)
}

type NumberKeys<T> = { [K in keyof T]: T[K] extends number ? K : never }[keyof T]

/** Every number in a look section as a uniform read each frame. */
export function lookNumbers<T extends object>(section: T): { [K in NumberKeys<T>]: Node<'float'> } {
  const out: Record<string, Node<'float'>> = {}
  for (const [key, value] of Object.entries(section)) {
    if (typeof value === 'number') out[key] = lookNumber(() => (section as Record<string, number>)[key]!)
  }
  return out as { [K in NumberKeys<T>]: Node<'float'> }
}

/** Every colour in a look section as linear RGB read each frame. */
export function lookColours<T extends Record<string, string>>(section: T): { [K in keyof T]: Node<'vec3'> } {
  const out: Record<string, Node<'vec3'>> = {}
  for (const key of Object.keys(section)) out[key] = lookColour(() => section[key]!)
  return out as { [K in keyof T]: Node<'vec3'> }
}
