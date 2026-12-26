/**
 * The volumetric clouds as a density field in world space, read by the
 * clouds pass for the march, the light toward the sun and the shadow map.
 * The weather sets the layer (`sky/cloud-layer.ts`); the field drifts with
 * the wind and its shape noise rises slowly, so clouds grow and dissolve.
 *
 * Where clouds stand comes from a coverage noise at the scale of whole
 * clouds; how tall each one heaps comes from how strongly it is covered, so
 * cumulus are domes of different heights with flat bases. The shape noise
 * carves the lumps into a few large masses, and a finer noise softens the
 * edges, wispy near the base and billowy near the top. High summits round
 * the eye gather cloud, trailing a little downwind.
 */
import { Fn, If, clamp, float, max, mix, smoothstep, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { CLOUD_TILES } from '../sky/cloud-layer'
import { CLOUD_PEAKS } from '../sky/cloud-peaks'
import { AIR_LOOK } from '../painterly/look/air'
import type { FrameUniforms } from './frame-uniforms'

const look = AIR_LOOK.clouds

/** `x` from `low` to 1 mapped to 0 to 1, clamped. */
function remap(x: Node<'float'>, low: Node<'float'>): Node<'float'> {
  return clamp(x.sub(low).div(float(1).sub(low)), 0, 1)
}

export interface CloudField {
  /** Height in the layer, 0 at the bases to 1 at the highest tops, for world Y `y`; not clamped. */
  heightIn(y: Node<'float'>): Node<'float'>
  /** 0 to 1 density at world point `p` with the frayed edges, for the view march. */
  density: (p: Node<'vec3'>) => Node<'float'>
  /** The same without the edge noise: one texture read less, for the light march and the shadow map. */
  coarse: (p: Node<'vec3'>) => Node<'float'>
}

export function cloudField(u: FrameUniforms): CloudField {
  const heightIn = (y: Node<'float'>) => y.sub(u.cloudBaseY).div(u.cloudTopY.sub(u.cloudBaseY))

  /** 0 to 1: how much a cloud is allowed at `p`, before the shape noise carves it. */
  const envelope = Fn(([p]: [Node<'vec3'>]) => {
    const h = heightIn(p.y)
    const hClamped = clamp(h, 0, 1)
    // Wind shear tilts tall Alpine cumulus turrets downwind with altitude.
    const wind = vec2(u.windDirection)
    const shear = wind.mul(hClamped.mul(hClamped).mul(480))
    const drifted = p.xz.sub(u.cloudDrift.xy).sub(shear)
    // The coverage noise changes slowly too, on the same rise as the shape.
    const cover = u.cloudNoise.sample(vec3(drifted.x, u.cloudDrift.z.mul(0.25), drifted.y).div(CLOUD_TILES.coverage))
    // Combine broad coverage with medium breakup so clouds form irregular Alpine banks rather than uniform blobs.
    const even = clamp(cover.r.mul(0.42).add(cover.b.mul(0.38)).add(cover.g.mul(0.2)).sub(0.37).div(0.39), 0, 1)
    const threshold = float(1).sub(u.cloudCoverage)
    const local = smoothstep(threshold, threshold.add(look.coverSoft), even).toVar()
    // Clouds caught on the summits, stretched downwind as Alpine foehn banners.
    const trail = wind.mul(look.peakRadius * look.peakTrail)
    for (let k = 0; k < CLOUD_PEAKS; k++) {
      const peak = u.cloudPeaks.element(k)
      const rel = p.xz.sub(peak.xz).sub(trail)
      const along = rel.dot(wind)
      const across = rel.sub(wind.mul(along)).length()
      const stretched = vec2(along.mul(0.55), across).length()
      const near = float(1).sub(smoothstep(look.peakRadius * 0.22, look.peakRadius, stretched))
      local.assign(max(local, near.mul(peak.w).mul(look.peakCover)))
    }
    // Storm cells gather on the coarsest cells, so towers stand apart with clear air between.
    const cell = smoothstep(0.52, 0.66, cover.g)
    local.assign(mix(local, cell.mul(smoothstep(0.1, 0.4, u.cloudCoverage)), u.cloudTowers))
    // Heaped Alpine cumulus: flat condensation base, varied turret heights from low wisps to tall congestus towers.
    const turret = mix(float(0.6), float(1.28), cover.g)
    const top = clamp(mix(0.22, 1, local).mul(turret), 0.16, 1)
    // Slight inward taper near the top creates terraced cauliflower turrets instead of flat ovals.
    const taper = float(1).sub(smoothstep(top.mul(0.45), top, h).mul(0.55))
    const heaped = smoothstep(0, 0.06, h).mul(float(1).sub(smoothstep(top.mul(0.35), top, h))).mul(taper)
    // A deck: a flat top, and a base that sags in broad rolls, so its underside shows lighter and darker bands.
    const sag = even.sub(0.5).mul(0.3)
    const deck = smoothstep(0, 0.18, h.add(sag)).mul(float(1).sub(smoothstep(0.65, 1, h)))
    const deckCover = mix(local, float(1), u.cloudCoverage.mul(0.85))
    // Storm tops spread out under the tropopause as anvils.
    const anvil = smoothstep(0.72, 0.9, h).mul(float(1).sub(smoothstep(0.93, 1, h))).mul(smoothstep(0.2, 0.5, cover.g)).mul(u.cloudTowers)
    const shaped = mix(local.mul(heaped), deckCover.mul(deck), u.cloudStratus)
    return clamp(max(shaped, anvil.mul(0.9)), 0, 1)
  })

  const shapeAt = Fn(([p, field]: [Node<'vec3'>, Node<'float'>]) => {
    const h = clamp(heightIn(p.y), 0, 1)
    const shear = vec2(u.windDirection).mul(h.mul(h).mul(480))
    const basePos = vec3(p.x.sub(u.cloudDrift.x).sub(shear.x), p.y.sub(u.cloudDrift.z), p.z.sub(u.cloudDrift.y).sub(shear.y))
    // Keep `coarse` to one 3D texture read so the Ultra light-march loop stays fast to compile and run.
    const shape = u.cloudNoise.sample(basePos.div(CLOUD_TILES.shape * 0.56))
    // Strong Worley cell channels (g, b) carve sculpted cauliflower lobes and shadowed clefts.
    const lumps = shape.r.mul(0.38).add(shape.g.mul(0.38)).add(shape.b.mul(0.24))
    // A deck is evener than a heap of cumulus.
    const lumpy = mix(lumps, lumps.mul(0.45).add(0.55), u.cloudStratus)
    return remap(lumpy, float(1).sub(field)).mul(look.coreGain).min(1).mul(smoothstep(0, 0.14, field))
  })

  const coarse = Fn(([p]: [Node<'vec3'>]) => {
    const field = envelope(p).toVar()
    const out = float(0).toVar()
    // The shape noise only where a cloud may stand; most of a clear sky's samples stop here.
    If(field.greaterThan(0.001), () => {
      out.assign(shapeAt(p, field))
    })
    return out
  })

  const density = Fn(([p]: [Node<'vec3'>]) => {
    const body = coarse(p).toVar()
    const out = float(0).toVar()
    // Two-octave billow and wisp carving only where a cloud exists.
    If(body.greaterThan(0.001), () => {
      const h = clamp(heightIn(p.y), 0, 1)
      const moved = vec3(p.x.sub(u.cloudDrift.x.mul(1.3)), p.y.sub(u.cloudDrift.z.mul(2)), p.z.sub(u.cloudDrift.y.mul(1.3)))
      const edge1 = u.cloudNoise.sample(moved.div(CLOUD_TILES.detail))
      const edge2 = u.cloudNoise.sample(moved.div(CLOUD_TILES.detail * 0.42).add(vec3(0.37, 0.19, 0.61)))
      const billow = edge1.a.mul(0.5).add(edge1.b.mul(0.5))
      const wisp = edge2.a.mul(0.65).add(edge2.b.mul(0.35))
      const fine = billow.mul(0.62).add(wisp.mul(0.38))
      // Wispy frayed undersides, crisp ragged cauliflower billows toward the tops.
      const fray = mix(float(1).sub(fine), fine, smoothstep(0.08, 0.48, h))
      const edgeBoost = mix(float(1.15), float(0.75), body)
      out.assign(remap(body, fray.mul(look.edgeErosion).mul(edgeBoost)))
    })
    return out
  })

  return { heightIn, density: (p) => density(p), coarse: (p) => coarse(p) }
}
