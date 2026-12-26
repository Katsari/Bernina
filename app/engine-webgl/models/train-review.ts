import { BufferAttribute, Group, Mesh, type BufferGeometry, type Material } from 'three'
import { addOutline, createToonMaterial } from '../materials'
import { PANTOGRAPH_AT } from '../../engine/train/cars'
import { buildLegacyCarGeometries } from '../train/legacy-geometries'
import { BODY_ABOVE_WHEEL, CAR_GAP, CONSIST_LENGTH, PANTOGRAPH_ABOVE_FLOOR, RAIL_TOP, REVIEW_CONSIST } from './consist'
import { disposeModel, loadModel } from './index'

// The train runs along z, y up, centred on the origin.

const TILE_LENGTH = 8

const TRACK_OVERRUN = 10

const REVIEW = REVIEW_CONSIST
const GAP = CAR_GAP
const PANTOGRAPH_BASE = PANTOGRAPH_ABOVE_FLOOR

export interface Consist {
  group: Group
  dispose(): void
}

function withState(geometry: BufferGeometry, lamps: number): BufferGeometry {
  const copy = geometry.clone()
  copy.deleteAttribute('aInstanceState')
  const count = copy.getAttribute('position').count
  const state = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) state[i * 2] = lamps
  copy.setAttribute('aInstanceState', new BufferAttribute(state, 2))
  return copy
}

export async function createConsist(): Promise<Consist> {
  const group = new Group()
  group.name = 'train-consist'
  const cars = buildLegacyCarGeometries()
  const materials: Material[] = []
  const geometries: BufferGeometry[] = []
  // Plain vertex-coloured paint: the train's own material draws only in the WebGPU engine.
  const material = (_wheels: boolean, model: string | null) => {
    const m = createToonMaterial({ vertexColors: true, noise: 0.03, name: `review-${model ?? 'part'}` })
    materials.push(m)
    return m
  }
  const bodyY = RAIL_TOP + BODY_ABOVE_WHEEL
  REVIEW.cars.forEach((car, c) => {
    const centre = (car.front + car.rear) / 2
    const lamps = c === 0 ? 1 : c === REVIEW.cars.length - 1 && car.reversed ? -1 : 0
    const geometry = withState(cars.near[car.model]!, lamps)
    geometries.push(geometry)
    const mesh = new Mesh(geometry, material(false, `car-${car.model}`))
    mesh.position.set(0, bodyY, centre)
    if (car.reversed) mesh.rotation.y = Math.PI
    addOutline(mesh, 0.03)
    group.add(mesh)
    for (const z of [car.front, car.rear]) {
      const bogie = withState(cars.bogie, 0)
      geometries.push(bogie)
      const b = new Mesh(bogie, material(true, 'bogie'))
      b.position.set(0, RAIL_TOP, z)
      group.add(b)
    }
    if (car.pantograph) {
      const pantograph = withState(cars.pantograph, 0)
      geometries.push(pantograph)
      const p = new Mesh(pantograph, material(false, 'pantograph'))
      p.position.set(0, bodyY + PANTOGRAPH_BASE, centre + (car.reversed ? -PANTOGRAPH_AT : PANTOGRAPH_AT))
      group.add(p)
    }
    if (c > 0) {
      const gangway = withState(cars.gangway, 0)
      geometries.push(gangway)
      const g = new Mesh(gangway, material(false, 'gangway'))
      const front = centre + car.length / 2
      g.position.set(0, bodyY, front + GAP / 2)
      g.scale.set(1, 1, GAP + 0.24)
      group.add(g)
    }
  })
  for (const g of [...cars.near, ...cars.far, ...cars.hulls, cars.bogie, cars.pantograph, cars.gangway]) g.dispose()

  const tile = await loadModel('/models/track/track-tile.glb')
  const tiles = Math.ceil((CONSIST_LENGTH + 2 * TRACK_OVERRUN) / TILE_LENGTH)
  const start = -(tiles * TILE_LENGTH) / 2 + TILE_LENGTH / 2
  const track = new Group()
  // The review camera fits the train, not the track under it.
  track.userData.framing = false
  for (let i = 0; i < tiles; i++) {
    const node = i === 0 ? tile : tile.clone(true)
    node.position.set(0, 0, start + i * TILE_LENGTH)
    track.add(node)
  }
  group.add(track)

  return {
    group,
    dispose(): void {
      for (const g of geometries) g.dispose()
      for (const m of materials) m.dispose()
      disposeModel(tile)
      group.clear()
      group.removeFromParent()
    },
  }
}
