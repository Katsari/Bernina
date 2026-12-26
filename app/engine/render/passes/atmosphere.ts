/**
 * First the painterly layer: past the near ground, colour breaks into short
 * strokes anchored to the world, which grow with distance until far slopes
 * lose their fine detail. Then aerial perspective in layers: past a stretch of clear air the ground loses
 * contrast with distance, less so higher up, and loses blue light faster
 * than red, so the middle distance turns the haze's tint and far ridges take
 * the colour of the sky behind them (`lighting/sky.ts`), sun glow included.
 * Then the valley fog below its top. The sky itself is the scene's
 * background. Under water the whole view fades to the water's colour
 * instead. Everything it reads comes from the frame uniforms.
 */
import { Fn, abs, clamp, cos, dot, exp, exp2, float, getViewPosition, max, min, mix, pow, screenSize, screenUV, select, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { WORLD } from '../../geo'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { skyRadiance } from '../../lighting/sky'
import { airAlong } from '../../lighting/aerial'
import type { RenderPass } from '../pass'
import { sceneLeftOut } from '../settings'
import { isSky } from '../sky-mask'
import { AIR_LOOK } from '../../painterly/look/air'

const FOG_LOOK = AIR_LOOK.valleyFog
/** Metres the valley fog's top is softened over, and the size of the noise that moves it, in metres. */
const VALLEY_FOG_SOFT = 40
const VALLEY_FOG_NOISE = 1800
/** Exponential squared fog leaves 5 % of the colour at sqrt(3) over its density, so a sight of `s` metres is a density of this over `s`. */
const SIGHT_TO_DENSITY = Math.sqrt(3)
const LUMA = vec3(0.2126, 0.7152, 0.0722)
/** Metres over which trees take an extra share of the air's colour, and that share at its full. */
const FOLIAGE_SOFT_FROM = 150
const FOLIAGE_SOFT_TO = 2500
const FOLIAGE_SOFT = 0.2
/**
 * Metres over which brush strokes come in, where they reach full length,
 * and where far slopes are fully simplified. Strokes start past the trains
 * and houses near the eye, so those keep their own colour.
 */
const PAINT_FROM = 1500
const PAINT_FULL = 4000
const SIMPLE_FROM = 5000
const SIMPLE_FULL = 14_000
/** Stroke length in output pixels in the middle distance, and what far slopes add. */
const STROKE_PIXELS = 2.2
const SIMPLE_PIXELS = 2.5
/** Metres across one patch of strokes that share a direction. */
const STROKE_METRES = 90
/** Share of a dabbed pixel's colour the stroke replaces, kept subtle so distant slopes read clean and natural. */
const PAINT_SHARE = 0.06
const SIMPLE_SHARE = 0.04
/**
 * The pattern that decides which pixels take a stroke: a noise tile of 16
 * cells spans `DAB_TILE` times a scale that doubles with distance, so a
 * cell is about four pixels across at 1080p.
 */
const DAB_TILE = 16
const DAB_PER_METRE = 0.0044

export function atmospherePass(uniforms: FrameUniforms): RenderPass {
  return {
    name: 'atmosphere',
    enabled: (settings) => !sceneLeftOut(settings, 'atmosphere'),
    build(frame) {
      const sky = skyRadiance(uniforms)
      const camera = frame.camera
      // Uniforms on the camera's own matrices; the pipeline's quad pass has a camera of its own.
      const projectionInverse = uniform(camera.projectionMatrixInverse)
      const cameraWorld = uniform(camera.matrixWorld)
      const eye = uniform(camera.position)
      const color = Fn(() => {
        const depth = frame.depth.sample(screenUV).r
        const viewPosition = getViewPosition(screenUV, depth, projectionInverse)
        const direction = cameraWorld.mul(vec4(viewPosition, 0)).xyz.normalize()
        const eyeY = eye.y

        const distance = viewPosition.length()
        const pointY = eyeY.add(direction.y.mul(distance))

        // Strokes: the colour a little way along a direction set by the ground point, taken only from the same surface.
        const point = eye.add(direction.mul(distance))
        const field = uniforms.noise.sample(point.xz.div(STROKE_METRES))
        const angle = field.r.mul(Math.PI * 4)
        const middle = smoothstep(PAINT_FROM, PAINT_FULL, distance)
        const far = smoothstep(SIMPLE_FROM, SIMPLE_FULL, distance)
        const reach = middle.mul(field.g.mul(0.8).add(0.6)).mul(STROKE_PIXELS).add(far.mul(SIMPLE_PIXELS))
        const stroke = vec2(cos(angle), sin(angle)).mul(reach).div(screenSize)
        const aheadUV = screenUV.add(stroke)
        const sameSurface = (uv: Node<'vec2'>) => {
          const other = getViewPosition(uv, frame.depth.sample(uv).r, projectionInverse).length()
          return float(1).sub(smoothstep(0.03, 0.08, abs(other.sub(distance)).div(distance)))
        }
        const ahead = sameSurface(aheadUV)
        const here = frame.scene.sample(screenUV).rgb
        // Dabs: where a fine pattern fixed to the ground says so, the pixel takes the colour a stroke's length away, so colour breaks into short marks instead of blurring.
        // Its cells stay about four pixels wide at any distance: two scales fixed to the ground, blended by distance, so nothing slides as the eye moves.
        const scale = distance.mul(DAB_PER_METRE).max(1).log2()
        const fine = exp2(scale.floor())
        const pattern = mix(
          uniforms.noise.sample(point.xz.div(fine.mul(DAB_TILE)).add(field.ba)).a,
          uniforms.noise.sample(point.xz.div(fine.mul(2 * DAB_TILE)).add(field.ab)).a,
          scale.fract(),
        )
        const dab = smoothstep(0.45, 0.6, pattern).mul(ahead)
        // The scene's own colour lacks the AO already on this pixel; its share is put back.
        const occluded = dot(frame.color.rgb, LUMA).div(max(dot(here, LUMA), 1e-4)).min(1)
        const moved = frame.scene.sample(aheadUV).rgb.mul(occluded)
        const painted = mix(frame.color.rgb, moved, dab.mul(middle.mul(PAINT_SHARE).add(far.mul(SIMPLE_SHARE))))

        const { kept, air } = airAlong(uniforms, sky, distance, eyeY, pointY, direction)
        const clearHazed = painted.mul(kept).add(air.mul(vec3(1).sub(kept)))
        // Trees soften into the air sooner than bare ground, so far forests read as soft masses, not black specks.
        const foliage = frame.normal.sample(screenUV).a
        const hazed = mix(clearHazed, air, foliage.mul(smoothstep(FOLIAGE_SOFT_FROM, FOLIAGE_SOFT_TO, distance)).mul(FOLIAGE_SOFT))

        // Valley fog: a slab of even density under a top that wanders with
        // the noise; the share of the sight line below the top is in closed form.
        const low = min(eyeY, pointY)
        const high = max(eyeY, pointY)
        const wander = uniforms.noise.sample(point.xz.div(VALLEY_FOG_NOISE)).g.sub(0.5).mul(120)
        // The top is flat over the floor of the valley the sight line ends in; high floors and passes take little or none.
        const floor = uniforms.valleyFloor.sample(point.xz.sub(uniforms.valleyFloorFrame.xy).mul(uniforms.valleyFloorFrame.z).add(0.5))
        const top = floor.r.add(uniforms.valleyFogAbove).add(wander)
        const below = clamp(top.add(VALLEY_FOG_SOFT / 2).sub(low).div(high.sub(low).add(VALLEY_FOG_SOFT)), 0, 1)
        const strength = uniforms.valleyFogStrength.mul(floor.g)
        // A thin morning mist stays a veil; a day's valley fog is dense, a white sea seen from above.
        const density = strength.mul(strength).mul(strength.mul(0.012).add(0.0015))
        const mist = float(1).sub(exp(distance.mul(below).mul(density).negate())).mul(min(0.97, strength.mul(1.2).add(0.2)))
        // Painted fog: its top warm where the sun reaches it, cool blue-violet seen from inside or with the sun gone.
        const shadeTint = vec3(1).mul(uniforms.paintShadowTint)
        const shadeHue = shadeTint.div(max(dot(shadeTint, LUMA), 1e-4))
        const sunOnTop = smoothstep(0.02, 0.2, uniforms.sunDirection.y).mul(smoothstep(top.sub(20), top.add(60), eyeY)).mul(float(1).sub(uniforms.night))
        const fogTint = mix(vec3(1), mix(shadeHue, uniforms.paintLightTint, sunOnTop), FOG_LOOK.shade)
        const fogged = mix(hazed, fogTint.mul(uniforms.valleyFogColor), mist)

        // Height-layered Alpine valley and lake mist: organic drifting ribbons that separate near, mid and far ridges.
        const mistDrift = uniforms.cloudDrift.xy.mul(0.00004)
        const w1 = uniforms.noise.sample(point.xz.div(1500).sub(mistDrift)).r
        const w2 = uniforms.noise.sample(point.xz.div(480).add(mistDrift.mul(1.3))).g
        const wisps = smoothstep(0.28, 0.78, w1.mul(0.65).add(w2.mul(0.35)))
        // Mist pools above valley floors and hovers gently over the high Lago Bianco basin (2234 m).
        const valleyCeiling = floor.r.add(190).add(w1.sub(0.5).mul(140))
        const inValleyMist = clamp(valleyCeiling.add(70).sub(low).div(high.sub(low).add(140)), 0, 1).mul(floor.g.mul(0.85).add(0.15))
        const lakeY = float(2234 - WORLD.elevationOffset)
        const nearLakeBand = smoothstep(lakeY.sub(40), lakeY.add(10), pointY).mul(float(1).sub(smoothstep(lakeY.add(25), lakeY.add(160), pointY)))
        const mistBand = max(inValleyMist, nearLakeBand.mul(0.75))
        const lowSun = float(1).sub(smoothstep(0.08, 0.55, uniforms.sunDirection.y))
        const safeMistDist = min(distance, float(60000))
        const mistStrength = mix(float(0.16), float(0.46), lowSun).mul(float(0.55).add(wisps.mul(0.45))).mul(smoothstep(120, 750, safeMistDist))
        const mistDensity = mix(float(0.00018), float(0.00048), lowSun)
        const ribbonMist = float(1).sub(exp(safeMistDist.mul(mistBand).mul(mistDensity).negate())).mul(mistStrength)
        const toSun = max(dot(direction, uniforms.sunDirection), 0)
        const mieGlow = pow(toSun, 5).mul(mix(float(0.35), float(1.4), lowSun)).mul(float(1).sub(uniforms.night))
        const coolMist = mix(uniforms.hazeColor, shadeHue.mul(uniforms.skyHorizon), float(0.45))
        const warmMist = vec3(1).mul(uniforms.sunColor).mul(uniforms.paintLightTint).mul(0.95)
        const ribbonColor = coolMist.add(warmMist.mul(mieGlow.mul(0.65)))
        const ground = mix(fogged, ribbonColor, clamp(ribbonMist, 0, 0.72))
        const aired = select(isSky(depth), frame.color.rgb, ground)

        // Under water the sky is the water too, brighter looking up toward the surface.
        const sight = distance.mul(SIGHT_TO_DENSITY).div(uniforms.underwaterSight)
        const drowned = select(isSky(depth), float(1), float(1).sub(exp(sight.mul(sight).negate())))
        const waterColor = uniforms.underwaterColor.mul(mix(0.72, 1.3, smoothstep(-0.7, 0.9, direction.y)))
        const seen = select(uniforms.underwater.greaterThan(0.5), mix(frame.color.rgb, waterColor, drowned), aired)

        return vec4(seen, 1)
      })()
      return { ...frame, color }
    },
    dispose() {},
  }
}

