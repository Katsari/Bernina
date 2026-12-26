/**
 * The far forest's canopy shell (`foliage/canopy-shell.ts`): one painted
 * mass of tree tops, lit by the gouache model through its crown normals so
 * each hump has a lit and a shaded side. It rises out of the ground where
 * the far trees hand over to it and sinks back far off, so neither end
 * draws a ring. The colour is the area's forest masses (spruce, larch,
 * stone pine, broadleaf), each crown its own value, deepening to the cool
 * green of a crown's heart in the gaps, carrying the painted treetops of
 * the ground's kit. Nearer, single tree crowns a few metres across round
 * each hump, each lit as its own ball, as the near trees' masses are.
 */
import { DoubleSide, type DataArrayTexture, type UniformNode, type Vector4 } from 'three/webgpu'
import { Fn, attribute, cameraPosition, color, dFdx, dFdy, distance, dot, float, floor, fract, fwidth, int, length, max, mix, normalize, positionGeometry, positionWorld, sin, smoothstep, texture, vec2, vec3 } from 'three/tsl'
import { palette } from '../../palette'
import { WORLD } from '../../geo'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { PAINTED_GROUND } from '../../terrain/painted-ground'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { GouacheMaterial } from './lib/gouache-light'
import { lookColours, lookNumbers } from './lib/look-uniforms'
import { southShare } from './lib/south'
import { BARE_SNOW_SHARE, WINTER_NEEDLE_DARK, larchLate, linear, luma, snowCap, snowOn, toView, winterCrownSnow } from './foliage-common'
import type { MaterialHandle } from './handle'
import { keepMotion } from './lib/motion'

const LOOK = lookNumbers(SURFACES_LOOK.canopyShell)
const FOLIAGE = lookNumbers(SURFACES_LOOK.foliage)
const COLOURS = lookColours(SURFACES_LOOK.colours)
const BUILT = SURFACES_LOOK.canopyShell

/** Attribute names the shell's mesh carries; the system writes them from `ShellArrays`. */
export const SHELL_ATTRIBUTES = { lift: 'aLift', kind: 'aKind', crown: 'aCrown' } as const

/** Metres the whole shell sinks per metre of distance, since the far ground is drawn coarser than the heights it is built on. */
const SINK_PER_METRE = 0.0005
const SKIRT_METRES = 14
/** Metres between single crowns on the shell, about one tree's crown across. */
const TREE_CROWN_METRES = 7
/** How far a single crown's ball tips the shell's normal at its rim. */
const TREE_CROWN_TIP = 0.55

/**
 * @param ground The painted ground textures (`TerrainSurfaceInputs.ground`), owned by the terrain system.
 * @param band Metres from the eye: the shell rises from x to y and sinks from z to w (`ShellBand`).
 */
export function createCanopyShellMaterial(frame: FrameUniforms, ground: DataArrayTexture, band: UniformNode<'vec4', Vector4>): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'canopy-shell'
  material.side = DoubleSide

  const lift = attribute<'float'>(SHELL_ATTRIBUTES.lift, 'float')
  const kind = attribute<'vec4'>(SHELL_ATTRIBUTES.kind, 'vec4')
  const crown = attribute<'vec4'>(SHELL_ATTRIBUTES.crown, 'vec4')
  material.positionNode = Fn(() => {
    const base = positionGeometry
    const d = distance(cameraPosition, base)
    const rise = smoothstep(band.x, band.y, d).mul(float(1).sub(smoothstep(band.z, band.w, d)))
    const sink = d.mul(SINK_PER_METRE).add(1.5).add(crown.w.mul(SKIRT_METRES))
    return base.add(vec3(0, lift.mul(rise).sub(sink), 0))
  })()
  keepMotion(material)

  const normal = normalize(attribute<'vec3'>('normal', 'vec3'))
  // Single crowns on a jittered grid: each a small dome, its offset from its own centre tipping the light normal.
  const crownAt = (() => {
    const g = positionWorld.xz.div(TREE_CROWN_METRES)
    const cell = floor(g)
    const hash = (k: number) => fract(sin(dot(cell, vec2(127.1 + k, 311.7 - k))).mul(43758.5453))
    const offset = fract(g).sub(vec2(hash(0), hash(1)).mul(0.3).add(0.35))
    const r = length(offset).div(0.62)
    // Past a few metres a pixel the crowns would shimmer, so they fade into the hump they sit on.
    const shown = float(1).sub(smoothstep(0.6, 2.2, fwidth(positionWorld.x).add(fwidth(positionWorld.z))))
    return { offset, dome: float(1).sub(r.mul(r)).max(0), shown, value: hash(2) }
  })()
  const tipped = normalize(normal.add(vec3(crownAt.offset.x, 0, crownAt.offset.y).mul(TREE_CROWN_TIP * 2).mul(crownAt.shown)))
  material.normalNode = toView(tipped)

  material.colorNode = Fn(() => {
    const p = positionWorld
    const seed = crown.x
    const dome = crown.y
    const share = kind.div(max(kind.x.add(kind.y).add(kind.z).add(kind.w), 1e-3))
    const season = frame.season
    const elevation = p.y.add(WORLD.elevationOffset)
    const south = southShare(p)

    const larchTurn = season.x.mul(float(1).sub(larchLate(seed, elevation).mul(0.5)))
    // Bare in winter, larch and broadleaf woods are a grey of twigs from afar.
    const larch = mix(mix(COLOURS.larchSummer, COLOURS.larchGold, larchTurn), COLOURS.bareWinter, season.y.mul(0.9))
    const broadleaf = mix(mix(COLOURS.broadleaf, COLOURS.broadleafAutumn, season.x.mul(float(1).sub(smoothstep(600, 1250, elevation).mul(0.3)))),
      COLOURS.bareWinter, season.y.mul(0.9))
    // Spruce toward Tirano grows among warmer woods: a touch of their warmth.
    const spruce = mix(COLOURS.conifer, COLOURS.conifer.mul(vec3(1.08, 1.02, 0.9)), south.mul(0.6))
    const mass = spruce.mul(share.x).add(larch.mul(share.y)).add(COLOURS.coniferDeep.mul(share.z)).add(broadleaf.mul(share.w)).toVar()

    // Single crowns stand out by value and a little hue, as the far trees' cards do.
    const own = seed.sub(0.5)
    mass.mulAssign(vec3(0.16, 0.06, -0.14).mul(own.mul(0.6)).add(1).mul(own.mul(LOOK.crownValue.mul(2)).add(1)))
    // Each crown's top catches the light and the gaps between crowns stay dark, as in the far trees' baked views.
    // A single crown's rim, and the gaps between crowns, sit deeper in the forest.
    const single = mix(float(1), smoothstep(0, 0.55, crownAt.dome).mul(0.45).add(0.55), crownAt.shown)
    mass.mulAssign(crownAt.value.sub(0.5).mul(LOOK.crownValue).mul(crownAt.shown).add(1))
    const top = smoothstep(0.02, 0.75, dome).mul(single)
    // Deep inside, the green turns to the cool green of a crown's heart, as the near trees' masses do.
    const deep = linear(palette.crownDeep).mul(luma(mass).div(luma(linear(palette.crownDeep))))
    mass.assign(mix(mix(mass, deep, LOOK.gapCool), mass, top).mul(mix(LOOK.gapValue, float(1.08), top)))
    const field = frame.noise.sample(p.xz.div(FOLIAGE.fieldMetres)).r.mul(2).sub(1)
    mass.mulAssign(field.mul(FOLIAGE.fieldValue).add(1))

    const layer = PAINTED_GROUND.forestTop
    const uv = p.xz.div(BUILT.paintMetres)
    const painted = texture(ground, uv).depth(int(layer.layer)).grad(dFdx(uv), dFdy(uv)).rgb.div(vec3(layer.mean[0], layer.mean[1], layer.mean[2]))
    const paintedTone = mix(vec3(luma(painted)), painted, LOOK.paintHue)
    // Past a few metres a pixel the painted crowns average to a flat tone and only add shimmer.
    const footprint = fwidth(p.x).add(fwidth(p.z))
    mass.mulAssign(mix(vec3(1), paintedTone, LOOK.paint.mul(float(1).sub(smoothstep(2, 6, footprint)))))

    // Winter: conifer needles a deep green under warm white caps on the crowns' tops, less snow on bare twigs,
    // and snow in the shade, blue, in the gaps between crowns, as on the far trees.
    const conifers = share.x.add(share.z)
    mass.mulAssign(mix(float(1), WINTER_NEEDLE_DARK, season.y.mul(conifers)))
    mass.assign(mix(mass, COLOURS.snowShade.mul(0.62), season.y.mul(float(1).sub(top)).mul(0.4)))
    const held = conifers.add(float(1).sub(conifers).mul(BARE_SNOW_SHARE))
    const snowy = max(snowOn(frame, tipped.y), winterCrownSnow(frame, tipped.y).mul(held).mul(smoothstep(0.1, 0.5, top)))
    return mix(mass, snowCap(), snowy)
  })()

  material.surface.translucency = LOOK.translucency.mul(float(1).sub(frame.season.y.mul(0.5)))
  return { material, dispose: () => material.dispose() }
}
