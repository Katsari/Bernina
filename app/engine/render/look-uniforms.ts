/**
 * Uniforms that follow a value of the look files on every render, so the
 * live tuning panel's edits show at once without rebuilding a shader.
 */
import { Color } from 'three/webgpu'
import { uniform } from 'three/tsl'

export function lookNumber(read: () => number) {
  return uniform(read()).onRenderUpdate(read)
}

/** A '#rrggbb' look colour as a linear colour uniform. */
export function lookColour(read: () => string) {
  let shown = read()
  const colour = new Color(shown)
  return uniform(colour).onRenderUpdate(() => {
    const wanted = read()
    if (wanted !== shown) {
      colour.set(wanted)
      shown = wanted
    }
    return colour
  })
}
