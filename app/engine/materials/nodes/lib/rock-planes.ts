/**
 * Bare rock read by its planes, the TSL side of `terrain/rock-planes.ts`:
 * cells of one flat normal each, cracks along their borders, colour by where
 * a plane faces, and strata along a tilted plane that turns from massif to
 * massif. The terrain's cliffs and the boulders share it, so a boulder reads
 * as the same stone as the face above it.
 */
import { Color } from 'three/webgpu'
import { cos, dot, float, floor, fract, If, max, min, mix, normalize, select, sin, smoothstep, sqrt, vec2, vec3, abs, cross } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { palette } from '../../../palette'
import { SURFACES_LOOK } from '../../../painterly/look/surfaces'
import {
  GULLY_FROM_CURVATURE, GULLY_SHARE, LEDGE_FROM_UP, LEDGE_LICHEN, OVERHANG_FROM_UP, OVERHANG_TINT, PLANE_FINE_EYE, PLANE_FINE_SHARE, PLANE_MAX_TAN,
  PLANE_LOOSE, PLANE_RELIEF_CURVATURE, PLANE_STEEP_UP, STRATA_DIP_DEGREES, STRATA_TURNS,
} from '../../../terrain/rock-planes'
import { lookColours, lookNumbers } from './look-uniforms'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

const ROCK = lookNumbers(SURFACES_LOOK.rock)
const COLOURS = lookColours(SURFACES_LOOK.colours)
const TAU = Math.PI * 2
const LUMINANCE = vec3(0.2126, 0.7152, 0.0722)
/** Seed points sit inside this middle share of their cell, so no plane is a sliver. */
const JITTER = 0.7

function hash1(x: Float): Float {
  const p = fract(x.mul(0.1031)).toVar()
  p.mulAssign(p.add(33.33))
  p.mulAssign(p.add(p))
  return fract(p)
}

function hash2(cell: Vec2): Vec2 {
  const p3 = fract(vec3(cell.x, cell.y, cell.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar()
  p3.addAssign(dot(p3, p3.yzx.add(33.33)))
  return fract(p3.xx.add(p3.yz).mul(p3.zy))
}

/** The nearest seed's cell, and the distance to the nearest border in cell widths (half the gap between the two nearest seeds). */
function voronoi(q: Vec2): { cell: Vec2; edge: Float } {
  const base = floor(q).toVar()
  const f = q.sub(base).toVar()
  const best = float(8).toVar()
  const second = float(8).toVar()
  const cell = vec2(0).toVar()
  for (let y = -1; y <= 1; y++) {
    for (let x = -1; x <= 1; x++) {
      const o = vec2(x, y)
      const d = o.add(hash2(base.add(o)).mul(JITTER).add((1 - JITTER) / 2)).sub(f)
      const dd = dot(d, d).toVar()
      const closer = dd.lessThan(best)
      second.assign(select(closer, best, min(second, dd)))
      cell.assign(select(closer, base.add(o), cell))
      best.assign(min(best, dd))
    }
  }
  return { cell, edge: sqrt(second).sub(sqrt(best)).mul(0.5) }
}

export interface RockPlanes {
  /** World-space turn to add to the true normal, perpendicular to it, at most `PLANE_MAX_TAN` long. */
  tilt: Vec3
  /** 0 to 1: how far into a crack between planes the fragment is. */
  crack: Float
}

/** The unit normal of the strata planes from the look noise read at `STRATA_NOISE_METRES` a tile: g sets the dip, a the direction. */
export function strataNormal(broad: Node<'vec4'>): Vec3 {
  const dip = mix(STRATA_DIP_DEGREES[0], STRATA_DIP_DEGREES[1], broad.g).mul(Math.PI / 180)
  const azimuth = broad.a.mul(STRATA_TURNS * TAU)
  return vec3(sin(dip).mul(cos(azimuth)), cos(dip), sin(dip).mul(sin(azimuth)))
}

/**
 * The plane cell under a fragment of terrain rock. Cells are round, laid on
 * the world plane the normal faces most (`planeCoords`), and only steep rock
 * that is not loose stone is cut into them (`planeShare`); gentle ground
 * keeps its true normal. A cell differs from its neighbours only by its
 * normal.
 *
 * @param position World position, metres.
 * @param normal True unit normal.
 * @param curvature The terrain's curvature channel, 0.5 flat: smooth faces bend less than ridges and gullies.
 * @param loose 0 to 1: the loose stone cover (scree, gravel, moraine) at the fragment.
 * @param footprint Metres a pixel covers: the cracks fade as it grows.
 * @param eye Metres from the eye: the small planes show only near.
 */
export function rockPlanes(position: Vec3, normal: Vec3, curvature: Float, loose: Float, footprint: Float, eye: Float): RockPlanes {
  const a = abs(normal)
  const onX = a.x.greaterThan(a.y).and(a.x.greaterThan(a.z))
  const onZ = a.z.greaterThan(a.y).and(a.z.greaterThanEqual(a.x))
  const plane = select(onX, position.zy, select(onZ, position.xy, position.xz)).toVar()
  const along = normalize(vec3(normal.z.add(1e-4), 0, normal.x.negate())).toVar()
  const upFace = cross(normal, along).toVar()
  const relief = smoothstep(PLANE_RELIEF_CURVATURE[0], PLANE_RELIEF_CURVATURE[1], abs(curvature.sub(0.5)))
  const share = float(1).sub(smoothstep(PLANE_STEEP_UP[1], PLANE_STEEP_UP[0], normal.y)).mul(float(1).sub(smoothstep(PLANE_LOOSE[0], PLANE_LOOSE[1], loose))).toVar()
  const bend = ROCK.planeBend.mul(mix(ROCK.planeBendSmooth, float(1), relief)).mul(share).toVar()
  const part = (h: Vec2, amount: Float | number): Vec3 => {
    const turn = h.x.mul(TAU)
    return along.mul(cos(turn)).add(upFace.mul(sin(turn))).mul(h.y.mul(0.65).add(0.35).mul(amount).mul(bend).mul(PLANE_MAX_TAN))
  }

  const bigMetres = SURFACES_LOOK.rock.planeMetres
  const big = voronoi(plane.div(bigMetres))
  const tilt = part(hash2(big.cell), 1).toVar()
  const crackWidth = max(footprint.mul(1.5), 0.25).toVar()
  const crack = float(1).sub(smoothstep(float(0), max(crackWidth, 1e-4), big.edge.mul(bigMetres))).toVar()

  const fineShown = float(1).sub(smoothstep(PLANE_FINE_EYE[0], PLANE_FINE_EYE[1], eye)).toVar()
  If(fineShown.greaterThan(0), () => {
    const fineMetres = SURFACES_LOOK.rock.planeFineMetres
    const fine = voronoi(plane.div(fineMetres))
    tilt.addAssign(part(hash2(fine.cell.add(big.cell.mul(7))), fineShown.mul(PLANE_FINE_SHARE)))
    crack.assign(max(crack, float(1).sub(smoothstep(float(0), max(crackWidth, 1e-4), fine.edge.mul(fineMetres))).mul(fineShown).mul(0.6)))
  })
  const length = sqrt(dot(tilt, tilt))
  return {
    tilt: tilt.mul(min(float(1), float(PLANE_MAX_TAN).div(max(length, 1e-6)))),
    // Far off a crack on every border outlines the cells as tiles; the planes' light alone carries them there.
    crack: crack.mul(float(1).sub(smoothstep(0.4, 1.2, footprint))).mul(share),
  }
}

/** The strata's lightness multiplier at a world point: one of three close tones per band, bands along the plane `strata` (`strataNormal`). */
export function strataTone(position: Vec3, strata: Vec3): Float {
  const band = floor(dot(position, strata).div(ROCK.strataMetres))
  const h = hash1(band.add(0.5))
  const step = select(h.lessThan(0.34), float(-1), select(h.lessThan(0.67), float(0), float(1)))
  return step.mul(ROCK.strataTone).add(1)
}

const GRASS = (() => {
  const c = new Color(palette.rockMoss)
  return vec3(c.r, c.g, c.b)
})()

/**
 * The rock colour a plane shows from where it faces, in a few value steps:
 * ledges light and warm, under snow above the snow line and grass or lichen
 * below it; walls `wall`; overhangs and gully walls darker and bluer.
 *
 * @param up The plane normal's y.
 * @param curvature The terrain's curvature channel, 0.5 flat, toward 0 in gullies; 0.5 where there is none.
 * @param elevation Metres above sea level.
 * @param snowLine The snow line, metres above sea level.
 * @param patch 0 to 1, the look noise at a few metres: which ledges carry snow, grass or lichen.
 */
export function facedColour(wall: Vec3, up: Float, curvature: Float, elevation: Float, snowLine: Float, patch: Float): Vec3 {
  const gully = float(1).sub(smoothstep(GULLY_FROM_CURVATURE[1], GULLY_FROM_CURVATURE[0], curvature))
  const ledge = smoothstep(LEDGE_FROM_UP[0], LEDGE_FROM_UP[1], up)
  const overhang = max(float(1).sub(smoothstep(OVERHANG_FROM_UP[1], OVERHANG_FROM_UP[0], up)), gully.mul(GULLY_SHARE))
  const lift = elevation.add(patch.sub(0.5).mul(120))
  const snowShare = smoothstep(snowLine.sub(20), snowLine.add(20), lift)
  const grassShare = float(1).sub(smoothstep(ROCK.ledgeGrassTo.sub(80), ROCK.ledgeGrassTo.add(80), lift))
  const covered = ROCK.ledgeCover.mul(smoothstep(0.38, 0.46, patch))
  const lit = mix(wall, COLOURS.lichen, ROCK.ledgeWarmth).mul(ROCK.ledgeValue)
  // Grass and lichen take the bare ledge's value, so a ledge changes hue under them but stays one light step.
  const growth = mix(mix(wall, COLOURS.lichen, LEDGE_LICHEN), GRASS, grassShare)
  const matched = growth.mul(dot(lit, LUMINANCE).div(max(dot(growth, LUMINANCE), 1e-4)))
  const cover = mix(matched, COLOURS.snow, snowShare)
  const top = mix(lit, cover, covered)
  const under = wall.mul(ROCK.overhangValue).mul(vec3(...OVERHANG_TINT).mul(ROCK.overhangCool).add(1))
  return mix(mix(wall, top, ledge), under, overhang)
}
