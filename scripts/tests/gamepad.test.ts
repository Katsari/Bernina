// Run with `npm run test:gamepad`.
import { FlightControls, Flyer } from '../../app/engine/flight/flyer'
import {
  PAD_ACTIONS,
  PadFrame,
  PLAYSTATION_LINUX,
  STANDARD,
  STICK_DEAD,
  XBOX_LINUX,
  padButtonName,
  padFamily,
  padLayout,
  shapeStick,
  shapeTrigger,
  type RawPad,
} from '../../app/engine/flight/pad-map'
import { nextInDirection } from '../../app/data/padNav'
import { PanelStack } from '../../app/data/panels'
import { PadReader, REPEAT_DELAY_MS, REPEAT_EVERY_MS, RETRIGGER_MS, isSensorPad, type PolledPad } from '../../app/engine/flight/pad-reader'
import { controlParts, padGlyph, plainControlText, PLAYSTATION_COLORS, XBOX_COLORS } from '../../app/data/glyphs'
import { padToken } from '../../app/engine/flight/pad-map'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const ids: [string, string][] = [
  ['Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)', 'playstation'],
  ['054c-05c4-Wireless Controller', 'playstation'],
  ['Sony Interactive Entertainment DUALSHOCK 4 Wireless Controller', 'playstation'],
  ['DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)', 'playstation'],
  ['Xbox 360 Controller (XInput STANDARD GAMEPAD)', 'xbox'],
  ['45e-2ea-Microsoft X-Box One S pad', 'xbox'],
  ['Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', 'xbox'],
  ['Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)', 'nintendo'],
  ['8BitDo SN30 Pro+ (STANDARD GAMEPAD Vendor: 2dc8 Product: 6002)', 'generic'],
  ['USB Gamepad (Vendor: 0079 Product: 0011)', 'generic'],
]
for (const [id, want] of ids) check(`family: ${want} from "${id}"`, padFamily(id) === want, padFamily(id))

check('layout: a standard mapping reads the standard order', padLayout('standard', '054c-09cc-Wireless Controller', 4) === STANDARD)
check('layout: a DualShock 4 with no mapping reads the Linux driver order', padLayout('', '054c-09cc-Wireless Controller', 8) === PLAYSTATION_LINUX)
check('layout: an Xbox pad with no mapping reads the xpad order', padLayout('', '45e-28e-Microsoft X-Box 360 pad', 8) === XBOX_LINUX)
check('layout: an unknown pad with no mapping falls back to the standard order', padLayout('', 'USB Gamepad', 4) === STANDARD)

function pad(mapping: string, id: string, axes: number[], pressed: number[], values: Record<number, number> = {}, count = 18): RawPad {
  const buttons = Array.from({ length: count }, (_, i) => ({ pressed: pressed.includes(i), value: values[i] ?? (pressed.includes(i) ? 1 : 0) }))
  return { id, mapping, axes, buttons }
}

{
  const f = new PadFrame()
  const id = 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)'
  f.read(pad('standard', id, [0.5, -1, 0, 0], [0, 9, 17], { 6: 0.25, 7: 1 }), STANDARD)
  check('DS4 standard: Cross, Options and the touchpad', f.pressed.south && f.pressed.start && f.pressed.touchpad && !f.pressed.east, JSON.stringify(f.pressed))
  check('DS4 standard: the sticks and the analog triggers', f.lx === 0.5 && f.ly === -1 && f.lt === 0.25 && f.rt === 1, `${f.lx} ${f.ly} ${f.lt} ${f.rt}`)
  check('DS4 standard: Cross confirms, Options pauses, the touchpad opens the map', PAD_ACTIONS.south === 'confirm' && PAD_ACTIONS.start === 'pause' && PAD_ACTIONS.touchpad === 'map' && PAD_ACTIONS.north === 'journal' && PAD_ACTIONS.west === 'photoMode' && PAD_ACTIONS.east === 'back')
}

// A DualShock 4 with no mapping, as Firefox on Linux can report it: the
// driver's button order, triggers and D-pad on axes.
{
  const f = new PadFrame()
  const id = '054c-09cc-Wireless Controller'
  const layout = padLayout('', id, 8)
  f.read(pad('', id, [0, 0, -1, 0, 0, -1, 0, 0], [2], {}, 13), layout)
  check('DS4 driver order: button 2 is Triangle, the north button', f.pressed.north && !f.pressed.west, JSON.stringify(f.pressed))
  check('DS4 driver order: triggers at rest read 0', f.lt === 0 && f.rt === 0, `${f.lt} ${f.rt}`)
  f.read(pad('', id, [0, 0, 1, 0, 0, -1, 0, -1], [], {}, 13), layout)
  check('DS4 driver order: L2 on its axis, D-pad up on its axis', f.lt === 1 && f.pressed.l2 && f.pressed.up && !f.pressed.down, `${f.lt}`)
  const fresh = new PadFrame()
  fresh.read(pad('', id, [0, 0, 0, 0, 0, 0, 0, 0], [], {}, 13), layout)
  check('DS4 driver order: an axis trigger at 0 before it was ever moved is not half pressed', fresh.lt === 0 && fresh.rt === 0)
}

{
  const out = { x: 0, y: 0 }
  shapeStick(STICK_DEAD * 0.9, 0.05, out)
  check('stick: a worn stick resting off centre reads 0', out.x === 0 && out.y === 0)
  shapeStick(1, 0, out)
  check('stick: full throw reads 1', out.x === 1 && out.y === 0)
  shapeStick(0.8, 0.1, out)
  check('stick: a sideways push does not creep the other axis', out.x > 0.6 && out.y === 0, `${out.x.toFixed(3)}, ${out.y}`)
  shapeStick(0.66, 0.66, out)
  check('stick: a diagonal reaches most of the way on both axes', out.x > 0.6 && out.y > 0.6 && out.x <= 1, `${out.x.toFixed(3)}`)
  let last = -1
  let rising = true
  for (let m = 0; m <= 1.0001; m += 0.05) {
    shapeStick(m, 0, out)
    if (out.x < last) rising = false
    last = out.x
  }
  shapeStick(0.4, 0, out)
  check('stick: rises all the way, gently near the centre', rising && out.x < 0.4, `${out.x.toFixed(3)} at 0.4`)
  check('trigger: a resting trigger reads 0, a full one 1', shapeTrigger(0.04) === 0 && shapeTrigger(1) === 1 && shapeTrigger(0.5) < 0.5)
}

check('names: PlayStation', padButtonName('playstation', 'south') === 'Cross' && padButtonName('playstation', 'start') === 'Options' && padButtonName('playstation', 'l2') === 'L2')
check('names: Xbox', padButtonName('xbox', 'south') === 'A' && padButtonName('xbox', 'start') === 'Menu' && padButtonName('xbox', 'r1') === 'RB')
check('names: Nintendo swaps A and B, X and Y', padButtonName('nintendo', 'south') === 'B' && padButtonName('nintendo', 'east') === 'A' && padButtonName('nintendo', 'north') === 'X')

{
  const grid = [0, 1, 2].flatMap((row) => [0, 1].map((col) => ({ x: col * 120, y: row * 50, width: 100, height: 40 })))
  check('menu: down stays in the column', nextInDirection(grid[0]!, grid, 'down') === 2)
  check('menu: right moves across the row', nextInDirection(grid[2]!, grid, 'right') === 3)
  check('menu: up from the top finds nothing', nextInDirection(grid[1]!, grid, 'up') === -1)
  check('menu: left from the bottom right', nextInDirection(grid[5]!, grid, 'left') === 4)
}

{
  const flyer = new Flyer(() => 0, { half: 30_000 })
  const c = new FlightControls()
  flyer.teleport(0, 800, 0, 0, 0)
  c.padTurn = 1
  for (let i = 0; i < 120; i++) flyer.update(1 / 60, c)
  check('flyer: the left stick turns right', flyer.heading < -0.5, flyer.heading.toFixed(2))
  c.padTurn = 0
  c.padThrottle = -1
  for (let i = 0; i < 6 * 60; i++) flyer.update(1 / 60, c)
  check('flyer: L2 held slows to a hover', flyer.throttle === 0, flyer.throttle.toFixed(3))
  c.padThrottle = 0
  const y0 = flyer.position.y
  c.padLift = 1
  for (let i = 0; i < 60; i++) flyer.update(1 / 60, c)
  check('flyer: the right stick climbs, even at a hover', flyer.position.y > y0 + 3, `${(flyer.position.y - y0).toFixed(1)} m`)
  check('flyer: pad input counts as input', c.active())
}

// Press edges, polled every 16 ms as the page does.
{
  const DS4 = 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)'
  const polled = (index: number, id: string, pressed: number[], axes = [0, 0, 0, 0]): PolledPad => ({ ...pad('standard', id, axes, pressed), index, connected: true })
  const run = (reader: PadReader, pads: () => (PolledPad | null)[], from: number, ms: number): string[] => {
    const sent: string[] = []
    for (let t = from; t < from + ms; t += 16) sent.push(...reader.step(pads(), t).actions)
    return sent
  }

  let reader = new PadReader()
  let sent = run(reader, () => [polled(0, DS4, [0])], 0, 2000)
  check('edges: Cross held for two seconds confirms once', sent.join() === 'confirm', sent.join())

  // A DualShock 4 listed twice, as Linux can: the held button must not fire again each poll.
  reader = new PadReader()
  sent = run(reader, () => [polled(0, DS4, [17], [0.6, 0, 0, 0]), polled(1, DS4, [17], [0.6, 0, 0, 0])], 0, 2000)
  check('edges: a pad listed twice opens the map once, with no open-close loop', sent.join() === 'map', sent.join())
  check('edges: the pad in use stays the first of two busy entries', reader.active === 0, `${reader.active}`)

  reader = new PadReader()
  const motion = (): PolledPad => ({ id: 'Sony Interactive Entertainment Wireless Controller Motion Sensors', mapping: '', axes: [0.4, -0.9, 0.2, 0.7, 0.1, 0.3], buttons: [], index: 1, connected: true })
  sent = run(reader, () => [polled(0, DS4, [9]), motion()], 0, 1000)
  check('edges: a motion sensor entry never takes the input', sent.join() === 'pause' && reader.active === 0 && isSensorPad(motion().id), `${sent.join()} on pad ${reader.active}`)

  reader = new PadReader()
  let down = true
  sent = run(reader, () => [polled(0, DS4, down ? [9] : [])], 0, 64)
  down = false
  sent.push(...run(reader, () => [polled(0, DS4, [])], 64, 32))
  down = true
  sent.push(...run(reader, () => [polled(0, DS4, [9])], 96, 64))
  check(`edges: a bounce inside ${RETRIGGER_MS} ms toggles once`, sent.join() === 'pause', sent.join())
  sent = run(reader, () => [polled(0, DS4, [])], 160, 300).concat(run(reader, () => [polled(0, DS4, [9])], 460, 100))
  check('edges: a second real press toggles again', sent.join() === 'pause', sent.join())

  reader = new PadReader()
  sent = run(reader, () => [polled(0, DS4, [8])], 0, 48)
  sent.push(...run(reader, () => [polled(0, DS4, [0])], 48, 200))
  check('edges: confirm right after the press that opened a panel is dropped', sent.join() === 'map', sent.join())
  sent = run(reader, () => [polled(0, DS4, [])], 248, 100).concat(run(reader, () => [polled(0, DS4, [0])], 348, 100))
  check('edges: confirm a moment later counts', sent.join() === 'confirm', sent.join())

  reader = new PadReader()
  sent = run(reader, () => [polled(0, DS4, [13])], 0, 1000)
  const repeats = Math.floor((1000 - 16 - REPEAT_DELAY_MS) / REPEAT_EVERY_MS) + 1
  check('repeat: a held D-pad moves once, then repeats after a delay', sent[0] === 'down' && sent.every((a) => a === 'down') && Math.abs(sent.length - 1 - repeats) <= 1, `${sent.length} moves`)
  sent = run(reader, () => [polled(0, DS4, [])], 1000, 200)
  check('repeat: releasing the D-pad stops it', sent.length === 0)

  reader = new PadReader()
  run(reader, () => [polled(0, DS4, [3], [1, 0, 0, 0])], 0, 100)
  reader.forget(0)
  const gone = reader.step([null], 116)
  check('disconnect: the sticks read zero and no pad is in use', gone.turn === 0 && gone.family === null && reader.active === -1)
  sent = run(reader, () => [polled(0, DS4, [3])], 400, 200)
  check('disconnect: the pad back with a button held acts once', sent.join() === 'journal', sent.join())
  sent = run(reader, () => [polled(0, DS4, [3])], 600, 1000)
  check('disconnect: and not again while held', sent.length === 0, sent.join())

  reader = new PadReader()
  run(reader, () => [polled(0, DS4, [], [1, 0, 0, 0])], 0, 50)
  reader.suspended = true
  const away = reader.step([polled(0, DS4, [0], [1, 0, 0, 0])], 66)
  check('focus: in the background the stick reads zero and buttons do nothing', away.turn === 0 && away.actions.length === 0)
  reader.suspended = false
  sent = run(reader, () => [polled(0, DS4, [0])], 100, 200)
  check('focus: a button held since the focus left does not fire on return', sent.length === 0, sent.join())

  reader = new PadReader()
  const idle = reader.step([polled(0, DS4, [], [0.22, 0.1, 0, 0])], 0)
  check('drift: a drifting stick on a pad not yet used takes nothing', idle.family === null && !idle.claims)
  reader.step([polled(0, DS4, [9], [0.22, 0.1, 0, 0])], 16)
  const drift = reader.step([polled(0, DS4, [], [0.22, 0.1, 0, 0])], 32)
  check('drift: on the pad in use it steers a touch but does not claim the input', drift.turn > 0 && !drift.claims, `${drift.turn.toFixed(3)}`)
  const push = reader.step([polled(0, DS4, [], [0.8, 0, 0, 0])], 16)
  check('drift: a real push claims it', push.claims && push.family === 'playstation')

  // Bird mode: R3 switches drone and eagle, and the south button reads as held for the eagle's land, hop and take-off.
  check('eagle: R3 asks for the eagle switch', PAD_ACTIONS.r3 === 'eagle')
  reader = new PadReader()
  const southDown = reader.step([polled(0, DS4, [0])], 0)
  check('eagle: the south button reads as held while down', southDown.south)
  const southUp = reader.step([polled(0, DS4, [])], 16)
  check('eagle: and not once let go', !southUp.south)
}

{
  const stack = new PanelStack()
  stack.set('menu', true)
  stack.set('journal', true)
  const first = stack.top()
  stack.set('journal', false)
  const second = stack.top()
  stack.set('menu', false)
  check('back: closes the top panel only, then the one beneath, then none is left', first === 'journal' && second === 'menu' && stack.top() === null && stack.size === 0, `${first}, ${second}, ${stack.top()}`)
  stack.set('map', true)
  stack.set('sheet', true)
  stack.set('map', false)
  stack.set('map', true)
  check('back: a panel opened again goes on top', stack.top() === 'map' && stack.size === 2)
}

{
  const ps = padGlyph('playstation', 'south')
  check('glyphs: PlayStation Cross is a blue cross', ps.kind === 'symbol' && ps.symbol === 'cross' && ps.color === PLAYSTATION_COLORS.cross && ps.name === 'Cross')
  const psAll = (['east', 'west', 'north'] as const).map((b) => padGlyph('playstation', b).symbol).join()
  check('glyphs: PlayStation Circle, Square, Triangle', psAll === 'circle,square,triangle', psAll)
  check('glyphs: PlayStation L2 is a trigger, Options three lines, the touchpad its own shape', padGlyph('playstation', 'l2').kind === 'trigger' && padGlyph('playstation', 'l2').label === 'L2' && padGlyph('playstation', 'start').icon === 'lines' && padGlyph('playstation', 'touchpad').kind === 'touchpad')
  const xa = padGlyph('xbox', 'south')
  check('glyphs: Xbox A is a green disc, Y yellow', xa.kind === 'disc' && xa.label === 'A' && xa.color === XBOX_COLORS.A && padGlyph('xbox', 'north').color === XBOX_COLORS.Y)
  check('glyphs: Xbox LB, RT, Menu, View', padGlyph('xbox', 'l1').label === 'LB' && padGlyph('xbox', 'r2').label === 'RT' && padGlyph('xbox', 'start').name === 'Menu' && padGlyph('xbox', 'select').icon === 'view')
  const ns = padGlyph('nintendo', 'south')
  check('glyphs: Nintendo prints B at the bottom and A at the right', ns.kind === 'cluster' && ns.position === 'south' && ns.label === 'B' && padGlyph('nintendo', 'east').label === 'A')
  check('glyphs: Nintendo ZL, R, plus, minus', padGlyph('nintendo', 'l2').label === 'ZL' && padGlyph('nintendo', 'r1').label === 'R' && padGlyph('nintendo', 'start').icon === 'plus' && padGlyph('nintendo', 'select').icon === 'minus')
  const gw = padGlyph('generic', 'west')
  check('glyphs: a generic pad shows the face button as a lit dot, no letter', gw.kind === 'cluster' && gw.position === 'west' && !gw.label && /left/.test(gw.name))
  check('glyphs: sticks and the D-pad', padGlyph('xbox', 'lstick').kind === 'stick' && padGlyph('xbox', 'rstick').label === 'R' && padGlyph('generic', 'dpad').kind === 'dpad' && padGlyph('generic', 'up').arm === 'up')
  const text = `Press ${padToken('playstation', 'south')} to start`
  const parts = controlParts(text)
  check('glyphs: a text splits into words and glyphs', parts.length === 3 && parts[0]!.text === 'Press ' && parts[1]!.glyph?.symbol === 'cross' && parts[2]!.text === ' to start')
  check('glyphs: the plain text names the button', plainControlText(text) === 'Press Cross to start')
  check('glyphs: an unknown token stays text', plainControlText('{pad:sega:south} x') === '{pad:sega:south} x')
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
if (failures > 0) process.exit(1)
