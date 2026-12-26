/**
 * The gust field in TSL, the same sums as `gustAt` in `weather/wind.ts`: two
 * reads of the shared look noise drifting downwind. Foliage sways with it
 * and the meadow lightens under it.
 */
import { float, max, mix, pow, sin, smoothstep, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'
import { GUST_AXIS, GUST_GROUP_SCALE, GUST_TILE_ACROSS, GUST_TILE_ALONG, WIND_SHOW_POWER } from '../../../weather/wind'
import { GRASS_SWAY } from '../../../foliage/grass-map'

export { GUST_REACH, TREE_GUST_LEAN } from '../../../weather/wind'

type Float = Node<'float'>

/** How far a gust of strength `s` moves grass and trees: `s` to a power, so a light wind still shows. */
export function windShow(s: Float): Float {
  return pow(max(s, 0), WIND_SHOW_POWER)
}

/** The gust at world (x, z), 0 to the frame's wind strength. */
export function windGust(frame: FrameUniforms, p: Node<'vec2'>): Float {
  const read = (s: Float, t: Float, fine: number): Float => {
    const c = frame.noise.sample(vec2(s, t)).level(float(0))
    return fine > 0 ? mix(c.g, c.g.mul(0.7).add(c.b.mul(0.3)), float(fine)) : c.g
  }
  const s = p.x.mul(GUST_AXIS[0]).add(p.y.mul(GUST_AXIS[1])).div(GUST_TILE_ALONG)
  const t = p.y.mul(GUST_AXIS[0]).sub(p.x.mul(GUST_AXIS[1])).div(GUST_TILE_ACROSS)
  const drift = frame.gust
  const gust = read(s.sub(drift.x), t.sub(drift.y), 1)
  const group = read(s.mul(GUST_GROUP_SCALE).sub(drift.z), t.mul(GUST_GROUP_SCALE).sub(drift.w), 0)
  return float(frame.windStrength).mul(smoothstep(0.42, 0.8, gust.mul(group.mul(1.1).add(0.45))))
}

/**
 * How far the wind pushes grass downwind at world point `p`, per unit of
 * height: a rest lean, long waves that roll downwind with the gust drift,
 * and the gust's own swell (`gust`, from `windGust`). Never negative, so
 * grass never swings back upwind. `lag` in radians trails the wave, for a
 * blade's tip following its foot; `jitter` 0 to 1 shifts it per tuft.
 * @returns x: the push; y: the wave's crest, 0 to 1, for the sheen of pushed blades.
 */
export function grassPush(frame: FrameUniforms, p: Node<'vec2'>, gust: Float, lag: Float, jitter: Float): Node<'vec2'> {
  const along = p.x.mul(GUST_AXIS[0]).add(p.y.mul(GUST_AXIS[1])).div(GUST_TILE_ALONG).sub(frame.gust.x)
  const crest = sin(along.mul(2 * Math.PI * (GUST_TILE_ALONG / GRASS_SWAY.waveMetres)).sub(lag).add(jitter.mul(0.6))).mul(0.5).add(0.5)
  const swell = crest.mul(crest).mul(float(3).sub(crest.mul(2)))
  const calm = windShow(frame.windStrength)
  return vec2(calm.mul(swell.mul(GRASS_SWAY.wave).add(GRASS_SWAY.rest)).add(windShow(gust).mul(GRASS_SWAY.gust)), swell)
}
