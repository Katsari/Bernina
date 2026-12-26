/**
 * The gouache grade on display colour, after the paint: soft value bands in
 * OKLab lightness, cool darks and warm lights, a saturation curve that
 * never passes the colour rules' chroma ceiling except on the train's red,
 * then the painted moods' 3D colour lookup tables (noon, golden, grey),
 * blended by `paintMood`, fitted to the target paintings by
 * `scripts/painterly/fit-lut.ts`. The formulas are the ones in
 * `gouache-colour.ts`, which the Node test checks; change both together.
 * The colour script key adds its own lift, gain, contrast and saturation.
 *
 * It ends by adding the glow when the glow is set to come after the paint.
 */
import { ClampToEdgeWrapping, Data3DTexture, LinearFilter, type Node } from 'three/webgpu'
import { Fn, If, atan, clamp, exp, float, floor, length, max, min, mix, pow, select, smoothstep, texture3D, vec3, vec4 } from 'three/tsl'
import { CHROMA_CEILING, TRAIN_RED } from '../../painterly/look/palette'
import { FRAME_LOOK } from '../../painterly/look/frame'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { GREEN_FEATHER, TRAIN_FEATHER } from '../gouache-colour'
import { LUT_MOODS, LUT_SIZE, identityLut, lutPath, unpackLut } from '../lut'
import { lookNumber } from '../look-uniforms'
import { fromSrgb, toSrgb } from '../srgb'
import type { RenderPass } from '../pass'
import { paintLeftOut } from '../settings'

const DEGREES = Math.PI / 180

function toOklab(c: Node<'vec3'>): Node<'vec3'> {
  const l = pow(c.x.mul(0.4122214708).add(c.y.mul(0.5363325363)).add(c.z.mul(0.0514459929)), 1 / 3)
  const m = pow(c.x.mul(0.2119034982).add(c.y.mul(0.6806995451)).add(c.z.mul(0.1073969566)), 1 / 3)
  const s = pow(c.x.mul(0.0883024619).add(c.y.mul(0.2817188376)).add(c.z.mul(0.6299787005)), 1 / 3)
  return vec3(
    l.mul(0.2104542553).add(m.mul(0.793617785)).sub(s.mul(0.0040720468)),
    l.mul(1.9779984951).sub(m.mul(2.428592205)).add(s.mul(0.4505937099)),
    l.mul(0.0259040371).add(m.mul(0.7827717662)).sub(s.mul(0.808675766)),
  )
}

/** WGSL's `pow` is undefined for a negative base, which a cone response out of gamut can be. */
const cube = (x: Node<'float'>): Node<'float'> => x.mul(x).mul(x)

function fromOklab(lab: Node<'vec3'>): Node<'vec3'> {
  const l = cube(lab.x.add(lab.y.mul(0.3963377774)).add(lab.z.mul(0.2158037573)))
  const m = cube(lab.x.sub(lab.y.mul(0.1055613458)).sub(lab.z.mul(0.0638541728)))
  const s = cube(lab.x.sub(lab.y.mul(0.0894841775)).sub(lab.z.mul(1.291485548)))
  return vec3(
    l.mul(4.0767416621).sub(m.mul(3.3077115913)).add(s.mul(0.2309699292)),
    l.mul(-1.2684380046).add(m.mul(2.6097574011)).sub(s.mul(0.3413193965)),
    l.mul(-0.0041960863).sub(m.mul(0.7034186147)).add(s.mul(1.707614701)),
  )
}

/** The cube roots in `toOklab` take `pow`, undefined below zero. */
const positive = (c: Node<'vec3'>): Node<'vec3'> => max(c, vec3(0))

/** `display` screened with the glow, if the glow comes after the paint. */
function withGlow(display: Node<'vec3'>, glow: Node<'vec3'> | undefined): Node<'vec3'> {
  return glow ? vec3(1).sub(vec3(1).sub(display).mul(vec3(1).sub(glow))) : display
}

/** An identity table until the mood's fitted table arrives. */
function moodTexture(): Data3DTexture {
  const lut = new Data3DTexture(identityLut(LUT_SIZE), LUT_SIZE, LUT_SIZE, LUT_SIZE)
  lut.minFilter = LinearFilter
  lut.magFilter = LinearFilter
  lut.wrapS = lut.wrapT = lut.wrapR = ClampToEdgeWrapping
  lut.needsUpdate = true
  return lut
}

async function fillMood(table: Data3DTexture, path: string): Promise<void> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  if (!response.body) throw new Error(`${path}: empty`)
  const packed = await new Response(response.body.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()
  table.image.data = unpackLut(new Uint8Array(packed), LUT_SIZE)
  table.needsUpdate = true
}

export function gouacheGradePass(uniforms: FrameUniforms): RenderPass {
  let owned: Data3DTexture[] = []
  return {
    name: 'gouache-grade',
    enabled: () => true,
    build(frame, settings) {
      if (paintLeftOut(settings, 'grade')) return { ...frame, color: vec4(withGlow(frame.color.rgb, frame.glow), frame.color.a) }
      const g = FRAME_LOOK.grade
      const lightness = lookNumber(() => g.lightness)
      const greenGain = lookNumber(() => g.greenGain)
      const greenFrom = lookNumber(() => g.greenFrom)
      const greenTo = lookNumber(() => g.greenTo)
      const bands = lookNumber(() => g.bands)
      const softness = lookNumber(() => Math.max(g.bandSoftness, 1e-3))
      const bandMix = lookNumber(() => g.bandMix)
      const shadowCos = lookNumber(() => Math.cos(g.shadowHue * DEGREES))
      const shadowSin = lookNumber(() => Math.sin(g.shadowHue * DEGREES))
      const shadowChroma = lookNumber(() => g.shadowChroma)
      const shadowChromaGolden = lookNumber(() => g.shadowChromaGolden)
      const shadowEnd = lookNumber(() => g.shadowEnd)
      const lightCos = lookNumber(() => Math.cos(g.lightHue * DEGREES))
      const lightSin = lookNumber(() => Math.sin(g.lightHue * DEGREES))
      const lightChroma = lookNumber(() => g.lightChroma)
      const lightStart = lookNumber(() => g.lightStart)
      const saturation = lookNumber(() => g.saturation)
      const knee = lookNumber(() => g.chromaKnee)
      const lutIntensity = lookNumber(() => g.lutIntensity)

      const tables = LUT_MOODS.map(() => moodTexture())
      owned.push(...tables)
      LUT_MOODS.forEach((mood, i) => {
        fillMood(tables[i]!, lutPath(mood)).catch((error: unknown) => console.warn('[grade] mood table', error))
      })

      const before = Fn(() => {
        // The colour script key's lift and gain.
        const display = positive(frame.color.rgb.mul(uniforms.gradeHighlights).add(uniforms.gradeShadows.mul(vec3(1).sub(frame.color.rgb))))
        const lab = toOklab(display).toVar()
        const chroma = length(lab.yz).toVar()
        const hue = atan(lab.z, lab.y).div(DEGREES).toVar()
        const h = hue.add(360).mod(360).toVar()
        const green = smoothstep(greenFrom.sub(GREEN_FEATHER), greenFrom, h).mul(float(1).sub(smoothstep(greenTo, greenTo.add(GREEN_FEATHER), h))).toVar()

        // Lifted middle values and the key's contrast and green value, then soft value bands, mixed back in partly.
        const spread = pow(max(lab.x, 0), lightness).sub(0.5).mul(uniforms.gradeContrast).add(0.5)
        const lifted = clamp(spread.mul(uniforms.gradeGreenValue.sub(1).mul(green).add(1)), 0, 1).toVar()
        const x = lifted.mul(bands)
        const k = floor(x)
        const stepped = k.add(smoothstep(softness.mul(-0.5).add(0.5), softness.mul(0.5).add(0.5), x.sub(k))).div(bands)
        const L = mix(lifted, stepped, bandMix).toVar()

        // Cool darks, warm lights.
        const dark = float(1).sub(smoothstep(0.1, shadowEnd, L)).mul(mix(shadowChroma, shadowChromaGolden, uniforms.paintMood.y))
        const light = smoothstep(lightStart, 1, L).mul(lightChroma)
        const a = lab.y.add(shadowCos.mul(dark)).add(lightCos.mul(light)).toVar()
        const b = lab.z.add(shadowSin.mul(dark)).add(lightSin.mul(light)).toVar()
        const tinted = length(vec3(a, b, 0)).toVar()

        // Chroma eased under the ceiling past the knee.
        const raised = tinted.mul(saturation).mul(uniforms.gradeSaturation).mul(greenGain.mul(uniforms.gradeGreenSaturation).sub(1).mul(green).add(1))
        const start = knee.mul(CHROMA_CEILING)
        const room = float(CHROMA_CEILING).sub(start)
        const eased = start.add(room.mul(float(1).sub(exp(raised.sub(start).div(room).negate()))))
        const curved = select(raised.lessThanEqual(start), raised, eased)

        // The train's red band keeps its own chroma.
        const [h0, h1] = TRAIN_RED.h
        const inHue = smoothstep(h0 - TRAIN_FEATHER.hue, h0, h).mul(float(1).sub(smoothstep(h1, h1 + TRAIN_FEATHER.hue, h)))
        const inChroma = smoothstep(TRAIN_RED.C[0] - TRAIN_FEATHER.chroma, TRAIN_RED.C[0], chroma)
        const inLightness = smoothstep(TRAIN_RED.L[0] - TRAIN_FEATHER.lightness, TRAIN_RED.L[0], lab.x).mul(
          float(1).sub(smoothstep(TRAIN_RED.L[1], TRAIN_RED.L[1] + TRAIN_FEATHER.lightness, lab.x)),
        )
        const target = mix(curved, min(chroma, TRAIN_RED.C[1]), inHue.mul(inChroma).mul(inLightness))
        const scale = select(tinted.greaterThan(1e-6), target.div(max(tinted, 1e-6)), float(0))
        const result = clamp(fromOklab(vec3(L, a.mul(scale), b.mul(scale))), 0, 1)
        // Lookup tables are made for sRGB-encoded values.
        return toSrgb(result)
      })().toVar()

      // Texel centres: the table's ends sit half a texel in from the texture's edges.
      const at = before.mul((LUT_SIZE - 1) / LUT_SIZE).add(0.5 / LUT_SIZE)
      const mood = uniforms.paintMood
      // Most frames sit in one or two moods; a table with no share is not read.
      const blended = Fn(() => {
        const sum = before.mul(mood.w).toVar()
        const where = at.toVar()
        for (const [k, share] of [mood.x, mood.y, mood.z].entries()) {
          If(share.greaterThan(0), () => {
            sum.addAssign(texture3D(tables[k]!, where).rgb.mul(share))
          })
        }
        return sum
      })()
      const display = fromSrgb(clamp(mix(before, blended, lutIntensity), 0, 1))
      return { ...frame, color: vec4(withGlow(display, frame.glow), frame.color.a) }
    },
    dispose() {
      for (const t of owned) t.dispose()
      owned = []
    },
  }
}
