import type { BirdPose } from '../../bird/pose'
import { POSE_NAMES, type PoseName } from '../../bird/pose'
import type { EagleInput } from '../../bird/flight'
import { EAGLE_VIEWS, type EagleView } from '../../bird/camera-rig'
import type { IdleAction } from '../../bird/idle'
import type { PerchKind, PerchSpot } from '../../bird/perch'
import type { FlightSystem } from '../../systems/flight'
import type { FlightControls } from '../../flight/flyer'
import type { TrainsSystem } from '../../systems/trains'
import type { CableCarsSystem } from '../../systems/cablecars'
import type { ScriptedWalk } from '../../systems/bird/play'
import { BirdSystem, type BirdInView, type BirdReadout } from '../../systems/bird'
import type { SystemBinding } from '../binding'
import { state } from '../state'
import { padToken } from '../../flight/pad-map'
import type { EagleStart } from '../options'

/** Short, since the controls panel lists the rest and the first flight teaches them one at a time. */
function switchNotice(on: boolean, race: boolean): string {
  const name = on ? `Golden eagle${race ? ', race flight' : ''}` : 'Drone'
  const other = on ? 'the drone' : 'the golden eagle'
  if (state.input === 'gamepad') {
    const b = (control: Parameters<typeof padToken>[1]): string => padToken(state.padFamily, control)
    return `${name}. ${b('r3')} switches to ${other}; ${b('start')}, then Controls, lists the buttons.`
  }
  return `${name}. B switches to ${other}, ? shows the controls.`
}

function touchHeld(c: FlightControls | undefined): string {
  if (!c) return ''
  const names: [boolean, string][] = [[c.touchFlap, 'flap'], [c.touchBrake, 'brake'], [c.touchDive, 'dive'], [c.touchHop, 'hop'], [c.touchRun, 'run']]
  return names.filter(([on]) => on).map(([, name]) => name).join(' ')
}

/** The flown eagle as the review scripts read it. Speeds m/s, angles degrees, heights metres. */
export interface EagleReadout {
  flying: boolean
  view: EagleView
  x: number
  y: number
  z: number
  airspeed: number
  climb: number
  bank: number
  heading: number
  dive: number
  flap: number
  rising: number
  aboveGround: number
  /** 'flight', 'approach', 'ground' or 'takeoff'. */
  mode: string
  /** The kind of spot outlined now, or ''. */
  offered: string
  /** Seconds into the approach or take-off, and its length. */
  time: number
  duration: number
  takeoff: string
  /** The idle action under way, or ''. */
  idle: string
  /** True once the ground cover the landing checks read is known. */
  ready: boolean
  /** Race-mode flight: on, stamina and flow 0 to 1, tailwind seconds left, tumble seconds left, and counts. */
  race: boolean
  stamina: number
  flow: number
  tailwind: number
  tumble: number
  grazes: number
  splashes: number
  crowns: number
  threads: number
  lastThread: string
  /** Metres to the nearest surface, and ms a race-mode flight step takes. */
  nearest: number
  stepMs: number
  /** The touch buttons held now, by name, space separated, or ''. */
  held: string
}

/** A landing spot as the review scripts see it. */
export interface SpotReadout {
  kind: PerchKind
  x: number
  y: number
  z: number
  approach: number
  carrier: number
  /** True on the ridge of a roof too steep to stand beside. */
  ridge: boolean
}

/** Shipped in every build, since the review sheets run on the built site. */
export interface BirdDebug {
  poses(): readonly PoseName[]
  /** Places one posed eagle in front of the camera; left-out fields take their defaults. */
  show(options: Partial<BirdInView> & { pose: PoseName | BirdPose }): void
  hide(): void
  state(): BirdReadout
  /** Flies the eagle (or the drone again), and picks its camera. */
  fly(on: boolean, view?: EagleView): void
  /** Puts the flown eagle at world (x, y, z) facing `heading` radians (0 faces +Z). */
  place(x: number, y: number, z: number, heading: number): void
  /** Replaces the player's input while set; null gives it back. */
  input(input: EagleInput | null): void
  eagle(): EagleReadout
  /** Draws the flown eagle (true) or keeps it undrawn while it flies, for cost measurements. */
  drawn(on: boolean): void
  /** Holds the flown eagle's level of detail (null picks by size) and turns its shadow on or off, for cost measurements. */
  tune(options: { lod?: number | null; shadow?: boolean }): void
  /** Every landing spot near the flown eagle now, fixed and moving, with the one on offer first; a `reach` in metres widens the search for pylons and trains. */
  spots(reach?: number): SpotReadout[]
  /** Lands on `spot`, or on the spot on offer; returns whether an approach was planned. */
  land(spot?: SpotReadout): boolean
  /** Replaces the player's walking on the ground while set: `x` left, `z` forward, relative to the eagle, and Space held. */
  walk(walk: ScriptedWalk | null): void
  /** Turns the camera round the standing eagle: bearing `yaw` toward it and `pitch` above the level, radians. */
  orbit(yaw: number, pitch: number): void
  /** Takes off now, standing. */
  takeOff(): void
  /** Starts an idle action now, standing. */
  idle(action: IdleAction, side?: number): void
  /** The eagle calls now. */
  call(): void
  /** Race-mode flight on or off. */
  race(on: boolean): void
  /** The tailwind, if the flow meter is full; `fill` fills the meter first, for shots. */
  tailwind(fill?: boolean): void
}

declare global {
  interface Window {
    __bird?: BirdDebug
  }
}

export interface BirdBindingHandle extends SystemBinding<BirdSystem> {
  exitEagle(): void
}

/** The eagle is drawn by its own system and flown in the drone's place, so it is made with the flight; it lands on trains and pylons, so it reads them. */
export function birdBinding(
  flight: FlightSystem,
  trains: TrainsSystem,
  cables: CableCarsSystem,
  start: EagleStart,
  onEnterEagle?: () => void,
): BirdBindingHandle {
  const bird = new BirdSystem({ trains: () => trains.fleet, cables: () => cables.fleet?.plans ?? [] })
  const say = (text: string): void => {
    state.notice = text
    state.noticeSerial++
  }
  let offeredOnce = false
  /** The eagle the page starts as, flown once the flight exists, under the loading screen. */
  let pendingStart: EagleStart = start

  const setFlying = (on: boolean): void => {
    const shared = flight.shared
    const play = bird.play
    const camera = bird.viewCamera
    if (!shared || !play || !camera || on === bird.flyingEagle) return
    if (on) {
      onEnterEagle?.()
      play.placeBefore(camera)
      play.onNotice = say
      shared.pilot = play
      shared.holding = false
    } else {
      shared.pilot = null
      // The drone goes on from the camera, looking where it looks.
      const p = camera.position
      const dir = camera.getWorldDirection(camera.position.clone())
      shared.flyer.teleport(p.x, p.y, p.z, Math.atan2(-dir.x, -dir.z), Math.asin(Math.max(-1, Math.min(1, dir.y))))
    }
    shared.fastTravel = !on
    bird.setFlying(on)
    state.eagle = on
    state.notice = switchNotice(on, play.race)
    state.noticeSerial++
  }
  const setRace = (on: boolean): void => {
    const play = bird.play
    if (!play || on === play.race) return
    play.setRace(on)
    if (bird.flyingEagle) say(switchNotice(true, on))
  }
  const setView = (view?: EagleView): void => {
    const play = bird.play
    if (!play) return
    play.setView(view ?? EAGLE_VIEWS[(EAGLE_VIEWS.indexOf(play.view) + 1) % EAGLE_VIEWS.length]!)
  }

  const keyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.code === 'KeyB') setFlying(!bird.flyingEagle)
    else if (event.code === 'KeyV' && bird.flyingEagle) setView()
    else return
    event.preventDefault()
  }
  addEventListener('keydown', keyDown)
  // C cycles the cameras for the drone; flying the eagle it calls instead, so it is caught before the cameras hear it.
  const callKey = (event: KeyboardEvent): void => {
    if (event.code !== 'KeyC' || !bird.flyingEagle || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (state.paused || state.photoMode) return
    bird.play?.call()
    event.stopPropagation()
    event.preventDefault()
  }
  addEventListener('keydown', callKey, { capture: true })

  window.__bird = {
    poses: () => POSE_NAMES,
    show: (o) => bird.showInView({ distance: 4, angle: 0, lift: 0, across: 0, pitch: 0, lod: null, mount: false, below: 0, roll: 0, focus: null, flutter: null, ...o }),
    hide: () => bird.hide(),
    state: () => bird.readout(),
    fly: (on, view) => {
      setFlying(on)
      if (view) setView(view)
    },
    place: (x, y, z, heading) => {
      if ([x, y, z, heading].every(Number.isFinite)) bird.play?.place(x, y, z, heading)
    },
    spots: (reach) => {
      const play = bird.play
      if (!play) return []
      const near = bird.spotsNear(reach)
      const offered = play.offered
      const list = offered ? [offered, ...near.filter((s) => s !== offered)] : near
      // NaN does not survive the trip to a review script, so a spot with no approach of its own says so with null.
      return list.map((s) => ({ kind: s.kind, x: s.x, y: s.y, z: s.z, approach: Number.isNaN(s.approach) ? (null as unknown as number) : s.approach, carrier: s.carrier, ridge: s.ridge !== undefined }))
    },
    land: (spot) => {
      const play = bird.play
      if (!play) return false
      // The spot as the world holds it, with its own surface data, when it is near; else one made from the readout.
      const known = spot ? bird.spotsNear(20000).find((s) => s.kind === spot.kind && Math.hypot(s.x - spot.x, s.z - spot.z) < 1) : null
      const target: PerchSpot | null = spot ? known ?? { kind: spot.kind, x: spot.x, y: spot.y, z: spot.z, carrier: spot.carrier, approach: Number.isFinite(spot.approach) ? spot.approach : NaN, vx: 0, vz: 0, room: 1 } : play.offered
      return target ? play.commit(target) : false
    },
    walk: (walk) => {
      if (bird.play) bird.play.scriptedWalk = walk
    },
    orbit: (yaw, pitch) => bird.play?.orbit(yaw, pitch),
    takeOff: () => bird.play?.takeOff(),
    idle: (action, side) => bird.play?.idle(action, side),
    call: () => bird.play?.call(),
    race: (on) => setRace(on),
    tailwind: (fill) => {
      if (fill && bird.play) bird.play.state.flow = 1
      bird.play?.tailwind()
    },
    tune: (o) => {
      if (o.lod !== undefined) bird.flownLod = o.lod
      if (o.shadow !== undefined) bird.setShadow(o.shadow)
    },
    drawn: (on) => {
      bird.drawFlown = on
    },
    input: (input) => {
      if (bird.play) bird.play.scripted = input
    },
    eagle: () => {
      const play = bird.play
      const s = play?.state
      const deg = 180 / Math.PI
      return {
        flying: bird.flyingEagle,
        view: play?.view ?? 'follow',
        x: s?.x ?? 0,
        y: s?.y ?? 0,
        z: s?.z ?? 0,
        airspeed: s?.airspeed ?? 0,
        climb: (s?.climbAngle ?? 0) * deg,
        bank: (s?.bank ?? 0) * deg,
        heading: (s?.heading ?? 0) * deg,
        dive: s?.dive ?? 0,
        flap: s?.flap ?? 0,
        rising: s?.rising ?? 0,
        aboveGround: s ? s.y - (play?.floorBelow() ?? 0) : 0,
        mode: play?.mode ?? 'flight',
        offered: play?.offered?.kind ?? '',
        time: play?.progress.time ?? 0,
        duration: play?.progress.duration ?? 0,
        takeoff: play?.takeoffKind ?? '',
        idle: play?.ground.idle.action ?? '',
        ready: bird.perchesReady,
        race: s?.race ?? false,
        stamina: s?.stamina ?? 1,
        flow: s?.flow ?? 0,
        tailwind: s?.tailwind ?? 0,
        tumble: s?.tumble ?? 0,
        grazes: s?.grazes ?? 0,
        splashes: s?.splashes ?? 0,
        crowns: s?.crowns ?? 0,
        threads: s?.threaded ?? 0,
        lastThread: s?.lastThread ?? '',
        nearest: s?.nearest ?? Infinity,
        stepMs: play?.stepMs ?? 0,
        held: touchHeld(flight.shared?.controls),
      }
    },
  }
  return {
    system: bird,
    exitEagle: () => setFlying(false),
    writeState() {
      if (pendingStart !== 'off' && flight.shared && bird.play) {
        if (pendingStart === 'race') setRace(true)
        pendingStart = 'off'
        setFlying(true)
      }
      const play = bird.flyingEagle ? bird.play : null
      state.eagleGround = play?.mode === 'ground'
      state.eagleOffered = !!play && play.mode === 'flight' && play.offered !== null
      state.eagleRising = play && play.mode === 'flight' ? Math.round(play.state.rising * 2) / 2 : 0
      // The first spot on offer of the session says how to land on it.
      if (!offeredOnce && bird.flyingEagle && bird.play?.offered) {
        offeredOnce = true
        if (state.input === 'gamepad') say(`${padToken(state.padFamily, 'south')} lands on the outlined spot. Press it again to fly on.`)
        else if (state.input === 'touch') say('Land lands on the outlined spot. Hold Hop to fly on.')
        else say('E lands on the outlined spot. Press E again to fly on.')
      }
    },
    command(command) {
      switch (command.name) {
        case 'eagle':
          setFlying(command.on ?? !bird.flyingEagle)
          return true
        case 'eagleView':
          setView(command.view)
          return true
        case 'eagleCall':
          if (bird.flyingEagle) bird.play?.call()
          return true
        case 'eagleTailwind':
          if (bird.flyingEagle) bird.play?.tailwind()
          return true
        case 'eagleLand':
          if (bird.flyingEagle && flight.shared) flight.shared.controls.actionPresses++
          return true
        case 'eagleHold': {
          const c = flight.shared?.controls
          if (!c) return true
          if (command.control === 'flap') c.touchFlap = command.on
          else if (command.control === 'brake') c.touchBrake = command.on
          else if (command.control === 'dive') c.touchDive = command.on
          else if (command.control === 'hop') c.touchHop = command.on
          else c.touchRun = command.on
          return true
        }
        case 'eagleRace':
          setRace(command.on ?? !(bird.play?.race ?? false))
          return true
        default:
          return false
      }
    },
    stats() {
      const out = bird.readout()
      return { birdLod: out.lod, birdTriangles: out.triangles, eagleFlying: bird.flyingEagle ? 1 : 0, eagleRace: bird.play?.race ? 1 : 0, eagleStepMs: Math.round((bird.play?.stepMs ?? 0) * 1000) / 1000 }
    },
    dispose() {
      removeEventListener('keydown', keyDown)
      removeEventListener('keydown', callKey, { capture: true })
      delete window.__bird
    },
  }
}
