/**
 * Aerial perspective along a sight line, shared by the atmosphere pass (the
 * ground) and the clouds pass (the clouds), so both fade into the same air.
 * Painted as a painter lays depth: the haze comes in a few soft bands from
 * the near slopes to the far ridges, each paler, cooler and lower in
 * contrast, turning toward the colour of the sky behind. The air is crisp
 * high up and gathers in the valleys, and far past the loaded terrain it
 * closes into a veil. Toward a low sun the haze glows, lit from behind.
 */
import { clamp, exp2, float, floor, fract, log2, max, min, mix, pow, smoothstep, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { WORLD } from '../geo'
import { AIR_LOOK } from '../painterly/look/air'
import type { FrameUniforms } from './frame-uniforms'
import type { skyRadiance } from './sky'

/** Extinction of red, green and blue relative to the mean at `hazeBlue` 1: blue goes about three times as fast as red. */
const BLUE_AIR = [0.5, 0.9, 1.45] as const

const look = AIR_LOOK.aerial

export interface AirAlong {
  /** Share of the far colour that reaches the eye, per channel. */
  kept: Node<'vec3'>
  /** Colour of the air in between, which makes up the rest. */
  air: Node<'vec3'>
}

/** Haze share 0 to 1 pulled part way toward `layers` soft steps. */
function layered(share: Node<'float'>): Node<'float'> {
  const scaled = share.mul(look.layers)
  const step = smoothstep(0.5 - look.layerSoftness, 0.5 + look.layerSoftness, fract(scaled))
  const banded = floor(scaled).add(step).div(look.layers)
  return mix(share, banded, look.layerShare)
}

/**
 * The air between the eye at world Y `eyeY` and a point `distance` metres
 * away along the unit `direction`, at world Y `pointY`. The haze thins with
 * height; the mean of the two heights stands for the whole sight line, and
 * the share of the line under the valley air's top thickens it.
 */
export function airAlong(
  uniforms: FrameUniforms, sky: ReturnType<typeof skyRadiance>, distance: Node<'float'>, eyeY: Node<'float'>, pointY: Node<'float'>, direction: Node<'vec3'>,
): AirAlong {
  const meanY = max(eyeY.add(pointY).mul(0.5), 0)
  const thickness = exp2(meanY.div(uniforms.hazeHalfHeight).negate())
  const through = max(distance.sub(uniforms.hazeStart), 0)
  // Closed form for the share of the sight line under a softened top.
  const low = min(eyeY, pointY)
  const high = max(eyeY, pointY)
  const valleyTop = float(look.valleyTop - WORLD.elevationOffset + look.valleySoft / 2)
  const inValley = clamp(valleyTop.sub(low).div(high.sub(low).add(look.valleySoft)), 0, 1)
  const smooth = through.div(uniforms.hazeHalfDistance).mul(thickness).add(through.mul(inValley).div(look.valleyHalf))
  const veil = smoothstep(look.veilFrom, look.veilTo, distance).mul(look.veilShare)
  const veiled = smooth.sub(log2(float(1).sub(veil)))
  const share = float(1).sub(exp2(veiled.negate()))
  const painted = layered(share)
  const halves = veiled.mul(painted.div(max(share, 1e-4)))

  const extinction = mix(vec3(1), vec3(...BLUE_AIR), uniforms.hazeBlue)
  const kept = exp2(extinction.mul(halves).negate())
  const behind = sky(direction)
  // Forward scattering round the sun: strong golden glow at low sun, subtle luminous sunlit mist by day.
  const toSun = max(direction.dot(uniforms.sunDirection), 0)
  const lowSun = float(1).sub(smoothstep(0.1, 0.65, uniforms.sunDirection.y))
  const sunGlow = mix(float(0.32), float(1), lowSun).mul(float(1).sub(uniforms.night))
  const glow = vec3(1).mul(uniforms.sunColor).mul(uniforms.paintLightTint).mul(pow(toSun, look.backlightTightness).mul(sunGlow).mul(look.backlight))
  const air = mix(uniforms.hazeColor, behind, painted).add(glow.mul(painted))
  return { kept, air }
}
