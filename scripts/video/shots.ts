/**
 * The showcase video's shot list: where each camera goes, the light, the
 * weather and the season, when the Bernina Express passes, and what shows
 * over the picture. Places come from the game's own data (stations, track,
 * peaks); the heights on the labels are the official ones, which the game's
 * data matches within a few metres.
 */
import { Vector3 } from 'three'
import { path, toward, type PathFn, type Pose } from './paths'
import type { World } from './world'

/** The two Bernina Express units in the timetable. */
const EXPRESS = 5
const EXPRESS_B = 6

export type HudMode = 'hidden' | 'pilot' | 'minimal'

/** What the page reports each frame for cameras that follow something moving. */
export interface Live {
  cabins: { x: number; y: number; z: number; dirX: number; dirZ: number }[]
  gliders: { x: number; y: number; z: number; yaw: number }[]
}

export type ShotCamera =
  | { kind: 'path'; pose: PathFn }
  | { kind: 'follow'; pose: (u: number, seconds: number, live: Live) => Pose; start: Pose }
  | { kind: 'ride'; near: Pose; coach: number; yaw: number; pitch: number; turn?: [number, number] }

export interface ShotEvent {
  /** Seconds into the shot. */
  at: number
  action: 'lightning' | 'photoMode' | 'postcardFrame' | 'shutter'
}

export interface Shot {
  id: string
  seconds: number
  /** The URL query the world is moved to, as the game reads it. */
  query: string
  /** Train clock at the first recorded frame, seconds. */
  trainTime: number
  camera: ShotCamera
  hud: HudMode
  label: { title: string; detail: string } | null
  /** A time-lapse: the light dial moves from `from` to `to` and clouds run `rate` times faster. */
  sky?: { rate: number; from: number; to: number }
  events?: ShotEvent[]
  /** The map card instead of the world. */
  map?: boolean
  /** The end card over the last part of the shot, from this many seconds in. */
  endCard?: number
}

const at = (x: number, y: number, z: number) => new Vector3(x, y, z)

export function buildShots(w: World): Shot[] {
  const over = (p: Vector3, above: number) => new Vector3(p.x, w.ground(p.x, p.z) + above, p.z)

  // 1. Dawn at Alp Grüm: the camera rises over the fog lying in Val Poschiavo.
  const alpGrum = w.station('Alp Grüm')
  const s1 = path({
    eye: [at(alpGrum.x + 20, alpGrum.y + 230, alpGrum.z), at(alpGrum.x + 45, alpGrum.y + 290, alpGrum.z + 40)],
    look: [at(3900, 700, 3600), at(3700, 760, 3600)],
    fov: [50, 50],
  })

  // 2. The Bernina Express winding down the loop below Alp Grüm.
  // Most of the loop is in the Palü Sopra tunnel; the open hairpin is just below the station.
  const s2Time = w.timeAtArc(EXPRESS, 27440, 1)
  const s2 = path({
    eye: [at(2480, 1880, -1520), at(2450, 1870, -1570)],
    look: [at(2100, 1660, -1820), at(2080, 1655, -1850)],
    fov: [40, 38],
  })

  // 3. From a panorama coach along Lago Bianco.
  const s3Arc = 23300
  const s3Time = w.timeAtArc(EXPRESS, s3Arc, 1)
  const s3Near = w.trackAt(s3Arc)

  // 4. Autumn, low under the Brusio spiral viaduct.
  const viaductArc = 54850
  const viaduct = w.trackAt(viaductArc)
  const s4Time = w.timeAtArc(EXPRESS, viaductArc - 90, 1)
  const s4 = path({
    eye: [over(toward(viaduct, 206, 135), 3), over(toward(viaduct, 198, 132), 4)],
    look: [at(viaduct.x, viaduct.y + 18, viaduct.z), at(viaduct.x, viaduct.y + 14, viaduct.z)],
    fov: [52, 50],
  })

  // 5. Pilot view, high and fast over the Bernina group.
  const s5 = path({
    eye: [at(-2900, 4300, -5050), at(-3450, 4320, -4750), at(-3950, 4310, -4500)],
    look: [at(-5600, 3500, -2600), at(-7000, 3600, -2400), at(-8000, 3500, -1600)],
    fov: [58, 60],
    bank: (s) => 16 * Math.sin(Math.PI * s),
    ease: 0,
  })

  // 6. Beside a Diavolezza cabin, paragliders in the thermals.
  const cabinStart: Pose = { x: -2300, y: 2500, z: -7800, heading: 0, pitch: 0, bank: 0, fov: 45, vx: 0, vy: 0, vz: 0 }
  // The camera rides behind the paraglider nearest the cabin, looking past it to the cabin on its rope.
  // The glider is followed by nearness to where it was, so the choice never jumps.
  let glider: Vector3 | null = null
  const s6 = (_u: number, _seconds: number, live: Live): Pose => {
    const cabin = live.cabins[0]!
    const c = new Vector3(cabin.x, cabin.y, cabin.z)
    const from = glider ?? c
    let best: Vector3 | null = null
    for (const g of live.gliders) {
      const p = new Vector3(g.x, g.y, g.z)
      if (!best || p.distanceTo(from) < best.distanceTo(from)) best = p
    }
    glider = best ?? glider ?? c
    const away = glider.clone().sub(c).setY(0).normalize()
    const eye = glider.clone().addScaledVector(away, 70).add(new Vector3(0, 16, 0))
    const look = glider.clone().lerp(c, 0.5)
    const d = look.clone().sub(eye)
    return {
      x: eye.x,
      y: eye.y,
      z: eye.z,
      heading: Math.atan2(-d.x, -d.z),
      pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)),
      bank: 0,
      fov: 45,
      vx: 0,
      vy: 0,
      vz: 0,
    }
  }

  // 7. A storm over the Poschiavo valley, as a time-lapse.
  const poschiavo = w.station('Poschiavo')
  const s7 = path({
    eye: [over(toward(poschiavo, 20, 1500), 260), over(toward(poschiavo, 23, 1440), 264)],
    look: [over(toward(poschiavo, 186, 3500), 150), over(toward(poschiavo, 196, 3500), 170)],
    fov: [55, 55],
    ease: 0,
  })

  // 8. The Lago Bianco postcard: in, the chip turns red, photo mode, the postcard.
  const spot = w.at(46.4178, 10.0169, 2566)
  const spotLook = w.at(46.39884, 10.02419, 2243)
  const s8 = path({
    eye: [toward(spot, 350, 170, 25), spot],
    look: [toward(spotLook, 330, 200, 30), spotLook],
    fov: [50, 50],
    ease: 1,
  })

  // 9. Golden hour and alpenglow on Lago Bianco, from the water, the train along the far shore.
  const s9Time = w.timeAtArc(EXPRESS_B, 23980, -1)
  const s9 = path({
    eye: [at(1600, 1841, -4945), at(1640, 1843, -4915)],
    look: [at(2150, 1980, -4720), at(2170, 1975, -4680)],
    fov: [42, 41],
  })

  // 10. Night: the lit train across the lake, then the camera tilts up to the stars.
  const s10Time = w.timeAtArc(EXPRESS, 23780, 1)
  const s10Path = path({
    eye: [at(1450, 1842, -5000), at(1470, 1846, -4990)],
    look: [at(2100, 1895, -4700), at(2100, 2700, -4700)],
    fov: [45, 55],
    ease: 1,
  })
  // The train holds the frame for the first 1.6 s, then the tilt takes 3.4 s.
  const s10: PathFn = (u, seconds) => s10Path(Math.min(Math.max((u * seconds - 1.6) / 3.4, 0), 1), 3.4)

  return [
    { id: 's01-dawn', seconds: 4.5, query: 'preset=alpgrum&time=0.02&weather=fog', trainTime: 30000, camera: { kind: 'path', pose: s1 }, hud: 'hidden', label: { title: 'Alp Grüm', detail: '2091 m' } },
    { id: 's01b-map', seconds: 1.3, query: 'preset=alpgrum&time=0.02&weather=fog', trainTime: 30000, camera: { kind: 'path', pose: s1 }, hud: 'hidden', label: null, map: true },
    { id: 's02-loop', seconds: 4.5, query: 'preset=alpgrum&time=morning&weather=clear', trainTime: s2Time, camera: { kind: 'path', pose: s2 }, hud: 'hidden', label: { title: 'Bernina Express', detail: 'Alp Grüm loop' } },
    {
      id: 's03-ride',
      seconds: 4.5,
      query: 'preset=lagobianco&time=noon&weather=clear',
      trainTime: s3Time,
      camera: { kind: 'ride', near: { x: s3Near.x, y: s3Near.y + 20, z: s3Near.z, heading: 0, pitch: 0, bank: 0, fov: 50, vx: 0, vy: 0, vz: 0 }, coach: 2, yaw: -1.2, pitch: 0.05 },
      hud: 'hidden',
      label: { title: 'Ospizio Bernina', detail: '2253 m' },
    },
    { id: 's04-brusio', seconds: 4.5, query: 'preset=brusio&time=0.5&weather=clear&season=autumn', trainTime: s4Time, camera: { kind: 'path', pose: s4 }, hud: 'hidden', label: { title: 'Brusio', detail: 'spiral viaduct' } },
    { id: 's05-pilot', seconds: 4.5, query: 'preset=morteratsch&time=noon&weather=clear&windfx=1', trainTime: 30000, camera: { kind: 'path', pose: s5 }, hud: 'pilot', label: null },
    { id: 's06-diavolezza', seconds: 4.0, query: 'preset=morteratsch&time=0.48&weather=clear', trainTime: 30000, camera: { kind: 'follow', pose: s6, start: cabinStart }, hud: 'hidden', label: { title: 'Diavolezza', detail: '2973 m' } },
    {
      id: 's07-storm',
      seconds: 4.5,
      query: 'preset=poschiavo&time=0.45&weather=storm',
      trainTime: 30000,
      camera: { kind: 'path', pose: s7 },
      hud: 'hidden',
      label: { title: 'Val Poschiavo', detail: '1014 m' },
      sky: { rate: 120, from: 0.45, to: 0.62 },
      events: [
        { at: 1.1, action: 'lightning' },
        { at: 2.6, action: 'lightning' },
        { at: 3.7, action: 'lightning' },
      ],
    },
    {
      id: 's08-postcard',
      seconds: 6.5,
      query: 'preset=lagobianco&time=noon&weather=clear',
      trainTime: 30000,
      camera: { kind: 'path', pose: (u, seconds) => s8(Math.min(u / 0.5, 1), seconds * 0.5) },
      hud: 'minimal',
      label: null,
      events: [
        { at: 3.7, action: 'photoMode' },
        { at: 4.4, action: 'postcardFrame' },
        { at: 5.0, action: 'shutter' },
      ],
    },
    { id: 's09-golden', seconds: 4.5, query: 'preset=lagobianco&time=0.74&weather=clear', trainTime: s9Time, camera: { kind: 'path', pose: s9 }, hud: 'hidden', label: { title: 'Lago Bianco', detail: '2234 m' } },
    { id: 's10-night', seconds: 7.5, query: 'preset=lagobianco&time=night&weather=clear', trainTime: s10Time, camera: { kind: 'path', pose: s10 }, hud: 'hidden', label: null, endCard: 3.6 },
  ]
}
