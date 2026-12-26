/**
 * The painted cloud sprites along a view ray (`sky/painted-clouds.ts`
 * places them): each a billboard turned to the eye, laid over the ones
 * behind it. The sprites carry their own painted light and shade; the sun
 * and sky set how bright they are and lean the lit parts warm and the shaded
 * parts cool, in soft bands, and far ones fade into the sky.
 */
import { Fn, If, Loop, cameraPosition, clamp, cross, dot, exp, float, int, log2, max, min, mix, normalize, pow, smoothstep, texture, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import { Vector4, type Node } from 'three/webgpu'
import { CLOUD_ATLAS_HEIGHT, CLOUD_ATLAS_WIDTH, CLOUD_SPRITES } from '../sky/cloud-atlas'
import { DECK_SCALES } from '../sky/cloud-deck'
import { AIR_LOOK } from '../painterly/look/air'
import type { FrameUniforms } from './frame-uniforms'

const look = AIR_LOOK.clouds
const skyLook = AIR_LOOK.sky
const LUMA = vec3(0.2126, 0.7152, 0.0722)

/** A colour scaled to luminance 1. */
const hue = (c: Node<'vec3'>): Node<'vec3'> => c.div(max(dot(c, LUMA), 1e-4))

/** The grey deck's light before its painted values: a neutral grey from the horizon's light, as under a closed deck no blue overhead shows through, dimmed by its darkness. */
export function deckLight(uniforms: FrameUniforms): Node<'vec3'> {
  const horizon = vec3(1).mul(uniforms.skyHorizon)
  const storm = mix(float(1), float(look.deckLightStorm), uniforms.cloudDeckShape.w)
  return mix(vec3(dot(horizon, LUMA)), horizon, look.deckHueKeep).mul(skyLook.brightness).mul(float(1).sub(uniforms.cloudDeck.w.mul(look.deckGloom))).mul(storm)
}

/** A storm deck's value along `direction`: the towers' lit flanks low over the horizon, their dark bases overhead; 1 for any other deck. */
function towers(uniforms: FrameUniforms, direction: Node<'vec3'>): Node<'float'> {
  return mix(float(1), mix(float(look.deckFlankStorm), float(look.deckBaseStorm), smoothstep(0.04, 0.45, direction.y)), uniforms.cloudDeckShape.w)
}

/**
 * Returns `(direction, farthest)` to the grey deck (`sky/cloud-deck.ts`)
 * in front of `farthest` metres along a unit world `direction`: rgb the
 * light it adds, a the share of what lies behind it still seen. Drawn only
 * from under the deck; the eye climbing into it thins it away.
 */
function cloudDeck(uniforms: FrameUniforms, sky: (direction: Node<'vec3'>) => Node<'vec3'>) {
  const deck = uniforms.cloudDeck
  const shape = uniforms.cloudDeckShape
  return Fn(([direction, farthest]: [Node<'vec3'>, Node<'float'>]) => {
    const out = vec4(0, 0, 0, 1).toVar()
    const below = deck.z.sub(cameraPosition.y)
    If(direction.y.greaterThan(0.01).and(below.greaterThan(0)), () => {
      const along = below.div(direction.y)
      If(along.lessThan(farthest), () => {
        const drifted = cameraPosition.xz.add(direction.xz.mul(along)).sub(uniforms.cloudDrift.xy)
        // Metres of deck one pixel covers: scales finer than a few texels per pixel are replaced by their mean, so the far deck does not shimmer.
        const footprint = along.mul(uniforms.paintedCloudPixel).div(direction.y)
        const noise = float(0).toVar()
        for (const scale of DECK_SCALES) {
          const texel = scale.tile / 32
          const at = vec3(drifted.x, uniforms.cloudDrift.z.mul(0.25), drifted.y).div(scale.tile)
          const value = uniforms.cloudNoise.sample(at).level(float(0))[(['r', 'g', 'b'] as const)[scale.channel]]
          noise.addAssign(mix(value, float(scale.mean), smoothstep(texel * 0.5, texel * 2, footprint)).mul(scale.weight))
        }
        const above = noise.sub(deck.y)
        const storm = shape.w
        // A storm's few gaps stay moody instead of opening into bright clear sky.
        const soft = mix(float(look.deckSoft), float(look.deckSoft * 1.6), storm)
        const cover = smoothstep(soft.negate(), soft, above)
        // Three flat values: light where the deck thins toward a gap, the body, and heavy undersides where it is thickest.
        const thin = float(1).sub(smoothstep(look.deckThinTo * 0.6, look.deckThinTo, above))
        const heavy = smoothstep(shape.z, shape.z.add(mix(float(0.015), float(look.deckHeavySoftStorm), storm)), noise)
        const spread = shape.x
        const body = float(look.deckBody)
        const dark = mix(float(look.deckDark), float(look.deckDarkStorm), storm)
        const flat = body.add(float(look.deckLight - look.deckBody).mul(thin).mul(spread).mul(storm.oneMinus())).add(dark.sub(body).mul(heavy).mul(spread))
        const towerVal = towers(uniforms, direction)
        const value = flat.mul(towerVal)
        const sun = vec3(1).mul(uniforms.sunColor).mul(pow(max(dot(direction, uniforms.sunDirection), 0), 6).mul(thin).mul(shape.y))
        const lidLight = deckLight(uniforms)
        const behind = mix(sky(direction), lidLight.mul(body).mul(towerVal), storm.mul(0.85)).toVar()
        const lit = lidLight.mul(value).add(sun)
        const hazed = mix(lit, behind, float(1).sub(exp(along.div(-look.deckHaze))))
        const climb = smoothstep(0, look.deckClimb, below)
        const gapFill = mix(cover, float(1), storm.mul(0.7))
        const alpha = gapFill.mul(climb).mul(smoothstep(0.01, 0.06, direction.y))
        out.assign(vec4(mix(behind, hazed, cover).mul(alpha), float(1).sub(alpha)))
      })
    })
    return out
  })
}

/**
 * Returns `(direction, farthest)` to the clouds in front of `farthest`
 * metres along a unit world `direction`: rgb the light they add, a the share
 * of what lies behind them still seen. `sky` gives the sky's radiance the
 * far clouds fade toward.
 */
export function paintedClouds(uniforms: FrameUniforms, sky: (direction: Node<'vec3'>) => Node<'vec3'>) {
  // Sprite rectangles in texture coordinates, v up from the atlas's bottom as three samples it.
  const rects = uniformArray<'vec4'>(
    CLOUD_SPRITES.map((s) => new Vector4(s.x / CLOUD_ATLAS_WIDTH, 1 - (s.y + s.height) / CLOUD_ATLAS_HEIGHT, (s.x + s.width) / CLOUD_ATLAS_WIDTH, 1 - s.y / CLOUD_ATLAS_HEIGHT)),
    'vec4',
  )
  const texelWidths = uniformArray<'float'>(CLOUD_SPRITES.map((s) => s.width), 'float')
  const deck = cloudDeck(uniforms, sky)
  return Fn(([direction, farthest]: [Node<'vec3'>, Node<'float'>]) => {
    const light = vec3(0).toVar()
    const seen = float(1).toVar()
    // Light on a cloud's lit and shaded sides, as a white surface facing the sun and one facing away would take it.
    const sun = vec3(1).mul(uniforms.sunColor)
    const skyLight = vec3(1).mul(uniforms.skyLight)
    const cloudLight = uniforms.paintedCloudLight
    const lit = sun.mul(cloudLight.z).add(skyLight).div(Math.PI)
    // Under a high sun a fair cloud's shaded side takes light scattered through the cloud, so its base reads light grey.
    const shade = skyLight.mul(look.spriteSky).add(sun.mul(cloudLight.w)).div(Math.PI)
    const litHue = mix(vec3(1), hue(sun.mul(uniforms.paintLightTint)), uniforms.paintedCloudTint.x)
    const shadeHue = mix(vec3(1), hue(skyLight.mul(uniforms.paintShadowTint)), uniforms.paintedCloudTint.x)
    const gloom = float(1).sub(uniforms.cloudGloom.mul(0.6))
    const lid = deckLight(uniforms)
    If(uniforms.cloudDeck.x.greaterThan(0.001), () => {
      const sheet = deck(direction, farthest)
      light.assign(sheet.rgb)
      seen.assign(sheet.a)
    })
    Loop({ start: int(0), end: uniforms.paintedCloudCount, type: 'int', condition: '<' }, ({ i }) => {
      const a = uniforms.paintedClouds.element(i.mul(2))
      const b = uniforms.paintedClouds.element(i.mul(2).add(1))
      const toward = a.xyz.sub(cameraPosition)
      const distance = toward.length()
      const middle = toward.div(distance)
      const facing = dot(direction, middle)
      If(facing.greaterThan(b.w), () => {
        const along = distance.div(facing)
        const offset = direction.mul(along).sub(toward)
        // Nothing here may depend on where the camera looks, or the clouds slide over the land as it turns (`spriteCoordinates`).
        const right = normalize(vec3(middle.z.negate(), 0, middle.x))
        const up = cross(right, middle)
        const across = dot(offset, right).div(a.w)
        const upward = dot(offset, up).div(b.x)
        If(along.lessThan(farthest).and(across.abs().lessThan(1)).and(upward.abs().lessThan(1)), () => {
          const sprite = int(b.y)
          const rect = rects.element(sprite)
          const at = vec2(mix(rect.x, rect.z, across.mul(0.5).add(0.5)), mix(rect.y, rect.w, upward.mul(0.5).add(0.5)))
          // Explicit level, since the sample sits in a branch: texels per screen pixel across the sprite.
          const pixels = a.w.mul(2).div(along.mul(uniforms.paintedCloudPixel))
          const level = log2(max(texelWidths.element(sprite).div(max(pixels, 1)), 1)).toVar()
          const paint = texture(uniforms.paintedCloudAtlas, at).level(level).toVar()
          // Most of a sprite's rectangle is empty sky.
          If(paint.a.greaterThan(0.002), () => {
            const lightness = dot(paint.rgb, LUMA)
            // Soft volumetric shading curve with a warm sunlit silver-lining rim on thin cloud edges.
            const band = smoothstep(cloudLight.x.mul(0.85), min(cloudLight.y.mul(1.12), float(0.98)), lightness)
            const silver = pow(max(dot(direction, uniforms.sunDirection), 0), 5).mul(float(1).sub(paint.a.mul(0.65))).mul(float(1).sub(uniforms.cloudGloom)).mul(0.45)
            const painted = mix(paint.rgb, vec3(lightness), uniforms.paintedCloudTint.y).mul(mix(shade, lit, band)).mul(mix(shadeHue, litHue, band)).add(lit.mul(silver)).mul(gloom)
            // Under a deck the sprites are its lumps and fragments, painted in its greys.
            const storm = uniforms.cloudDeckShape.w
            // A storm's lumps stay in its dark greys; only the sun's leak brightens the deck.
            const lightest = mix(float(look.deckLight), float(look.deckBody), storm)
            const inDeck = lid.mul(mix(mix(float(look.deckDark), float(look.deckDarkStorm), storm), lightest, smoothstep(0.15, 0.75, lightness))).mul(towers(uniforms, direction))
            const own = mix(painted, inDeck, uniforms.cloudDeck.x.mul(mix(float(look.deckSpriteGrey), float(look.deckSpriteGreyStorm), storm)))
            const hazed = mix(own, sky(direction), float(1).sub(exp(along.div(-look.spriteHaze))))
            // Two octaves of billowing puff noise feather the outer fringe without sampling coarse blocky mip levels.
            const p1 = uniforms.cloudNoise.sample(vec3(across.mul(a.w).div(look.edgeFibreTile), upward.mul(b.x).mul(2.2 / look.edgeFibreTile), b.y.mul(0.37))).level(float(0))
            const p2 = uniforms.cloudNoise.sample(vec3(across.mul(a.w).div(look.edgeFibreTile * 0.42), upward.mul(b.x).mul(4.5 / look.edgeFibreTile), b.y.mul(0.73))).level(float(0))
            const puff = p1.a.mul(0.62).add(p2.r.mul(0.38))
            // Keep the sprite's opaque core solid and erode only the soft outer fringe into fluffy cumulus wisps.
            const inside = min(float(1).sub(across.abs()), float(1).sub(upward.abs()))
            const borderFade = smoothstep(0.0, 0.14, inside)
            const eroded = smoothstep(puff.mul(0.55), puff.mul(0.55).add(0.45), paint.a)
            const alpha = clamp(mix(eroded, paint.a, smoothstep(0.65, 0.95, paint.a)).mul(borderFade).mul(b.z), 0, 1)
            light.assign(light.mul(float(1).sub(alpha)).add(hazed.mul(alpha)))
            seen.assign(seen.mul(float(1).sub(alpha)))
          })
        })
      })
    })
    return vec4(light, seen)
  })
}
