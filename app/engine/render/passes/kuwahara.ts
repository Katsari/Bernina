/**
 * The anisotropic Kuwahara filter (Kyprianidis, Kang and Döllner, 2009,
 * with the polynomial sector weights of Kyprianidis 2011): each pixel takes
 * the mean colour of the calmest parts of an ellipse round it, so the
 * picture flattens into patches of colour that keep their edges. The
 * ellipse turns along the structure tensor's stroke direction and stretches
 * where the image flows strongly, so each patch reads as a brush stroke.
 *
 * The ellipse is split into 8 sectors, each sampled on 5 rays of
 * `paintSteps` samples. A sector's samples are weighted by a polynomial
 * that fades toward its sides. The sectors are blended by how little their
 * colour varies, so the calmest win without a hard switch that would
 * flicker as the camera moves.
 *
 * The brush is smaller near the camera, so the train, signals and the eagle
 * stay readable, and larger far away and in the sky. A pixel much brighter
 * than its surroundings, such as a lamp at night, keeps its own colour, so
 * lights stay clean dots. At night a point in the sky brighter than all of
 * its ring, a star, keeps its own colour too, so the stars stay sharp points
 * and the Milky Way keeps its grain.
 *
 * On `paintHalfSize` the filter draws at half size, and an upsample puts it
 * back that weighs each half-size pixel by how close its depth and its
 * colour are to the output pixel's, so edges come back at output sharpness.
 * The half-size paint leaves the stars to the upsample, which takes them
 * from the output-size picture, so they stay one pixel wide. Tree bark
 * (`NORMAL_FLAG.bark`) keeps its own colour the same way: a trunk is a
 * line a pixel or two wide, which the sectors would wear away and, as the
 * temporal resolve jitters, flicker.
 */
import { HalfFloatType } from 'three/webgpu'
import type { Node, PerspectiveCamera, RenderTarget, RTTNode, TextureNode } from 'three/webgpu'
import { Fn, abs, clamp, dot, float, floor, fract, getViewPosition, length, log, max, mix, pow, rtt, screenUV, select, smoothstep, sqrt, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { FRAME_LOOK } from '../../painterly/look/frame'
import { lookNumber } from '../look-uniforms'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { RenderPass } from '../pass'
import { paintLeftOut } from '../settings'
import { sizeOf } from '../texel'
import { isSky } from '../sky-mask'
import { DARKEST_LUMA, VARIANCE_SCALE } from '../paint-weights'
import { isBark } from '../../materials/nodes/lib/soft-foliage'

const SECTORS = 8
const RAYS = 5
/** Output height the look's radius is given for. */
const REFERENCE_HEIGHT = 1080
const LUMA = vec3(0.2126, 0.7152, 0.0722)
/** The paint's alpha holds the view distance in kilometres, so a half float keeps the far plane. */
const METRES_PER_ALPHA = 1000

/** One sample of the kernel: where in the unit disc, and where across its own sector, from the sector's axis. */
interface KernelSample {
  sector: number
  disc: [number, number]
  along: number
  across: number
  /** On the outermost ring, which the lamp test compares the centre with. */
  rim: boolean
}

/** Rays at even angles all round, 5 to a sector, none on a sector's edge, so no sample is read twice. */
function kernelSamples(steps: number): KernelSample[] {
  const samples: KernelSample[] = []
  const sectorWidth = (2 * Math.PI) / SECTORS
  for (let sector = 0; sector < SECTORS; sector++) {
    for (let ray = 0; ray < RAYS; ray++) {
      const offset = ((ray + 0.5) / RAYS - 0.5) * sectorWidth
      const angle = sector * sectorWidth + offset
      for (let step = 1; step <= steps; step++) {
        const r = step / steps
        samples.push({ sector, disc: [r * Math.cos(angle), r * Math.sin(angle)], along: r * Math.cos(offset), across: r * Math.sin(offset), rim: step === steps })
      }
    }
  }
  return samples
}

function look() {
  const k = FRAME_LOOK.kuwahara
  return {
    radius: lookNumber(() => k.radius),
    alpha: lookNumber(() => k.alpha),
    eta: lookNumber(() => k.eta),
    lambda: lookNumber(() => k.lambda),
    hardness: lookNumber(() => k.hardness),
    sharpness: lookNumber(() => k.sharpness),
    nearScale: lookNumber(() => k.nearScale),
    nearMetres: lookNumber(() => k.nearMetres),
    farScale: lookNumber(() => k.farScale),
    farMetres: lookNumber(() => k.farMetres),
    skyScale: lookNumber(() => k.skyScale),
    lampFrom: lookNumber(() => k.lampFrom),
    lampFull: lookNumber(() => k.lampFull),
    starFrom: lookNumber(() => k.starFrom),
    starFull: lookNumber(() => k.starFull),
    upsampleEdge: lookNumber(() => k.upsampleEdge),
    varianceLuma: lookNumber(() => k.varianceLuma),
  }
}

type Look = ReturnType<typeof look>

interface Inputs {
  source: TextureNode
  /** Absent: the brush is round. */
  tensor: TextureNode | undefined
  depth: TextureNode
  /** The scene's normal target, its alpha a `NORMAL_FLAG`. */
  normal: TextureNode
  camera: PerspectiveCamera
  steps: number
  look: Look
  /** 0 by day to 1 at night: how much of a star a sky pixel keeps. */
  starlight: Node<'float'>
}

/**
 * 1 on and round tree bark: the bark flag at `at` and one scene texel to
 * each side. The normal target is drawn jittered at scene size, so a trunk's
 * edge in it moves every frame; the margin keeps the whole trunk inside.
 */
function barkKeep(normal: TextureNode, at: Node<'vec2'>): Node<'float'> {
  const texel = vec2(1).div(sizeOf(normal))
  let keep = isBark(normal.sample(at).a)
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) keep = max(keep, isBark(normal.sample(at.add(texel.mul(vec2(dx, dy)))).a))
  return keep
}

/** `varianceGain` of `paint-weights.ts`: lifts colour differences round a dark pixel to what they would be in daylight. */
function varianceGain(look: Look, luma: Node<'float'>): Node<'float'> {
  const lift = max(look.varianceLuma.div(max(luma, DARKEST_LUMA)), 1)
  return lift.mul(lift)
}

/** Share of its own colour a sky pixel keeps at night, from how much brighter it is than `around`. */
function starKeep({ look, starlight }: Inputs, raw: Node<'float'>, lift: Node<'float'>): Node<'float'> {
  return select(isSky(raw), smoothstep(look.starFrom, look.starFull, lift).mul(starlight), float(0))
}

/** Metres along the view at `at`, from the scene depth `raw` read there; the far plane's distance in the sky. */
function viewDistance(camera: PerspectiveCamera) {
  const projectionInverse = uniform(camera.projectionMatrixInverse)
  return (at: Node<'vec2'>, raw: Node<'float'>): Node<'float'> => getViewPosition(at, raw, projectionInverse).z.negate()
}

/** The painted colour at `at`, a UV of the output, with the view distance there in alpha (`METRES_PER_ALPHA`). */
function paint(inputs: Inputs, at: Node<'vec2'>, keepStars: boolean): Node<'vec4'> {
  const { source, tensor, depth, camera, steps, look } = inputs
  const distance = viewDistance(camera)
  const samples = kernelSamples(steps)
  return Fn(() => {
    const size = sizeOf(source)
    const texel = vec2(1).div(size)

    // Stroke direction and strength from the tensor's eigenvalues: the minor eigenvector runs along the edge.
    const t = (tensor ? tensor.sample(at).xyz : vec3(0)).toVar()
    const root = sqrt(t.x.sub(t.y).mul(t.x.sub(t.y)).add(t.z.mul(t.z).mul(4)))
    const major = t.x.add(t.y).add(root).mul(0.5)
    const minor = t.x.add(t.y).sub(root).mul(0.5)
    const flow = vec2(major.sub(t.x), t.z.negate()).toVar()
    const flowLength = length(flow)
    const along = select(flowLength.greaterThan(1e-9), flow.div(max(flowLength, 1e-9)), vec2(0, 1)).toVar()
    const anisotropy = select(major.add(minor).greaterThan(1e-9), major.sub(minor).div(max(major.add(minor), 1e-9)), float(0))

    // The brush: smaller near, larger far, largest in the sky.
    const raw = depth.sample(at).r.toVar()
    const metres = max(distance(at, raw), 0.01).toVar()
    const byDistance = mix(look.nearScale, look.farScale, smoothstep(log(look.nearMetres), log(look.farMetres), log(metres)))
    const share = select(isSky(raw), look.skyScale, byDistance)
    const radius = look.radius.mul(size.y).div(REFERENCE_HEIGHT).mul(share)
    const stretch = clamp(look.alpha.add(anisotropy).div(look.alpha), 0.1, 2)
    const squeeze = clamp(look.alpha.div(look.alpha.add(anisotropy)), 0.1, 2)
    const axisAlong = along.mul(radius.mul(stretch)).mul(texel).toVar()
    const axisAcross = vec2(along.y.negate(), along.x).mul(radius.mul(squeeze)).mul(texel).toVar()

    const centre = source.sample(at).rgb.toVar()
    const centreWeight = look.eta.mul(look.eta)
    const sums = Array.from({ length: SECTORS }, () => centre.mul(centreWeight).toVar())
    const squares = Array.from({ length: SECTORS }, () => centre.mul(centre).mul(centreWeight).toVar())
    const weights = Array.from({ length: SECTORS }, () => float(centreWeight).toVar())
    const rim = float(0).toVar()
    const rimBrightest = float(0).toVar()
    let rimCount = 0
    // Every sector has the same rays, and mirrored rays the same weight, so a few weights serve all samples.
    const sampleWeights = new Map<string, Node<'float'>>()
    const weightOf = (s: KernelSample): Node<'float'> => {
      const key = `${s.along.toFixed(6)} ${(s.across * s.across).toFixed(6)}`
      let weight = sampleWeights.get(key)
      if (!weight) {
        const lift = max(float(s.along).add(look.eta).sub(look.lambda.mul(s.across * s.across)), 0)
        weight = lift.mul(lift).toVar()
        sampleWeights.set(key, weight)
      }
      return weight
    }
    for (const s of samples) {
      const colour = source.sample(at.add(axisAlong.mul(s.disc[0])).add(axisAcross.mul(s.disc[1]))).rgb.toVar()
      const weight = weightOf(s)
      sums[s.sector]!.addAssign(colour.mul(weight))
      squares[s.sector]!.addAssign(colour.mul(colour).mul(weight))
      weights[s.sector]!.addAssign(weight)
      if (s.rim) {
        const rimLuma = dot(colour, LUMA)
        rim.addAssign(rimLuma)
        rimBrightest.assign(max(rimBrightest, rimLuma))
        rimCount++
      }
    }

    const kernelSum = sums.reduce<Node<'vec3'>>((sum, s) => sum.add(s), vec3(0))
    const kernelWeight = weights.reduce<Node<'float'>>((sum, w) => sum.add(w), float(0))
    const gain = varianceGain(look, dot(kernelSum.div(kernelWeight), LUMA)).toVar()
    const blended = vec3(0).toVar()
    const total = float(0).toVar()
    const exponent = look.sharpness.mul(0.5)
    for (let k = 0; k < SECTORS; k++) {
      const mean = sums[k]!.div(weights[k]!).toVar()
      const spread = max(squares[k]!.div(weights[k]!).sub(mean.mul(mean)), vec3(0))
      const variance = spread.x.add(spread.y).add(spread.z)
      const calm = float(1).div(pow(look.hardness.mul(VARIANCE_SCALE).mul(variance).mul(gain), exponent).add(1))
      blended.addAssign(mean.mul(calm))
      total.addAssign(calm)
    }
    const painted = select(total.greaterThan(1e-6), blended.div(max(total, 1e-6)), centre)
    const above = dot(centre, LUMA).sub(rim.div(rimCount))
    const lamp = smoothstep(look.lampFrom, look.lampFull, above)
    // Sky and clouds keep their own soft volumetric brushwork instead of being squared off by Kuwahara.
    const skyOwn = select(isSky(raw), float(1), float(0))
    // Only the output-size pass keeps bark; at half size a trunk is under a pixel, and the upsample takes it whole.
    const rawKeep = keepStars ? max(max(max(lamp, skyOwn), starKeep(inputs, raw, dot(centre, LUMA).sub(rimBrightest))), barkKeep(inputs.normal, at)) : max(lamp, skyOwn)
    // Keep foreground and midground crisp; apply subtle painterly simplification only on far slopes.
    const crispKeep = float(1).sub(smoothstep(140, 1800, metres).mul(0.35))
    const keep = max(rawKeep, crispKeep)
    return vec4(mix(painted, centre, keep), metres.div(METRES_PER_ALPHA))
  })()
}

/**
 * Half-size paint back at output size: the four nearest half-size pixels,
 * bilinear, each weighed down by how far its depth and its painted colour
 * are from this pixel's own. Each half-size pixel's view distance comes
 * from the paint's alpha.
 */
function upsample(painted: TextureNode, inputs: Inputs): Node<'vec4'> {
  const { source, depth, camera } = inputs
  const edge = inputs.look.upsampleEdge
  const distance = viewDistance(camera)
  return Fn(() => {
    const half = sizeOf(painted)
    const raw = depth.sample(screenUV).r.toVar()
    const here = max(distance(screenUV, raw), 0.01).toVar()
    const own = source.sample(screenUV).rgb.toVar()
    const gain = varianceGain(inputs.look, dot(own, LUMA)).toVar()
    const position = screenUV.mul(half).sub(0.5)
    const base = floor(position)
    const f = fract(position).toVar()
    const sum = vec3(0).toVar()
    const total = float(0).toVar()
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const at = base.add(vec2(dx, dy)).add(0.5).div(half)
      const bilinear = (dx ? f.x : float(1).sub(f.x)).mul(dy ? f.y : float(1).sub(f.y))
      const texel = painted.sample(at).toVar()
      const there = texel.a.mul(METRES_PER_ALPHA)
      const near = float(1).div(abs(there.sub(here)).div(here).mul(20).add(0.02))
      const colour = texel.rgb
      const miss = colour.sub(own)
      const alike = float(1).div(dot(miss, miss).mul(gain).mul(edge).add(1))
      const weight = bilinear.mul(near).mul(alike).add(1e-5)
      sum.addAssign(colour.mul(weight))
      total.addAssign(weight)
    }
    const up = sum.div(total).toVar()
    const skyOwn = select(isSky(raw), float(1), float(0))
    const star = starKeep(inputs, raw, dot(own, LUMA).sub(dot(up, LUMA)))
    // Sky/clouds, thin trunks, and near-to-midground detail stay at full resolution.
    const crispKeep = float(1).sub(smoothstep(140, 1800, here).mul(0.35))
    return vec4(mix(up, own, max(max(max(skyOwn, star), barkKeep(inputs.normal, screenUV)), crispKeep)), 1)
  })()
}

export function kuwaharaPass(uniforms: FrameUniforms): RenderPass {
  let half: RTTNode | null = null
  return {
    name: 'kuwahara',
    enabled: (settings) => !paintLeftOut(settings, 'paint'),
    build(frame, settings) {
      const { colorTexture: source, tensor } = frame
      if (!source) return frame
      if (paintLeftOut(settings, 'kuwahara')) {
        // A vanishing share of the tensor keeps its passes drawn, so their cost stays in the frame.
        const kept = tensor ? source.sample(screenUV).rgb.add(tensor.sample(screenUV).x.mul(1e-20)) : source.sample(screenUV).rgb
        return { ...frame, color: vec4(kept, frame.color.a), colorTexture: undefined }
      }
      const inputs: Inputs = { source, tensor, depth: frame.depth, normal: frame.normal, camera: frame.camera as PerspectiveCamera, steps: settings.paintSteps, look: look(), starlight: uniforms.starlight }
      if (!settings.paintHalfSize) return { ...frame, color: vec4(paint(inputs, screenUV, true).rgb, frame.color.a), colorTexture: undefined }
      half = rtt(paint(inputs, uv(), false), null, null, { type: HalfFloatType, resolutionScale: 0.5 })
      half.renderTarget!.texture.name = 'paint.kuwahara'
      if (paintLeftOut(settings, 'upsample')) return { ...frame, color: vec4(half.sample(screenUV).rgb, frame.color.a), colorTexture: undefined }
      return { ...frame, color: vec4(upsample(half, inputs).rgb, frame.color.a), colorTexture: undefined }
    },
    targets(): Record<string, RenderTarget> {
      return half ? { 'paint half size': half.renderTarget! } : {}
    },
    dispose() {
      half?.dispose()
      half = null
    },
  }
}
