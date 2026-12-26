// No Vue or DOM, so the Node tests check that every text has a variant per device.
import type { InputDevice, PadFamily, RacePhaseName } from '../engine/api/state'
import { mapButton, padToken, type PadControl } from '../engine/flight/pad-map'

export type ControlDevice = 'keyboard' | 'touch' | PadFamily
export const CONTROL_DEVICES: readonly ControlDevice[] = ['keyboard', 'touch', 'playstation', 'xbox', 'nintendo', 'generic']

export function controlDevice(input: InputDevice, family: PadFamily): ControlDevice {
  return input === 'gamepad' ? family : input
}

export function isPad(device: ControlDevice): device is PadFamily {
  return device !== 'keyboard' && device !== 'touch'
}

export function say(
  device: ControlDevice,
  keyboard: string,
  touch: string,
  pad: (button: (b: PadControl) => string, map: string) => string,
): string {
  if (device === 'keyboard') return keyboard
  if (device === 'touch') return touch
  return pad((b) => padToken(device, b), padToken(device, mapButton(device)))
}

/** What the player flies, which decides the keys shown: the eagle free, the eagle on a race leg or its start perch, or the drone. */
export type ControlMode = 'eagle' | 'race' | 'drone'
export const CONTROL_MODES: readonly ControlMode[] = ['eagle', 'race', 'drone']
export const CONTROL_MODE_NAMES: Record<ControlMode, string> = { eagle: 'Eagle', race: 'Race', drone: 'Drone' }

export function controlMode(eagle: boolean, racePhase: RacePhaseName): ControlMode {
  if (!eagle) return 'drone'
  return racePhase === 'off' ? 'eagle' : 'race'
}

export interface ControlsTable {
  title: string
  /** Control, then what it does. `keys` true when the controls are keys or buttons, drawn as keycaps or glyphs. */
  rows: readonly (readonly [string, string])[]
  keys: boolean
  note: string
}

export function controlsTable(device: ControlDevice, mode: ControlMode = 'drone'): ControlsTable {
  if (mode === 'eagle') return eagleTable(device)
  if (mode === 'race') return raceTable(device)
  return droneTable(device)
}

const PAD_TITLES: Record<PadFamily, string> = { playstation: 'PlayStation controller', xbox: 'Xbox controller', nintendo: 'Nintendo controller', generic: 'Controller' }

function eagleTable(device: ControlDevice): ControlsTable {
  if (device === 'keyboard') {
    return {
      title: 'Keyboard and mouse',
      keys: true,
      rows: [
        ['Mouse or drag', 'steer; with "Steer with the mouse" on in the menu, move the mouse'],
        ['A / D', 'bank left / right'],
        ['Arrows', 'steer: left and right to bank, up to climb, down to dive'],
        ['W', 'flap'],
        ['Space', 'flap and climb'],
        ['S', 'brake'],
        ['Shift', 'hold to dive with folded wings'],
        ['E', 'land on the outlined spot: rock, a roof, a mast or a train; E again to fly on'],
        ['W A S D standing', 'walk; hold Shift to run'],
        ['Space standing', 'press to hop, hold to take off'],
        ['V', 'change the camera view'],
        ['C', 'call'],
        ['B', 'fly the drone instead, which can jump to places'],
        ['M', 'map: gold stars are race starts; click an open one to stand on its start mast'],
        ['P', 'take a photo'],
        ['O', 'photo mode'],
        ['J', 'journal'],
        ['H', 'HUD: minimal, pilot view, hidden'],
        ['Esc', 'pause'],
        ['?', 'these controls'],
      ],
      note: 'Rising air lifts you without flapping: wind blowing onto a slope, and warm air over sunny slopes. A gold glint marks a race start.',
    }
  }
  if (device === 'touch') {
    return {
      title: 'Touch',
      keys: false,
      rows: [
        ['Left half', 'a stick where your thumb lands: up to climb, down to dive, sideways to bank; standing, walk'],
        ['Right half', 'drag to steer'],
        ['Flap', 'hold to flap'],
        ['Brake', 'hold to brake'],
        ['Dive', 'hold to dive with folded wings'],
        ['Land', 'shows when a spot is outlined: rock, a roof, a mast or a train; tap to land there'],
        ['Hop', 'standing, tap to hop, hold to take off'],
        ['Run', 'standing, hold while you walk with the left half'],
        ['View', 'change the camera view'],
        ['Call', 'call'],
        ['Photo', 'take a photo; hold it for photo mode'],
        ['Menu', 'map, journal, pause, camera, fly the drone instead, help and settings; on the map, tap a gold star to stand on its start mast'],
      ],
      note: 'Rising air lifts you without flapping: wind blowing onto a slope, and warm air over sunny slopes. A gold glint marks a race start.',
    }
  }
  const b = (control: PadControl) => padToken(device, control)
  return {
    title: PAD_TITLES[device],
    keys: true,
    rows: [
      [b('lstick'), 'steer, climb and dive; standing, walk'],
      [b('rstick'), 'up to climb, down to dive, sideways to turn; standing, turn the camera'],
      [b('r2'), 'flap'],
      [b('l2'), 'brake'],
      [b('south'), 'land on the outlined spot, again to fly on; standing, press to hop, hold to take off'],
      [b('north'), 'call'],
      [b('l1'), 'change the camera view'],
      [b('r3'), 'fly the drone instead'],
      [b('west'), 'photo mode'],
      [b('start'), 'pause: resume, map, controls, menu'],
      [b(mapButton(device)), 'map: gold stars are race starts; pick an open one to stand on its start mast'],
      [b('dpad'), 'move through menus and the map'],
    ],
    note: 'Rising air lifts you without flapping: wind blowing onto a slope, and warm air over sunny slopes. A gold glint marks a race start.',
  }
}

const RACE_NOTE = 'The race starts with the train already ahead, and you drop at once. Fly into the gate at the next station to finish. Landing before it ends the leg. Beat the train for bronze, the par times for silver and gold. A bronze opens the next leg; Continue races it with the same train.'

function raceTable(device: ControlDevice): ControlsTable {
  if (device === 'keyboard') {
    return {
      title: 'Keyboard and mouse',
      keys: true,
      rows: [
        ['E', 'land on the glowing start mast, from up to 150 m away'],
        ['Enter', 'on the start mast, get ready; on the results, Continue to the next leg'],
        ['W / Space', 'flap: each wingbeat uses stamina, the left arc; gliding refills it'],
        ['Shift', 'hold to dive'],
        ['Q', 'tailwind when the flow arc, on the right, is full; fly close to rock, masts and the train to fill it'],
        ['Backspace', 'retry from the start mast'],
        ['Esc', 'pause: Retry or Leave race'],
        ['B', 'leave the race and fly the drone'],
      ],
      note: RACE_NOTE,
    }
  }
  if (device === 'touch') {
    return {
      title: 'Touch',
      keys: false,
      rows: [
        ['Land', 'near the glowing start mast, from up to 150 m away, tap to land on it'],
        ['Get ready', 'on the start mast, the button on the race card'],
        ['Continue', 'on the results, race the next leg with the same train'],
        ['Flap', 'hold to flap: each wingbeat uses stamina, the left arc; gliding refills it'],
        ['Dive', 'hold to dive'],
        ['Tailwind', 'shows when the flow arc, on the right, is full; fly close to rock, masts and the train to fill it'],
        ['Menu, then Pause', 'Retry or Leave race'],
        ['Menu, then Fly the drone', 'leave the race and fly the drone'],
      ],
      note: RACE_NOTE,
    }
  }
  const b = (control: PadControl) => padToken(device, control)
  return {
    title: PAD_TITLES[device],
    keys: true,
    rows: [
      [b('south'), 'land on the glowing start mast, from up to 150 m away'],
      [b('north'), 'on the start mast, get ready; on the results, Continue to the next leg'],
      [b('r2'), 'flap: each wingbeat uses stamina, the left arc; gliding refills it'],
      [b('r1'), 'tailwind when the flow arc, on the right, is full; fly close to rock, masts and the train to fill it'],
      [b('start'), 'pause: Retry or Leave race'],
      [b('r3'), 'leave the race and fly the drone'],
    ],
    note: RACE_NOTE,
  }
}

function droneTable(device: ControlDevice): ControlsTable {
  if (device === 'keyboard') {
    return {
      title: 'Keyboard and mouse',
      keys: true,
      rows: [
        ['Drag', 'press and drag on the view to steer, or look around on a train; the farther from where you pressed, the faster it turns'],
        ['Wheel', 'throttle in flight; zoom on a train'],
        ['Esc', 'closes the top panel, one at a time; with none open, pause and resume'],
        ['W / S', 'throttle: faster / slower, down to a hover; the lever at the lower right shows it, drag it, double click for cruise'],
        ['A / D', 'slide left / right'],
        ['Space, E / Shift, Q', 'up / down'],
        ['Arrows', 'steer; look around on a train'],
        ['1 to 5', 'places: Lago Bianco, Alp Grüm, Poschiavo, Brusio, Morteratsch'],
        ['C', 'next camera: flight, train, ride, cinematic'],
        ['F', 'fly beside the nearest train; any steering lets go'],
        ['R', 'ride the train or cable car cabin when one is under 150 m away, in the car nearest you; R again to get off'],
        ['W A S D on a train or cable car', 'stand up and walk through the car, and through open gangways into the next'],
        ['Space on a train or cable car', 'sit down in the nearest seat; the Stand up / Sit down button at the right does both'],
        ['H', 'HUD: minimal, pilot view (heading, height, horizon), hidden'],
        ['P', 'take a photo; near a postcard spot a frame shows'],
        ['O', 'photo mode: time stops, frames and filters; drag to look, W A S D to move, Z / X roll, wheel zoom; Esc leaves'],
        ['J', 'journal: postcards and animals found'],
        ['M', 'map: drag, wheel to zoom, click a name to fly there'],
        ['B', 'fly the golden eagle'],
        ['?', 'these controls'],
        ['`', 'debug numbers'],
      ],
      note: 'To steer by moving the mouse, turn on "Steer with the mouse" in the menu. A click then captures the cursor, and Esc frees it and pauses.',
    }
  }
  if (device === 'touch') {
    return {
      title: 'Touch',
      keys: false,
      rows: [
        ['Left half', 'a stick where your left thumb lands: up or down to climb or sink, sideways to slide; on a train or cable car, walk'],
        ['Right half', 'drag to steer and look around; the farther from where you pressed, the faster it turns'],
        ['Stand up / Sit down', 'on a train or cable car, the button left of Photo gets you up to walk, or sits you in the nearest seat'],
        ['Right edge slider', 'throttle: up faster, down slower to a hover; double tap for cruise'],
        ['Photo', 'take a photo; hold it for photo mode: drag to look, two fingers to move and zoom'],
        ['Place', 'tap the place at the top left for altitude and speed'],
        ['Menu', 'map, journal, places, pause, camera (flight, follow, ride a train or cable car), fly the eagle, help and settings'],
        ['Two-finger tap', 'next camera, cinematic too'],
      ],
      note: '',
    }
  }
  const b = (control: PadControl) => padToken(device, control)
  return {
    title: PAD_TITLES[device],
    keys: true,
    rows: [
      [b('lstick'), 'steer; on a train or cable car, stand up and walk'],
      [b('rstick'), 'up and down to climb and sink, sideways to slide; look around on a train'],
      [b('l3'), 'on a train or cable car, sit down in the nearest seat'],
      [`${b('l2')} / ${b('r2')}`, 'slower / faster, down to a hover; zoom on a train'],
      [b('south'), 'take a photo; in a menu, choose'],
      [b('east'), 'back: closes a panel, leaves photo mode'],
      [b('west'), 'photo mode: time stops, frames and filters'],
      [b('north'), 'journal: postcards and animals found'],
      [b('l1'), 'next camera: flight, train, ride, cinematic'],
      [b('r1'), 'ride the train or cable car cabin when one is under 150 m away, in the car nearest you, else fly beside a train; again to get off'],
      [b('r3'), 'fly the golden eagle'],
      [b('start'), 'pause: resume, map, controls, menu'],
      [b(mapButton(device)), 'map'],
      [b('dpad'), 'move through menus, the map and the journal'],
    ],
    note: '',
  }
}
