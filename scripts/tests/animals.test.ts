// Run with `npm run test:animals`.
// Every species is placed in each of its habitats, drawn when a player looks
// at it from its hinted place, stands with its feet on the ground and keeps
// off the track, on both desktop tiers. `npm run test:start` checks a cow
// pasture and a chamois slope in the running game.
import { Vector3 } from 'three/webgpu'
import { DOG_FROM, DOG_TO, HABITATS, habitatAreas, type HabitatSpecies } from '../../app/engine/animals/habitats'
import { ANIMAL_TRACK_CLEARANCE, buildDogRoute, CHAMOIS_PER_HERD, DOG_TRACK_CLEARANCE, IBEX_PER_HERD } from '../../app/engine/animals/placement'
import { toWorld } from '../../app/engine/geo'
import { lifeRules } from '../../app/engine/life/rules'
import { LIFE_REACH } from '../../app/engine/life/tiers'
import { ANIMAL_ENTRIES, IBEX_SPOT_HABITAT, SPOTS } from '../../app/engine/missions/spots'
import type { Animals, Species } from '../../app/engine/systems/life/animals'
import { data, ground, site, standInModels, startLife } from './life-world'

/** Metres a foot may stand over or sink under the ground it is drawn on. */
const FOOT_GAP = 0.04

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const started = performance.now()
const models = await standInModels()
const summer = lifeRules({ season: 'summer', dayTime: 0.45, weather: 'clear' })
const afternoon = lifeRules({ season: 'summer', dayTime: 0.5, weather: 'clear' })
const HABITAT_KINDS: HabitatSpecies[] = ['ibex', 'chamois', 'cow', 'eagle']

function clearSight(from: Vector3, to: Vector3): boolean {
  for (let k = 1; k < 95; k++) {
    const f = k / 100
    if (from.y + (to.y - from.y) * f < ground(from.x + (to.x - from.x) * f, from.z + (to.z - from.z) * f) + 0.5) return false
  }
  return true
}

/** A flyer's view of `target` from about 70 m, 25 m above the ground, with a clear sight line; null when none of eight is clear. */
function viewOf(target: Vector3, reach = 70): Vector3 | null {
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2
    const x = target.x + Math.cos(a) * reach
    const z = target.z + Math.sin(a) * reach
    const eye = new Vector3(x, ground(x, z) + 25, z)
    if (clearSight(eye, target)) return eye
  }
  return null
}

function drawnOf(animals: Animals, species: Species): number {
  const drawn = animals.drawn()
  if (species === 'eagle') return drawn.eagles! + drawn.perched!
  return drawn[species === 'cow' ? 'cows' : species]!
}

function offTrack(x: number, z: number, clearance: number): boolean {
  return !site.track.near(x, z, clearance - 0.01)
}

for (const tier of ['high', 'ultra'] as const) {
  const p = tier
  const reach = LIFE_REACH[tier]
  const run = await startLife({ models, tier })
  const animals = run.life.animals!
  const camera = run.camera
  const far = new Vector3(0, 1e5, 0)
  const right = new Vector3(1, 0, 0)
  const step = (flyer: Vector3, rules = summer, seconds = 0.2) => {
    for (let t = 0; t < seconds; t += 0.2) {
      animals.think(flyer, right, rules, reach)
      for (let f = 0; f < 12; f++) animals.update(1 / 60, camera, reach)
    }
  }
  step(far)

  const positions = (species: Species): Vector3[] => {
    if (species === 'eagle') return animals.wild.circles.map((c) => new Vector3(c.x, c.y, c.z))
    if (species === 'cow') return animals.wild.herds.flatMap((h) => Array.from({ length: h.cows.length / 3 }, (_, k) => new Vector3(h.cows[k * 3]!, ground(h.cows[k * 3]!, h.cows[k * 3 + 1]!), h.cows[k * 3 + 1]!)))
    return animals.where(species).map((a) => new Vector3(a.x, a.y, a.z))
  }

  // Every habitat holds animals of its species, and a player there sees them.
  for (const species of HABITAT_KINDS) {
    const all = positions(species)
    const areas = habitatAreas(species)
    const empty: string[] = []
    const unseen: string[] = []
    const perHerd = species === 'ibex' ? IBEX_PER_HERD : species === 'chamois' ? CHAMOIS_PER_HERD : 1
    areas.forEach((area, k) => {
      const inside = all.filter((v) => Math.hypot(v.x - area.x, v.z - area.z) <= area.radius)
      const name = HABITATS[species][k]!.name
      if (inside.length < perHerd) {
        empty.push(`${name} ${inside.length}`)
        return
      }
      const target = inside.reduce((b, v) => (Math.hypot(v.x - area.x, v.z - area.z) < Math.hypot(b.x - area.x, b.z - area.z) ? v : b))
      const eye = species === 'eagle' ? new Vector3(target.x + 400, target.y + 30, target.z) : viewOf(target)
      if (!eye) {
        unseen.push(`${name}: no clear view`)
        return
      }
      camera.position.copy(eye)
      camera.lookAt(target)
      camera.updateMatrixWorld()
      step(eye, species === 'eagle' ? afternoon : summer, 0.4)
      if (drawnOf(animals, species) === 0) unseen.push(`${name}: none drawn`)
    })
    check(`${p}: ${species} in every habitat`, empty.length === 0, empty.join(', ') || `${all.length} over ${areas.length} habitats`)
    check(`${p}: ${species} drawn when seen from each habitat`, unseen.length === 0, unseen.join(', '))
  }

  // The dog, seen from its resting station.
  animals.setDogClock(animals.restClock(1))
  step(far)
  const dog = animals.dogPosition.clone()
  const dogEye = viewOf(dog, 40)
  if (dogEye) {
    camera.position.copy(dogEye)
    camera.lookAt(dog)
    camera.updateMatrixWorld()
  }
  step(far)
  check(`${p}: the dog drawn from ${DOG_TO}`, dogEye !== null && drawnOf(animals, 'dog') === 1)

  // Feet on the ground: look at each group from close by, and make the goats walk off.
  const gaps: string[] = []
  const worstGap = (species: Species, limit: number) => {
    let worst = 0
    for (const a of animals.where(species)) if (Math.abs(a.gap) > Math.abs(worst)) worst = a.gap
    if (Math.abs(worst) > limit) gaps.push(`${species} ${(worst * 100).toFixed(1)} cm`)
    return worst
  }
  const report: string[] = []
  for (const species of ['ibex', 'chamois'] as const) {
    for (let h = 0; h < HABITATS[species].length; h++) {
      const herd = animals[species]
      const k = h * herd.spec.perHerd
      const at = new Vector3(herd.position[k * 3]!, herd.position[k * 3 + 1]!, herd.position[k * 3 + 2]!)
      camera.position.set(at.x + 30, at.y + 20, at.z)
      camera.lookAt(at)
      camera.updateMatrixWorld()
      // Close enough that the herd walks off over its rocks.
      step(new Vector3(at.x + 5, at.y + 2, at.z), summer, 6)
    }
    report.push(`${species} ${(worstGap(species, FOOT_GAP) * 100).toFixed(1)} cm`)
  }
  for (const h of animals.wild.herds) {
    camera.position.set(h.x + 40, ground(h.x, h.z) + 30, h.z)
    camera.lookAt(h.x, ground(h.x, h.z), h.z)
    camera.updateMatrixWorld()
    step(far, summer, 1)
  }
  report.push(`cow ${(worstGap('cow', FOOT_GAP) * 100).toFixed(1)} cm`)
  report.push(`perched eagle ${(worstGap('eagle', FOOT_GAP) * 100).toFixed(1)} cm`)
  // The dog trots its whole route.
  let dogWorst = 0
  for (let t = 0; t < animals.dogPeriod; t += 2) {
    animals.setDogClock(t)
    step(far)
    if (Math.abs(animals.dogGap) > Math.abs(dogWorst)) dogWorst = animals.dogGap
  }
  if (Math.abs(dogWorst) > FOOT_GAP) gaps.push(`dog ${(dogWorst * 100).toFixed(1)} cm`)
  report.push(`dog ${(dogWorst * 100).toFixed(1)} cm`)
  check(`${p}: every foot within ${FOOT_GAP * 100} cm of the ground`, gaps.length === 0, gaps.join(', ') || `worst ${report.join(', ')}`)

  // Off the track: the placed and walked animals, and the dog beside the track, never on it.
  const onTrack: string[] = []
  for (const species of ['ibex', 'chamois', 'cow', 'eagle'] as const) {
    const list = species === 'eagle' ? animals.wild.perches.map((q) => new Vector3(q.x, 0, q.z)) : species === 'cow' ? animals.where(species).map((a) => new Vector3(a.x, 0, a.z)) : positions(species)
    const bad = list.filter((v) => !offTrack(v.x, v.z, ANIMAL_TRACK_CLEARANCE)).length
    if (bad > 0) onTrack.push(`${bad} ${species}`)
  }
  check(`${p}: every animal but the dog ${ANIMAL_TRACK_CLEARANCE} m or more from the track`, onTrack.length === 0, onTrack.join(', '))
  const route = buildDogRoute(site, data.line)
  let routeOn = 0
  let routeFar = 0
  for (let k = 0; k < route.length / 2; k++) {
    if (!offTrack(route[k * 2]!, route[k * 2 + 1]!, DOG_TRACK_CLEARANCE)) routeOn++
    if (!site.track.near(route[k * 2]!, route[k * 2 + 1]!, 25)) routeFar++
  }
  check(`${p}: the dog's route beside the track, ${DOG_TRACK_CLEARANCE} to 25 m from it`, routeOn === 0 && routeFar === 0, `${routeOn} points too near, ${routeFar} too far, of ${route.length / 2}`)
  // A flyer across the track calls the dog; it must not cross.
  animals.setDogClock(animals.restClock(0) - 200)
  step(far)
  const d0 = animals.dogPosition.clone()
  const across = new Vector3()
  {
    const probe = new Vector3()
    let best = Infinity
    for (let s = 0; s < data.line.length; s += 5) {
      data.line.pointAt(s, probe)
      const d = Math.hypot(probe.x - d0.x, probe.z - d0.z)
      if (d < best) {
        best = d
        across.set(probe.x * 2 - d0.x, 0, probe.z * 2 - d0.z)
      }
    }
    across.y = ground(across.x, across.z) + 3
  }
  let crossed = 0
  for (let t = 0; t < 8; t += 0.2) {
    step(across)
    if (!offTrack(animals.dogPosition.x, animals.dogPosition.z, DOG_TRACK_CLEARANCE)) crossed++
  }
  check(`${p}: a dog called from across the track stays off it`, crossed === 0, `${crossed} steps on the track, flyer ${across.distanceTo(d0).toFixed(0)} m away`)
}

// The texts name the places the animals are placed in.
for (const species of HABITAT_KINDS) {
  const entry = ANIMAL_ENTRIES.find((e) => e.subject === species)!
  const missing = HABITATS[species].map((h) => h.name).filter((name) => !entry.hint.includes(name))
  check(`journal hint for the ${species} names each of its habitats`, missing.length === 0, missing.join(', ') || entry.hint)
}
const dogEntry = ANIMAL_ENTRIES.find((e) => e.subject === 'dog')!
check('journal hint for the dog names its two stations', dogEntry.hint.includes(DOG_FROM) && dogEntry.hint.includes(DOG_TO), dogEntry.hint)
const ibexSpot = SPOTS.find((s) => s.subject === 'ibex')!
const spotLook = toWorld(ibexSpot.lookLat, ibexSpot.lookLon)
const spotHome = habitatAreas('ibex')[HABITATS.ibex.indexOf(IBEX_SPOT_HABITAT)]!
check('the ibex postcard names its habitat and looks into it', ibexSpot.title.includes(IBEX_SPOT_HABITAT.name) && ibexSpot.hint.includes(IBEX_SPOT_HABITAT.name) && Math.hypot(spotLook.x - spotHome.x, spotLook.z - spotHome.z) <= spotHome.radius,
  `${ibexSpot.title}: ${Math.hypot(spotLook.x - spotHome.x, spotLook.z - spotHome.z).toFixed(0)} m from the herd home`)
const journalText = JSON.stringify([ANIMAL_ENTRIES, SPOTS])
check('no marmot anywhere in the journal, its entries or its postcards', !/marmot/i.test(journalText))
const dogSpot = SPOTS.find((s) => s.subject === 'dog')!
check('the dog postcard names its station', dogSpot.title.includes(DOG_TO) && dogSpot.hint.includes(DOG_TO), dogSpot.title)
console.log(`     node checks in ${((performance.now() - started) / 1000).toFixed(1)} s`)

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
