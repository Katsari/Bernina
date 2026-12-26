/**
 * Every code-made plant, from trees to grass tufts and flowers
 * (`foliage/plants/`): each vertex is read from the packed plant texture by
 * its number and the instance's variant, so one draw holds every variant of
 * a group. Bark is a round tube with furrows; needles, leaves, blades and
 * petals are ribbons and cards cut to their pattern (`lib/plant-patterns.ts`).
 * Tree crowns are foliage masses: low-poly blobs lit as balls within the
 * crown's, their outlines cut to brush strokes and their insides broken by
 * leaf dabs (`lib/mass-edge.ts`). Meadow plants show the kit's painted
 * pictures (`foliage/painted-kit.ts`) on cards that turn to face the viewer.
 *
 * The wind moves a plant at three levels: the whole plant bends from its
 * foot, each branch swings on its own phase by its `sway` weight, and the
 * needles and leaves flutter; a mass moves as one piece and flutters only
 * along its outline. Shaded foliage deepens toward a cool,
 * saturated green inside the crown instead of falling to black, and thin
 * leaves pass the sun through the gouache light.
 */
import { DoubleSide, Vector4, type DataArrayTexture, type DataTexture, type Node, type UniformNode } from 'three/webgpu'
import type { GouacheMaterial } from './lib/gouache-light'
import {
  Fn, If, abs, cameraPosition, cameraWorldMatrix, clamp, dot, float, floor, fract, int, ivec2, max, mix, normalize, positionWorld, pow, select, sign, sin, smoothstep, step,
  texture, textureLoad, uniform, varying, vec2, vec3, vec4, vertexIndex,
} from 'three/tsl'
import { palette } from '../../palette'
import { PACK_WIDTH, TEXELS_PER_VERTEX } from '../../foliage/plants'
import { PATTERN, SUBKIND_STEP, SURFACE, TRUNK_MAX_GROWTH, TRUNK_MIN_PIXELS, TRUNK_MIN_RADIUS } from '../../foliage/plants/kit'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookNumbers } from './lib/look-uniforms'
import type { MaterialHandle } from './handle'
import { instanceLife, readInstance } from './lib/instances'
import { perFrame } from './lib/per-frame'
import { barkColour, barkNormal, type BarkLook } from './lib/bark'
import { flowerEye, plantCover } from './lib/plant-patterns'
import { massEdge, massTone } from './lib/mass-edge'
import { markFoliage, NORMAL_FLAG } from './lib/soft-foliage'
import { grassPush, windShow } from './lib/wind'
import { GRASS_SWAY } from '../../foliage/grass-map'
import {
  BARE_SNOW_SHARE, TAU, WINTER_NEEDLE_DARK, broadleafAutumn, broadleafLate, forestMass, gustAt, larchLate, linear, luma, over, snowCap, snowOn, gouache, swayOf, toView, winterCrownSnow, yawTurn,
  type Float, type FoliageDrawInputs, type Motion, type Vec3,
} from './foliage-common'
import { keepMotion } from './lib/motion'

/** What a plant group draws with (`foliage/plants/index.ts` `packTrees`). */
export interface PlantLayout {
  /** `TEXELS_PER_VERTEX` RGBA float texels per vertex. */
  data: DataTexture
  first: number
  vertices: number
  /** Variants built, and variants a placement kind is folded over. */
  variants: number
  kindVariants: number
}

export type PlantKind = 'spruce' | 'larch' | 'stonepine' | 'broadleaf' | 'shrub' | 'tuft' | 'flowers'

export interface PlantOptions extends FoliageDrawInputs, Motion {
  plants: PlantLayout
  kind: PlantKind
  /** The meadow kit's pictures (`foliage/painted-kit.ts`) that tuft and flower cards show. */
  cards?: DataArrayTexture
  /** Metres over which the fine gaps of needles and leaves fill toward their outline. */
  fill: [number, number]
  /** Grass tufts fade into this meadow colour over `fade` metres, so the far meadow is not speckled. */
  meadow?: { color: number; fade: [number, number] }
  /** Radians one output pixel spans at the middle of the view, written by the system that owns it. */
  pixel: UniformNode<'float', number>
}

/** Share of the sun a crown's leaves and needles let through in its shadow, and the size of the patches, metres. */
const LEAF_SHADOW_GAPS = 0.32
const LEAF_GAP_METRES = 0.14

const FOLIAGE = lookNumbers(SURFACES_LOOK.foliage)

/** How far a kind's mass outlines hang in long strokes (`massEdge`); kinds left out take strokes at any angle. */
const MASS_STREAK: Partial<Record<PlantKind, number>> = { spruce: 1, larch: 0.7 }

/** A meadow card's picture at `uv`: the layer its pick names outright (`PlantMesh.clumpCard`), in its own painted colour. */
function meadowCard(meadow: DataArrayTexture, uv: Node<'vec2'>, pick: Float): { colour: Vec3; cover: Float } {
  const texel = texture(meadow, uv).depth(int(floor(pick.mul(64))))
  return { colour: texel.rgb, cover: texel.a }
}

/** 1 where `pattern` is `value`, else 0. */
function isPattern(pattern: Float, value: number): Float {
  return step(value - 0.5, pattern).mul(step(pattern, value + 0.5))
}

/** Foliage masses smaller than this radius, metres at scale 1, cast a shadow only if their pick falls under the share. */
const SHADOW_MASS_RADIUS = 1.2
const SHADOW_MASS_SHARE = 0.4

/** How far a branch tip swings at full wind, metres at scale 1, and a needle or leaf flutters. */
const BRANCH_SWING = 0.28
const FLUTTER = 0.02

/** The albedo a leaf falls to at the heart of a crown: the cool deep green at the leaf's own brightness, a little darker. */
export function deepen(c: Vec3, light: Float): Vec3 {
  const deep = linear(palette.crownDeep)
  const deepLuma = luma(deep)
  const inside = deep.mul(luma(c).div(deepLuma)).mul(0.48)
  return mix(inside, c, smoothstep(0.05, 0.95, light))
}

export function createPlantMaterial(options: PlantOptions): MaterialHandle<GouacheMaterial> {
  const { frame, eye, plants, kind } = options
  const trees = kind !== 'tuft' && kind !== 'flowers'
  const closed = trees && kind !== 'shrub'
  // DoubleSide renders crossed leaf and needle cluster sprays from both faces while depth testing hides inner mass backs.
  const material = gouache(frame, options.name, DoubleSide)
  const read = readInstance(options.pages)
  const life = instanceLife(read, eye, options.fade)
  const layout = perFrame(uniform(new Vector4(plants.first, plants.vertices, plants.variants, plants.kindVariants)))

  const variant = floor(read.kind.add(0.5)).mod(layout.w).mod(layout.z)
  const first = layout.x.add(variant.mul(layout.y).add(float(vertexIndex)).mul(TEXELS_PER_VERTEX))
  const texel = (k: Float) => textureLoad(plants.data, ivec2(k.mod(PACK_WIDTH).toInt(), floor(k.div(PACK_WIDTH)).toInt()))
  const t0 = texel(first)
  const t1 = texel(first.add(1))
  const t2 = texel(first.add(2))
  const t3 = texel(first.add(3))
  const colour = vec3(t0.w.mod(256), floor(t0.w.div(256)).mod(256), floor(t0.w.div(65536))).div(255)
  // Flags: surface + 4 snow + 8 pick + 512 pattern.
  const pattern = floor(t1.w.div(512))
  const low = t1.w.sub(pattern.mul(512))
  const pickStep = floor(low.div(8))
  const low2 = low.sub(pickStep.mul(8))
  const snowFlag = floor(low2.div(4))
  const surface = low2.sub(snowFlag.mul(4))
  const pick = pickStep.add(0.5).div(64)
  const leafy = step(0.5, surface)
  const subKind = variant.mod(5)
  const card = isPattern(pattern, PATTERN.card)
  const mass = isPattern(pattern, PATTERN.mass)
  // The viewer's right and up in the world, from whichever camera draws: the eye, or the sun's in the shadow pass.
  const cameraRight = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
  // Meadow cards stand upright, as grass does, and turn only about the vertical.
  const viewRight = trees ? cameraRight : normalize(vec3(cameraRight.x, 0, cameraRight.z).add(vec3(1e-4, 0, 0)))
  const viewUp = trees ? cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz : vec3(0, 1, 0)

  const yaw: Float = kind === 'stonepine'
    // Bent pines lean to model +x; this turns +x to the north-east, downwind of the prevailing south-west wind.
    ? select(variant.mod(4).equal(3), life.seed.sub(0.5).mul(0.6).add(0.785), life.seed.mul(TAU))
    : life.seed.mul(TAU)
  const normal = normalize(yawTurn(t1.xyz, yaw))
  // A mass vertex's own surface normal, before it turns toward the crown's: it sets the mass's outline.
  // Off a mass the texel is zero, which would normalize to NaN.
  const massNormal = yawTurn(mix(vec3(0, 1, 0), t3.xyz, mass), yaw)

  // Needles and leaves drop smoothly across autumn-to-winter, clearing completely at full winter.
  let keep: Float = float(1)
  if (kind === 'larch') keep = float(1).sub(step(0.5, surface).mul(step(pick, frame.season.y.mul(1.01))))
  if (kind === 'broadleaf') keep = float(1).sub(step(0.5, surface).mul(step(pick, frame.season.y.mul(1.01))))
  if (kind === 'shrub') {
    const petal = step(SURFACE.petals - 0.5, surface)
    keep = float(1).sub(petal.mul(step(0.2, frame.season.x.add(frame.season.y))))
  }

  // Shadows are cast by the still plant: any wind, a few centimetres on screen,
  // moves the sun's dapples under a crown by whole shadow texels every frame.
  const position = (inShadow: boolean) => Fn(() => {
    const scale = life.scale
    const local = t0.xyz
    const facing = viewRight.mul(t2.x).add(viewUp.mul(t2.y)).mul(card)
    const placed = read.base.add(yawTurn(local.mul(scale), yaw)).add(facing.mul(scale)).toVar()
    // Big masses cast, and a share of the smaller ones: overlapping, they still give the crown's shadow its shape.
    const casts = float(1).sub(mass.mul(step(t3.w, SHADOW_MASS_RADIUS)).mul(step(SHADOW_MASS_SHARE, pick)))
    if (inShadow) return mix(read.base, placed, life.shown.mul(keep).mul(casts))
    const gust = gustAt(frame, life, read.base)
    if (!trees) {
      // Meadow plants move as the near grass does: pushed downwind by rolling waves, never flicking back.
      const bend = pow(clamp(local.y.div(options.height), 0, 1.5), 2)
      const push = grassPush(frame, read.base.xz, gust, clamp(local.y.div(options.height), 0, 1).mul(GRASS_SWAY.tipLag), life.seed).x
      const lean = frame.windDirection.mul(push.mul(bend).mul(options.height).mul(scale))
      placed.addAssign(vec3(lean.x, 0, lean.y))
      return mix(read.base, placed, life.shown.mul(keep))
    }
    if (closed) {
      // As `trunkGrowth`; bark keeps its tube's radius in the mass radius slot.
      const radius = t3.w.mul(scale)
      const wanted = eye.distance(placed).mul(options.pixel).mul(TRUNK_MIN_PIXELS / 2)
      const bark = float(1).sub(leafy).mul(step(TRUNK_MIN_RADIUS, t3.w))
      placed.addAssign(normal.mul(clamp(wanted.sub(radius), 0, radius.mul(TRUNK_MAX_GROWTH)).mul(bark)))
    }
    const sway = swayOf(frame, life, gust, options, local.y).mul(scale)
    placed.addAssign(vec3(sway.x, 0, sway.y))
    const wind = windShow(frame.windStrength).add(windShow(gust).mul(0.8))
    const t = frame.time
    const phase = pick.mul(TAU).add(life.seed.mul(5.3))
    // Each branch swings and bobs on its own phase, more toward its tip.
    const swing = t2.z.mul(scale).mul(BRANCH_SWING).mul(wind).mul(sin(t.mul(2.1).add(phase)).mul(0.7).add(sin(t.mul(3.7).add(phase.mul(2))).mul(0.3)))
    placed.addAssign(vec3(frame.windDirection.x.mul(swing), swing.mul(0.45), frame.windDirection.y.mul(swing)))
    // Needles and leaves flutter along their face.
    // A mass flutters only along its outline as the viewer sees it, each part on its own phase, so it does not swell as a whole.
    const ripple = mix(t2.x.mul(9), dot(t3.xyz, vec3(9.1, 7.3, 5.7)), mass)
    const outline = float(1).sub(abs(dot(massNormal, normalize(cameraPosition.sub(placed)))))
    const flutter = leafy.mul(FLUTTER).mul(wind).mul(t2.z.mul(0.7).add(0.3)).mul(mix(float(1), outline.mul(2), mass)).mul(sin(t.mul(7.3).add(pick.mul(37)).add(ripple)))
    placed.addAssign(normal.mul(flutter.mul(pow(scale, 0.5))))
    // A hidden instance collapses to its base point and costs no fragments.
    return mix(read.base, placed, life.shown.mul(keep))
  })()
  material.positionNode = position(false)
  keepMotion(material)
  material.castShadowPositionNode = position(true)

  // A card's normal bulges toward its corners, so each clump shades as a soft ball within the crown's.
  const cornerSide = vec2(sign(t2.x), sign(t2.y))
  const cardNormal = normalize(normal.add(viewRight.mul(cornerSide.x).add(viewUp.mul(cornerSide.y)).mul(FOLIAGE.clumpBulge)))
  // Rows of the canopy pictures run down from the top.
  const cardUv = vec2(cornerSide.x.mul(0.5).add(0.5), float(0.5).sub(cornerSide.y.mul(0.5)))
  // Packed four to a varying: a vertex stage has 16 outputs, and three.js takes some of them.
  const vNormalLight = varying(vec4(mix(normal, cardNormal, card), t2.w))
  const vUvPatternFlags = varying(vec4(mix(vec2(t2.x, t2.y), cardUv, card), pattern, surface.add(subKind.mul(SUBKIND_STEP))))
  const vColourElevation = varying(vec4(colour.mul(colour), life.age.y))
  const fill = smoothstep(options.fill[0], options.fill[1], life.distance)
  const meadowFade = options.meadow ? smoothstep(options.meadow.fade[0], options.meadow.fade[1], life.distance) : float(0)
  const vPickHueAgeFill = varying(vec4(pick, life.hue, life.age.x, fill))
  // x: the meadow fade; y: metres up the model from its foot, for moss round a trunk's foot; z: the crown's own up, before a card's bulge;
  // w: the snow flag, which can differ between a triangle's corners, so it is kept apart from the surface.
  const vMeadowLift = varying(vec4(meadowFade, t0.y, normal.y, snowFlag))
  const vMassNormal = varying(massNormal)
  const vMeadow = vMeadowLift.x
  const vLift = vMeadowLift.y
  const vNormal = vNormalLight.xyz
  const vLight = vNormalLight.w
  const vUv = vUvPatternFlags.xy
  const vPattern = vUvPatternFlags.z
  // As `decodeSurface`: bark's surface is 0, so a plain floor of an interpolated whole number could flip it to a leaf and cut it.
  const flags = vUvPatternFlags.w.add(0.5)
  const vSubKind = floor(flags.div(SUBKIND_STEP))
  const vSurface = flags.sub(vSubKind.mul(SUBKIND_STEP)).sub(0.5)
  const vSnow = vMeadowLift.w
  const vPick = vPickHueAgeFill.x
  const vHue = vPickHueAgeFill.y
  const vAge = vPickHueAgeFill.z
  const vFill = vPickHueAgeFill.w
  const vElevation = vColourElevation.w

  const bark: BarkLook = {
    twist: kind === 'broadleaf' ? select(vSubKind.lessThan(0.5), float(1), float(0)) : float(0),
    birch: kind === 'broadleaf' ? select(vSubKind.equal(1), float(1), float(0)) : float(0),
    lichen: kind === 'spruce' || kind === 'stonepine' ? 0.55 : kind === 'larch' ? 0.35 : kind === 'shrub' ? 0.2 : 0.25,
    moss: trees ? 0.7 : 0.3,
  }
  const vCard = isPattern(vPattern, PATTERN.card)
  const vMass = isPattern(vPattern, PATTERN.mass)
  const painted = options.cards && !trees ? meadowCard(options.cards, vUv, vPick) : null
  const ribbonCover = Fn(() => {
    const kept = float(1).toVar()
    // A mass cuts its own outline, so the ribbon and card patterns are not drawn for it.
    If(vMass.lessThan(0.5), () => {
      kept.assign(painted ? mix(plantCover(vPattern, vUv, vFill), painted.cover, vCard) : plantCover(vPattern, vUv, vFill))
    })
    return kept
  })()
  const bite = FOLIAGE.massBite.mul(float(1).sub(vFill.mul(0.8)))
  const cover = mix(ribbonCover, massEdge(vMassNormal, normalize(cameraPosition.sub(positionWorld)), vPick, bite, MASS_STREAK[kind] ?? 0), vMass)
  const shape = vSurface.lessThan(0.5).or(cover.greaterThan(0.5))
  material.maskNode = shape
  // A mass casts its whole blob: its bites are too small to show in a shadow texel.
  const shadowShape = vSurface.lessThan(0.5).or(vMass.greaterThan(0.5)).or(ribbonCover.greaterThan(0.5))
  // The shadow is cut to the same shape, so a needle spray casts a spray and
  // not its ribbon. Leaves and needles also let a share of the sun through,
  // in small patches fixed in the world, so a crown casts a lighter,
  // dappled shade than a trunk or a rock.
  const patch = floor(positionWorld.div(LEAF_GAP_METRES))
  const gap = fract(sin(dot(patch, vec3(12.9898, 78.233, 37.719))).mul(43758.5453))
  material.maskShadowNode = shadowShape.and(vSurface.lessThan(0.5).or(gap.greaterThan(LEAF_SHADOW_GAPS)))

  const albedo = Fn(() => {
    const c = (painted ? mix(vColourElevation.xyz, painted.colour, vCard) : vColourElevation.xyz).toVar()
    const surfaceIs = vSurface.toVar()
    If(surfaceIs.lessThan(0.5), () => {
      c.assign(barkColour(frame, c, vUv, vLight, vLift, bark))
      // A trunk inside a dense crown stands in deep shade, so it does not read through the gaps between masses.
      if (trees) c.mulAssign(smoothstep(0.05, 0.4, vLight).mul(0.6).add(0.4))
    }).Else(() => {
      // Shrubs and meadow tufts stay light so they blend into calm meadows instead of dark dots.
      const minLight = kind === 'tuft' ? 0.78 : kind === 'shrub' ? 0.48 : 0
      c.assign(deepen(c, minLight > 0 ? max(vLight, minLight) : vLight))
      c.mulAssign(massTone(vMassNormal, vPick, MASS_STREAK[kind] ?? 0, FOLIAGE.massDabs.mul(vMass).mul(float(1).sub(vFill))).add(1))
      // Warm sunlit yellow-green tips on upper tree crowns over deep cool undersides.
      if (trees && kind !== 'shrub') {
        const topSun = smoothstep(0.25, 0.85, vNormal.y).mul(float(1).sub(frame.season.y))
        c.mulAssign(mix(vec3(1), vec3(1.14, 1.1, 0.84), topSun.mul(0.55)))
      }
    })
    c.mulAssign(vec3(0.24, 0.1, -0.18).mul(vHue).add(1))
    If(vPattern.equal(PATTERN.ray), () => {
      // A daisy's eye is yellow; a coloured ray flower's eye is a deeper shade of its petals.
      const white = smoothstep(0.35, 0.6, luma(c))
      const eyeColour = mix(c.mul(vec3(0.72, 0.5, 0.25)), linear(palette.daisyEye), white)
      c.assign(mix(c, eyeColour, flowerEye(vUv)))
    })
    const season = frame.season
    const leaf = step(0.5, vSurface).mul(step(vSurface, SURFACE.leaves + 0.5))
    if (kind === 'larch') {
      const late = step(vPick, larchLate(vAge, vElevation))
      c.assign(forestMass(frame, c, 'larch', leaf, season.x.mul(float(1).sub(late))))
      c.mulAssign(mix(vec3(1), vec3(0.5, 0.36, 0.6), season.y.mul(leaf)))
    }
    if (kind === 'spruce' || kind === 'stonepine') {
      c.assign(forestMass(frame, c, kind, leaf, float(0)))
      // Keep winter conifer needles dark under their snow caps so crowns read crisply against snow.
      c.mulAssign(mix(float(1), WINTER_NEEDLE_DARK, season.y.mul(leaf)))
    }
    if (kind === 'broadleaf') {
      const late = step(vPick, broadleafLate(vAge, vElevation))
      c.mulAssign(mix(vec3(1), broadleafAutumn(vSubKind, vAge), season.x.mul(leaf).mul(float(1).sub(late))))
    }
    if (kind === 'shrub') {
      // Alder and willow turn yellow; the alpine rose and the pines keep their green.
      const turns = select(vSubKind.lessThan(0.5).or(vSubKind.greaterThan(3.5)), float(1), float(0)).mul(leaf)
      c.mulAssign(mix(vec3(1), over(palette.alderAutumn, palette.alderLeaf).mul(vAge.mul(0.24).add(0.88)), season.x.mul(turns)))
    }
    if (options.meadow) {
      c.assign(mix(c, linear(options.meadow.color).mul(vHue.mul(0.3).add(1)), vMeadow))
    }
    if (!trees) {
      // Autumn meadows turn to straw; flowers are gone by then (the system hides them).
      c.assign(mix(c, luma(c).mul(vec3(1.46, 1.05, 0.55)), season.x.mul(0.8)))
    }
    // A card's bulge would whiten its top half and leave its foot dark, so it takes snow by the crown's own normal.
    let snow = snowOn(frame, mix(vNormal.y, vMeadowLift.z, vCard))
    const winterSnow = vSnow.mul(max(season.y, smoothstep(0.15, 0.6, frame.snowDust)))
    // On a tree's masses the winter snow lies on their upper faces, so each mass keeps a dark underside below it.
    if (kind === 'shrub') snow = max(snow, winterSnow)
    else if (trees) snow = max(snow, winterSnow.mul(smoothstep(0.2, 0.6, vNormal.y)))
    // Bare larch and broadleaf branches hold snow along their tops; a trunk's sides face sideways and stay bark.
    if (kind === 'larch' || kind === 'broadleaf') snow = max(snow, winterCrownSnow(frame, vNormal.y).mul(BARE_SNOW_SHARE).mul(float(1).sub(step(0.5, vSurface))))
    return mix(c, snowCap(), snow)
  })()
  material.colorNode = albedo

  const worldNormal = select(vSurface.lessThan(0.5), barkNormal(vNormal, vUv, bark), vNormal)
  material.normalNode = toView(worldNormal)

  // Needles catch a warm backlit rim against the sun while staying denser than broad leaves.
  const thin = kind === 'spruce' || kind === 'stonepine' ? 0.68 : 1
  material.surface.translucency = step(0.5, vSurface).mul(vLight.mul(0.7).add(0.3)).mul(thin)
  // Bark is flagged apart, so the paint keeps a trunk a whole, steady line instead of wearing it away.
  if (trees) markFoliage(material, select(vSurface.lessThan(0.5), float(NORMAL_FLAG.bark), float(NORMAL_FLAG.foliage)))
  return { material, dispose: () => material.dispose() }
}
