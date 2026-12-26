/**
 * The golden eagle as one gouache node material. Each vertex says
 * what it is through `SURFACE_ATTRIBUTE` and `FEATHER_UV_ATTRIBUTE`
 * (`bird/surfaces.ts`); the plumage is drawn from those numbers: dark brown
 * contour feathers, the golden crown and nape, the tawny covert bar, grey-
 * brown flight feathers with faint bars and dark tips, the barred tail,
 * light golden trousers, the bill from blue-grey horn to a dark hook, the
 * yellow cere and toes with their scales, black talons and a hazel eye.
 *
 * The shading branches by family (feather cards, the body under them, bare
 * parts), so a pixel pays for its own surface only. The gouache light gives
 * the feathers their rim and the warm light through their thin edges; a
 * sheen keeps the golden nape catching the sun. The eye's wet look is a
 * soft highlight, a sky reflection and a catchlight. Fine detail (barbs,
 * scales) fades where it would be under a pixel, so it does not shimmer.
 */
import { Color, DoubleSide, type Node, type Texture } from 'three/webgpu'
import {
  Fn,
  If,
  abs,
  atan,
  attribute,
  cameraPosition,
  clamp,
  dFdx,
  dFdy,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  mrt,
  normalGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  screenCoordinate,
  sign,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import { palette } from '../../palette'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { EAGLE } from '../../bird/anatomy'
import { CERE_SHARE, EYE, EYE_OPENING, NOSTRIL, TEAR_DUCT } from '../../bird/body'
import { ATLAS_HEIGHT, ATLAS_WIDTH, HEAD_REGION, HEAD_SPLIT, STOCKING_REGION, THIGH_REGION, TRUNK_REGION, WING_REGION, type AtlasRegion } from '../../bird/plumage-paint'
import { FEATHER_UV_ATTRIBUTE, SURFACE, SURFACE_ATTRIBUTE } from '../../bird/surfaces'
import type { MaterialHandle } from './handle'
import { masonryHash } from './lib/masonry'
import { GouacheMaterial } from './lib/gouache-light'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookNumbers } from './lib/look-uniforms'

const LOOK = lookNumbers(SURFACES_LOOK.eagle)
import { perFrame } from './lib/per-frame'
import { NORMAL_FLAG, sceneNormalOutput } from './lib/soft-foliage'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function isSurface(code: Float, value: number): Float {
  return step(abs(code.sub(value)), 0.5)
}

/** 1 where a stripe pattern whose phase moves `cyclesPerPixel` a pixel is wide enough to draw, fading to 0 below about two pixels a stripe. */
function detailFade(cyclesPerPixel: Float): Float {
  return float(1).sub(smoothstep(0.3, 0.6, cyclesPerPixel))
}

export type BirdMaterialHandle = MaterialHandle<GouacheMaterial>

/** Sunlit sheen at grazing angles, as a share of the sun. */
const SHEEN = 0.12
/** Light that passes into the waxy cere and gape, as a share of the sun and sky. */
const WAX = 0.16
/** Metres each feather reads the sun's shadow out from itself. */
const SHADOW_LIFT = 0.035

/** The atlas coordinate of surface metres (`along`, `around`) in `region`, and how much one metre moves it, per axis. */
function atlasPlace(region: AtlasRegion): { origin: Node<'vec2'>; scale: Node<'vec2'> } {
  const sx = region.width / (region.along1 - region.along0) / ATLAS_WIDTH
  const sy = region.height / (region.around1 - region.around0) / ATLAS_HEIGHT
  return {
    origin: vec2(region.x / ATLAS_WIDTH - region.along0 * sx, region.y / ATLAS_HEIGHT - region.around0 * sy),
    scale: vec2(sx, sy),
  }
}

/**
 * `plumage` is the painted atlas of `bird/plumage-paint.ts`; it may still be
 * plain brown when the material is made and take its feathers later.
 */
export function createBirdMaterial(frame: FrameUniforms, plumage: Texture, ghost?: GhostLook): BirdMaterialHandle {
  const material = new GouacheMaterial(frame)
  material.name = 'golden-eagle'
  // Feathers are open cards; both faces draw and cast.
  material.side = DoubleSide

  const surface = attribute<'vec4'>(SURFACE_ATTRIBUTE, 'vec4')
  const featherUv = attribute<'vec3'>(FEATHER_UV_ATTRIBUTE, 'vec3')
  const code = surface.x
  const seed = surface.y
  const featherLength = surface.z
  const share = surface.w
  const u = featherUv.x
  const v = featherUv.y
  const across = featherUv.z
  const bind = positionGeometry
  const bindUp = normalGeometry.y

  const primary = isSurface(code, SURFACE.primary)
  const secondary = isSurface(code, SURFACE.secondary)
  const rectrix = isSurface(code, SURFACE.rectrix)
  const flight = primary.add(secondary).add(rectrix)
  const contour = isSurface(code, SURFACE.contour)
  const covertLike = isSurface(code, SURFACE.covert).add(isSurface(code, SURFACE.scapular)).add(isSurface(code, SURFACE.tailCovert)).add(contour)
  // Cards: every feather code, and trouser feathers (which carry a length; the leg tubes do not).
  const card = flight.add(covertLike).add(isSurface(code, SURFACE.alula)).add(isSurface(code, SURFACE.hackle))
    .add(isSurface(code, SURFACE.trouser).mul(step(0.001, featherLength)))
  const bodyLike = isSurface(code, SURFACE.body).add(isSurface(code, SURFACE.wingBase))

  // One derivative outside every branch, since a pixel quad can straddle two surfaces: the pixel's size on the bird, in metres. Every fine pattern fades by it, so the patterns themselves are built only in the branch that draws them.
  const pixelMetres = max(length(dFdx(positionWorld)), length(dFdy(positionWorld)))
  const scuteBands = featherUv.x.div(0.0055)
  const eyeRadius = length(featherUv.xy)
  // The eye's almond-shaped opening (`EYE_OPENING`): outside it the cornea is covered by lids and face. Disc y is up; x points forward on the left eye and back on the right.
  const eyeForward = featherUv.x.mul(sign(positionGeometry.x))
  const eyeFront = step(0, eyeForward)
  const lidF = clamp(abs(eyeForward).div(mix(float(EYE_OPENING.back), float(EYE_OPENING.front), eyeFront)), 0, 1)
  const lidOpen = float(1).sub(lidF.mul(lidF))
  const lidPinch = mix(float(EYE_OPENING.backPinch), float(EYE_OPENING.frontPinch), eyeFront)
  const lidTop = float(EYE_OPENING.top).add(eyeForward.mul(EYE_OPENING.topSlant)).mul(pow(lidOpen, lidPinch))
  const lidBottom = float(EYE_OPENING.bottom).mul(pow(lidOpen, lidPinch.mul(1.3))).add(eyeForward.mul(EYE_OPENING.bottomSlant)).negate()
  // The tear duct: a dark notch running on from the front corner toward the bill, narrowing as it goes.
  const ductAlong = clamp(eyeForward.sub(EYE_OPENING.front).div(TEAR_DUCT.reach - EYE_OPENING.front), 0, 1)
  const tearDuct = step(EYE_OPENING.front - 0.04, eyeForward).mul(float(1).sub(smoothstep(float(TEAR_DUCT.halfHeight).mul(float(1).sub(ductAlong.mul(0.7))), float(TEAR_DUCT.halfHeight).mul(1.6), abs(featherUv.y.add(0.02)))))
  const outsideLid = max(smoothstep(lidTop.sub(0.02), lidTop.add(0.02), featherUv.y), float(1).sub(smoothstep(lidBottom.sub(0.02), lidBottom.add(0.02), featherUv.y)))
  const underLid = outsideLid.mul(isSurface(code, SURFACE.eye))
  // A thin dark lid line just outside the opening, then the bare skin and feathers of the face.
  const lidRim = float(1).sub(smoothstep(0.02, 0.12, min(abs(featherUv.y.sub(lidTop)), abs(featherUv.y.sub(lidBottom)))))
  const scuteFade = detailFade(pixelMetres.div(0.0055).mul(2))
  const shaft = float(1).sub(smoothstep(0.04, 0.09, abs(v))).mul(smoothstep(0.05, 0.2, u)).mul(card)
  // Broad plates across the top of each toe, each with a dark groove at its back edge and a lit front.
  const scute = smoothstep(0.7, 0.95, fract(scuteBands)).sub(smoothstep(0, 0.35, fract(scuteBands)).mul(0.35)).mul(scuteFade).mul(smoothstep(-0.2, 0.4, bindUp)).mul(isSurface(code, SURFACE.foot))

  // Golden crown, nape and hind neck; the face in front of the eye stays dark.
  // Golden on the hind neck, the back of the head and the crown; the cheeks, face and throat stay dark brown.
  const napeZone = smoothstep(0.165, 0.235, bind.z).mul(float(1).sub(smoothstep(0.31, 0.324, bind.z))).mul(smoothstep(mix(float(-0.3), float(0.2), smoothstep(0.24, 0.27, bind.z)), mix(float(0.3), float(0.6), smoothstep(0.24, 0.27, bind.z)), bindUp))

  // The painted plumage of the body and the wing's covert shell, read once outside every branch: the region changes from pixel to pixel, so the filter's footprint comes from the surface's own continuous metres, not the atlas coordinate.
  const isWingShell = isSurface(code, SURFACE.wingBase)
  const trunk = atlasPlace(TRUNK_REGION)
  const headPlace = atlasPlace(HEAD_REGION)
  const wingPlace = atlasPlace(WING_REGION)
  const onHead = step(HEAD_SPLIT, featherUv.x)
  // The leg tubes (trouser surface with no feather length): the thigh below seed 0.45, the feathered tarsus above it.
  const legTube = isSurface(code, SURFACE.trouser).mul(float(1).sub(step(0.001, featherLength)))
  const thighPlace = atlasPlace(THIGH_REGION)
  const stockingPlace = atlasPlace(STOCKING_REGION)
  const onStocking = step(0.45, seed)
  const legOrigin = mix(thighPlace.origin, stockingPlace.origin, onStocking)
  const legScale = mix(thighPlace.scale, stockingPlace.scale, onStocking)
  const origin = mix(mix(mix(trunk.origin, headPlace.origin, onHead), wingPlace.origin, isWingShell), legOrigin, legTube)
  const scale = mix(mix(mix(trunk.scale, headPlace.scale, onHead), wingPlace.scale, isWingShell), legScale, legTube)
  const surfaceMetres = featherUv.xy
  const plumagePaint = texture(plumage, origin.add(surfaceMetres.mul(scale))).grad(dFdx(surfaceMetres).mul(scale), dFdy(surfaceMetres).mul(scale))

  const albedo = Fn(() => {
    const colour = vec3(0).toVar()
    const top = step(0, faceDirection).toVar()
    const gold = mix(linear(palette.eagleGoldMid), linear(palette.eagleGoldLight), seed.mul(0.5)).toVar()
    const nape = napeZone.toVar()
    const shaftLine = shaft.toVar()
    const scutes = scute.toVar()
    const pixel = pixelMetres.toVar()
    const paint = plumagePaint.toVar()
    // Read in more than one branch, so declared before them.
    const isPrimary = primary.toVar()
    const isSecondary = secondary.toVar()
    const isRectrix = rectrix.toVar()
    const isFlight = flight.toVar()
    const isContour = contour.toVar()
    const isCovertLike = covertLike.toVar()

    If(card.greaterThan(0.5), () => {
      const barbs = sin(u.mul(featherLength).sub(abs(across).mul(1.15)).div(0.003).mul(6.283)).mul(0.5).add(0.5).mul(detailFade(pixel.div(0.003).mul(1.4)))
      // Each part takes the dark, middle and light of its own feathers, sampled from the photo: masks that sum to one pick the triple.
      const covert = isSurface(code, SURFACE.covert)
      const lesser = covert.mul(step(share, 0.35))
      const median = covert.mul(step(0.35, share)).mul(step(share, 0.7))
      const primaryCovert = covert.mul(step(0.7, share)).mul(step(share, 0.95)).add(isSurface(code, SURFACE.alula))
      const greater = covert.mul(step(0.95, share))
      const goldContour = isContour.mul(nape)
      const bodyContour = isContour.mul(float(1).sub(nape))
      const scapular = isSurface(code, SURFACE.scapular)
      const tailCovert = isSurface(code, SURFACE.tailCovert)
      const upperTail = tailCovert.mul(step(share, 0.5))
      const underTail = tailCovert.mul(step(0.5, share))
      const trouserCard = isSurface(code, SURFACE.trouser)
      const hackle = isSurface(code, SURFACE.hackle)
      const parts: [Float, number, number, number][] = [
        // Hackles and the nape's contour feathers: gold vanes with a dark brown centre streak and base, and paler gold edges, so the nape reads streaked gold.
        [goldContour.add(hackle), palette.eagleContourMid, palette.eagleGoldMid, palette.eagleGoldLight],
        [bodyContour.add(upperTail), palette.eagleContourDark, palette.eagleContourMid, palette.eagleContourLight],
        [lesser, palette.eagleLesserDark, palette.eagleLesserMid, palette.eagleLesserLight],
        [median, palette.eagleMedianDark, palette.eagleMedianMid, palette.eagleMedianLight],
        // The hand's coverts carry on the arm's rows, so they wear the same browns.
        [greater.add(primaryCovert), palette.eagleGreaterDark, palette.eagleGreaterMid, palette.eagleGreaterLight],
        // Tertials and scapulars over the back between the folded wings: the back's dark brown, so from behind they read as one with it.
        [scapular, palette.eagleContourDark, palette.eagleContourMid, palette.eagleContourLight],
        [isSecondary, palette.eagleSecondaryDark, palette.eagleSecondaryMid, palette.eagleSecondaryLight],
        [isPrimary, palette.eaglePrimaryDark, palette.eaglePrimaryMid, palette.eaglePrimaryLight],
        [isRectrix, palette.eagleTailDark, palette.eagleTailMid, palette.eagleTailLight],
        [underTail, palette.eagleUndertailDark, palette.eagleUndertailMid, palette.eagleUndertailLight],
        // Thigh feathers: the belly's brown at the top, turning to the dark rufous-brown of the leg photos further down, so the thighs blend into the belly.
        [trouserCard.mul(float(1).sub(smoothstep(0.1, 0.6, share))), palette.eagleContourDark, palette.eagleContourMid, palette.eagleContourLight],
        [trouserCard.mul(smoothstep(0.1, 0.6, share)), palette.eagleThighDark, palette.eagleThighMid, palette.eagleThighLight],
      ]
      const dark = vec3(0).toVar()
      const mid = vec3(0).toVar()
      const light = vec3(0).toVar()
      for (const [mask, d, m, l] of parts) {
        dark.addAssign(linear(d).mul(mask))
        mid.addAssign(linear(m).mul(mask))
        light.addAssign(linear(l).mul(mask))
      }
      // The underside of the flight feathers is the pale grey of the underwing.
      const underside = float(1).sub(top).mul(isPrimary.add(isSecondary).add(isRectrix))
      dark.assign(mix(dark, linear(palette.eagleUnderwingDark), underside))
      mid.assign(mix(mid, linear(palette.eagleUnderwingMid), underside))
      light.assign(mix(light, linear(palette.eagleUnderwingLight), underside))
      // The coverts under the wing are dark brown.
      const underCovert = float(1).sub(top).mul(covert.add(isSurface(code, SURFACE.alula)).min(1))
      dark.assign(mix(dark, linear(palette.eagleContourDark), underCovert))
      mid.assign(mix(mid, linear(palette.eagleContourMid), underCovert))
      light.assign(mix(light, linear(palette.eagleContourLight), underCovert))

      // Each feather: a dark wedge along the shaft, the middle tone across the vane, a light margin round the exposed tip.
      const outline = max(abs(v), smoothstep(0.55, 1, u))
      const centre = float(1).sub(smoothstep(0.08, 0.55, outline)).mul(smoothstep(0.12, 0.4, u))
      const margin = smoothstep(0.6, 0.95, outline).mul(smoothstep(0.3, 0.7, u))
      // Body feathers carry a soft centre streak, the coverts a strong one.
      const centreShare = isFlight.mul(0.35).add(isCovertLike.sub(isContour).mul(0.55)).add(isContour.mul(mix(float(0.18), float(0.5), nape))).add(trouserCard.mul(0.15)).add(hackle.mul(0.55))
      const marginShare = isFlight.mul(0.35).add(isCovertLike.sub(isContour).mul(1)).add(isContour.mul(mix(float(0.45), float(0.9), nape))).add(trouserCard.mul(0.6)).add(hackle.mul(0.95))
      const c = mix(mid, dark, centre.mul(centreShare)).toVar()
      // Wing coverts, scapulars and tertials are edged in the pale tawny of the photo, which draws the scalloped rows on the folded wing.
      const wingEdge = covert.add(scapular).mul(float(1).sub(isContour))
      const edgeColour = mix(light, linear(palette.eagleMedianLight), wingEdge.mul(0.7))
      c.assign(mix(c, edgeColour, margin.mul(marginShare)))
      // Soft body feathers end in loose barbs: near the outline the strands alternate light and dark, so the tip reads fringed, not cut.
      const fringe = smoothstep(0.7, 1, outline).mul(trouserCard.add(isContour).min(1))
      c.mulAssign(float(1).sub(fringe.mul(float(1).sub(barbs)).mul(0.45)))
      // Dark bars ~4.5 cm apart on flight feathers and tail; per-feather jitter keeps bands from aligning.
      const barSpacing = float(0.045).mul(float(0.85).add(fract(seed.mul(3.71)).mul(0.3)))
      const bars = smoothstep(0.45, 0.85, sin(u.mul(featherLength).div(barSpacing).mul(6.283).add(seed.mul(6)).add(sin(across.mul(70)).mul(0.8)))).mul(smoothstep(0.15, 0.3, u))
      const barred = isFlight.mul(smoothstep(0.15, 0.3, u))
      // Upper sides have fainter, broken bars; undersides are boldly barred.
      const broken = mix(float(1), smoothstep(0.3, 0.7, sin(u.mul(featherLength).div(0.11).add(seed.mul(9)))).mul(0.6).add(0.4), float(1).sub(underside))
      const aboveShare = mix(mix(float(0.45), float(0.25), isSecondary), float(0.32), isRectrix)
      c.assign(mix(c, light, float(1).sub(bars).mul(mix(float(0.15), float(0.55), underside)).mul(barred)))
      c.assign(mix(c, dark, bars.mul(broken).mul(mix(aboveShare, float(0.78), underside)).mul(isFlight)))
      // Every flight feather ends in a dark tip, broad from below, so the trailing edge and the fingertips read black; the fingers are dark from their notch out, the tail ends in a black band.
      const tipFrom = mix(mix(float(0.82), float(0.62), isPrimary.mul(smoothstep(0.3, 0.6, share))), float(0.76), isRectrix)
      const tipBlack = smoothstep(tipFrom.sub(0.04), tipFrom.add(0.1), u).mul(isFlight)
      // From above the primaries' and tail's tips are nearly as dark as from below; the secondaries' a little lighter.
      const tipAbove = mix(dark.mul(0.75), linear(palette.eagleFeatherTip), isPrimary.add(isRectrix).min(1).mul(0.7))
      c.assign(mix(c, mix(tipAbove, linear(palette.eagleFeatherTip), underside), tipBlack.mul(mix(mix(float(0.75), float(0.95), isPrimary.add(isRectrix).min(1)), float(1), underside))))
      // Tertials end in a thin pale tip, the light line along the folded wing's back edge.
      c.assign(mix(c, light, smoothstep(0.93, 0.99, u).mul(scapular.mul(step(0.12, featherLength))).mul(0.6)))
      c.mulAssign(float(1).add(shaftLine.mul(isFlight.mul(0.15))))
      // Feathers vary: some lighter, some darker, some greyer, as the photo's back and coverts do.
      const grey = vec3(dot(c, vec3(0.2126, 0.7152, 0.0722)))
      c.assign(mix(c, grey, fract(seed.mul(7.13)).mul(0.25)).mul(float(0.84).add(seed.mul(0.32))))
      // Each feather leans a little warmer or cooler, and older flight feathers are sun-bleached toward the tip.
      const warmth = fract(seed.mul(5.31)).sub(0.5)
      c.mulAssign(vec3(float(1).add(warmth.mul(0.12)), float(1).add(warmth.mul(0.03)), float(1).sub(warmth.mul(0.14))))
      const bleach = fract(seed.mul(11.7)).mul(smoothstep(0.55, 0.95, u)).mul(isFlight).mul(0.3)
      c.assign(mix(c, mix(c, grey, 0.5).mul(1.35), bleach))
      // A small feather's base lies under the one before it and sits in its shade, so the layers read. Flight feathers are left out: their bases show along the coverts' back edge, where the shade drew a dark line.
      c.mulAssign(mix(mix(float(0.55), float(1), smoothstep(0.05, 0.5, u)), float(1), isFlight))
      // A slight warm cast: under the game's blue sky light the photo's browns read cool and grey without it.
      colour.assign(c.mul(float(0.95).add(barbs.mul(0.1))).mul(vec3(1.06, 1, 0.9)))
    }).ElseIf(bodyLike.greaterThan(0.5), () => {
      // The body and the wing's covert shell wear the painted plumage; the face's bare and fine parts are drawn over it.
      const coat = paint.rgb.toVar()
      // The face: short dark feathering streaked along its lie, pale bristled lores between eye and cere, and a dark rim round the eye; the yellow gape is part of the bill (`writeGape`).
      const side = abs(bind.x)
      const onSide = step(0.008, side)
      // Only the cheek and the strip from the gape back under the eye; the crown above the brow stays golden brown.
      const streaks = sin(featherUv.y.div(0.0026).add(sin(featherUv.x.mul(380)).mul(0.6)).mul(6.283)).mul(0.5).add(0.5).mul(detailFade(pixel.div(0.0026)))
      const eyeDistance = length(vec3(side, bind.y, bind.z).sub(vec3(EYE.centre[0], EYE.centre[1], EYE.centre[2])))
      // The lores: grey bristled skin below the eye's level, from under the eye forward to the bill, fullest where they meet the cere, so the face fades softly into the bill.
      const lore = float(1).sub(smoothstep(0.15, 1.1, length(vec2(bind.y.sub(0.082).div(0.012), bind.z.sub(0.32).div(0.02))))).mul(float(1).sub(smoothstep(EYE.centre[1] - 0.004, EYE.centre[1] + 0.002, bind.y))).mul(onSide)
      // Pale, faintly yellow lores where the bill joins the face, as in the photo.
      // Pale, faintly yellow lores where the bill joins the face, streaked with the bristle feathers that grow there, so they read as feathers, not a patch.
      // The bristles lie over the painted face feathers, so the face shows through between them.
      coat.assign(mix(coat, linear(palette.eagleLore).mul(float(0.6).add(streaks.mul(0.5))), lore.mul(mix(float(0.55), float(0.9), streaks))))
      // Under the brow's shelf the feathers over the eye lie in its shade.
      const browShadeZone = float(1).sub(smoothstep(0.003, 0.008, abs(bind.y.sub(EYE.centre[1] + 0.009)))).mul(float(1).sub(smoothstep(0.008, 0.016, abs(bind.z.sub(EYE.centre[2]))))).mul(onSide)
      coat.assign(coat.mul(float(1).sub(browShadeZone.mul(0.35))))
      colour.assign(coat)
    }).Else(() => {
      // Bare parts and the feathered leg tubes.
      // Feathered leg tubes: the body's dark brown, mottled.
      // The leg tubes wear the painted leg feathers of the atlas.
      const leg = paint.rgb
      // Upper mandible: blue-grey for a short band after the cere, then black over its front half to the hook. Lower mandible: paler blue-grey, black over its front half.
      // The nostril: a dark hollow in the cere with a slightly paler raised rim round it.
      const nostrilD = length(vec2(share.sub(NOSTRIL.along).div(NOSTRIL.halfLength), featherUv.z.sub(NOSTRIL.round).div(NOSTRIL.halfHeight)))
      // A teardrop hollow, deepest toward its front, inside a raised yellow rim.
      const hollow = float(1).sub(smoothstep(0.3, 0.62, nostrilD.add(share.sub(NOSTRIL.along).div(NOSTRIL.halfLength).mul(0.25))))
      const rim = smoothstep(0.6, 0.85, nostrilD).mul(float(1).sub(smoothstep(0.95, 1.25, nostrilD)))
      // The cere is waxy skin, a little darker low on its sides where the lores' bristles lie over it.
      const cere = mix(linear(palette.eagleCere).mul(float(0.9).add(featherUv.z.mul(0.1)).add(rim.mul(0.12))), linear(palette.eagleMouth).mul(1.2), hollow.mul(0.9))
      const upperBill = mix(linear(palette.eagleBillBase), linear(palette.eagleBillTip), smoothstep(0.34, 0.58, share))
      const lowerBill = mix(linear(palette.eagleBillBase).mul(1.3), linear(palette.eagleBillTip).mul(1.5), smoothstep(0.3, 0.72, share))
      const mandible = mix(upperBill, lowerBill, seed)
      // The mouth: a dark line where the mandibles' cutting edges meet, and the yellow gape at the corner of the mouth.
      const edgeCos = featherUv.z
      // The upper mandible's cutting edge runs along its sides where the arch meets the palate (cosine near 0); the lower's along its top.
      const cutting = mix(float(1).sub(smoothstep(0.03, 0.14, abs(edgeCos))), smoothstep(0.6, 0.9, edgeCos), seed)
      // The yellow gape: along the upper mandible's edge just under the cere's lower curve, and on the lower mandible's top only at the corner, so cere and gape read as one yellow piece, as in the photo.
      const gapeCorner = float(1).sub(smoothstep(0.1, 0.2, share)).mul(cutting)
      // The cere: bare yellow skin over the top and sides of the upper mandible's base, down to the cutting edge where it meets the gape, ending in a soft curved edge in front.
      // Its front edge bulges forward at the nostril and curves down and back toward the gape below, and back a little toward the ridge above, as in the head close-up.
      const fromNostril = edgeCos.sub(0.45)
      const cereFront = float(CERE_SHARE).add(0.01).sub(fromNostril.mul(fromNostril).mul(mix(float(0.42), float(0.12), step(0, fromNostril))))
      const cereMask = float(1).sub(seed).mul(float(1).sub(smoothstep(cereFront.sub(0.04), cereFront.add(0.03), share))).mul(smoothstep(-0.2, 0, edgeCos))
      const withCere = mix(mandible, cere, cereMask)
      // The cutting edges meet closely: only a faint darker line, never a dark slot.
      // Near the bill's corner the line is the dark mouth line, which runs on along the gape.
      const billEdge = mix(withCere, mix(withCere.mul(0.7), linear(palette.eagleMouth), float(1).sub(smoothstep(0.2, 0.45, share)).mul(0.7)), cutting.mul(0.6).mul(float(1).sub(cereMask.mul(smoothstep(0.2, 0.4, share)))))
      // The lores' grey bristles lie over the cere's back edge just ahead of the face's rim (z 0.332 m), about 1 mm at the top and 4 mm low on the side, so the edge slants as in the head close-up; only along the cutting edge does the yellow run on unbroken into the gape.
      const bristles = sin(featherUv.y.div(0.0011).mul(6.283).add(sin(share.mul(90)).mul(1.5))).mul(0.5).add(0.5)
      const loreEdge = float(0.3335).add(float(0.003).mul(float(1).sub(smoothstep(0.2, 0.9, edgeCos))))
      const loreOver = float(1).sub(smoothstep(loreEdge.sub(0.0008), loreEdge.add(0.0008), bind.z.add(bristles.sub(0.5).mul(0.0016)))).mul(float(1).sub(seed)).mul(smoothstep(0.06, 0.3, edgeCos)).mul(float(1).sub(step(0.5, featherLength)))
      const billWithGape = mix(mix(billEdge, linear(palette.eagleCere), gapeCorner), linear(palette.eagleLore).mul(float(0.75).add(bristles.mul(0.4))), loreOver.mul(0.85))
      // The gape (`aSurface` z 1): the cere's yellow with the dark mouth line along its lower part, where the mandibles meet.
      const mouthLine = float(1).sub(smoothstep(0.12, 0.28, abs(featherUv.y.add(0.4)))).mul(step(0.5, featherLength))
      const bill = mix(billWithGape, linear(palette.eagleMouth), mouthLine.mul(0.85))
      // Eye: an amber iris, brightest round the pupil and darkening to a brown outer ring, with fine radial fibres and flecks; a round black pupil with a soft edge; the dark grey-brown lids.
      const r = length(featherUv.xy)
      // Iris fibres: 48 round the eye, faded where the fibres at this radius would be under a pixel. The angle jumps at the seam behind the pupil's left; the fade hides that one column.
      const irisWave = atan(featherUv.y, featherUv.x).mul(48 / 6.283)
      const irisDetail = detailFade(pixel.div(max(r, 0.05).mul(EAGLE.eye)).mul(48 / 6.283).mul(1.5))
      const fibres = sin(irisWave.mul(6.283)).mul(0.5).add(0.5).mul(irisDetail)
      const fleck = smoothstep(0.82, 0.95, masonryHash(vec2(floor(irisWave), floor(r.mul(9)))))
      const inner = mix(linear(palette.eagleIrisInner), linear(palette.eagleIris), smoothstep(0.38, 0.62, r))
      const iris = mix(inner, linear(palette.eagleIrisRing), smoothstep(0.72, 0.86, r)).mul(float(0.82).add(fibres.mul(0.3))).mul(float(1).sub(fleck.mul(0.35)))
      // A dark limbal ring where the iris meets the white-less edge of the cornea gives the eye its depth.
      const limbal = smoothstep(0.86, 0.95, r).mul(0.55)
      const withPupil = mix(iris.mul(float(1).sub(limbal)), linear(palette.eaglePupil), float(1).sub(smoothstep(0.38, 0.42, r)))
      // Inside the opening the upper iris is in the brow's shade; outside it, a thin yellow-olive lid rim, the pale skin ledge of the brow above, grey-green bristled skin toward the bill and brown behind, and the dark tear duct at the front corner.
      // The brow shelf shades the upper third of the eye.
      const browShade = float(1).sub(smoothstep(0.0, 0.35, featherUv.y).mul(0.6))
      const skin = mix(linear(palette.eagleFaceDark).mul(0.8), linear(palette.eagleLore).mul(0.85), smoothstep(-0.2, 0.8, eyeForward))
      const ledge = mix(skin, linear(palette.eagleLore).mul(1.35), smoothstep(0.55, 0.75, featherUv.y).mul(0.8))
      const lidRimColour = mix(linear(palette.eagleLore), linear(palette.eagleCere), 0.45).mul(0.75)
      const lid = mix(mix(ledge, lidRimColour, lidRim), linear(palette.eaglePupil).mul(2), tearDuct)
      // The lid ring itself (disc radius past 1) is the thin yellow-olive skin rim of the photo.
      const eye = mix(mix(withPupil.mul(browShade), lid, underLid), lidRimColour, smoothstep(1.02, 1.06, r))
      const foot = linear(palette.eagleFoot).mul(float(1).sub(scutes.mul(0.45)))
      colour.assign(leg.mul(isSurface(code, SURFACE.trouser))
        .add(bill.mul(isSurface(code, SURFACE.bill)))
        .add(cere.mul(isSurface(code, SURFACE.cere)))
        .add(eye.mul(isSurface(code, SURFACE.eye)))
        .add(foot.mul(isSurface(code, SURFACE.foot)))
        .add(linear(palette.eagleTalon).mul(isSurface(code, SURFACE.talon))))
    })
    return colour
  })()
  material.colorNode = ghost ? mix(albedo, ghost.tint, ghost.pale) : albedo

  // Wet only on the cornea; the lids are skin.
  const eye = isSurface(code, SURFACE.eye).mul(float(1).sub(smoothstep(0.95, 1.02, eyeRadius))).mul(float(1).sub(underLid))
  const waxyBill = isSurface(code, SURFACE.bill).mul(float(1).sub(seed)).mul(float(1).sub(smoothstep(CERE_SHARE, CERE_SHARE + 0.06, share)).max(step(0.5, featherLength)))
  // Soft highlights by role: horn and talons a little, the wet eye most; feathers and waxy skin matte.
  material.surface.gloss = isSurface(code, SURFACE.bill).add(isSurface(code, SURFACE.talon)).mul(0.5).mul(float(1).sub(waxyBill)).add(eye)

  // Thin vanes, the flight feathers most, glow warm with the sun behind them.
  const normal = normalize(normalWorld)
  const view = normalize(positionWorld.sub(cameraPosition))
  const facing = abs(dot(normal, view))
  const wrap = clamp(dot(normal, frame.sunDirection).add(0.6).div(1.6), 0, 1)
  const feathered = card.add(bodyLike)
  // Sheen: the soft, velvety brightening of sunlit feathers toward grazing angles, tinted by the plumage, so the bird reads soft rather than hard.
  // On the golden nape and hackles the sheen is warmer and stronger: the gold catches the sun on the feather tips.
  const goldSheen = max(napeZone, isSurface(code, SURFACE.hackle)).mul(feathered).mul(0.7)
  const sheenTint = mix(albedo.mul(0.6).add(0.04), linear(palette.eagleGoldLight).mul(0.55), goldSheen)
  const sheen = sheenTint.mul(frame.sunColor).mul(pow(float(1).sub(facing), 4).mul(clamp(dot(normal, frame.sunDirection), 0, 1)).mul(SHEEN).mul(float(1).add(goldSheen)).mul(feathered))
  material.surface.translucency = card.mul(mix(float(0.25), float(1), smoothstep(0.35, 1, abs(v)))).mul(float(1).sub(shaft)).mul(flight.add(0.45).min(1)).mul(LOOK.featherTranslucency)
  // The wet cornea mirrors the sky: a little everywhere, much more at grazing angles and where it faces up.
  const skyward = smoothstep(-0.2, 0.8, normal.y)
  const eyeGloss = frame.skyLight.mul(pow(float(1).sub(facing), 3).mul(0.3).add(0.02).add(skyward.mul(0.05))).mul(eye)
  // A catchlight: a small bright spot high and forward on the cornea, which makes the eye read alive at any light.
  const catchlight = float(1).sub(smoothstep(0.08, 0.14, length(featherUv.xy.sub(vec2(0.26, 0.2))))).mul(eye)
  // The cere and gape are waxy skin-like horn: a little light passes into them, so their yellow stays bright and clean in the sky's blue light.
  const waxGlow = albedo.mul(frame.sunColor.mul(wrap).add(frame.skyLight.mul(0.5))).mul(waxyBill).mul(WAX)
  const glow = sheen.add(waxGlow).add(eyeGloss).add(vec3(1, 0.98, 0.94).mul(catchlight.mul(0.9)))
  // The ghost's outline catches the sky's light, brighter toward its edges, so it reads at any hour.
  material.emissiveNode = ghost ? glow.add(ghost.tint.mul(frame.skyLight).mul(pow(float(1).sub(facing), 2).mul(1.2).add(0.25))) : glow

  // Feathers lie a few millimetres over each other, far closer than a shadow map texel: each one reads the sun's shadow a few centimetres out along its normal, so the layers do not darken each other's edges into black lines, while a wing or a crag still shades the bird.
  material.receivedShadowPositionNode = positionWorld.add(normalize(normalWorld).mul(SHADOW_LIFT))
  // Marked as soft in the scene's normal target, as tree crowns are, so ambient occlusion keeps the gaps between feather layers from going black.
  material.mrtNode = mrt({ normal: sceneNormalOutput(NORMAL_FLAG.foliage) })

  return {
    material,
    dispose: () => material.dispose(),
  }
}

export interface BirdGhostHandle extends BirdMaterialHandle {
  /** Share of the ghost's pixels drawn, 0 to 1; set each frame. */
  opacity: { value: number }
}

/** A ghost's pale colour, and the share of the plumage it covers, so it never reads as a second real eagle. */
interface GhostLook {
  tint: Node<'vec3'>
  pale: number
}

/**
 * The eagle's own material for a race's ghost: opaque, with pixels left
 * out by a screen dither so a share `opacity` of them draws. The temporal
 * resolve turns the dither into a soft fade, and the ghost never sorts
 * against the eagle as a transparent bird would. It is paled toward a
 * cool white and lit along its outline by the sky, so it stands out from
 * the ground and from the flown eagle at any hour. `frame.time` must move
 * each drawn frame for the fade to be smooth.
 */
export function createBirdGhostMaterial(frame: FrameUniforms, plumage: Texture): BirdGhostHandle {
  const handle = createBirdMaterial(frame, plumage, { tint: vec3(0.8, 0.9, 1), pale: 0.6 })
  const material = handle.material
  material.name = 'golden-eagle-ghost'
  const opacity = perFrame(uniform(0.5))
  // Interleaved gradient noise over the screen, moved on each frame by the golden ratio: a still pattern would stay as dots, a moving one the temporal resolve averages into a see-through bird.
  const still = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189))
  const dither = fract(still.add(frame.time.mul(60 * 0.6180339887)))
  material.maskNode = opacity.greaterThan(dither)
  return { ...handle, opacity }
}
