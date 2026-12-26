/**
 * The village materials: house walls with their windows, doors, sgraffito
 * and stone footings drawn from per-instance numbers; roofs of slate,
 * stone slabs (piode), shingles, clay tiles or sheet metal; chimneys and
 * balconies; and lit windows that glow warm at night. Painted simply:
 * broad tones, no joints or grain, roofs in one or two tones.
 * Walls, roofs, chimneys, balconies and windows are instances placed by
 * `aPlace` and `aSize` (`lib/placed.ts`).
 *
 * Per-instance numbers:
 * - walls `aBuild`: wall style plus 16 times the door face, a seed in [0, 1),
 *   the plinth and the gable rise, in metres (rise 0 under a hipped roof).
 * - walls `aFacade`: window column spacing, width, height and storey height, in metres.
 * - roofs `aRoof`: covering (`ROOF`), seed, and the hip (0 gable, 1 pyramid).
 * - `aColor`: the linear base colour of walls, roofs, chimneys and balconies.
 *
 * Wall faces: 0 +z, 1 -z, 2 +x, 3 -x. Along a face, distance runs left to
 * right seen from outside. `buildings/windows.ts` repeats the window rule.
 */
import { AdditiveBlending, Color, DoubleSide, FrontSide, MeshBasicNodeMaterial, SpriteNodeMaterial, type Node, type UniformNode, type Vector3 } from 'three/webgpu'
import {
  Fn,
  If,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  mod,
  normalGeometry,
  normalize,
  positionGeometry,
  positionWorld,
  reflect,
  select,
  sign,
  smoothstep,
  step,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import { JITTER, SKIP, WALL } from '../../buildings/styles'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { wetColour, wetShare } from './lib/wet'
import { litWindowGlow } from './lib/lit-windows'
import { GouacheMaterial } from './lib/gouache-light'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'
import type { MaterialHandle } from './handle'
import { masonryHash } from './lib/masonry'
import { foldHidden, placedInstance, type PlacedInstance } from './lib/placed'
import { keepMotion } from './lib/motion'
import { fresnel, skyMirror } from './lib/sky-mirror'
import { brushMark } from './lib/brush'

const LOOK = lookNumbers(SURFACES_LOOK.buildings)
const COLOURS = lookColours(SURFACES_LOOK.colours)

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

export const BUILD_ATTRIBUTE = 'aBuild'
export const FACADE_ATTRIBUTE = 'aFacade'
export const ROOF_ATTRIBUTE = 'aRoof'
export const COLOR_ATTRIBUTE = 'aColor'
/** Per vertex of the roof model: 1 on the hip end triangles, drawn only under a hipped roof. */
export const ROOF_END_ATTRIBUTE = 'aRoofEnd'

/** What every placed building material reads. */
export interface PlacedOptions {
  frame: FrameUniforms
  /** The viewer, world metres; not `cameraPosition`, which in a shadow pass is the light. */
  eye: UniformNode<'vec3', Vector3>
  /** Metres from the viewer within which instances are drawn. */
  reach: number
  /** Metres within which instances cast shadows, at most `reach`. */
  shadowReach: UniformNode<'float', number>
  /**
   * Metres from the viewer within which a house's near model is drawn
   * instead (`houses.ts`), by its centre in `aHouse`; omitted, never.
   */
  cut?: UniformNode<'float', number>
}

/** Per instance: the world x and z of the house it belongs to. */
export const HOUSE_CENTRE_ATTRIBUTE = 'aHouse'

/** 1 while the instance's house is drawn far, 0 inside the near models' cut. */
function farFrom(eye: UniformNode<'vec3', Vector3>, cut: UniformNode<'float', number> | undefined): Node<'float'> {
  if (!cut) return float(1)
  const d = attribute<'vec2'>(HOUSE_CENTRE_ATTRIBUTE, 'vec2').sub(eye.xz)
  return step(cut.mul(cut), dot(d, d))
}

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function toView(normal: Vec3): Vec3 {
  return normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
}

function isStyle(style: Float, value: number): Node<'bool'> {
  return abs(style.sub(value)).lessThan(0.5)
}

/** Mirrors `bayHash` in `buildings/styles.ts`, so lit windows land on drawn ones. */
function bayHash(col: Float, row: Float, seed: Float): Float {
  const v = fract(col.mul(0.7548776662).add(row.mul(0.569840291)).add(seed.mul(3.1)))
  return fract(v.mul(37.719).add(0.123))
}

/** Fresh snow on upward faces: the winter season or a snowfall, whichever is more. */
function snowOn(frame: FrameUniforms, up: Float): Float {
  return smoothstep(0.35, 0.8, up).mul(max(frame.snowDust, frame.season.y))
}

/**
 * A pane of glass as painted: the sky it mirrors (`lib/sky-mirror.ts`), more
 * at a slant and some even face on, as emission scaled by `share`.
 */
export function glassSky(frame: FrameUniforms, normal: Vec3, share: Float): Vec3 {
  const view = normalize(cameraPosition.sub(positionWorld))
  const facing = clamp(dot(normal, view), 0, 1)
  return skyMirror(frame, reflect(view.negate(), normal)).mul(fresnel(facing, 0.04).mul(0.6).add(0.15)).mul(share)
}

/** Placement for a material: the vertex position, folded away past the draw distance, and the shadow pass's position within the shadow reach. */
function place(material: GouacheMaterial | MeshBasicNodeMaterial, instance: PlacedInstance, local: Vec3, options: PlacedOptions): void {
  const world = instance.world(local)
  const far = farFrom(options.eye, options.cut)
  material.positionNode = foldHidden(instance, world, instance.within(options.eye, options.reach).mul(far))
  keepMotion(material)
  material.castShadowPositionNode = foldHidden(instance, world, instance.within(options.eye, options.shadowReach).mul(far))
}

function gouache(frame: FrameUniforms, name: string, side: typeof FrontSide | typeof DoubleSide = FrontSide): GouacheMaterial {
  const material = new GouacheMaterial(frame)
  material.name = name
  material.side = side
  return material
}

/** `colour` moved `share` of the way toward `target` in hue and chroma, keeping its own lightness. */
function pullToward(colour: Vec3, target: Vec3, share: Float | number): Vec3 {
  const luma = (c: Vec3) => dot(c, vec3(0.2126, 0.7152, 0.0722))
  return mix(colour, target.mul(luma(colour).div(max(luma(target), 1e-4))), share)
}

interface StoneCourse {
  color: Vec3
  joint: Float
}

/**
 * Declares a pattern's values where it is called. TSL writes a shared
 * expression where it is first used, so one first read inside an `If`
 * branch would be missing from every other branch.
 */
function pin(course: StoneCourse): StoneCourse {
  return { color: course.color.toVar(), joint: course.joint.toVar() }
}

/** Stone walling painted as a few broad tones, one per patch of about a metre, at face coordinates `q`, metres. */
function rubble(q: Vec2, tint: Vec3): StoneCourse {
  const row = floor(q.y.div(0.7))
  const tone = masonryHash(vec2(floor(q.x.div(1.3).add(masonryHash(vec2(row, 3)))), row))
  return { color: tint.mul(tone.mul(0.14).add(0.9)), joint: float(0) }
}

/** Log courses of 24 cm, each one stroke: lit above, a shade below. */
function logs(q: Vec2, tint: Vec3): StoneCourse {
  const row = floor(q.y.div(0.24))
  const tone = masonryHash(vec2(row, floor(q.x.div(5))))
  return { color: tint.mul(tone.mul(0.12).add(0.9)).mul(mix(float(0.74), float(1), step(0.45, fract(q.y.div(0.24))))), joint: float(0) }
}

/** Upright boards in tones that change every few boards, as on a gable. */
function boards(q: Vec2, tint: Vec3): StoneCourse {
  return { color: tint.mul(masonryHash(vec2(floor(q.x.div(0.66)), 11)).mul(0.16).add(0.88)), joint: float(0) }
}

export interface WallMaterial extends MaterialHandle<GouacheMaterial> {}

/**
 * House, church and tower walls on a unit box standing on its base, with
 * the gable apexes marked at y 2 and lifted to the ridge. Every window,
 * door and ornament is drawn here from `aBuild` and `aFacade`.
 */
export function createWallMaterial(options: PlacedOptions): WallMaterial {
  const { frame } = options
  const material = gouache(frame, 'building-walls')
  const instance = placedInstance()
  const build = attribute<'vec4'>(BUILD_ATTRIBUTE, 'vec4')
  const facade = attribute<'vec4'>(FACADE_ATTRIBUTE, 'vec4')
  const base = attribute<'vec3'>(COLOR_ATTRIBUTE, 'vec3')
  const p = positionGeometry
  const apex = step(1.5, p.y)
  const local = vec3(p.x, mix(p.y, float(1).add(build.w.div(max(instance.size.y, 1e-3))), apex), p.z)
  place(material, instance, local, options)
  const n = normalGeometry
  const faceOf = select(abs(n.y).greaterThan(0.5), float(4), select(n.z.greaterThan(0.5), float(0), select(n.z.lessThan(-0.5), float(1), select(n.x.greaterThan(0.5), float(2), float(3)))))
  const vP = varying(local)
  const vS = varying(instance.size.xyz)
  const vBuild = varying(build)
  const vFacade = varying(facade)
  const vBase = varying(base)
  const vFace = varying(faceOf)
  const vNormal = varying(instance.normal(n))
  const wallBrush = brushMark(frame, positionWorld, normalize(vNormal))
  material.normalNode = toView(normalize(vNormal.add(wallBrush.tilt)))

  const glass = float(0).toVar('wallGlass')
  material.colorNode = Fn(() => {
    const P = vP
    const S = vS
    const face = floor(vFace.add(0.5)).toVar()
    const L = select(face.lessThan(1.5), S.x, S.z).toVar()
    const along = select(face.lessThan(0.5), P.x.add(0.5).mul(S.x), select(face.lessThan(1.5), float(0.5).sub(P.x).mul(S.x), select(face.lessThan(2.5), float(0.5).sub(P.z).mul(S.z), P.z.add(0.5).mul(S.z)))).toVar()
    const H = S.y.toVar()
    const up = P.y.mul(S.y).toVar()
    // Derivatives first, outside every branch: a pixel quad can straddle two faces.
    const pix = max(fwidth(along), fwidth(up))
    const near = float(1).sub(smoothstep(0.18, 0.45, pix))
    const fine = float(1).sub(smoothstep(0.05, 0.16, pix))
    const style = mod(vBuild.x, 16).toVar()
    const doorFace = floor(vBuild.x.div(16).add(0.01)).toVar()
    const seed = vBuild.y.toVar()
    const plinth = vBuild.z.toVar()
    const fromTop = H.sub(up).toVar()
    const q = vec2(along, up).toVar()
    const base = vBase
    const col = vec3(0).toVar()
    col.assign(base)
    const far = vec3(0).toVar()
    far.assign(base.mul(0.93))
    const out = vec3(0).toVar()
    out.assign(base)

    If(face.lessThan(3.5), () => {
      const isEngadin = isStyle(style, WALL.engadin).toVar()
      const isPlaster = isStyle(style, WALL.southPlaster).toVar()
      const isStone = isStyle(style, WALL.southStone).or(isStyle(style, WALL.hut)).toVar()
      const isBarn = isStyle(style, WALL.barn).toVar()
      const isShed = isStyle(style, WALL.shed).toVar()
      const isChurch = isStyle(style, WALL.church).toVar()
      const isTower = isStyle(style, WALL.tower).toVar()
      // The timber barn at one end of a long Engadin house.
      const barnEnd = isEngadin.and(seed.greaterThan(0.45)).and(S.x.greaterThan(13)).and(P.x.lessThan(-0.15)).and(abs(face.sub(2)).greaterThan(0.5)).toVar()
      const timber = isBarn.or(barnEnd).or(isShed.and(base.x.greaterThan(base.z.mul(1.25)))).toVar()
      const stoneWall = isStone.or(isTower.and(base.x.lessThan(0.8))).toVar()
      // Plaster turns toward the painted plaster colour; stone and timber keep theirs.
      If(stoneWall.or(timber).not(), () => {
        const plaster = pullToward(base, COLOURS.wallPlaster, LOOK.plasterPull)
        col.assign(plaster)
        far.assign(plaster.mul(0.93))
      })
      const rubbleBase = pin(rubble(q, base))
      const rubbleGrey = pin(rubble(q, linear(palette.rubble)))

      If(stoneWall, () => {
        col.assign(rubbleBase.color)
        far.assign(base.mul(0.9))
      })
      If(timber, () => {
        const stoneTop = plinth.add(select(isBarn, seed.mul(1.2).add(1.4), float(0)))
        const wood = select(barnEnd, linear(palette.larchTimber), base)
        const planks = select(up.greaterThan(H), boards(q, wood).color, logs(q, wood).color)
        col.assign(planks)
        far.assign(wood.mul(0.9))
        If(up.lessThan(stoneTop), () => {
          col.assign(rubbleGrey.color)
          far.assign(linear(palette.rubble).mul(0.9))
          })
      })
      If(up.lessThan(plinth).and(isStone.not()), () => {
        col.assign(rubbleGrey.color)
        far.assign(linear(palette.rubble).mul(0.9))
      }).ElseIf(isPlaster.and(up.lessThan(plinth.add(0.55))), () => {
        // A darker painted base course.
        col.assign(base.mul(0.8))
      })

      const sgraffito = linear(palette.sgraffito)
      If(isEngadin.and(barnEnd.not()).and(up.greaterThan(plinth)).and(up.lessThan(H)), () => {
        const corner = min(along, L.sub(along))
        const course = floor(up.sub(plinth).div(0.5))
        const quoinW = select(mod(course, 2).lessThan(0.5), float(0.6), float(0.38))
        If(corner.lessThan(quoinW), () => {
          col.assign(mix(col, sgraffito, 0.5))
        })
        If(fromTop.greaterThan(0.2).and(fromTop.lessThan(0.62)), () => {
          col.assign(mix(col, sgraffito, 0.5))
        })
      })
      const frameStone = linear(palette.stoneFrame)
      If(isChurch.or(isTower), () => {
        const corner = min(along, L.sub(along))
        const course = floor(up.div(0.6))
        If(corner.lessThan(select(mod(course, 2).lessThan(0.5), float(0.7), float(0.45))), () => {
          col.assign(mix(col, frameStone, 0.55))
        })
      })

      // Windows, counted down from the eaves.
      const spacing = vFacade.x.toVar()
      const ww = vFacade.y.toVar()
      const wh = vFacade.z.toVar()
      const fh = vFacade.w.toVar()
      const cols = max(1, floor(L.div(spacing))).toVar()
      const sp = L.div(cols).toVar()
      const colI = floor(along.div(sp)).toVar()
      const u = float(0).toVar()
      u.assign(along.sub(colI.add(0.5).mul(sp)))
      const row = floor(fromTop.div(fh)).toVar()
      const head = fh.mul(0.3).toVar()
      const v = fromTop.sub(row.mul(fh)).sub(head).toVar()
      const sill = H.sub(row.mul(fh).add(head).add(wh)).toVar()
      const doorWall = abs(face.sub(doorFace)).lessThan(0.5).toVar()
      const doorCol = doorWall.and(colI.equal(floor(seed.mul(cols)))).toVar()
      const skip = float(0).toVar()
      If(isEngadin, () => {
        const bay = bayHash(colI, row, seed)
        u.subAssign(bay.sub(0.5).mul(JITTER).mul(max(sp.sub(ww).sub(0.8), 0)))
        skip.assign(select(bay.lessThan(SKIP), float(1), float(0)))
      })
      const houseWindows = isEngadin.and(barnEnd.not()).or(isPlaster).or(isStone).or(style.lessThan(0.5)).toVar()
      const hasWindow = houseWindows.and(skip.lessThan(0.5)).and(fromTop.greaterThan(0)).and(up.lessThan(H)).and(sill.greaterThan(plinth.add(0.7)))
        .and(doorCol.and(sill.lessThan(plinth.add(2.7))).not())
      const detail = vec3(0).toVar()
      detail.assign(col)
      const glassColour = linear(palette.coachWindow)
      const door = linear(palette.doorWood)
      If(hasWindow, () => {
        const hw = ww.mul(0.5)
        const inGlass = abs(u).lessThan(hw).and(v.greaterThan(0)).and(v.lessThan(wh)).toVar()
        const bar = abs(u).lessThan(0.025).or(abs(v.sub(wh.mul(0.5))).lessThan(0.025)).toVar()
        If(isEngadin, () => {
          // Deep windows in thick walls: a splayed reveal, then a painted frame.
          const splay = float(0.26)
          const band = float(0.16)
          const du = abs(u).sub(hw)
          const dv = max(v.negate(), v.sub(wh))
          const dist = max(du, dv)
          If(inGlass, () => {
            detail.assign(glassColour)
            glass.assign(1)
          }).ElseIf(dist.lessThan(splay), () => {
            detail.assign(base.mul(select(v.lessThan(0), float(0.55), select(u.lessThan(0), float(0.68), select(v.greaterThan(wh), float(1.05), float(0.9))))))
          }).ElseIf(dist.lessThan(splay.add(band)), () => {
            detail.assign(mix(col, sgraffito, 0.6))
          })
          If(inGlass.and(bar), () => {
            detail.assign(base.mul(0.95))
            glass.assign(0)
          })
        }).ElseIf(isPlaster.or(style.lessThan(0.5)), () => {
          const band = float(0.12)
          const closed = bayHash(colI.add(7), row, seed).lessThan(0.22)
          const shutter = select(seed.greaterThan(0.5), linear(palette.shutterGreen), linear(palette.shutterBrown)).mul(step(0.5, fract(v.mul(9))).mul(0.15).add(0.85))
          const du = abs(u).sub(hw)
          If(inGlass, () => {
            If(closed.and(isPlaster), () => {
              detail.assign(shutter)
            }).Else(() => {
              detail.assign(glassColour)
              glass.assign(1)
            })
          }).ElseIf(du.lessThan(band).and(v.greaterThan(band.negate())).and(v.lessThan(wh.add(band))), () => {
            detail.assign(select(isPlaster, frameStone, base.mul(0.75)))
          }).ElseIf(isPlaster.and(closed.not()).and(du.lessThan(band.add(hw))).and(v.greaterThan(0)).and(v.lessThan(wh)), () => {
            detail.assign(shutter)
          })
          If(inGlass.and(closed.not()).and(bar), () => {
            detail.assign(vec3(0.9))
            glass.assign(0)
          })
        }).Else(() => {
          // Stone houses: a timber lintel over a small window, some boarded up.
          If(inGlass, () => {
            If(bayHash(colI.add(3), row, seed).lessThan(0.3), () => {
              detail.assign(door)
            }).Else(() => {
              detail.assign(glassColour)
              glass.assign(1)
            })
          }).ElseIf(abs(u).lessThan(hw.add(0.22)).and(v.greaterThan(-0.2)).and(v.lessThan(0)), () => {
            detail.assign(linear(palette.larchTimberDark))
          }).ElseIf(abs(u).lessThan(hw.add(0.1)).and(v.greaterThan(0)).and(v.lessThan(wh.add(0.08))), () => {
            detail.assign(linear(palette.mortar).mul(0.95))
          })
        })
      })

      // Doors, at the ground floor on the uphill wall.
      const floorUp = up.sub(plinth).toVar()
      If(doorWall.and(isEngadin).and(barnEnd.not()), () => {
        // The round-arched Engadin doorway with its painted ring.
        const cu = along.sub(floor(seed.mul(cols)).add(0.5).mul(sp))
        const archC = float(1.85)
        const r = length(vec2(cu, floorUp.sub(archC)))
        const inDoor = floorUp.greaterThan(0).and(abs(cu).lessThan(1.15)).and(floorUp.lessThan(archC).or(r.lessThan(1.15)))
        const ring = floorUp.greaterThan(0).and(inDoor.not()).and(abs(cu).lessThan(1.4)).and(select(floorUp.lessThan(archC), abs(cu).greaterThan(1.15), r.lessThan(1.4)))
        If(inDoor, () => {
          detail.assign(door.mul(step(0.5, fract(cu.mul(3))).mul(0.25).add(0.8)))
          glass.assign(0)
        }).ElseIf(ring, () => {
          detail.assign(mix(base, sgraffito, 0.7))
        })
      }).ElseIf(doorCol.and(houseWindows).and(isEngadin.not()), () => {
        If(abs(u).lessThan(0.55).and(floorUp.greaterThan(0)).and(floorUp.lessThan(2.15)), () => {
          detail.assign(door)
          glass.assign(0)
        }).ElseIf(isPlaster.and(abs(u).lessThan(0.68)).and(floorUp.greaterThan(0)).and(floorUp.lessThan(2.3)), () => {
          detail.assign(frameStone)
        })
      })
      If(isBarn.and(doorWall), () => {
        const cu = along.sub(L.mul(0.5))
        If(abs(cu).lessThan(1.2).and(floorUp.greaterThan(0)).and(floorUp.lessThan(2.5)), () => {
          detail.assign(linear(palette.larchTimberDark).mul(step(0.5, fract(cu.mul(4))).mul(0.3).add(0.85)))
        })
      })
      If(isChurch, () => {
        detail.assign(col)
        glass.assign(0)
        If(face.lessThan(1.5), () => {
          // Tall round-headed windows along the nave.
          const mid = H.mul(0.55)
          const r = length(vec2(u, max(up.sub(mid.add(1)), 0)))
          If(abs(u).lessThan(0.55).and(up.greaterThan(mid.sub(1.4))).and(r.lessThan(0.55)), () => {
            detail.assign(glassColour)
            glass.assign(1)
          })
        }).ElseIf(face.greaterThan(2.5), () => {
          // The west front: an arched door and a rose window in the gable.
          const cu = along.sub(L.mul(0.5))
          const r = length(vec2(cu, max(floorUp.sub(2.2), 0)))
          If(floorUp.greaterThan(0).and(r.lessThan(0.9)), () => {
            detail.assign(door)
          }).ElseIf(floorUp.greaterThan(0).and(r.lessThan(1.1)), () => {
            detail.assign(frameStone)
          })
          const rose = length(vec2(cu, up.sub(H.add(1.6))))
          If(rose.lessThan(0.7), () => {
            If(rose.lessThan(0.55), () => {
              detail.assign(glassColour)
              glass.assign(1)
            }).Else(() => {
              detail.assign(frameStone)
            })
          })
        })
      })
      If(isTower, () => {
        detail.assign(col)
        glass.assign(0)
        const cu = along.sub(L.mul(0.5))
        const bw = min(0.7, L.mul(0.18))
        const bell = abs(cu).lessThan(bw).and(fromTop.greaterThan(1)).and(fromTop.lessThan(3.6))
          .and(fromTop.greaterThan(bw.add(1)).or(length(vec2(cu, bw.add(1).sub(fromTop))).lessThan(bw)))
        If(bell, () => {
          detail.assign(vec3(0.04, 0.04, 0.05))
        })
        const clock = length(vec2(cu, fromTop.sub(5.2)))
        const cr = min(0.9, L.mul(0.2))
        If(clock.lessThan(cr), () => {
          detail.assign(select(clock.greaterThan(cr.sub(0.12)), sgraffito.mul(0.6), vec3(0.95, 0.94, 0.9)))
        })
      })
      // The shade under the eaves.
      If(fromTop.greaterThan(0).and(fromTop.lessThan(0.3)), () => {
        detail.mulAssign(0.8)
      })
      // From afar, where single windows are under a pixel: rows of windows read as darker bands
      // by the share of the wall they cover, the eaves cast a soft shade and the foot is greyer.
      const rowBand = houseWindows.and(skip.lessThan(0.5).or(isEngadin)).and(fromTop.greaterThan(0)).and(sill.greaterThan(plinth.add(0.7))).and(v.greaterThan(0)).and(v.lessThan(wh))
      const cover = clamp(ww.add(select(isEngadin, float(0.5), float(0.25))).div(sp), 0, 0.9).mul(select(isEngadin, float(1 - SKIP), float(1)))
      far.assign(mix(far, glassColour.mul(1.6), select(rowBand, cover.mul(0.75), float(0))))
      far.mulAssign(mix(float(0.7), float(1), smoothstep(0, 0.9, fromTop)))
      far.mulAssign(mix(float(0.86), float(1), smoothstep(0, 1.2, up)))
      out.assign(mix(far, detail, near))
      out.assign(mix(out, far, float(1).sub(fine).mul(0.35).mul(select(stoneWall.or(timber), float(1), float(0)))))
      glass.mulAssign(near)
    })
    const snow = snowOn(frame, vNormal.y)
    return mix(out.mul(wallBrush.value.mul(float(1).sub(glass)).add(1)), linear(palette.snow), snow)
  })()
  material.emissiveNode = glassSky(frame, normalize(vNormal), glass)
  return { material, dispose: () => material.dispose() }
}

/**
 * Roofs on the unit prism: ridge along x at y 1, eaves at y 0, with fascia
 * and soffit below. A hip pulls the ridge in and shows the end triangles.
 * Double-sided, because the open gable ends show the underside of the slopes.
 */
export function createRoofMaterial(options: PlacedOptions): MaterialHandle<GouacheMaterial> {
  const { frame } = options
  const material = gouache(frame, 'building-roofs', DoubleSide)
  const instance = placedInstance()
  const roof = attribute<'vec4'>(ROOF_ATTRIBUTE, 'vec4')
  const end = attribute<'float'>(ROOF_END_ATTRIBUTE, 'float')
  const base = attribute<'vec3'>(COLOR_ATTRIBUTE, 'vec3')
  const hip = roof.z
  const p = positionGeometry
  const pulled = vec3(p.x.mul(mix(float(1), float(1).sub(hip), step(0.99, p.y))), p.y, p.z)
  // Gable roofs leave their ends open for the wall gables; the end triangles are only drawn under a hip.
  const local = mix(pulled, vec3(0), step(0.5, end).mul(step(hip, 0.01)))
  place(material, instance, local, options)
  const endNormal = normalize(vec3(sign(p.x), hip.mul(0.5), 0))
  const vNormal = varying(instance.normal(mix(normalGeometry, endNormal, step(0.5, end))))
  const vP = varying(local)
  const vS = varying(instance.size.xyz)
  const vRoof = varying(roof)
  const vBase = varying(base)
  const roofBrush = brushMark(frame, positionWorld, normalize(vNormal))
  material.normalNode = toView(normalize(vNormal.add(roofBrush.tilt))).mul(faceDirection)

  material.colorNode = Fn(() => {
    const P = vP
    const S = vS
    const kind = floor(vRoof.x.add(0.5)).toVar()
    const seed = vRoof.y.toVar()
    const base = vBase.toVar()
    const X = P.x.mul(S.x).add(seed.mul(50)).toVar()
    const s = float(1).sub(P.y).mul(length(vec2(S.z.mul(0.5), S.y))).toVar()
    const col = base.toVar()
    If(P.y.lessThan(0.001), () => {
      // Fascia board and the larch soffit under the eaves.
      col.assign(select(P.y.greaterThan(-0.05), base.mul(0.6), linear(palette.larchTimber)))
    }).Else(() => {
      // One or two tones: slate grey or terracotta, the courses alternating a little, a shade at the eaves and light at the ridge.
      const warm = kind.greaterThan(3.5).and(kind.lessThan(4.5)).or(base.x.greaterThan(base.y.mul(1.25)))
      const painted = pullToward(base, select(warm, COLOURS.roofTerracotta, COLOURS.roofSlate), LOOK.roofPull)
      const course = floor(s.div(0.5).add(masonryHash(vec2(floor(X.div(3)), seed))))
      const second = mod(course, 2).mul(LOOK.roofSecondTone)
      const weather = painted.mul(seed.mul(0.1).add(0.92)).mul(float(1).sub(second))
      const edge = mix(float(0.78), float(1), smoothstep(0.02, 0.14, P.y))
      const ridge = mix(float(1), float(1.06), smoothstep(0.9, 0.99, P.y))
      col.assign(weather.mul(edge).mul(ridge))
    })
    const snow = snowOn(frame, vNormal.y).mul(step(0.001, P.y))
    const wet = wetShare(frame, vNormal.y)
    return mix(wetColour(col.mul(roofBrush.value.add(1)), wet), linear(palette.snow), snow)
  })()
  return { material, dispose: () => material.dispose() }
}

/** Chimneys: a rendered shaft under a flat stone cap, sooted at the top. */
export function createChimneyMaterial(options: PlacedOptions): MaterialHandle<GouacheMaterial> {
  const { frame } = options
  const material = gouache(frame, 'building-chimneys')
  const instance = placedInstance()
  const base = attribute<'vec3'>(COLOR_ATTRIBUTE, 'vec3')
  place(material, instance, positionGeometry, options)
  const vNormal = varying(instance.normal(normalGeometry))
  material.normalNode = toView(vNormal)
  const y = varying(positionGeometry.y)
  const soot = smoothstep(0.7, 0.95, y).mul(0.45)
  const cap = step(0.9, y)
  const colour = mix(mix(varying(base), vec3(0.08, 0.075, 0.07), soot), linear(palette.stoneFrame).mul(0.8), cap)
  material.colorNode = mix(colour, linear(palette.snow), snowOn(frame, vNormal.y))
  return { material, dispose: () => material.dispose() }
}

/** Larch balconies: a slab and a railing of upright slats. */
export function createBalconyMaterial(options: PlacedOptions): MaterialHandle<GouacheMaterial> {
  const { frame } = options
  const material = gouache(frame, 'building-balconies')
  const instance = placedInstance()
  const base = attribute<'vec3'>(COLOR_ATTRIBUTE, 'vec3')
  place(material, instance, positionGeometry, options)
  const vNormal = varying(instance.normal(normalGeometry))
  material.normalNode = toView(vNormal)
  const y = varying(positionGeometry.y)
  const slat = fract(positionWorld.x.add(positionWorld.z).div(0.14))
  const railing = step(0.14, y).mul(step(slat, 0.35))
  const colour = varying(base).mul(mix(float(1), float(0.62), railing))
  material.colorNode = mix(colour, linear(palette.snow), snowOn(frame, vNormal.y))
  return { material, dispose: () => material.dispose() }
}

export interface LitWindowOptions {
  frame: FrameUniforms
  eye: UniformNode<'vec3', Vector3>
  reach: number
  /** World size of a pixel one metre from the camera; a window never covers fewer than `minPixels` of them. */
  pixel: number
  minPixels: number
  /** As `PlacedOptions.cut`: inside it the near models draw their own lit windows. */
  cut?: UniformNode<'float', number>
}

/**
 * Windows lit at night, one quad a few centimetres in front of a drawn
 * window, facing out along the model's +z, painted as one warm glow with
 * its glazing bars. Far away the quad grows so a village still shows its
 * lights.
 */
export function createLitWindowMaterial(options: LitWindowOptions): MaterialHandle<MeshBasicNodeMaterial> {
  const { frame } = options
  const material = new MeshBasicNodeMaterial()
  material.name = 'building-windows'
  const instance = placedInstance()
  const p = positionGeometry
  const distance = length(cameraPosition.sub(instance.place.xyz))
  const grow = max(float(1), distance.mul(options.pixel * options.minPixels).div(max(instance.size.x, 1e-3)))
  const world = instance.world(vec3(p.x.mul(grow), p.y.mul(grow), p.z))
  material.positionNode = foldHidden(instance, world, instance.within(options.eye, options.reach).mul(farFrom(options.eye, options.cut)))
  keepMotion(material)

  const seed = varying(fract(instance.place.x.mul(0.137).add(instance.place.z.mul(0.071))))
  const vGrow = varying(grow)

  material.colorNode = Fn(() => {
    // A painted lit pane: one warm tone, a little brighter low in the middle where the lamp shows, and the glazing bars near.
    const st = uv()
    const warm = linear(palette.litWindow).mul(vec3(1, 0.93, 0.8).mul(seed.sub(0.5).mul(0.2).add(1)))
    const lamp = float(1).sub(length(st.sub(vec2(0.5, 0.4))).mul(0.5))
    const bars = max(step(abs(st.x.sub(0.5)), 0.03), step(abs(st.y.sub(0.55)), 0.03)).mul(float(1).sub(smoothstep(1.2, 2.5, vGrow)))
    return warm.mul(lamp).mul(float(1).sub(bars.mul(0.6))).mul(litWindowGlow(frame, seed).mul(LOOK.windowGlow))
  })()
  return { material, dispose: () => material.dispose() }
}

/**
 * Far village lights: one warm point per few houses, a few pixels across
 * whatever the distance, shown past `near` metres where the lit windows stop
 * and lit by the night. For a `Sprite` with `count` instances whose
 * positions and strengths are the given instanced attributes.
 */
export function createVillageLightMaterial(frame: FrameUniforms, positions: Node<'vec3'>, strengths: Node<'float'>, near: number): MaterialHandle<SpriteNodeMaterial> {
  const material = new SpriteNodeMaterial()
  material.name = 'village-lights'
  material.transparent = true
  material.depthWrite = false
  material.blending = AdditiveBlending
  const distance = length(cameraPosition.sub(positions))
  material.positionNode = positions
  keepMotion(material)
  // About three pixels at 1080p and the 60 degree lens, at any distance.
  material.scaleNode = vec2(distance.mul(0.00107 * 3))
  const shown = frame.windowLight.mul(strengths).mul(smoothstep(near * 0.9, near * 1.1, distance))
  material.colorNode = Fn(() => {
    const round = float(1).sub(smoothstep(0.2, 0.5, length(uv().sub(0.5))))
    return vec4(linear(palette.litWindow).mul(shown.mul(round).mul(3)), 1)
  })()
  return { material, dispose: () => material.dispose() }
}
