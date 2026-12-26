/**
 * swissALTI3D detail patch checks, run from `terrain.test.ts`. The patch shader's fade is
 * `DetailField.fadeAt` in GLSL, so the drawn heights here apply `fadeAt` the same way.
 */
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { MeshBasicMaterial } from 'three'
import { LocalChunkBuilder } from '../../app/engine/terrain/builder'
import { createDetailInputs, DetailLayer, shapedPixels } from '../../app/engine/systems/terrain/detail'
import { DETAIL_STEPS } from '../../app/engine/terrain/detail-build'
import type { DetailIndex } from '../../app/engine/terrain/detail-field'
import { MIN_CLEARANCE, type FetchBytes } from '../../app/engine/terrain/heightfield'
import type { WorldData } from '../../app/engine/world-data'

type Check = (label: string, ok: boolean, detail?: string) => void

/** Largest gap allowed where two drawn surfaces meet, in metres. */
const SEAM = 0.3

export async function checkDetail(
  data: WorldData,
  fetchBytes: FetchBytes,
  check: Check,
  next: () => number,
): Promise<void> {
  const field = data.field
  const index = JSON.parse(readFileSync('public/data/detail/index.json', 'utf8')) as DetailIndex
  const builder = new LocalChunkBuilder(field, { forest: data.forest, glacier: data.glacier }, { x: -0.45, y: 0.8, z: 0.35 })
  const shore = data.shore
  builder.detailShape(
    shapedPixels(field.size, [...data.corridor.tiles, ...shore.lakes, ...shore.rivers], [...shore.fixed, ...shore.channel]),
  )
  const layer = new DetailLayer(field, builder, index, fetchBytes, createDetailInputs(field), new MeshBasicMaterial(), () => {})
  layer.setQuality('high')
  const detail = layer.field
  const tp = index.tilePixels
  const n = index.perPixel
  const grid = index.grid

  function coarse(x: number, z: number): number {
    field.detail = null
    const h = field.sampleHeight(x, z)
    field.detail = detail
    return h
  }

  function vertex(pos: ArrayLike<number>, relief: ArrayLike<number>, centre: Vector3, v: number, tr: number, tc: number, out: number[]): void {
    const x = pos[v * 3]! + centre.x
    const z = pos[v * 3 + 2]! + centre.z
    out[0] = x
    out[1] = pos[v * 3 + 1]! - relief[v]! * (1 - detail.fadeAt(field.pixelX(x), field.pixelZ(z), tr, tc))
    out[2] = z
  }

  const a = [0, 0, 0]
  const b = [0, 0, 0]
  const c = [0, 0, 0]
  function drawnPatch(tr: number, tc: number, x: number, z: number): number | null {
    const patch = layer.patchAt(tr, tc)
    if (!patch) return null
    const pos = patch.geometry.getAttribute('position').array
    const relief = patch.geometry.getAttribute('detailRelief').array
    const step = DETAIL_STEPS[patch.level]!
    const quads = (tp * n) / step
    const k = Math.min(Math.max(Math.floor(((field.pixelX(x) - tc * tp) * n) / step), 0), quads - 1)
    const l = Math.min(Math.max(Math.floor(((field.pixelZ(z) - tr * tp) * n) / step), 0), quads - 1)
    for (let f = 0; f < 2; f++) {
      const face = (l * quads + k) * 2 + f
      vertex(pos, relief, patch.centre, face * 3, tr, tc, a)
      vertex(pos, relief, patch.centre, face * 3 + 1, tr, tc, b)
      vertex(pos, relief, patch.centre, face * 3 + 2, tr, tc, c)
      const det = (b[2]! - c[2]!) * (a[0]! - c[0]!) + (c[0]! - b[0]!) * (a[2]! - c[2]!)
      const wa = ((b[2]! - c[2]!) * (x - c[0]!) + (c[0]! - b[0]!) * (z - c[2]!)) / det
      const wb = ((c[2]! - a[2]!) * (x - c[0]!) + (a[0]! - c[0]!) * (z - c[2]!)) / det
      const wc = 1 - wa - wb
      if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) return wa * a[1]! + wb * b[1]! + wc * c[1]!
    }
    return null
  }

  /** The drawn surface at (x, z): a patch at either spacing, or the coarse terrain. */
  function drawn(x: number, z: number): number | null {
    const tc = Math.floor(field.pixelX(x) / tp)
    const tr = Math.floor(field.pixelZ(z) / tp)
    return layer.patchAt(tr, tc) ? drawnPatch(tr, tc, x, z) : coarse(x, z)
  }

  const stations = new Map(data.line.stations.map((s) => [s.name, s]))
  const spiral = (index as unknown as { corridor: { brusioSpiralCentreWorld: [number, number] } }).corridor.brusioSpiralCentreWorld
  const places: [string, number, number][] = []
  for (const name of ['Alp Grüm', 'Cavaglia', 'Poschiavo', 'Ospizio Bernina']) {
    const s = stations.get(name)
    if (!s) throw new Error(`no station ${name}`)
    places.push([name, s.world[0], s.world[2]])
  }
  places.push(['Brusio spiral', spiral[0], spiral[1]])

  const point = { x: 0, y: 0, z: 0 }
  let worstSample = 0
  let worstClamp = Infinity
  let steps = 0
  let checked = 0
  for (const [name, x, z] of places) {
    const camera = new Vector3(x, coarse(x, z) + 40, z)
    let settled = false
    for (let iteration = 0; iteration < 2000 && !settled; iteration++) {
      layer.update(camera)
      await new Promise((resolve) => setImmediate(resolve))
      while (layer.frame()) {
        steps++
        for (let k = 0; k < 150; k++) {
          const angle = next() * Math.PI * 2
          const r = Math.sqrt(next()) * 900
          const px = x + Math.cos(angle) * r
          const pz = z + Math.sin(angle) * r
          const surface = drawn(px, pz)
          if (surface === null) continue
          checked++
          worstSample = Math.max(worstSample, Math.abs(field.sampleHeight(px, pz) - surface))
          point.x = px
          point.z = pz
          point.y = surface - 3 + next() * 4
          field.clampAboveTerrain(point)
          worstClamp = Math.min(worstClamp, point.y - surface)
        }
      }
      settled = layer.settled()
    }
    const stats = layer.stats()
    check(`${name}: detail patches settle`, settled && Number(stats.detailFull) > 0, `${stats.detailFull} full, ${stats.detailHalf} half, ${stats.detailTriangles} triangles`)

    let seam = 0
    let edges = 0
    const v = [0, 0, 0]
    for (let tr = 0; tr < grid; tr++) {
      for (let tc = 0; tc < grid; tc++) {
        const patch = layer.patchAt(tr, tc)
        if (!patch) continue
        const pos = patch.geometry.getAttribute('position').array
        const relief = patch.geometry.getAttribute('detailRelief').array
        const quads = (tp * n) / DETAIL_STEPS[patch.level]!
        // The grid faces come first; each grid vertex is a corner of some face.
        for (let vi = 0; vi < quads * quads * 6; vi++) {
          vertex(pos, relief, patch.centre, vi, tr, tc, v)
          const px = field.pixelX(v[0]!) - tc * tp
          const pz = field.pixelZ(v[2]!) - tr * tp
          const onX = Math.abs(px) < 1e-3 ? -1 : Math.abs(px - tp) < 1e-3 ? 1 : 0
          const onZ = Math.abs(pz) < 1e-3 ? -1 : Math.abs(pz - tp) < 1e-3 ? 1 : 0
          if (onX === 0 && onZ === 0) continue
          for (const [dr, dc] of [[onZ, 0], [0, onX], [onZ, onX]] as const) {
            if (dr === 0 && dc === 0) continue
            const other = layer.patchAt(tr + dr, tc + dc)
            const across = other ? drawnPatch(tr + dr, tc + dc, v[0]!, v[2]!) : coarse(v[0]!, v[2]!)
            if (across === null) continue
            seam = Math.max(seam, Math.abs(across - v[1]!))
            edges++
          }
        }
      }
    }
    check(`${name}: patch edges meet their neighbours within ${SEAM} m`, edges > 0 && seam < SEAM, `${edges} edge vertices, worst ${seam.toFixed(4)} m`)
  }
  check(
    'while patches stream, sampleHeight is the drawn surface',
    checked > 1000 && worstSample < 0.01,
    `${steps} patch changes, ${checked} points, worst ${worstSample.toFixed(4)} m`,
  )
  check(
    `while patches stream, the clamp keeps ${MIN_CLEARANCE} m over the drawn surface`,
    worstClamp >= MIN_CLEARANCE - 0.01,
    `least ${worstClamp.toFixed(3)} m`,
  )
  layer.dispose()
}
