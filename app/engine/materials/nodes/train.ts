/**
 * The trains as gouache node materials. One geometry per car model holds
 * every surface of a car: `aKind` says what a vertex is (paint, a pane, a
 * lamp, lettering) and `aFinish` how much soft highlight it keeps
 * (`train/builder.ts`). The livery red is the palette's train red, the most
 * saturated colour in any frame.
 *
 * The panes of the near cars draw in a transparent material of their own
 * (`glass`), so the interior drawn behind them near the camera shows
 * through; further out each pane shows the saloon ray cast into a box in the
 * car's frame, and far cars mirror only the sky.
 *
 * Per instance: `aInstanceState` x the lamps at the body's +z end (1 head
 * lamps lit, -1 tail lamps lit, 0 none), y those at its -z end, z the
 * daylight share where the car is (0 deep in a tunnel); `aInstanceAxis` the
 * car body's +z axis in world space.
 */
import { Color, type MeshPhysicalNodeMaterial, type Texture, type Node } from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  attribute,
  cameraPosition,
  ceil,
  clamp,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  mod,
  mx_noise_float,
  normalGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  reflect,
  select,
  smoothstep,
  step,
  texture,
  uniform,
  vec3,
} from 'three/tsl'
import { palette } from '../../palette'
import { FINISH, KIND } from '../../train/builder'
import type { InteriorLayout } from '../../train/cars'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { skyMirror } from './lib/sky-mirror'
import { GouachePhysicalMaterial } from './lib/gouache-light'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'

const LOOK = lookNumbers(SURFACES_LOOK.train)
const COLOURS = lookColours(SURFACES_LOOK.colours)
import { perFrame } from './lib/per-frame'
import { markSeeThrough } from './lib/see-through'

/** Per-instance attributes the train system writes and these materials read. */
export const TRAIN_STATE_ATTRIBUTE = 'aInstanceState'
export const TRAIN_AXIS_ATTRIBUTE = 'aInstanceAxis'

/** Half the saloon's inside width, and half the aisle, in metres. */
const INSIDE_HALF_WIDTH = 1.2
const AISLE = 0.3
/** Light a car in a tunnel still gets from its own open doors and the dark: warm and faint. */
const TUNNEL_SPILL = new Color(0.035, 0.03, 0.024)
/** The near panes' own colour, sRGB. */
const GLASS_TINT = 0x2e3b34

function linear(hex: number): Node<'vec3'> {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function isKind(kind: Node<'float'>, value: number): Node<'float'> {
  return step(abs(kind.sub(value)), 0.5)
}

/** What every train material shares: the lettering atlas, and how near the real interiors are drawn. */
export function createTrainUniforms(lettering: Texture) {
  return {
    lettering: texture(lettering),
    /** Metres within which a car's interior is drawn behind its glass; 0 for none. */
    interiorRange: perFrame(uniform(0)),
  }
}

export type TrainUniforms = ReturnType<typeof createTrainUniforms>

/**
 * `solid` draws the paint, lamps, lettering and the far cars' reflective
 * glass; `glass` draws the near cars' panes, which need the car model's
 * saloon layout.
 */
export type TrainRole = 'solid' | 'glass'

/** The soft highlight each finish keeps: painted panels and steel a little, rubber none. */
function glossOf(finish: Node<'float'>): Node<'float'> {
  let gloss: Node<'float'> = LOOK.paintGloss
  gloss = mix(gloss, float(0.2), isKind(finish, FINISH.roof))
  gloss = mix(gloss, float(0.3), isKind(finish, FINISH.metal))
  gloss = mix(gloss, float(0.6), isKind(finish, FINISH.steel))
  gloss = mix(gloss, float(0), isKind(finish, FINISH.rubber))
  gloss = mix(gloss, float(0.4), isKind(finish, FINISH.ceramic))
  gloss = mix(gloss, float(0.1), isKind(finish, FINISH.grille))
  return gloss
}

/** The eye's view of this fragment: the unit ray from the eye, its mirror about the surface, and the cosine to the eye. */
function viewOf(): { view: Node<'vec3'>; ray: Node<'vec3'>; facing: Node<'float'> } {
  const view = normalize(positionWorld.sub(cameraPosition))
  const normal = normalize(normalWorld)
  return { view, ray: reflect(view, normal), facing: clamp(dot(view.negate(), normal), 0, 1) }
}

/** Warm light from the saloon lamps, as the windows show it at night. */
function windowGlow(frame: FrameUniforms): Node<'vec3'> {
  return linear(palette.litWindow).mul(frame.night.mul(0.9))
}

/**
 * The saloon behind a pane, seen from `p` along the unit ray `d`, both in
 * the car's frame: walls, floor and roof of a box, and seat backs in facing
 * pairs one pitch apart. Linear colour, lit by the sky through the windows
 * and the lamps at night.
 */
function saloon(frame: FrameUniforms, layout: InteriorLayout) {
  const wall = linear(palette.wallPaleGrey)
  const ceiling = linear(palette.wallWhite)
  const floorColour = linear(palette.roofDarkGrey)
  const door = linear(palette.coachDoor)
  const cabColour = linear(palette.trainFrame)
  const leather = linear(palette.seatLeather)
  const cloth = linear(palette.seatFabric)
  const headrest = linear(palette.headrestCover)
  return Fn(([p, d, kind]: [Node<'vec3'>, Node<'vec3'>, Node<'float'>]) => {
    const W = float(INSIDE_HALF_WIDTH)
    const floorY = float(layout.floor)
    const ceilY = float(layout.ceiling)
    const pitch = float(layout.pitch)
    const backs = float(layout.backs)
    const panorama = max(isKind(kind, KIND.panorama), isKind(kind, KIND.panoramaFirst))
    const cab = isKind(kind, KIND.cab)
    const first = max(isKind(kind, KIND.glassFirst), isKind(kind, KIND.panoramaFirst))
    const o = vec3(clamp(p.x, W.negate(), W), p.y, p.z)
    const tx = select(abs(d.x).greaterThan(1e-4), select(d.x.greaterThan(0), W, W.negate()).sub(o.x).div(d.x), float(1e4))
    const ty = select(abs(d.y).greaterThan(1e-4), select(d.y.greaterThan(0), ceilY, floorY).sub(o.y).div(d.y), float(1e4))
    const tz = select(abs(d.z).greaterThan(1e-4), select(d.z.greaterThan(0), float(layout.half), float(-layout.half)).sub(o.z).div(d.z), float(1e4))
    const t = max(min(tx, min(ty, tz)), 0).toVar()
    const q = o.add(d.mul(t))
    const colour = door.toVar()
    const open = float(0).toVar()
    If(t.equal(tx), () => {
      const band = step(float(layout.sill), q.y).mul(step(q.y, float(layout.head)))
      open.assign(mix(band, step(float(layout.sill), q.y), panorama))
      colour.assign(wall)
    }).ElseIf(t.equal(ty), () => {
      const up = step(0, d.y)
      open.assign(panorama.mul(up))
      colour.assign(mix(floorColour, ceiling, up))
    })
    If(cab.greaterThan(0.5), () => {
      colour.assign(cabColour)
      open.assign(0)
    }).Else(() => {
      const fabric = mix(cloth, leather, first)
      const k0 = o.z.sub(backs).div(pitch)
      const ahead = d.z.greaterThan(0)
      const along = select(ahead, float(1), float(-1))
      const k = select(ahead, ceil(k0), floor(k0))
      Loop(4, ({ i }) => {
        const zk = backs.add(k.add(along.mul(float(i))).mul(pitch))
        const tk = zk.sub(o.z).div(d.z)
        If(tk.lessThanEqual(0).or(tk.greaterThanEqual(t)), () => {
          Break()
        })
        const s = o.add(d.mul(tk))
        If(abs(s.x).greaterThan(AISLE).and(s.y.greaterThan(floorY)).and(s.y.lessThan(floorY.add(1.22))), () => {
          t.assign(tk)
          colour.assign(select(s.y.greaterThan(floorY.add(1.02)), headrest, fabric))
          open.assign(0)
          Break()
        })
      })
      If(d.y.lessThan(0), () => {
        const tc = floorY.add(0.45).sub(o.y).div(d.y)
        const s = o.add(d.mul(tc))
        const m = mod(s.z.sub(backs), pitch)
        const onCushion = m.lessThan(0.55).or(m.greaterThan(pitch.sub(0.55)))
        If(tc.greaterThan(0).and(tc.lessThan(t)).and(abs(s.x).greaterThan(AISLE)).and(onCushion), () => {
          t.assign(tc)
          colour.assign(fabric.mul(0.8))
          open.assign(0)
        })
      })
    })
    const outside = mix(frame.skyHorizon, frame.skyZenith, 0.25).mul(0.9)
    // Daylight from the windows fades deeper in; the lamps light it warm at night.
    // Tinted glass lets a fraction of the daylight in, so the saloon reads darker than the open sky outside.
    const lit = colour.mul(frame.skyHorizon.mul(exp(t.mul(-0.35)).mul(0.09).add(0.07)).add(windowGlow(frame).mul(2.2)))
    return mix(lit, outside, open)
  })
}

/** Louvre slats of a grille, 0 in the gaps to 1 on a slat; 0 on every other surface. */
function grilleRelief(finish: Node<'float'>): Node<'float'> {
  const across = select(abs(normalGeometry.y).greaterThan(0.6), positionGeometry.z, positionGeometry.y)
  const slat = smoothstep(0.1, 0.45, abs(fract(across.div(0.045)).sub(0.5)).oneMinus().sub(0.5).mul(2))
  return slat.mul(isKind(finish, FINISH.grille))
}

/**
 * Service grime, in the body frame (y from the underframe, metres): road
 * dust darkening the lowest half metre of the paint, grey streaks along the
 * roof, and rust-brown brake dust on bogies and underframe gear.
 */
function weathered(albedo: Node<'vec3'>, finish: Node<'float'>): Node<'vec3'> {
  const p = positionGeometry
  const paint = isKind(finish, FINISH.paint)
  const roof = isKind(finish, FINISH.roof)
  const metal = isKind(finish, FINISH.metal)
  const grille = isKind(finish, FINISH.grille)
  const blotch = mx_noise_float(p.mul(vec3(1.3, 2.2, 0.35))).mul(0.5).add(0.5)
  const low = float(1).sub(smoothstep(0.3, 0.95, p.y)).mul(blotch.mul(0.5).add(0.5))
  let out = mix(albedo, albedo.mul(vec3(0.72, 0.68, 0.64)), low.mul(0.3).mul(paint))
  const streak = mx_noise_float(p.mul(vec3(5, 1, 0.25))).mul(0.5).add(0.5)
  out = mix(out, out.mul(0.78), streak.mul(0.35).mul(roof))
  out = mix(out, linear(palette.brakeDust), blotch.mul(0.35).add(0.1).mul(metal))
  const gaps = float(1).sub(grilleRelief(finish))
  return mix(out, out.mul(0.35), gaps.mul(grille))
}

/** The car's frame from its +z axis alone: cars never roll, so +x is level. */
function toCarFrame(direction: Node<'vec3'>): Node<'vec3'> {
  const z = normalize(attribute<'vec3'>(TRAIN_AXIS_ATTRIBUTE, 'vec3'))
  const x = normalize(cross(vec3(0, 1, 0), z))
  const y = cross(z, x)
  return vec3(dot(direction, x), dot(direction, y), dot(direction, z))
}

/** Typed as the physical material the train system holds; it is a `GouachePhysicalMaterial`. */
export function createTrainMaterial(frame: FrameUniforms, train: TrainUniforms, role: TrainRole, layout: InteriorLayout | null = null): MaterialHandle<MeshPhysicalNodeMaterial> {
  const material = new GouachePhysicalMaterial(frame)
  const kind = floor(attribute<'float'>('aKind', 'float').add(0.5))
  const state = attribute<'vec3'>(TRAIN_STATE_ATTRIBUTE, 'vec3')
  const daylight = state.z
  const { view, ray, facing } = viewOf()
  const base = attribute<'vec3'>('color', 'vec3')

  if (role === 'glass') {
    if (!layout) throw new Error('train glass needs the car model saloon layout')
    material.name = 'train-glass'
    material.transparent = true
    material.depthWrite = false
    markSeeThrough(material)
    const reflect = pow(float(1).sub(facing), 4).mul(0.92).add(0.08)
    const saloonAt = saloon(frame, layout)
    const inside = mix(linear(palette.litWindow).mul(0.5), saloonAt(positionGeometry, toCarFrame(view), kind), daylight)
    // Near the camera the real interior stands behind the pane, so the pane only tints and reflects.
    const range = train.interiorRange
    const near = step(0.01, range).mul(float(1).sub(smoothstep(range.mul(0.75), range, length(positionView))))
    // RhB glass is tinted grey-green: by day it reflects sky cleanly and keeps the saloon subtly readable; at night the lit saloon shines through.
    const dayTint = daylight.mul(float(1).sub(frame.night))
    const tint = linear(GLASS_TINT).mul(0.65).mul(float(1).sub(reflect)).mul(near)
    material.colorNode = base.mul(reflect.mul(0.25))
    material.emissiveNode = inside.mul(float(1).sub(reflect)).mul(float(1).sub(near)).add(skyMirror(frame, ray).mul(reflect.add(near.mul(0.14))).add(tint).mul(daylight))
    material.opacityNode = mix(float(1), reflect.mul(0.28).add(mix(float(0.52), float(0.72), dayTint)), near)
    return { material, dispose: () => material.dispose() }
  }

  material.name = 'train'
  const decal = isKind(kind, KIND.decal)
  const headLamp = isKind(kind, KIND.headlamp)
  const tailLamp = isKind(kind, KIND.taillamp)
  const farGlass = isKind(kind, KIND.farGlass)
  // Each end of a car keeps its own lamps: x for the +z end, y for the -z end.
  const lamps = select(positionGeometry.z.greaterThan(0), state.x, state.y)
  const headOn = step(0.5, lamps)
  const tailOn = step(0.5, lamps.negate())
  // The atlas is premultiplied, so the lettering's soft edges mix cleanly over the paint.
  const ink = train.lettering.sample(attribute('aDecal', 'vec2'))
  let albedo: Node<'vec3'> = mix(base, base.mul(float(1).sub(ink.a)).add(ink.rgb), decal)
  albedo = albedo.mul(mix(float(1), tailOn.mul(0.4).add(0.6), tailLamp))
  const finishKind = floor(attribute<'float'>('aFinish', 'float').add(0.5))
  // The livery red is the one colour allowed past the chroma ceiling, and only as far as the palette's train red.
  const livery = smoothstep(0.25, 0.45, base.r.sub(base.g.add(base.b).mul(0.5))).mul(isKind(finishKind, FINISH.paint).add(isKind(finishKind, FINISH.roof)).min(1))
  albedo = mix(albedo, albedo.mul(COLOURS.trainRed.div(linear(palette.rhbRed))), livery)
  albedo = weathered(albedo, finishKind)
  // Far glass mirrors the sky over the glow of the saloon lamps; up close the glass has its own material.
  const glassReflect = pow(float(1).sub(facing), 4).mul(0.92).add(0.08)
  const glass = windowGlow(frame).mul(0.6).mul(float(1).sub(glassReflect)).add(skyMirror(frame, ray).mul(glassReflect).mul(daylight))
  const lampLight = linear(palette.lampLens).mul(headOn.mul(6).add(0.15)).mul(headLamp).add(linear(palette.tailLens).mul(tailOn.mul(3).add(0.05)).mul(tailLamp))
  // In a tunnel neither sun nor sky reaches the car: a faint warm spill and its own lamps.
  const spill = albedo.mul(vec3(TUNNEL_SPILL.r, TUNNEL_SPILL.g, TUNNEL_SPILL.b)).mul(float(1).sub(daylight))
  const litAlbedo = mix(albedo, base.mul(glassReflect.mul(0.25)), farGlass)
  material.colorNode = litAlbedo.mul(daylight)
  material.surface.gloss = glossOf(finishKind).mul(float(1).sub(farGlass)).mul(daylight)
  material.emissiveNode = lampLight.add(spill).add(glass.mul(farGlass))
  return { material, dispose: () => material.dispose() }
}
