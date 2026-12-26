/**
 * The night sky as seen along any direction, for the sky itself and for
 * water that mirrors it: stars of the Yale catalogue where they stand at
 * the sidereal time, a stylized Milky Way, faint tints of the sky, and the
 * moon's disc with its phase. Reads everything from the frame uniforms.
 */
import { Fn, asin, atan, cameraViewMatrix, cameraWorldMatrix, clamp, cos, dot, exp, exp2, float, fract, int, ivec2, max, mix, pow, sin, smoothstep, sqrt, step, textureLoad, vec2, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'
import { STAR_CELLS_DEC, STAR_CELLS_RA } from '../../../sky/star-map'


/** The moon's drawn angular radius, radians: 3.5 times the real 0.26 degrees, so it reads as the moon on screen. */
export const MOON_RADIUS = 0.016
/** Linear radiance of the moon's lit face, and of the earthshine on its dark side: bright enough that the whole disc reads round in any phase. */
const MOON_RADIANCE = vec3(2.2, 2.3, 2.5)
const EARTHSHINE = 0.14
/** Ospizio Bernina's latitude, radians. */
const LATITUDE = (46.41 * Math.PI) / 180

/** Ospizio Bernina's latitude, as sine and cosine: the celestial pole stands this high in the north. */
const SIN_LAT = Math.sin(LATITUDE)
const COS_LAT = Math.cos(LATITUDE)
/** Angular radius of a faint star's glow and what the brightest add, radians; a little over a pixel at 1080p. */
const STAR_SIZE = 0.0015
const STAR_SIZE_BRIGHT = 0.002
/** Radiance of a magnitude 0 star at the middle of its glow. */
const STAR_RADIANCE = 24
/** Magnitudes are squeezed a little, so a sixth-magnitude star is barely there and the brightest do not burn out. */
const MAGNITUDE_SQUEEZE = 0.8

/** Unit vectors of the galactic frame in J2000 equatorial coordinates: toward the centre in Sagittarius, toward l = 90 degrees, and the north galactic pole. */
function equatorial(raDegrees: number, decDegrees: number): [number, number, number] {
  const ra = (raDegrees * Math.PI) / 180
  const dec = (decDegrees * Math.PI) / 180
  return [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)]
}
const GALACTIC_CENTRE = equatorial(266.405, -28.936)
const GALACTIC_POLE = equatorial(192.859, 27.128)
const GALACTIC_Y: [number, number, number] = [
  GALACTIC_POLE[1] * GALACTIC_CENTRE[2] - GALACTIC_POLE[2] * GALACTIC_CENTRE[1],
  GALACTIC_POLE[2] * GALACTIC_CENTRE[0] - GALACTIC_POLE[0] * GALACTIC_CENTRE[2],
  GALACTIC_POLE[0] * GALACTIC_CENTRE[1] - GALACTIC_POLE[1] * GALACTIC_CENTRE[0],
]
/** Grid of the faint random stars per unit of direction, and their radiance. */
const DUST_GRID = 700
const DUST_RADIANCE = 0.7
/** Radiance of the band's glow at its brightest, of the brighter line down its middle, and of the core in Sagittarius on top. */
const MILKY_RADIANCE = 0.28
const MILKY_CORE_LINE = 0.1
const CORE_RADIANCE = 0.2
/** Radiance of the faint regional tints and of the airglow along the horizon: low, so the zenith's deep blue leads. */
const TINT_RADIANCE = 0.008
const AIRGLOW_RADIANCE = 0.02

const hash3 = Fn(([cell]: [Node<'vec3'>]) => {
  const a = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453))
  const b = fract(sin(dot(cell, vec3(39.346, 11.135, 83.155))).mul(24634.6345))
  const c = fract(sin(dot(cell, vec3(73.156, 52.235, 9.151))).mul(35412.8741))
  return vec3(a, b, c)
})

/** Colour of a star of `kelvin`, near white, warm for cool stars and blue-white for hot ones. */
function starColour(kelvin: Node<'float'>): Node<'vec3'> {
  const warm = mix(vec3(1, 0.62, 0.38), vec3(1, 0.93, 0.84), smoothstep(3000, 5800, kelvin))
  return mix(warm, vec3(0.72, 0.82, 1), smoothstep(6500, 15000, kelvin))
}

/**
 * The night sky along `direction`, before the night fades it in: stars of
 * the Yale catalogue where they stand at this sidereal time, the Milky Way
 * with its star clouds, core and dust lanes, and faint tints of the sky.
 */
/**
 * `catalogue` false leaves out the search of the star map, the costliest
 * part, for surfaces such as rippled water where single stars break up anyway.
 */
export function nightSky(uniforms: FrameUniforms, direction: Node<'vec3'>, catalogue = true): Node<'vec3'> {
  // The view as hour angle and declination, then right ascension from the sidereal time.
  const east = direction.x
  const north = direction.z.negate()
  const up = direction.y
  const declination = asin(clamp(up.mul(SIN_LAT).add(north.mul(COS_LAT)), -1, 1))
  const hourAngle = atan(east.negate(), up.mul(COS_LAT).sub(north.mul(SIN_LAT)))
  const ascension = uniforms.siderealTime.sub(hourAngle).mod(Math.PI * 2)
  const cosDec = cos(declination)

  const eq = vec3(cosDec.mul(cos(ascension)), cosDec.mul(sin(ascension)), sin(declination))

  // Stars: the 3 by 3 catalogue cells round this direction, each with at most one star.
  const u = ascension.div(Math.PI * 2).mul(STAR_CELLS_RA)
  const w = declination.add(Math.PI / 2).div(Math.PI).mul(STAR_CELLS_DEC)
  const stars = vec3(0).toVar()
  for (let dj = -1; dj <= 1 && catalogue; dj++) {
    for (let di = -1; di <= 1; di++) {
      const i = u.floor().add(di)
      const j = clamp(w.floor().add(dj), 0, STAR_CELLS_DEC - 1)
      const cell = textureLoad(uniforms.starMap, ivec2(int(i.mod(STAR_CELLS_RA)), int(j)))
      const starU = i.add(cell.r.mul(255 / 256))
      const starW = j.add(cell.g.mul(255 / 256))
      const dRa = starU.sub(u).div(STAR_CELLS_RA).mul(Math.PI * 2).mul(cosDec)
      const dDec = starW.sub(w).div(STAR_CELLS_DEC).mul(Math.PI)
      const magnitude = cell.b.mul(255 / 30).sub(2)
      const light = exp2(magnitude.mul(-1.3288 * MAGNITUDE_SQUEEZE)).mul(step(0.5 / 255, cell.b))
      const size = float(STAR_SIZE).add(clamp(light, 0, 1).mul(STAR_SIZE_BRIGHT))
      const glow = exp(dRa.mul(dRa).add(dDec.mul(dDec)).div(size.mul(size)).negate())
      stars.addAssign(starColour(cell.a.mul(25500)).mul(light.mul(glow).mul(STAR_RADIANCE)))
    }
  }

  // The Milky Way in galactic longitude and latitude.
  const b = asin(clamp(dot(eq, vec3(...GALACTIC_POLE)), -1, 1))
  const l = atan(dot(eq, vec3(...GALACTIC_Y)), dot(eq, vec3(...GALACTIC_CENTRE)))
  // Stars too faint for the catalogue: a fine random field, thin over the sky and dense along the band, so the Milky Way reads as stars.
  const fine = eq.mul(DUST_GRID)
  const dustCell = fine.floor()
  const random = hash3(dustCell)
  const dustStar = dustCell.add(random.mul(0.6).add(0.2)).div(DUST_GRID)
  const dustApart = eq.sub(dustStar).length()
  const bulge = exp(l.div(0.6).pow(2).negate())
  const width = float(0.13).add(bulge.mul(0.1))
  const band = exp(b.div(width).pow(2).negate())
  const inner = exp(b.div(width.mul(0.45)).pow(2).negate())
  const density = band.mul(0.12).add(0.03)
  // Most of these are at the edge of sight; a rare one is as bright as a faint catalogue star.
  const faint = step(float(1).sub(density), random.z).mul(exp(dustApart.div(0.0009).pow(2).negate())).mul(pow(random.x, 4).mul(0.9).add(0.04))
  stars.addAssign(starColour(random.y.mul(9000).add(3500)).mul(faint.mul(DUST_RADIANCE)))

  // Star clouds: three scales of the look noise in galactic coordinates, heaped into bright knots along the band.
  const galactic = vec2(l, b).div(Math.PI * 2)
  const big = uniforms.noise.sample(galactic.mul(6)).g
  const middle = uniforms.noise.sample(galactic.mul(14).add(0.31)).a
  const small = uniforms.noise.sample(galactic.mul(37).add(0.67)).a
  const clouds = clamp(big.mul(1.1).add(middle.mul(0.6)).add(small.mul(0.35)).sub(0.75), 0, 1.4)
  // Dust: dark clouds with ragged edges across the band, and the Great Rift from Sagittarius to Cygnus along its middle.
  const darkBig = smoothstep(0.52, 0.72, uniforms.noise.sample(galactic.mul(10).add(0.5)).b)
  const darkSmall = smoothstep(0.55, 0.75, uniforms.noise.sample(galactic.mul(26).add(0.2)).b)
  const filaments = darkBig.mul(0.7).add(darkSmall.mul(0.4)).min(1).mul(band)
  const riftLine = b.sub(0.025).sub(sin(l.mul(3.5)).mul(0.02)).add(middle.sub(0.5).mul(0.03))
  const rift = exp(riftLine.div(0.026).pow(2).negate()).mul(smoothstep(-0.35, 0.05, l)).mul(float(1).sub(smoothstep(1.2, 1.6, l)))
  const dust = float(1).sub(rift.mul(0.85)).mul(float(1).sub(filaments.mul(0.65)))
  // Stylized colour along the band: warm at the core, magenta, purple, then teal toward Cygnus and blue beyond, shifted by the clouds.
  const along = l.abs().add(big.sub(0.5).mul(0.5))
  const warmToMagenta = mix(vec3(1, 0.62, 0.42), vec3(1, 0.45, 0.8), smoothstep(0.15, 0.55, along))
  const toPurple = mix(warmToMagenta, vec3(0.62, 0.45, 1), smoothstep(0.55, 0.95, along))
  const toTeal = mix(toPurple, vec3(0.25, 0.85, 0.9), smoothstep(0.95, 1.4, along))
  const tone = mix(toTeal, vec3(0.45, 0.6, 1), smoothstep(1.6, 2.3, along))
  // Regional patches in their own colours, as the star clouds and nebulae of long exposures show them.
  const pick = uniforms.noise.sample(galactic.mul(4).add(0.83)).r
  const coolPatch = mix(vec3(0.15, 0.85, 0.9), vec3(0.3, 0.45, 1), smoothstep(0.4, 0.6, big))
  const warmPatch = mix(vec3(0.7, 0.35, 1), vec3(1, 0.4, 0.65), smoothstep(0.4, 0.6, big))
  const patch = mix(coolPatch, warmPatch, smoothstep(0.42, 0.58, pick))
  const colour = mix(tone, patch, 0.55)
  const glow = band.mul(clouds.add(0.35)).mul(MILKY_RADIANCE).add(inner.mul(clouds).mul(MILKY_CORE_LINE))
  const core = exp(l.pow(2).div(0.1).add(b.pow(2).div(0.012)).negate())
  // Pushed past its luminance, so the tone map's pull toward white still leaves the band its colour.
  const vivid = max(mix(vec3(dot(colour, vec3(0.2126, 0.7152, 0.0722))), colour, 1.9), 0)
  const milky = vivid.mul(glow).add(vec3(1, 0.72, 0.52).mul(core.mul(CORE_RADIANCE))).mul(dust)

  // Faint regional tints across the dome, mostly blue, some purple and a little pink, and a glow of air along the horizon.
  const region = uniforms.noise.sample(direction.xz.mul(0.35).add(0.5)).g
  const regionColour = mix(mix(vec3(0.35, 0.55, 1), vec3(0.6, 0.5, 1), smoothstep(0.45, 0.62, region)), vec3(0.9, 0.55, 0.85), smoothstep(0.66, 0.8, region))
  const airglow = vec3(0.95, 0.58, 0.85).mul(exp(max(up, 0).mul(-6)).mul(AIRGLOW_RADIANCE))
  const tints = regionColour.mul(TINT_RADIANCE).add(airglow)

  // The stars and the band go down into the thick air at the horizon.
  return stars.add(milky).mul(smoothstep(-0.02, 0.12, up)).add(tints)
}

/**
 * The moon's disc along `direction`, lit on the side that faces the sun, 0
 * off it. With `onScreen` the disc is measured in the camera's image plane,
 * so it stays round near the edges of the frame, where the perspective
 * stretches anything round toward the corners; only the camera's own view
 * may use it, not a mirrored one.
 */
export function moonDisc(uniforms: FrameUniforms, direction: Node<'vec3'>, onScreen = false): Node<'vec3'> {
  const moon = uniforms.moonDirection
  const side = onScreen ? cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz : moon.cross(vec3(0, 1, 0)).normalize()
  const lift = onScreen ? cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz : side.cross(moon)
  let offset: Node<'vec2'>
  if (onScreen) {
    const view = cameraViewMatrix.mul(vec4(direction, 0)).xyz
    const moonView = cameraViewMatrix.mul(vec4(moon, 0)).xyz
    const depth = max(moonView.z.negate(), 1e-3)
    offset = view.xy.div(max(view.z.negate(), 1e-3)).sub(moonView.xy.div(depth)).mul(depth).div(MOON_RADIUS)
  } else {
    offset = vec2(dot(direction, side), dot(direction, lift)).div(MOON_RADIUS)
  }
  const r2 = dot(offset, offset)
  const inside = float(1).sub(smoothstep(0.86, 1.0, r2)).mul(smoothstep(0, 0.2, dot(direction, moon)))
  // The face toward the eye, as a unit normal on the moon's sphere.
  const normal = side.mul(offset.x).add(lift.mul(offset.y)).sub(moon.mul(sqrt(max(float(1).sub(r2), 0))))
  const lit = smoothstep(-0.08, 0.1, dot(normal, uniforms.solarDirection))
  const mottle = uniforms.noise.sample(offset.mul(0.35).add(0.5)).r.mul(0.35).add(0.75)
  return MOON_RADIANCE.mul(lit.mul(mottle).add(EARTHSHINE)).mul(inside)
}
