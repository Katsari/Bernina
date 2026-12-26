/**
 * Lakes and rivers as one gouache node material family. The water body is a
 * flat painted colour (milky Lago Bianco, the darker lakes deep green to
 * black, rivers dark teal), lifted in the shallows, with soft foam, and it
 * takes the sun, sky light and cascaded shadows like the ground round it.
 * The sky mirrored in the surface is the emissive term, weighted by Fresnel
 * and broken into horizontal strokes, with sparkles on the sun's path.
 *
 * Lakes read the depth atlas (`water/depth-atlas.ts`) through `uv`; rivers
 * read their ribbon attributes (`water/rivers.ts`) and draw every pattern in
 * the channel's own frame, so it follows the bends.
 */
import { Color, DoubleSide, Vector2, type DataTexture, type Node } from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraPosition, cameraViewMatrix, cameraWorldMatrix, clamp, dot, exp, float, floor, fract, frontFacing, fwidth, length, max, min, mix,
  normalize, positionWorld, pow, reflect, select, sin, smoothstep, sqrt, step, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { moonDisc, nightSky } from './lib/night-sky'
import { palette } from '../../palette'
import { FLOW_REF } from '../../water/flow'
import { SLIM_WIDTH } from '../../water/river-width'
import { CHANNEL_BOULDER, LAKE_GUST, LAKE_RIPPLE, LAKE_RIPPLE_FADE, LAKE_RIPPLE_POWER, WATER_ABSORPTION, WATER_F0, WATER_IOR, WAVE_AXIS } from '../../water/surface'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { perFrame } from './lib/per-frame'
import { GouachePhysicalMaterial, gouacheLight } from './lib/gouache-light'
import { fixedStrokes, strokes } from './lib/brush'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { AIR_LOOK } from '../../painterly/look/air'
import { lookColours, lookNumbers } from './lib/look-uniforms'
import { markLakeMirror } from './lib/lake-mirror'
import { MOON_GLADE } from '../../water/moon-glade'

const LOOK = lookNumbers(SURFACES_LOOK.water)
const COLOURS = lookColours(SURFACES_LOOK.colours)
const SNOW_SHADE = lookNumbers(SURFACES_LOOK.terrain).snowShade

export type WaterRole = 'lake' | 'river'

/** The uniforms the water system writes and every water material reads. The system owns the atlas texture. */
export function createWaterUniforms(atlas: DataTexture) {
  return {
    /** Per lake texel: depth, shore distance, drawn-ground depth (metres) and river calm (0 to 1). */
    atlas: texture(atlas),
    /** Metres the long ripples, fine ripples and gust patches have drifted (`advanceLakeDrift`). */
    lakeDrift: perFrame(uniform(new Vector2())),
    fineDrift: perFrame(uniform(new Vector2())),
    pawDrift: perFrame(uniform(new Vector2())),
    /** 1 calm to 3 in a storm. */
    waves: perFrame(uniform(1)),
  }
}

export type WaterUniforms = ReturnType<typeof createWaterUniforms>

export const waterHash = Fn(([p]: [Node<'vec2'>]) => {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031))
  const b = a.add(dot(a, a.yzx.add(33.33)))
  return fract(b.x.add(b.y).mul(b.z))
}).setLayout({ name: 'waterHash', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] })

/** Value noise and its gradient: x the value, yz its derivative in p, with a quintic fade. */
export const waterNoise = Fn(([p]: [Node<'vec2'>]) => {
  const i = floor(p)
  const f = fract(p)
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10))
  const du = f.mul(f).mul(30).mul(f.mul(f.sub(2)).add(1))
  const a = waterHash(i)
  const b = waterHash(i.add(vec2(1, 0)))
  const c = waterHash(i.add(vec2(0, 1)))
  const d = waterHash(i.add(vec2(1, 1)))
  const k = a.sub(b).sub(c).add(d)
  const value = a.add(b.sub(a).mul(u.x)).add(c.sub(a).mul(u.y)).add(k.mul(u.x).mul(u.y))
  return vec3(value, du.mul(vec2(b.sub(a).add(k.mul(u.y)), c.sub(a).add(k.mul(u.x)))))
}).setLayout({ name: 'waterNoise', type: 'vec3', inputs: [{ name: 'p', type: 'vec2' }] })

/** 1 while a pattern of `size` metres spans more than about two pixels of `pix` metres each, fading to 0 below. */
function detail(pix: Node<'float'>, size: number | Node<'float'>): Node<'float'> {
  return float(1).sub(smoothstep(0.35, 0.8, pix.div(size)))
}

/** A palette colour as a linear vec3 constant. */
export function linear(hex: number): Node<'vec3'> {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

export function createWaterMaterial(frame: FrameUniforms, water: WaterUniforms, role: WaterRole): MaterialHandle<GouachePhysicalMaterial> {
  const material = new GouachePhysicalMaterial(frame)
  material.name = role === 'lake' ? 'lakes' : 'river'
  material.side = DoubleSide
  // Blended only along the shore and a river's edge, and still writing depth,
  // so the haze reads the surface's distance.
  material.transparent = true
  material.depthWrite = true
  if (role === 'river') {
    // The ribbon lies a few decimetres over the drawn ground; a coarse terrain
    // level can rise past it, and the offset keeps the river on top there.
    material.polygonOffset = true
    material.polygonOffsetFactor = -2
    material.polygonOffsetUnits = -4
  }

  const time = frame.time
  const p = positionWorld.xz
  const toCamera = cameraPosition.sub(positionWorld)
  const dist = length(toCamera)
  const view = toCamera.div(dist)
  // Metres of surface under one pixel. Every pattern fades out as it nears
  // two pixels, so nothing breaks into specks that crawl as the view moves.
  const pix = max(max(fwidth(p.x), fwidth(p.y)), 1e-3)
  // Ripples fade out past a kilometre or two, where they would only alias.
  const farFade = float(1).sub(smoothstep(250, 2200, dist))
  const atlas = water.atlas.sample(uv())
  // Where the drawn ground comes close under the surface the water is shallow
  // whatever the shaped bowl says.
  const lakeDepth = min(atlas.r, max(atlas.b, 0))

  const windDir = vec2(WAVE_AXIS[0], WAVE_AXIS[1])
  const windSide = vec2(-WAVE_AXIS[1], WAVE_AXIS[0])
  const w1 = p.sub(water.lakeDrift)
  const w2 = p.sub(water.fineDrift)
  const l1 = waterNoise(vec2(dot(w1, windDir).div(7), dot(w1, windSide).div(13)))
  const l2 = waterNoise(vec2(dot(w2, windDir).div(2.6), dot(w2, windSide).div(4.4)).add(11))
  const dq = l1.yz.mul(vec2(1 / 7, 1 / 13)).mul(2.6).mul(detail(pix, 7))
    .add(l2.yz.mul(vec2(1 / 2.6, 1 / 4.4)).mul(0.9).mul(detail(pix, 2.6)))
  const paws = waterNoise(p.sub(water.pawDrift).div(LAKE_GUST.scale)).x
  const gustFrom = frame.windStrength.mul(-LAKE_GUST.fromWind).add(LAKE_GUST.from)
  const gust = smoothstep(gustFrom, gustFrom.add(LAKE_GUST.width), paws)
  const rippleFade = float(1).sub(smoothstep(LAKE_RIPPLE_FADE.near, LAKE_RIPPLE_FADE.far, dist).mul(1 - LAKE_RIPPLE_FADE.farShare))
  const lakeAmp = pow(water.waves, LAKE_RIPPLE_POWER).mul(LAKE_RIPPLE).mul(farFade).mul(rippleFade)
  const lakeSlope = windDir.mul(dq.x).add(windSide.mul(dq.y)).mul(lakeAmp).mul(gust.mul(frame.windStrength.mul(0.7).add(0.9)).add(0.25))

  // One painted colour per water: Lago Bianco's milky pale green-blue, the darker lakes deep green to black, rivers dark teal.
  const milkyTone = COLOURS.lakeMilky
  const darkTone = COLOURS.lakeDark
  const foam = linear(palette.waterFoam)

  let slope: Node<'vec2'>
  let depth: Node<'float'>
  let milky: Node<'float'>
  let tone: Node<'vec3'>
  let reflectShare: Node<'float'> = float(1)
  let whiteCover: Node<'float'> = float(0)
  let whiteThick: Node<'float'> = float(0)
  let alpha: Node<'float'>
  const river = role === 'river' ? riverFrame(pix, time) : null

  if (river) {
    const { toLake, across, halfW, steep, fast, depthAtCentre, mouth, rq, d2 } = river
    const amp = water.waves.mul(0.22).mul(farFade)
    const n1 = waterNoise(vec2(rq.x.div(3.4), rq.y.div(2)))
    const n2 = waterNoise(vec2(rq.x.div(1.4), rq.y.div(0.9).add(7.3)))
    const slopeQ = n1.yz.mul(vec2(1 / 3.4, 1 / 2)).mul(1.6).mul(river.d1).add(n2.yz.mul(vec2(1 / 1.4, 1 / 0.9)).mul(0.8).mul(d2))
    const flowSlope = river.flow.mul(slopeQ.x).add(river.side.mul(slopeQ.y))
      .mul(amp).mul(steep.add(fast).add(1)).mul(float(1).sub(river.slim.mul(0.3)))
    slope = mix(flowSlope, lakeSlope, toLake)
    const bedShape = pow(max(float(1).sub(across.mul(across)), 0), 0.7)
    // The lake's depth only where the ribbon lies on the lake and fades: on the bank the atlas reads dry ground.
    depth = mix(bedShape.mul(depthAtCentre), lakeDepth, mouth.y.mul(toLake))
    milky = mix(river.glacial.mul(LOOK.riverMilk), mouth.z, toLake)
    tone = mix(mix(COLOURS.river, milkyTone, milky), mix(darkTone, milkyTone, milky), toLake)
    // Running water is broken up and mirrors the pale sky far less than a still lake at a low angle.
    reflectShare = LOOK.riverMirror
    const white = riverFoam(river, pix)
    whiteCover = smoothstep(0, 0.35, white).mul(0.9)
    whiteThick = smoothstep(0.35, 0.9, white)
    // A waterline that wanders a little over the stones, never a ruled edge.
    const wander = waterNoise(vec2(river.along.div(2.3), select(across.greaterThan(0), float(11), float(3)))).x.sub(0.5).mul(min(0.9, halfW.mul(0.25)))
    const edgeAlpha = smoothstep(0, mix(0.5, 0.12, river.slim).add(pix.mul(1.5)), river.toEdge.add(wander))
    alpha = edgeAlpha.mul(float(1).sub(mouth.y))
  } else {
    slope = lakeSlope
    depth = lakeDepth
    milky = attribute<'vec3'>('aWater', 'vec3').x
    tone = mix(darkTone, milkyTone, milky)
    // The terrain crosses the surface just past the mapped shore, so the
    // water's own edge is the shoreline and fades out over its last metre.
    alpha = smoothstep(0, pix.add(0.7), atlas.g)
  }

  // Per-channel Beer-Lambert absorption: red drops fastest, then green, then blue.
  const absorb = exp(vec3(max(depth, 0)).div(vec3(WATER_ABSORPTION[0], WATER_ABSORPTION[1], WATER_ABSORPTION[2])).negate())
  const causticAt = river ? river.rc : p.sub(water.fineDrift)
  const c1 = waterNoise(causticAt.div(0.95)).x
  const c2 = waterNoise(causticAt.div(0.62).add(vec2(5.3, -3.7))).x
  const causticFilament = smoothstep(0.62, 0.96, pow(float(1).sub(abs(c1.sub(c2))), 7))
  const causticFade = float(1).sub(smoothstep(0.4, 2.2, depth)).mul(float(1).sub(smoothstep(12, 48, dist)))
    .mul(detail(pix, 0.9)).mul(float(1).sub(milky)).mul(smoothstep(0.08, 0.28, frame.sunDirection.y))
  const lakeBed = mix(vec3(0.24, 0.22, 0.18), tone.mul(1.32), milky)
  const riverBed = vec3(0.11, 0.14, 0.13)
  const causticLift = float(1).add(causticFilament.mul(causticFade).mul(0.55))
  let body: Node<'vec3'> = river
    ? mix(tone.mul(absorb.mul(LOOK.riverShallowLift).add(1)), riverBed.mul(causticLift), absorb.mul(0.22).mul(float(1).sub(milky)))
    : mix(tone.mul(absorb.mul(LOOK.shallowLift).add(1)), lakeBed.mul(causticLift), absorb.mul(mix(0.46, 0.22, milky)))

  // The sky mirrored, bent a little by the ripples. Calm water is a smooth
  // mirror; a gust patch mirrors less, and near the eye strokes break it.
  const facing = clamp(view.y, 0, 1)
  const fresnel = pow(float(1).sub(facing), 5).mul(1 - WATER_F0).add(WATER_F0)
  const mirrored = reflect(view.negate(), normalize(vec3(slope.x.negate(), 1, slope.y.negate())))
  const ahead = cameraWorldMatrix.mul(vec4(0, 0, -1, 0)).xyz
  const band = strokes(p.sub(water.fineDrift), vec2(ahead.z.negate(), ahead.x), LOOK.strokeWidth, LOOK.strokeLength)
  // Running water and milky Lago Bianco keep strokes all over, fading with distance.
  const clear = float(1).sub(milky).mul(river ? river.toLake : 1)
  const rough = mix(farFade.mul(0.6).add(0.4), gust.mul(rippleFade), clear)
  let reflection = fresnel.mul(float(1).sub(LOOK.mirrorFloor)).add(LOOK.mirrorFloor).mul(mix(float(1), float(0.62), milky)).mul(reflectShare)
    .mul(float(1).sub(gust.mul(clear).mul(LOOK.gustDim))).mul(band.mul(LOOK.reflectionBreak).mul(rough).add(1))
  if (!river) {
    const shore = lakeShore(water, atlas, p, dist, pix, time)
    body = mix(body, mix(shore.mud, body, 0.3), shore.mudShare)
    reflection = reflection.mul(float(1).sub(shore.mudShare))
    whiteCover = shore.foamShare
  }
  // Winter: the lakes freeze under snow with wind-swept patches of grey-blue ice; a river keeps open water in its middle between shelves of ice.
  const ice = frozenShare(frame, river, p).toVar()
  const swept = smoothstep(0.56, 0.68, waterNoise(p.div(46)).x.mul(0.7).add(waterNoise(p.div(13).add(5.1)).x.mul(0.3)).add(LOOK.iceSwept.sub(0.15)))
    .mul(river ? river.toLake : 1).toVar()
  const drift = waterNoise(vec2(dot(p, windDir).div(30), dot(p, windSide).div(5))).x.mul(0.06).add(0.97)
  const iceAlbedo = mix(COLOURS.snow.mul(drift), COLOURS.lakeIce, swept)
  const foamBody = mix(mix(body, foam, 0.55), foam.mul(1.06), whiteThick)
  const albedo = mix(mix(body.mul(float(1).sub(clamp(reflection, 0, 1))), foamBody, whiteCover), iceAlbedo, ice)
  // The same horizon-softened curve as `lighting/sky.ts`, so reflected horizons stay smooth.
  // A gust patch's rough water mirrors sky from higher up, so it reads cooler and darker than the calm glare round it.
  const skyUp = min(max(mirrored.y, 0).add(gust.mul(clear).mul(LOOK.gustSky)), 1)
  const skySoft = AIR_LOOK.sky.horizonSoft
  const skyX = skyUp.div(skySoft).min(1)
  const skyEased = pow(float(skySoft), frame.skyCurve).mul(skyX).mul(skyX).mul(float(3).sub(frame.skyCurve).add(frame.skyCurve.sub(2).mul(skyX)))
  const skyRise = select(skyUp.lessThan(skySoft), skyEased, pow(max(skyUp, skySoft), frame.skyCurve))
  const day = mix(frame.skyHorizon, frame.skyZenith, skyRise)
  // After dark the water mirrors the stars, the Milky Way and the moon too; the ripples break them up.
  const night = Fn(() => {
    const mirroredNight = vec3(0).toVar()
    If(frame.starlight.greaterThan(0.001), () => {
      mirroredNight.assign(nightSky(frame, mirrored, false).mul(frame.starlight))
    })
    return mirroredNight.add(moonDisc(frame, mirrored))
  })()
  let sky: Node<'vec3'> = day.add(night)
  if (river) sky = mix(sky, bankSeen(frame), bankMirror(river, mirrored))
  const skyMirror = sky.mul(mix(reflection.mul(float(1).sub(whiteCover)), swept.mul(LOOK.iceMirror), ice))
  // Glitter on the sun's path in small soft dabs that drift with the
  // ripples, thicker in a gust; far dabs are larger so they never shrink
  // into specks, and past them the path is a faint even sheen.
  const onPath = smoothstep(LOOK.sparklePath, 1, dot(mirrored, frame.sunDirection)).mul(smoothstep(-0.02, 0.08, frame.sunDirection.y))
  const glitterAt = p.sub(water.fineDrift)
  const farSize = LOOK.glitterSize.mul(6)
  const dabNear = fixedStrokes(glitterAt, 0.3, LOOK.glitterSize, LOOK.glitterSize, true)
  const dabFar = fixedStrokes(glitterAt, 1.1, farSize, farSize, true)
  const farShows = detail(pix, farSize)
  const dabs = mix(smoothstep(0.2, 0.7, dabFar).mul(farShows), smoothstep(0.2, 0.7, dabNear), detail(pix, LOOK.glitterSize))
  const glitter = dabs.mul(mix(float(0.35), float(1), gust)).add(float(1).sub(farShows).mul(0.12))
  // Under the moon the path is the glade instead: ripples spread a sharp light into a narrow column, never a round halo.
  const half = normalize(view.add(frame.sunDirection))
  const tilt2 = half.x.mul(half.x).add(half.z.mul(half.z)).div(max(half.y.mul(half.y), 1e-4))
  const slopeSpread = water.waves.sub(1).max(0).mul(MOON_GLADE.perWave).add(frame.windStrength.mul(MOON_GLADE.perWind)).add(gust.mul(MOON_GLADE.perGust)).add(MOON_GLADE.calm)
  const glade = exp(tilt2.div(slopeSpread.mul(slopeSpread)).negate())
  const moonKey = float(1).sub(smoothstep(-0.03, 0, frame.solarDirection.y))
  const path = mix(onPath.mul(glitter), glade.mul(mix(dabs, float(0.5), farShows.oneMinus())).mul(MOON_GLADE.gain), moonKey)
  const sparkle = vec3(1).mul(frame.sunColor).mul(frame.paintLightTint).mul(path.mul(LOOK.sparkle).mul(1.65).mul(float(1).sub(whiteCover)).mul(float(1).sub(ice)))

  const ceiling = underside(frame, slope, view, p, time)
  // Glacial rock flour scatters luminous turquoise internally even under low golden-hour light.
  const milkyScatter = body.mul(milky).mul(frame.skyLight.mul(0.45).add(frame.sunColor.mul(0.12))).mul(float(1).sub(whiteCover)).mul(float(1).sub(ice))
  material.colorNode = select(frontFacing, albedo, vec3(0))
  material.emissiveNode = select(frontFacing, skyMirror.add(sparkle).add(milkyScatter), ceiling)
  const waveTilt = float(0.32).mul(float(1).sub(ice))
  const waveNormal = normalize(vec3(slope.x.negate().mul(waveTilt), 1, slope.y.negate().mul(waveTilt)))
  material.normalNode = normalize(cameraViewMatrix.mul(vec4(waveNormal, 0)).xyz)
  material.opacityNode = alpha
  // Snow on the ice takes the same blue-violet shade as snow on the land.
  material.surface.shade = mix(vec3(1), snowShadeTint(), ice.mul(float(1).sub(swept)).mul(SNOW_SHADE))
  if (!river) {
    // Milky Lago Bianco mirrors peaks and clouds softly over its turquoise body without subtracting the glacial glow.
    const mirrorWeight = mix(float(1), float(0.32), milky)
    const share = select(frontFacing, clamp(reflection, 0, 1).mul(float(1).sub(whiteCover)).mul(alpha).mul(mirrorWeight).mul(float(1).sub(ice)), float(0))
    const gustAt = gust.mul(clear)
    const strokeSpread = mix(gustAt, float(0.85), milky)
    // Scale the reported sky luminance by `mirrorWeight` so `lake-reflection.ts` only removes the fraction it replaces.
    markLakeMirror(material, clamp(band.mul(strokeSpread).mul(rippleFade), -1, 1), gustAt, dot(sky, vec3(0.2126, 0.7152, 0.0722)).mul(mirrorWeight), share)
  }
  return { material, dispose: () => material.dispose() }
}

/**
 * Share of the surface under ice and snow, 0 to 1: a whole lake in winter, a
 * river's shelves along both banks, wider on a slim or slow reach and gone
 * where the water runs white.
 */
function frozenShare(frame: FrameUniforms, river: RiverFrame | null, p: Node<'vec2'>): Node<'float'> {
  const winter = frame.season.y
  if (!river) return winter
  const side = select(river.across.greaterThan(0), float(17), float(5))
  const wander = waterNoise(vec2(river.along.div(7), side)).x.mul(0.7).add(waterNoise(p.div(2.1)).x.mul(0.3)).mul(0.8).add(0.6)
  const shelf = river.halfW.mul(mix(LOOK.iceShelf, float(1.3), river.slim)).mul(float(1).sub(river.whiteWater.mul(0.7))).mul(wander)
  const banks = float(1).sub(smoothstep(shelf.sub(0.25), shelf.add(0.25), river.toEdge))
  return winter.mul(mix(banks, float(1), river.toLake))
}

/** `colours.snowShade` over `colours.snow`, scaled to luminance 1: the hue snow's shade turns toward. */
function snowShadeTint(): Node<'vec3'> {
  const ratio = COLOURS.snowShade.div(max(COLOURS.snow, vec3(1e-4)))
  return ratio.div(max(dot(ratio, vec3(0.2126, 0.7152, 0.0722)), 1e-4))
}

interface RiverFrame {
  /** How far the river has turned into lake water, 0 to 1. */
  toLake: Node<'float'>
  /** x: that, y: how much of it has faded out, z: whether that lake is milky. */
  mouth: Node<'vec3'>
  along: Node<'float'>
  /** -1 to 1 across the ribbon. */
  across: Node<'float'>
  halfW: Node<'float'>
  toEdge: Node<'float'>
  slim: Node<'float'>
  steep: Node<'float'>
  fast: Node<'float'>
  whiteWater: Node<'float'>
  depthAtCentre: Node<'float'>
  glacial: Node<'float'>
  /** Signed bend, -1 to 1: positive where the current is thrown against the bank at across +1. */
  bend: Node<'float'>
  flow: Node<'vec2'>
  side: Node<'vec2'>
  /** The channel's own frame in metres: the flow coordinate running with the current, and metres from the centre line. */
  rc: Node<'vec2'>
  /** `rc` over the pattern grain, which is smaller on a slim stream. */
  rq: Node<'vec2'>
  d1: Node<'float'>
  d2: Node<'float'>
}

function riverFrame(pix: Node<'float'>, time: Node<'float'>): RiverFrame {
  const waterAttribute = attribute<'vec3'>('aWater', 'vec3')
  const mouth = attribute<'vec3'>('aMouth', 'vec3')
  // Half-width in metres, flow coordinate in metres (`water/flow.ts`), glacial share and speed-up, both 0 to 1.
  const channel = attribute<'vec4'>('aRiver', 'vec4')
  const flow = attribute<'vec2'>('aFlow', 'vec2')
  const toLake = mouth.x
  const across = waterAttribute.y
  const halfW = channel.x
  const slim = float(1).sub(step(SLIM_WIDTH / 2, halfW))
  const grain = mix(1, 0.35, slim)
  const steep = waterAttribute.z.mul(float(1).sub(toLake))
  const fast = channel.w.mul(float(1).sub(toLake))
  const rc = vec2(channel.y.sub(time.mul(FLOW_REF)), across.mul(halfW))
  return {
    toLake,
    mouth,
    along: waterAttribute.x,
    across,
    halfW,
    toEdge: float(1).sub(abs(across)).mul(halfW),
    slim,
    steep,
    fast,
    whiteWater: clamp(steep.mul(0.8).add(fast.mul(0.6)), 0, 1),
    depthAtCentre: attribute<'float'>('aDepth', 'float'),
    glacial: channel.z,
    bend: attribute<'float'>('aBend', 'float'),
    flow,
    side: vec2(flow.y.negate(), flow.x),
    rc,
    rq: rc.div(grain),
    d1: detail(pix, grain.mul(1.6)),
    d2: detail(pix, grain.mul(0.7)),
  }
}

/**
 * How much of what the surface mirrors is its own bank, 0 to 1: a ray
 * reflected toward a bank that rises less than the bank's height before it
 * gets there sees the bank, not the sky. The bank stands a stream's or a
 * river's freeboard over the water (`channelFreeboard`), its face half its
 * run out from the water's edge.
 */
function bankMirror(river: RiverFrame, mirrored: Node<'vec3'>): Node<'float'> {
  const bank = mix(float(0.7).add(river.halfW.mul(0.05)), float(0.16).add(river.halfW.mul(0.2)), river.slim)
  const face = mix(bank.div(0.5), bank.div(1.1), river.slim).mul(0.5)
  const sideways = dot(mirrored.xz, river.side)
  const toBank = select(sideways.greaterThan(0), float(1).sub(river.across), float(1).add(river.across)).mul(river.halfW).add(face)
  const rise = max(mirrored.y, 0).mul(toBank).div(max(abs(sideways), 1e-3))
  return float(1).sub(smoothstep(bank.mul(0.6), bank.mul(1.3), rise)).mul(float(1).sub(river.toLake))
}

/** The lit bank a river mirrors: turf and soil, facing up, in the gouache light. */
function bankSeen(frame: FrameUniforms): Node<'vec3'> {
  const turf = mix(COLOURS.meadow, linear(palette.soil), 0.35)
  return gouacheLight({ albedo: turf, normal: normalize(cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz), frame })
}

/** White water, 0 to 1: rounded clumps where the reach is steep or narrow, broken bank foam, the outer bank of bends, and a cushion and wake round each channel boulder. */
function riverFoam(river: RiverFrame, pix: Node<'float'>): Node<'float'> {
  const { rc, rq, whiteWater, toEdge, slim, halfW, toLake } = river
  // Soft thresholds, wider still as a pattern nears the pixel size.
  const soft = smoothstep(0.15, 1.2, pix).mul(0.4).add(LOOK.foamSoftness)
  // A flow metre is 2 to 3 metres of white water, where the current runs
  // fast, so the clumps are short in it to come out round on the water. The
  // warp keeps them from lining up in rows.
  const clumpBase = vec2(rq.x.div(0.55), rq.y.div(1.3))
  const clumpAt = clumpBase.add(vec2(waterNoise(clumpBase.mul(0.45).add(5.3)).x, waterNoise(clumpBase.mul(0.45).add(9.1)).x).sub(0.5).mul(1.6))
  const clump = waterNoise(clumpAt).x.mul(0.7).add(waterNoise(clumpAt.mul(2.2).add(3.1)).x.mul(0.3).mul(river.d2))
  const clumpFrom = whiteWater.mul(-0.4).add(0.86)
  let white: Node<'float'> = smoothstep(clumpFrom, clumpFrom.add(soft), clump).mul(smoothstep(0.05, 0.4, whiteWater))
  // Bank foam in broken patches that drift with the water; an even white edge would draw the river as a stripe.
  const bankFoam = waterNoise(vec2(rc.x.div(2), rc.y.div(2).add(1.3))).x
  const bankBand = float(1).sub(smoothstep(0.1, whiteWater.add(0.5), toEdge)).mul(float(1).sub(slim))
  const bankFrom = whiteWater.mul(-0.25).add(0.62)
  white = max(white, bankBand.mul(smoothstep(bankFrom, bankFrom.add(soft.mul(2)), bankFoam)).mul(whiteWater.mul(0.55).add(0.45)))
  const outer = max(river.across.mul(river.bend), 0)
  const churn = smoothstep(0.45, soft.mul(2).add(0.45), waterNoise(vec2(rc.x.div(1.1), rc.y.add(3.3))).x)
  white = max(white, smoothstep(0.3, 0.85, outer).mul(churn).mul(0.8).mul(float(1).sub(slim)))
  // Boulders stay where they are in the channel; the foam round them moves
  // with the current. Near the camera each is a stone mesh from the banks.
  const cellSize = vec2(CHANNEL_BOULDER.along, CHANNEL_BOULDER.across)
  const bq = vec2(river.along.div(CHANNEL_BOULDER.along), rc.y.div(CHANNEL_BOULDER.across))
  const bi = floor(bq)
  const bf = fract(bq).sub(0.5).mul(cellSize)
  const bAcross = abs(bi.y.add(0.5).mul(CHANNEL_BOULDER.across).div(max(halfW, 0.01)))
  const boulder = step(float(1).sub(whiteWater.mul(CHANNEL_BOULDER.chance)), waterHash(bi.add(9.1)))
    .mul(float(1).sub(toLake)).mul(step(bAcross, CHANNEL_BOULDER.reach))
  const bh = waterHash(bi.add(4.7))
  const radius = bh.mul(bh).mul(CHANNEL_BOULDER.radius[1]).add(CHANNEL_BOULDER.radius[0])
  const rr = length(bf.mul(vec2(1, 1.3)))
  const aa = max(pix, 0.02)
  const cushion = boulder.mul(float(1).sub(smoothstep(radius.add(0.08), radius.add(0.4).add(aa), rr)))
  const wake = boulder.mul(smoothstep(0.1, 0.5, bf.x)).mul(float(1).sub(smoothstep(0.8, 3, bf.x)))
    .mul(float(1).sub(smoothstep(radius.mul(0.7).add(bf.x.mul(0.1)), radius.add(bf.x.mul(0.25)).add(aa), abs(bf.y))))
    .mul(smoothstep(0.35, soft.mul(2).add(0.35), waterNoise(vec2(rc.x.div(0.9), rc.y.div(0.5))).x))
  return max(white, max(cushion, wake.mul(0.9)))
}

/** A lake's margin: lapping foam on the waterline and soft patches of mud and algae seen through the shallows. */
function lakeShore(water: WaterUniforms, atlas: Node<'vec4'>, p: Node<'vec2'>, dist: Node<'float'>, pix: Node<'float'>, time: Node<'float'>) {
  const shoreDist = atlas.y
  // River mouths hold the foam back.
  const open = float(1).sub(atlas.w)
  const wobble = waterNoise(p.div(4).add(vec2(time.mul(0.05), 0))).x
  const lap = sin(time.mul(0.8).add(wobble.mul(Math.PI * 2))).mul(0.18).mul(water.waves.mul(0.5).add(0.5))
  const s = shoreDist.sub(lap)
  const band = smoothstep(0.35, 0.6, s).mul(float(1).sub(smoothstep(0.75, wobble.mul(0.6).add(1.1), s)))
  const broken = smoothstep(LOOK.foamSoftness.mul(-0.5).add(0.5), LOOK.foamSoftness.mul(0.5).add(0.5), waterNoise(p.div(2.2).add(vec2(0, time.mul(0.08)))).x)
  const stoneBand = float(1).sub(smoothstep(0.8, 3.5, shoreDist))
  const grain = waterNoise(p.div(0.9)).x.mul(0.65).add(waterNoise(p.div(2.6).add(4.1)).x.mul(0.35))
  const cut = stoneBand.mul(-0.2).add(0.72)
  const soft = smoothstep(0.05, 0.4, pix).mul(0.1).add(0.08)
  const film = smoothstep(0.35, 0.75, waterNoise(p.div(5.3).add(2.7)).x)
  // Patches under two pixels would only sparkle: gone by then.
  const near = float(1).sub(smoothstep(250, 400, dist)).mul(float(1).sub(smoothstep(0.25, 0.5, pix)))
  return {
    foamShare: band.mul(broken).mul(open).mul(0.85),
    mudShare: smoothstep(cut.sub(soft), cut.add(soft), grain).mul(stoneBand).mul(open).mul(near).mul(0.75),
    mud: mix(linear(palette.lakeMud), linear(palette.lakeAlgae), film.mul(0.75)),
    grain,
  }
}

/**
 * The surface seen from under the water. Inside Snell's window (about 49
 * degrees from straight up) the sky shows through, bright; outside it the
 * surface mirrors the water below, which is total internal reflection.
 */
function underside(frame: FrameUniforms, slope: Node<'vec2'>, view: Node<'vec3'>, p: Node<'vec2'>, time: Node<'float'>): Node<'vec3'> {
  const down = normalize(vec3(slope.x, -1, slope.y))
  const cosI = clamp(dot(view, down), 0, 1)
  const sinT = sqrt(float(1).sub(cosI.mul(cosI))).mul(WATER_IOR)
  const window = float(1).sub(smoothstep(0.82, 1.05, sinT))
  // Soft, uneven brightness drifting slowly over the ceiling, as the ripples gather and spread the light.
  const drift = time.mul(0.04)
  const shimmer = waterNoise(p.div(3.1).add(vec2(drift, drift.mul(-0.7)))).x.mul(0.6)
    .add(waterNoise(p.div(1.3).sub(vec2(drift.mul(1.3), drift))).x.mul(0.4))
  const sky = mix(frame.skyHorizon, frame.skyZenith, smoothstep(0.66, 1, cosI)).mul(shimmer.mul(0.2).add(0.95))
  const light = frame.sunColor.mul(0.3).add(frame.skyLight.mul(0.5))
  const below = linear(palette.waterUnderShallow).mul(light).mul(shimmer.mul(0.35).add(1.05))
  return mix(below, sky, window)
}
