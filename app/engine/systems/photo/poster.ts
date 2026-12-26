/**
 * The poster filter: the photo is flattened into painted shapes (a Kuwahara
 * filter and a soft blur on a working copy at most 1280 wide), mapped to the
 * poster's inks on the CPU, then printed at full size with outlines, paper
 * fibre and the original blended back by the intensity. Runs once per shot.
 */
import { clamp, dot, exp, float, floor, fract, length, max, mix, screenCoordinate, screenUV, sin, smoothstep, step, texture, vec2, vec3, vec4 } from 'three/tsl'
import type { DataTexture, Node, WebGPURenderer } from 'three/webgpu'
import { mapPoster, OUTLINE_INK, SKY_DEPTH } from '../../photo/poster-map'
import type { SceneMask } from '../../photo/finish'
import { drawImage, imageTexture } from './image-pass'

const WORK_WIDTH = 1280
/** The smallest region kept, in pixels of a 1920 pixel wide picture. */
const MIN_AREA_1920 = 100
/** The outline's width in pixels of a 1920 pixel wide picture. */
const LINE_1920 = 1.5
const PAPER = [241 / 255, 232 / 255, 212 / 255] as const
/** Nearer than this many metres every depth step draws a line; past the far one only large steps do. */
const LINE_NEAR = 2500
const LINE_FAR = 9000
/** A 9-tap Gaussian, sigma about 1.6 taps: the centre weight, then each pair outwards. */
const BLUR_WEIGHTS = [0.2442, 0.2034, 0.1174, 0.047, 0.0131]
const BLUR_SUM = 1.006
const STEPS: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]

export const lastPoster = { water: 0, scene: false }

type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>
type Float = Node<'float'>

function luma(c: Vec3): Float {
  return dot(c, vec3(0.2126, 0.7152, 0.0722))
}

/**
 * Four overlapping square windows round each pixel; the pixel takes the mean
 * of the window whose colours vary least, so edges stay sharp while flat
 * areas lose their detail. `radius` taps a side, `spacing` texels apart.
 */
function kuwahara(image: DataTexture, width: number, height: number, radius: number, spacing: number): Node<'vec4'> {
  const texel = vec2(spacing / width, spacing / height)
  let best: Vec3 | null = null
  let bestVariance: Float | null = null
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    let sum: Vec3 = vec3(0)
    let squares: Vec3 = vec3(0)
    for (let j = 0; j <= radius; j++) {
      for (let i = 0; i <= radius; i++) {
        const c = texture(image, screenUV.add(vec2(i * dx, j * dy).mul(texel))).rgb
        sum = sum.add(c)
        squares = squares.add(c.mul(c))
      }
    }
    const n = (radius + 1) * (radius + 1)
    const mean = sum.div(n).toVar()
    const spread = squares.div(n).sub(mean.mul(mean))
    const variance = spread.r.add(spread.g).add(spread.b).toVar()
    if (!best || !bestVariance) {
      best = mean
      bestVariance = variance
    } else {
      const lower: Float = step(variance, bestVariance)
      best = mix(best, mean, lower).toVar()
      bestVariance = mix(bestVariance, variance, lower).toVar()
    }
  }
  return vec4(best!, 1)
}

/** One direction of the 9-tap Gaussian, `dx`, `dy` in pixels per tap. */
function blur(image: DataTexture, width: number, height: number, dx: number, dy: number): Node<'vec4'> {
  const d = vec2(dx / width, dy / height)
  let c: Vec3 = texture(image, screenUV).rgb.mul(BLUR_WEIGHTS[0]!)
  for (let k = 1; k < BLUR_WEIGHTS.length; k++) {
    const pair = texture(image, screenUV.add(d.mul(k))).rgb.add(texture(image, screenUV.sub(d.mul(k))).rgb)
    c = c.add(pair.mul(BLUR_WEIGHTS[k]!))
  }
  return vec4(c.div(BLUR_SUM), 1)
}

function hash(p: Vec2): Float {
  return fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453))
}

function valueNoise(p: Vec2): Float {
  const i = floor(p).toVar()
  const f = fract(p).toVar()
  const u = f.mul(f).mul(float(3).sub(f.mul(2)))
  const a = hash(i)
  const b = hash(i.add(vec2(1, 0)))
  const c = hash(i.add(vec2(0, 1)))
  const d = hash(i.add(vec2(1, 1)))
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y)
}

/** Packed log depth, 0 to 65535; `SKY_DEPTH` where nothing was drawn. */
function packedDepth(s: Node<'vec4'>): Float {
  return floor(s.g.mul(255).add(0.5)).mul(256).add(floor(s.b.mul(255).add(0.5)))
}

/**
 * How strongly a pixel is the near side of a depth step or the land side of
 * a shore, 0 to 1. The Laplacian of inverse depth is zero on any plane, so
 * slopes seen edge on draw no line, and only silhouettes do.
 */
function sceneLine(scene: DataTexture, mask: SceneMask, px: Vec2, edge: number): Float {
  const centre = texture(scene, screenUV).toVar()
  const vc = packedDepth(centre).toVar()
  let inverse: Float = float(0)
  let water: Float = float(0)
  for (const [x, y] of STEPS) {
    const s = texture(scene, screenUV.add(vec2(x * edge, y * edge).mul(px))).toVar()
    const vn = packedDepth(s)
    // Inverse depth relative to the centre's; nothing drawn counts as infinitely far.
    const drawn = step(vn, SKY_DEPTH - 0.5)
    inverse = inverse.add(exp(vc.sub(vn).div(65534).mul(mask.logRange)).mul(drawn))
    water = max(water, s.r)
  }
  const jump = float(4).sub(inverse).toVar()
  const metres = exp(vc.div(65534).mul(mask.logRange)).mul(mask.near)
  // Far away, only a large step draws: not every distant tree gets a line.
  const reach = mix(float(1).sub(smoothstep(LINE_NEAR, LINE_FAR, metres)), 1, smoothstep(0.15, 0.4, jump))
  const depth = smoothstep(0.03, 0.08, jump).mul(reach)
  const shore = float(1).sub(step(0.5, centre.r)).mul(step(0.5, water)).mul(0.8)
  return max(depth, shore).mul(step(vc, SKY_DEPTH - 0.5))
}

function print(image: DataTexture, map: DataTexture, scene: DataTexture | null, mask: SceneMask | null, width: number, height: number, intensity: number): Node<'vec4'> {
  const px = vec2(1 / width, 1 / height)
  const edgePx = Math.max(1, (LINE_1920 * width) / 1920)
  const printed = texture(map, screenUV).rgb.toVar()
  // A line only where two clearly different inks meet, drawn on the darker
  // side so it stays one line thin: the outlines of shapes, not the steps
  // between two shades of one slope, and never inside the sky gradient.
  const l = luma(printed).toVar()
  let edge: Float = float(0)
  for (const [x, y] of STEPS) {
    const n = texture(map, screenUV.add(vec2(x * edgePx, y * edgePx).mul(px))).rgb
    edge = max(edge, length(n.sub(printed)).mul(step(l, luma(n).add(0.02))))
  }
  let line: Float = smoothstep(0.3, 0.5, edge)
  if (scene && mask) line = max(line, sceneLine(scene, mask, px, edgePx))
  const [r, g, b] = OUTLINE_INK
  const inked = mix(printed, vec3(r / 255, g / 255, b / 255), line.mul(0.78)).toVar()
  const frag = screenCoordinate.xy
  const fibre = valueNoise(frag.mul(vec2(0.012, 0.05))).sub(0.5)
  const tooth = hash(frag).sub(0.5)
  const light = luma(inked).toVar()
  const grained = inked.add(fibre.mul(0.04).add(tooth.mul(0.03)).mul(light.mul(0.6).add(0.4)))
  const papered = mix(grained, vec3(...PAPER), light.mul(light).mul(0.08))
  const original = texture(image, screenUV).rgb
  return vec4(mix(original, clamp(papered, 0, 1), Math.max(0, Math.min(1, intensity))), 1)
}

/**
 * Paints the poster onto `photo` at `intensity` 0 to 1 and resolves the ink
 * count, 0 when the canvas cannot be read. `sceneMask` gives the water and
 * depth of the view at a size, for shore and silhouette lines.
 */
export async function paintPoster(
  renderer: WebGPURenderer,
  photo: HTMLCanvasElement,
  intensity: number,
  sceneMask: ((width: number, height: number) => Promise<SceneMask | null>) | null,
): Promise<number> {
  const w = photo.width
  const h = photo.height
  const ww = Math.min(w, WORK_WIDTH)
  const wh = Math.max(1, Math.round((ww * h) / w))
  const ctx = photo.getContext('2d', { willReadFrequently: true })
  const small = document.createElement('canvas')
  small.width = ww
  small.height = wh
  const sctx = small.getContext('2d', { willReadFrequently: true })
  if (!ctx || !sctx) return 0
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(photo, 0, 0, ww, wh)
  const made: DataTexture[] = []
  const keep = (texture: DataTexture): DataTexture => {
    made.push(texture)
    return texture
  }
  try {
    const work = keep(imageTexture(sctx.getImageData(0, 0, ww, wh).data, ww, wh, true))
    // Windows of about 0.3 % of the shorter side: flattens foliage texture, keeps a tree's outline.
    const reach = Math.max(1.5, Math.min(ww, wh) * 0.003)
    const radius = Math.min(6, Math.ceil(reach))
    const flat = keep(imageTexture(await drawImage(renderer, kuwahara(work, ww, wh, radius, reach / radius), ww, wh), ww, wh, true))
    const across = keep(imageTexture(await drawImage(renderer, blur(flat, ww, wh, 0.35, 0), ww, wh), ww, wh, true))
    const smooth = await drawImage(renderer, blur(across, ww, wh, 0, 0.35), ww, wh)

    const scene = sceneMask ? await sceneMask(ww, wh) : null
    const poster = mapPoster(smooth, ww, wh, MIN_AREA_1920 * (ww / 1920) ** 2, scene?.rgba ?? null)
    lastPoster.water = poster.water
    lastPoster.scene = scene !== null
    const map = keep(imageTexture(new Uint8Array(poster.rgba.buffer, poster.rgba.byteOffset, poster.rgba.byteLength), ww, wh, true))
    const sceneTexture = scene ? keep(imageTexture(scene.rgba, ww, wh, false)) : null
    const image = keep(imageTexture(ctx.getImageData(0, 0, w, h).data, w, h, true))
    const printed = await drawImage(renderer, print(image, map, sceneTexture, scene, w, h, intensity), w, h)
    ctx.putImageData(new ImageData(new Uint8ClampedArray(printed), w, h), 0, 0)
    return Math.max(1, poster.inks)
  } finally {
    for (const texture of made) texture.dispose()
  }
}
