/** Mountain shadow checks, run from `terrain.test.ts` on its loaded world. */
import { PerspectiveCamera, Scene, Vector3, type WebGPURenderer } from 'three/webgpu'
import { toWorld } from '../../app/engine/geo'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'
import { EngineEvents } from '../../app/engine/systems/events'
import { MountainShadowSystem } from '../../app/engine/systems/mountain-shadow'
import { Streamer } from '../../app/engine/systems/streaming'
import { GroundLayers } from '../../app/engine/systems/ground'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { sampleShadowMap, ShadowBaker, SHADOW_MAP_SIZE, type SunDirection } from '../../app/engine/terrain/mountain-shadow'
import { LocalShadowSource } from '../../app/engine/terrain/shadow-bake'
import { DaylightSample, dayTimeOf, sampleDaylight } from '../../app/engine/weather/daylight'
import type { WorldData } from '../../app/engine/world-data'

declare global {
  // The scripts build has no DOM types; `SystemContext.canvas` only needs the name here.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface HTMLCanvasElement {}
}

type Check = (label: string, ok: boolean, detail?: string) => void

/** Poschiavo station, on the valley floor at 1,014 m. */
const POSCHIAVO = { lat: 46.3246452, lon: 10.0545003 }
/** Summit of Piz Bernina, 4,049 m. */
const PIZ_BERNINA = { lat: 46.3824, lon: 9.9081 }

function sunAt(name: 'dawn' | 'noon' | 'golden'): SunDirection {
  const d = sampleDaylight(dayTimeOf(name), new DaylightSample())
  return { x: d.sun.x, y: d.sun.y, z: d.sun.z }
}

/** Rows timed together, to see that no part of a bake is much slower than the rest. */
const BAND_ROWS = 16

/** `worst` is the 95th percentile band time: one band caught behind a garbage collection says nothing about the baker. */
function bakeWhole(baker: ShadowBaker, sun: SunDirection): { map: Uint8Array; worst: number; total: number } {
  const size = baker.size
  const map = new Uint8Array(size * size)
  const times: number[] = []
  const started = performance.now()
  for (let j = 0; j < size; j += BAND_ROWS) {
    const t = performance.now()
    baker.bake(sun, j, Math.min(j + BAND_ROWS, size), map.subarray(j * size))
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  return { map, worst: times[Math.floor(times.length * 0.95)]!, total: performance.now() - started }
}

/** Brute-force reference on the full heights every 20 m, in degrees; positive means hidden. */
function skylineMargin(data: WorldData, x: number, z: number, sun: SunDirection): number {
  const field = data.field
  const flat = Math.hypot(sun.x, sun.z)
  const dx = sun.x / flat
  const dz = sun.z / flat
  const h0 = field.sampleHeight(x, z) + 15
  let best = -Infinity
  for (let d = 40; d < 25000; d += 20) {
    const px = x + dx * d
    const pz = z + dz * d
    if (Math.abs(px) > field.half || Math.abs(pz) > field.half) break
    best = Math.max(best, Math.atan((field.sampleHeight(px, pz) - h0) / d))
  }
  return ((best - Math.atan2(sun.y, flat)) * 180) / Math.PI
}

export async function checkMountainShadows(data: WorldData, check: Check, next: () => number): Promise<void> {
  const field = data.field
  const baker = new ShadowBaker(field, SHADOW_MAP_SIZE)
  const golden = sunAt('golden')
  const dawn = sunAt('dawn')
  const noon = sunAt('noon')
  const posch = toWorld(POSCHIAVO.lat, POSCHIAVO.lon)
  const bernina = toWorld(PIZ_BERNINA.lat, PIZ_BERNINA.lon)

  const preparing = performance.now()
  baker.prepare()
  const prepareMs = performance.now() - preparing
  const g = bakeWhole(baker, golden)
  const n = bakeWhole(baker, noon)
  const atGolden = sampleShadowMap(g.map, baker.size, baker.half, posch.x, posch.z)
  const atNoon = sampleShadowMap(n.map, baker.size, baker.half, posch.x, posch.z)
  check(
    'mountain shadows: Poschiavo in shadow at golden hour, sun low in the west',
    golden.x < 0 && atGolden > 0.9,
    `shadow ${atGolden.toFixed(2)}, sun ${((Math.atan2(golden.y, Math.hypot(golden.x, golden.z)) * 180) / Math.PI).toFixed(1)} degrees up`,
  )
  check('mountain shadows: Poschiavo lit at noon', atNoon < 0.05, `shadow ${atNoon.toFixed(2)}`)
  const summit = sampleShadowMap(g.map, baker.size, baker.half, bernina.x, bernina.z)
  check('mountain shadows: Piz Bernina summit keeps the golden hour sun', summit < 0.3, `shadow ${summit.toFixed(2)}`)
  let noonShaded = 0
  for (const v of n.map) if (v > 127) noonShaded++
  check('mountain shadows: under 1% of the map shadowed at noon', noonShaded / n.map.length < 0.01, `${((noonShaded / n.map.length) * 100).toFixed(2)}%`)

  const d = bakeWhole(baker, dawn)
  for (const [name, sun, map] of [
    ['dawn', dawn, d.map],
    ['golden hour', golden, g.map],
  ] as const) {
    let judged = 0
    let agree = 0
    let tries = 0
    while (judged < 200 && tries < 5000) {
      tries++
      // Inside the box by more than 25 km would leave nothing; stay 2 km in.
      const x = (next() * 2 - 1) * (field.half - 2000)
      const z = (next() * 2 - 1) * (field.half - 2000)
      const margin = skylineMargin(data, x, z, sun)
      // Within 3 degrees of the skyline the soft edge and the 81 m texels decide; skip.
      if (Math.abs(margin) < 3) continue
      judged++
      const s = sampleShadowMap(map, baker.size, baker.half, x, z)
      if (margin > 0 ? s > 0.5 : s < 0.5) agree++
    }
    check(`mountain shadows: map matches a full-resolution march at ${name}`, agree / judged >= 0.95, `${agree} of ${judged} points`)
  }

  const bandTimes = [g.worst, n.worst, d.worst]
  check(
    'mountain shadows: 95% of 16-row bands bake in under 20 ms, a whole map under 700 ms, the heights average once under 100 ms',
    Math.max(...bandTimes) < 20 && Math.max(g.total, n.total, d.total) < 700 && prepareMs < 100,
    `averaging ${prepareMs.toFixed(0)} ms; band 95th percentile ${Math.max(...bandTimes).toFixed(1)} ms; whole map ${g.total.toFixed(0)} ms golden, ${d.total.toFixed(0)} ms dawn, ${n.total.toFixed(0)} ms noon`,
  )

  await checkSystem(data, check, golden, posch)
}

/** The system on the frame uniforms: first map at once, rebakes on a half-degree turn and on new heights, cross-fades, and cleans up. */
async function checkSystem(data: WorldData, check: Check, golden: SunDirection, posch: { x: number; z: number }): Promise<void> {
  const camera = new PerspectiveCamera(60, 16 / 9, 2, 60_000)
  const uniforms = createFrameUniforms()
  const events = new EngineEvents()
  const context: SystemContext = {
    renderer: null as unknown as WebGPURenderer,
    precompile: async () => undefined,
    scene: new Scene(),
    camera,
    canvas: null as unknown as HTMLCanvasElement,
    uniforms,
    events,
    data,
    streaming: new Streamer(),
    heightAt: (x, z) => data.field.sampleHeight(x, z),
    floorAt: (x, z) => data.field.sampleHeight(x, z),
    surfaceAt: (x, z) => data.field.sampleHeight(x, z),
    covered: () => false,
    ground: new GroundLayers((x, z) => data.field.sampleHeight(x, z)),
  }
  const frame: FrameContext = { dt: 1 / 60, time: 0, now: 0, camera, settings: TIERS.high }
  const system = new MountainShadowSystem(() => new LocalShadowSource())
  await system.init(context)
  const sun = uniforms.sunDirection.value.set(golden.x, golden.y, golden.z).normalize()
  /** Runs frames of 1/60 s for `seconds`, letting each bake's promise settle. */
  const run = async (seconds: number) => {
    for (let k = 0; k < seconds * 60; k++) {
      frame.now += 1000 / 60
      system.update(frame)
      await Promise.resolve()
      await Promise.resolve()
    }
  }
  await run(0.1)
  const shown = system.shownMap()
  const texels = shown ? (shown.image.data as Uint8Array) : new Uint8Array(0)
  const newest = texels.filter((_, k) => k % 2 === 1)
  const atPosch = sampleShadowMap(newest, SHADOW_MAP_SIZE, data.field.half, posch.x, posch.z)
  check(
    'mountain shadows system: first map shown at once in the frame uniforms, Poschiavo shadowed at golden hour',
    shown !== null && uniforms.mountainShadow.value === shown && uniforms.mountainShadowBlend.value === 1 && atPosch > 0.9 && system.readout().bakes === 1,
    `bakes ${system.readout().bakes}, shadow ${atPosch.toFixed(2)}, blend ${uniforms.mountainShadowBlend.value}`,
  )
  check('mountain shadows system: the map covers the box', Math.abs(uniforms.mountainShadowScale.value - 1 / (2 * data.field.half)) < 1e-12)
  sun.applyAxisAngle(new Vector3(0, 1, 0), (0.3 * Math.PI) / 180)
  await run(1)
  const afterSmall = system.readout().bakes
  sun.applyAxisAngle(new Vector3(0, 1, 0), (0.6 * Math.PI) / 180)
  await run(0.1)
  const fading = uniforms.mountainShadowBlend.value
  const kept = texels.filter((_, k) => k % 2 === 0)
  let same = true
  for (let k = 0; k < newest.length && same; k++) same = kept[k] === newest[k]
  await run(2.1)
  check(
    'mountain shadows system: no bake for a 0.3 degree turn, a bake after 0.9 degrees that fades in over 2 s from the map shown before',
    afterSmall === 1 && system.readout().bakes === 2 && fading < 0.1 && same && uniforms.mountainShadowBlend.value === 1 && system.settled(),
    `bakes ${afterSmall}, ${system.readout().bakes}; blend ${fading.toFixed(2)} then ${uniforms.mountainShadowBlend.value}; old map kept in red ${same}`,
  )
  events.emit('tileArrived', { r: 3, c: 3 })
  await run(0.1)
  check('mountain shadows system: a streamed tile bakes again', system.readout().bakes === 3, `bakes ${system.readout().bakes}`)
  system.dispose()
  check('mountain shadows system: dispose puts the lit map back', uniforms.mountainShadow.value === uniforms.mountainShadowFallback && uniforms.mountainShadowBlend.value === 1)
  uniforms.dispose()
}
