/**
 * Instances read through a page table. Each draw lists the pages it shows;
 * instance `i` of the draw is slot `i % size` of page `pages[i / size]` in
 * the pool (`foliage/pages.ts`). Then the fades every foliage draw shares: rank
 * thinning with distance and the draw's distance band, decided per instance
 * so a whole instance shows or none of it does.
 */
import { clamp, float, floor, fract, instanceIndex, max, select, smoothstep, step, storage, texture, vec2, vec3 } from 'three/tsl'
import type { Node, StorageBufferAttribute, Texture, UniformNode, Vector2, Vector3, Vector4 } from 'three/webgpu'
import { WORLD } from '../../../geo'
import { RANK_STEPS } from '../../../foliage/placement'

type Float = Node<'float'>

/** The GPU copy of one pool and the page list of one draw. The system that makes them owns them. */
export interface InstancePages {
  /** Per slot: base x, y, z in world metres and the packed rank and scale; a negative w is an empty slot. */
  instances: StorageBufferAttribute
  /** Per slot: the layer's kind. */
  kinds: StorageBufferAttribute
  /** Page numbers, one per `pageSize` instances drawn. */
  pages: StorageBufferAttribute
  /** Slots in a page of this pool. */
  pageSize: number
  /** When a GPU pass culls the draw: the slots it kept, from `region` on; `pages` is then unused by the draw. */
  culled?: { slots: StorageBufferAttribute; region: number }
}

/** Distances every draw of one kind of foliage shares; the system writes them when the quality changes. */
export interface InstanceFade {
  /** Metres: full density up to here, then thinned by `keep / d`; already times the layer's density. */
  keep: UniformNode<'float', number>
  /** Metres: fade in from x to y (off when y is 0), fade out from z to w. */
  fade: UniformNode<'vec4', Vector4>
  /**
   * Metres: the `keep` of the draws this one takes over from. Inside its
   * fade-in band this draw also shows the instances their thinning drops,
   * so between them every instance under this draw's `keep` shows once.
   */
  handover?: UniformNode<'float', number>
  /**
   * Trees standing where the canopy shell is drawn drop out over `band`
   * (metres, from and to) as the shell rises, each at its own point of it;
   * the rest keep the draw's own fade.
   */
  shell?: ShellHandoff
}

export interface ShellHandoff {
  /** 1 under the shell, 0 elsewhere, red channel, over the world box with row 0 at the north edge. The system that makes it owns it. */
  forest: Texture
  /** Side of the square the map spans, centred on the world origin, metres. */
  boxMetres: number
  /** Metres, from and to (`ShellBand.trees`), written when the quality changes. */
  band: UniformNode<'vec2', Vector2>
}

export interface InstanceRead {
  base: Node<'vec3'>
  packed: Float
  kind: Float
}

export function readInstance(pages: InstancePages): InstanceRead {
  if (pages.culled) {
    // The culling pass (`systems/foliage/culling.ts`) wrote the slots this draw shows, from `region` on.
    const slot = storage(pages.culled.slots, 'uint', pages.culled.slots.count).toReadOnly().element(instanceIndex.add(pages.culled.region))
    return readSlot(pages, slot)
  }
  const list = storage(pages.pages, 'uint', pages.pages.count).toReadOnly()
  const size = pages.pageSize
  const slot = list.element(instanceIndex.div(size)).mul(size).add(instanceIndex.mod(size))
  return readSlot(pages, slot)
}

/** One slot of the pool. */
export function readSlot(pages: Pick<InstancePages, 'instances' | 'kinds'>, slot: Node<'uint'> | Node<'int'>): InstanceRead {
  const data = storage(pages.instances, 'vec4', pages.instances.count).toReadOnly().element(slot)
  const kind = storage(pages.kinds, 'float', pages.kinds.count).toReadOnly().element(slot)
  return { base: data.xyz, packed: data.w, kind }
}

export function hash2(p: Node<'vec2'>): Float {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031))
  const b = a.add(a.dot(a.yzx.add(33.33)))
  return fract(b.x.add(b.y).mul(b.z))
}

export interface InstanceLife {
  seed: Float
  distance: Float
  scale: Float
  shown: Float
  hue: Float
  age: Node<'vec2'>
}

/**
 * @param eye The viewer's position, world metres. Not `cameraPosition`,
 *   which in a shadow pass is the light's camera.
 */
export function instanceLife(read: InstanceRead, eye: UniformNode<'vec3', Vector3>, fade: InstanceFade): InstanceLife {
  const rankStep = floor(read.packed.div(4))
  const scale = read.packed.sub(rankStep.mul(4))
  const rank = rankStep.add(0.5).div(RANK_STEPS)
  const seed = hash2(read.base.xz)
  const distance = eye.distance(read.base)
  // The CPU keeps an instance while rank < keep(d), which with keep = K / d
  // is while d < K / rank. The last fifth of that distance fades it in.
  const rankFade = clamp(float(1).sub(distance.mul(rank).div(fade.keep)).mul(5), 0, 1)
  const band = fade.fade
  const fadeIn = select(band.y.greaterThan(0), smoothstep(band.x, band.y, distance), float(1))
  const fadeOut = float(1).sub(smoothstep(band.z, band.w, distance))
  const pick = fract(seed.mul(13.71).add(0.37))
  const rankPick = fract(seed.mul(29.37).add(0.71))
  let entered: Float = step(float(1).sub(pick), fadeIn)
  if (fade.handover) {
    const modelled = step(rankPick, clamp(float(1).sub(distance.mul(rank).div(fade.handover)).mul(5), 0, 1).sub(1e-4))
    entered = max(entered, float(1).sub(modelled))
  }
  let shown = step(rankPick, rankFade.sub(1e-4)).mul(entered).mul(step(pick, fadeOut.sub(1e-4))).mul(step(0, read.packed))
  if (fade.shell) {
    const { forest, boxMetres, band: shellBand } = fade.shell
    const under = step(0.5, texture(forest, read.base.xz.div(boxMetres).add(0.5)).level(float(0)).r)
    const shellPick = fract(seed.mul(41.31).add(0.13))
    shown = shown.mul(float(1).sub(under.mul(step(shellPick, smoothstep(shellBand.x, shellBand.y, distance).sub(1e-4)))))
  }
  return {
    seed,
    distance,
    scale,
    shown,
    hue: fract(seed.mul(7.31)).sub(0.5),
    age: vec2(fract(seed.mul(53.17).add(0.41)), read.base.y.add(WORLD.elevationOffset)),
  }
}
