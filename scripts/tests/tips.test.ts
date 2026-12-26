// Run with `npm run test:tips`. A reload is a new `TipSession` on the same store.
import {
  DAY_AFTER_S,
  WALK_TIP_AFTER_S,
  DISCOVERIES,
  discoveryHint,
  EAGLE_LOADING_TIPS,
  EAGLE_TIP_AFTER_S,
  LOADING_TIPS,
  RACE_TIP_AFTER_S,
  LOOK_DEGREES,
  promptsDoneText,
  TIPS,
  markIntroSeen,
  newDiscoveries,
  Onboarding,
  PROMPTS,
  promptsAllowed,
  promptText,
  tipText,
  pickTip,
  QUIET_START_S,
  readList,
  readSeason,
  REVIEW_PARAMS,
  shouldPlayIntro,
  STORAGE_KEYS,
  THROTTLE_CHANGE,
  TIP_GAP_S,
  TipSession,
  writeSeason,
  type KeyValueStore,
  type PromptContext,
  type TipContext,
} from '../../app/data/tips'
import { postcardChip, type PostcardChip } from '../../app/data/postcards'
import { CONTROL_DEVICES, CONTROL_MODES, controlMode, controlsTable, type ControlDevice } from '../../app/data/controls'
import { EagleGuide, GUIDE, GUIDE_GLINT_FAR_M, GUIDE_STORAGE_KEY, guideText, type GuideContext } from '../../app/data/guide'
import { hasGlyph, plainControlText } from '../../app/data/glyphs'
import { missingNeed, SPOTS, spotNeeds } from '../../app/engine/missions/spots'
import type { SpotNeed } from '../../app/engine/api/state'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

class MemoryStore implements KeyValueStore {
  private readonly data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
}

/** Storage that throws on every call, as blocked storage does. */
const broken: KeyValueStore = {
  getItem() {
    throw new Error('blocked')
  },
  setItem() {
    throw new Error('blocked')
  },
}

/** A calm moment 30 s in with a train 100 m away: only the ride tip applies. */
function nearTrain(extra: Partial<TipContext> = {}): TipContext {
  return {
    elapsed: 30,
    flying: 20,
    sinceLast: Infinity,
    busy: false,
    touch: false,
    camera: 'fly',
    pilotView: false,
    trainDistance: 100,
    brusioDistance: 20_000,
    time: 'noon',
    spotNear: false,
    ...extra,
  }
}

const store = new MemoryStore()
const first = new TipSession(store)
check('near a train: the ride tip shows', first.offer(nearTrain()) === 'ride')
check('same visit, still near: it does not show again', first.offer(nearTrain()) === null)
const reloaded = new TipSession(store)
check('after a reload: it does not show again', reloaded.offer(nearTrain()) === null, `stored ${store.getItem(STORAGE_KEYS.tipsSeen)}`)
check('after a reload: a tip not yet seen still shows', reloaded.offer(nearTrain({ time: 'golden', trainDistance: Infinity })) === 'night')

const offStore = new MemoryStore()
const off = new TipSession(offStore)
off.enabled = false
check('tips off: nothing shows', off.offer(nearTrain()) === null)
const offReloaded = new TipSession(offStore)
check('tips off: still off after a reload', !offReloaded.enabled && offReloaded.offer(nearTrain()) === null)
check('tips off: nothing was marked seen', readList(STORAGE_KEYS.tipsSeen, offStore).length === 0)
offReloaded.enabled = true
check('tips back on: the unseen tip shows', offReloaded.offer(nearTrain()) === 'ride')

const none = new Set<never>()
check(`quiet for the first ${QUIET_START_S} s`, pickTip(nearTrain({ elapsed: QUIET_START_S - 0.5 }), none, true) === null)
check('waits while a dialog or notice is up', pickTip(nearTrain({ busy: true }), none, true) === null)
check(`waits ${TIP_GAP_S} s after the last tip`, pickTip(nearTrain({ sinceLast: TIP_GAP_S - 1 }), none, true) === null)
check('a postcard spot comes before the train', pickTip(nearTrain({ spotNear: true }), none, true) === 'postcard')
check('no ride tip while already riding', pickTip(nearTrain({ camera: 'ride' }), none, true) === null)
check('pilot tip after 60 s of flying', pickTip(nearTrain({ trainDistance: Infinity, flying: 61 }), none, true) === 'pilot')
check('no pilot tip in the pilot view', pickTip(nearTrain({ trainDistance: Infinity, flying: 61, pilotView: true }), none, true) === null)
check('cinematic tip near the Brusio spiral', pickTip(nearTrain({ trainDistance: Infinity, brusioDistance: 900 }), none, true) === 'cinematic')
const calm = { trainDistance: Infinity, pilotView: true, timeFlowing: true }
check(`day tip once time has flowed ${DAY_AFTER_S} s`, pickTip(nearTrain({ ...calm, elapsed: DAY_AFTER_S }), none, true) === 'day')
check('no day tip before that', pickTip(nearTrain({ ...calm, elapsed: DAY_AFTER_S - 1 }), none, true) === null)
check('no day tip while time is paused', pickTip(nearTrain({ ...calm, elapsed: DAY_AFTER_S, timeFlowing: false }), none, true) === null)
check('day tip text', tipText('day', 'keyboard') === 'The day passes on its own. Pause it in Menu, Time.')

let threw = false
let brokenSession: TipSession | null = null
try {
  brokenSession = new TipSession(broken)
  brokenSession.offer(nearTrain())
  brokenSession.enabled = false
} catch {
  threw = true
}
check('blocked storage: no error, tips on by default', !threw && brokenSession !== null && readList(STORAGE_KEYS.tipsSeen, broken).length === 0)

{
  const nearCabin = (extra: Partial<TipContext> = {}) => nearTrain({ trainDistance: Infinity, cabinDistance: 120, ...extra })
  check('near a cable car: the cable car tip shows', pickTip(nearCabin(), none, true) === 'cable')
  check('no cable car tip while riding', pickTip(nearCabin({ camera: 'ride' }), none, true) === null)
  check('no cable car tip past the ride range', pickTip(nearCabin({ cabinDistance: 151 }), none, true) === null)
  check('a train in range comes before the cable car', pickTip(nearCabin({ trainDistance: 100 }), none, true) === 'ride')
  const words = CONTROL_DEVICES.map((d) => plainControlText(tipText('cable', d)))
  const long = words.filter((t) => t.split(/\s+/).length > 12 || /[–—.!?;]/.test(t))
  check('cable car tip: one short sentence per device, 12 words at most', long.length === 0, long.join(' | '))
  check('cable car tip text', tipText('cable', 'keyboard') === 'Press R to ride this cable car' && /Menu, then Camera/.test(tipText('cable', 'touch')))
  const rides = (rideCable: boolean) => newDiscoveries({ camera: 'ride', rideCable, pilotView: false, weather: 'clear', time: 'noon', underwater: false, brusioDistance: 20_000 }, [])
  check('discoveries: a cable car ride is its own', rides(true).join() === 'cable', rides(true).join())
  check('discoveries: a train ride is not a cable car ride', rides(false).join() === 'ride', rides(false).join())
  check('discoveries: the cable car one is titled', DISCOVERIES.some((d) => d.id === 'cable' && d.title === 'Ride a cable car'))
}

{
  const seated = (extra: Partial<TipContext> = {}) => nearTrain({ camera: 'ride', trainDistance: 0, trainRide: WALK_TIP_AFTER_S + 1, ...extra })
  check('seated on a train: the walking tip shows', pickTip(seated(), none, true) === 'walk')
  check('no walking tip in the first seconds of a ride', pickTip(seated({ trainRide: WALK_TIP_AFTER_S - 1 }), none, true) === null)
  check('no walking tip in a cable car or out of a ride', pickTip(seated({ trainRide: undefined }), none, true) === null && pickTip(seated({ camera: 'fly', trainRide: 0 }), none, true) === 'ride')
  const words = CONTROL_DEVICES.map((d) => plainControlText(tipText('walk', d)))
  const long = words.filter((t) => t.split(/\s+/).length > 12 || /[–—.!?;]/.test(t))
  check('walking tip: one short sentence per device, 12 words at most', long.length === 0, long.join(' | '))
  check('walking tip names the sit control on every device', /Space/.test(tipText('walk', 'keyboard')) && /Stand up\b.*\bSit down/.test(tipText('walk', 'touch')) && CONTROL_DEVICES.filter((d) => d !== 'keyboard' && d !== 'touch').every((d) => /sit down with \S/.test(plainControlText(tipText('walk', d)))), words.join(' | '))
}

const found = newDiscoveries({ camera: 'cinematic', pilotView: true, weather: 'storm', time: 'night', underwater: true, brusioDistance: 120 }, ['storm'])
check('discoveries: every new one, none twice', found.join() === 'pilot,cinematic,night,lake,brusio', found.join())

{
  const introStore = new MemoryStore()
  check('first visit: the intro plays', shouldPlayIntro('', false, introStore))
  markIntroSeen(introStore)
  check('after it was seen: it does not play again', !shouldPlayIntro('', false, introStore), `stored ${introStore.getItem(STORAGE_KEYS.introSeen)}`)
  check('?intro=1 plays it again, even when seen and scripted', shouldPlayIntro('?intro=1', true, introStore))
  check('?introAt= plays it for a review shot', shouldPlayIntro('?preset=brusio&shot=1&introAt=12', true, introStore))
  const fresh = new MemoryStore()
  check('a scripted browser never plays it by accident', !shouldPlayIntro('', true, fresh))
  for (const key of REVIEW_PARAMS) check(`?${key}= keeps it off`, !shouldPlayIntro(`?${key}=1`, false, fresh))
  check('?intro=0 keeps it off', !shouldPlayIntro('?intro=0', false, fresh))
  check('prompts: off for a shot, on for a plain visit', !promptsAllowed('?shot=1', false) && promptsAllowed('', false) && !promptsAllowed('', true))
  check('blocked storage: the intro plays, nothing throws', shouldPlayIntro('', false, broken))
}

{
  const promptStore = new MemoryStore()
  const flow = new Onboarding(promptStore)
  const at = (extra: Partial<PromptContext> = {}): PromptContext => ({ heading: 90, pitch: 0, throttle: 0.5, photoOpen: false, journalOpen: false, ...extra })
  check('prompts: the first is steering', flow.current === 'look' && flow.index === 0)
  flow.observe(at())
  check('prompts: pressing W does not count as steering', !flow.observe(at({ throttle: 1 })) && flow.current === 'look')
  let heading = 90
  let steered = false
  // Across north, so the turn is measured the short way round.
  for (let k = 0; k < 20 && !steered; k++) {
    heading = (heading + 350) % 360
    steered = flow.observe(at({ heading }))
  }
  check(`prompts: ${LOOK_DEGREES} degrees of steering advance it`, steered && flow.current === 'throttle', `heading ${heading}`)
  flow.observe(at({ heading }))
  check('prompts: the throttle is not done by steering', !flow.observe(at({ heading: heading + 30 })))
  check(`prompts: a throttle change of ${THROTTLE_CHANGE} advances it`, flow.observe(at({ heading, throttle: 0.5 + THROTTLE_CHANGE })) && flow.current === 'postcard')
  flow.observe(at())
  check('prompts: a photo advances the postcard prompt', flow.observe(at({ photoOpen: true })) && flow.current === 'journal')
  const reloadedFlow = new Onboarding(promptStore)
  check('prompts: a reload continues where it stopped', reloadedFlow.current === 'journal', `stored ${promptStore.getItem(STORAGE_KEYS.onboarding)}`)
  reloadedFlow.observe(at({ journalOpen: true }))
  check('prompts: a journal open before the prompt does not count', !reloadedFlow.observe(at({ journalOpen: true })))
  reloadedFlow.observe(at())
  check('prompts: opening the journal finishes them', reloadedFlow.observe(at({ journalOpen: true })) && reloadedFlow.done && reloadedFlow.current === null)
  check('prompts: done survives a reload', new Onboarding(promptStore).done)
  reloadedFlow.restart()
  check('prompts: a replay starts from the first', reloadedFlow.current === 'look' && new Onboarding(promptStore).current === 'look')
  reloadedFlow.finish()
  check('prompts: closing one ends them all', reloadedFlow.done && new Onboarding(promptStore).done)
  check('prompts: four, each with a desktop and a touch text', PROMPTS.length === 4 && PROMPTS.every((p) => promptText(p.id, 'keyboard') !== promptText(p.id, 'touch')))
  check('prompts: the steer prompt offers the drag and the arrows, no capture', promptText('look', 'keyboard') === 'Drag on the view or use the arrow keys to steer.')
  check('prompts: the postcard prompt names P and the Photo button', /\bP\b/.test(promptText('postcard', 'keyboard')) && /Photo/.test(promptText('postcard', 'touch')))
  let threwFlow = false
  try {
    const b = new Onboarding(broken)
    b.observe(at())
    b.finish()
  } catch {
    threwFlow = true
  }
  check('prompts: blocked storage does not throw', !threwFlow)
}

{
  const seasonStore = new MemoryStore()
  check('season: summer by default', readSeason(seasonStore) === 'summer')
  writeSeason('winter', seasonStore)
  check('season: kept per viewer', readSeason(seasonStore) === 'winter')
  seasonStore.setItem(STORAGE_KEYS.season, 'monsoon')
  check('season: an unknown value reads as summer', readSeason(seasonStore) === 'summer')
  check('season: blocked storage reads as summer', readSeason(broken) === 'summer')
}

const chipLine = (c: PostcardChip) => [c.mode, c.title, c.need, c.needIcon ?? '', c.cue].join(' | ')
const chipIs = (label: string, c: PostcardChip, want: string) => check(`chip: ${label}`, chipLine(c) === want, chipLine(c))
chipIs('no spot near: off', postcardChip('', false, '', 'keyboard'), 'off |  |  |  | ')
chipIs('near, not aligned', postcardChip('Lago Bianco', false, '', 'keyboard'), 'spot | Postcard spot |  |  | ')
chipIs('aligned, all met, keyboard', postcardChip('Lago Bianco', true, '', 'keyboard'), 'ready | Postcard: Lago Bianco |  |  | Press P')
chipIs('aligned, all met, touch', postcardChip('Lago Bianco', true, '', 'touch'), 'ready | Postcard: Lago Bianco |  |  | Tap Photo')
const needCases: [SpotNeed, string, string][] = [
  ['weather:snow', 'Come back in snow', 'snow'],
  ['time:night', 'Come back at night', 'night'],
  ['time:golden', 'Come back at golden hour', 'sun'],
  ['time:dawn', 'Come back at dawn', 'dawn'],
  ['subject:train', 'Needs a train in view', 'train'],
  ['subject:ibex', 'Needs an ibex in view', 'ibex'],
  ['subject:dog', 'Needs the dog in view', 'dog'],
  ['camera:ride', 'Take it riding a train', 'ride'],
]
for (const [need, words, icon] of needCases) {
  for (const aligned of [false, true]) {
    const c = postcardChip('Ospizio Bernina in snow', aligned, need, 'keyboard')
    chipIs(`${need}, ${aligned ? 'aligned' : 'not aligned'}`, c, `need | Postcard spot | ${words} | ${icon} | `)
  }
}
// Never the spot's own title while something is missing: it would read as a description of the view.
const leaks = needCases.filter(([need]) => /Ospizio|snow$/.test(postcardChip('Ospizio Bernina in snow', true, need, 'keyboard').title))
check('chip: no title while a condition is missing', leaks.length === 0, leaks.map(([n]) => n).join())
// The engine's rule: the first missing condition, camera, then time, then weather, then the subject.
const poschiavo = SPOTS.find((s) => s.id === 'lago-di-poschiavo')!
const brusio = SPOTS.find((s) => s.id === 'brusio-spiral')!
const now = { camera: 'fly', time: 'noon', weather: 'clear' } as const
check('need: camera before time', missingNeed(poschiavo, now, null) === 'camera:ride')
check('need: time once riding', missingNeed(poschiavo, { ...now, camera: 'ride' }, null) === 'time:golden')
check('need: all met', missingNeed(poschiavo, { ...now, camera: 'ride', time: 'golden' }, null) === '')
check('need: subject unknown is not missing', missingNeed(brusio, now, null) === '')
check('need: subject out of frame', missingNeed(brusio, now, false) === 'subject:train')
check('need: subject in frame', missingNeed(brusio, now, true) === '')
check('need: every spot lists its conditions', SPOTS.every((s) => spotNeeds(s).length === [s.camera, s.time, s.weather].filter(Boolean).length + (s.subject === 'none' ? 0 : 1)))
check('postcard tip: names the new chip', /chip/.test(tipText('postcard', 'keyboard')) && /Press P/.test(tipText('postcard', 'keyboard')) && /Tap Photo/.test(tipText('postcard', 'touch')))

{
  const raw = (d: ControlDevice): string[] => [
    ...TIPS.map((t) => t.text(d)),
    ...PROMPTS.map((p) => p.text(d)),
    promptsDoneText(d),
    ...DISCOVERIES.map((x) => x.hint(d)),
    postcardChip('Lago Bianco', true, '', d).cue,
    ...CONTROL_MODES.flatMap((m) => controlsTable(d, m).rows.map((r) => `${r[0]}: ${r[1]}`)),
    ...LOADING_TIPS.map((tip) => tip(d)),
    ...EAGLE_LOADING_TIPS.map((tip) => tip(d)),
    ...GUIDE.map((step) => step.text(d)),
  ]
  const texts = (d: ControlDevice): string[] => raw(d).map(plainControlText)
  check('device texts: pad texts draw buttons as glyphs, keyboard and touch texts never', raw('playstation').filter(hasGlyph).length >= 20 && !raw('keyboard').some(hasGlyph) && !raw('touch').some(hasGlyph))
  check('device texts: every pad token is one the glyphs know', CONTROL_DEVICES.every((d) => texts(d).every((t) => !t.includes('{pad:'))))
  const words: Record<'keyboard' | 'touch' | 'pad', RegExp> = {
    // Not single letters: a pad's A, B, X, Y, L and R share them.
    keyboard: /\b(Press [PJHCOM1-5]\b|Esc|arrow|wheel|mouse|W A S D|Click|drag on the view)/,
    touch: /\b(Tap|two fingers|lower left|Photo button|slider|thumb)\b/i,
    pad: /\b(left stick|right stick|D-pad|Cross|Circle|Square|Triangle|LB|RB|LT|RT|ZL|ZR|Options)\b/,
  }
  const kind = (d: ControlDevice) => (d === 'keyboard' || d === 'touch' ? d : 'pad')
  for (const d of CONTROL_DEVICES) {
    const own = texts(d)
    check(`device texts: ${d} has a text for every item`, own.every((t) => t.trim().length > 0))
    for (const other of ['keyboard', 'touch', 'pad'] as const) {
      if (other === kind(d)) continue
      const leaks = own.filter((t) => words[other].test(t))
      check(`device texts: ${d} never names ${other} controls`, leaks.length === 0, leaks.join(' | '))
    }
  }
  const ps = texts('playstation').join(' ')
  const xb = texts('xbox').join(' ')
  const nin = texts('nintendo').join(' ')
  check('device texts: PlayStation names Cross, Options, L2, R2 and the touchpad', /Cross/.test(ps) && /Options/.test(ps) && /L2/.test(ps) && /R2/.test(ps) && /touchpad/.test(ps) && !/\bRB\b|\bLT\b/.test(ps))
  check('device texts: Xbox names A, Menu, LT, RT', /Press A\b/.test(xb) && /\bMenu\b/.test(xb) && /\bLT\b/.test(xb) && !/Cross|Options/.test(xb))
  check('device texts: Nintendo takes photos with B, its bottom button', /Press B to take a postcard/.test(nin))
  // A tip that names no control reads the same on every device.
  const plain = (t: { text(d: ControlDevice): string }) => t.text('keyboard') === t.text('touch') && t.text('touch') === t.text('xbox')
  check('device texts: keyboard and touch differ for every tip and prompt that names a control', [...TIPS, ...PROMPTS].every((t) => plain(t) || (t.text('keyboard') !== t.text('touch') && t.text('keyboard') !== t.text('xbox'))))
  check('device texts: only the thermal and gate tips name no control', TIPS.filter(plain).map((t) => t.id).join() === 'gate,thermal')
  check('device texts: the controls list shows one device only', controlsTable('keyboard').rows.every((r) => !words.touch.test(r[1])) && controlsTable('touch').title === 'Touch' && controlsTable('playstation').title === 'PlayStation controller')
  const touchRows = controlsTable('touch').rows.map((r) => r[0])
  check('touch help names the move half, the look half and the ride button as drawn', touchRows.includes('Left half') && touchRows.includes('Right half') && touchRows.includes('Stand up / Sit down'), touchRows.join(', '))
  check('touch steer prompt points at the right half', /right half/.test(promptText('look', 'touch')), promptText('look', 'touch'))
  const loading = CONTROL_DEVICES.flatMap((d) => [...LOADING_TIPS, ...EAGLE_LOADING_TIPS].map((tip) => plainControlText(tip(d))))
  const long = loading.filter((t) => t.split(/\s+/).length > 12 || /[\u2013\u2014]/.test(t) || /pilot|heading|governor/i.test(t) || (t.replace(/ \? /g, ' ').match(/[.!?]/g) ?? []).length !== 1)
  check('loading tips: one short plain sentence each, 12 words at most', long.length === 0, long.join(' | '))
}

{
  // Tips by mode: no drone key in eagle mode, no eagle key on the drone, race keys only in a race.
  const none = new Set<never>()
  const base: TipContext = { elapsed: 600, flying: 600, sinceLast: Infinity, busy: false, touch: false, camera: 'fly', pilotView: false, trainDistance: 50, cabinDistance: 50, brusioDistance: 500, time: 'noon', spotNear: true, timeFlowing: true, trainRide: 0 }
  check('modes: the drone gets the drone tips as before', pickTip(base, none, true) === 'postcard' && pickTip({ ...base, mode: 'drone' }, none, true) === 'postcard')
  const eagle = { ...base, mode: 'eagle' as const, eagleFlying: 0 }
  check('modes: no drone tip while the eagle flies', pickTip({ ...eagle, timeFlowing: false }, none, true) === null)
  check('modes: the eagle tips come in their order', pickTip({ ...eagle, eagleFlying: EAGLE_TIP_AFTER_S.thermal }, none, true) === 'thermal' && pickTip({ ...eagle, eagleFlying: EAGLE_TIP_AFTER_S.drone }, new Set(['thermal', 'dive', 'raceMap'] as const), true) === 'drone')
  check('modes: no eagle tip in a race or on the drone', pickTip({ ...base, mode: 'race', eagleFlying: 999, timeFlowing: false }, none, true) === null && pickTip({ ...base, eagleFlying: 999, spotNear: false, trainDistance: Infinity, cabinDistance: Infinity, brusioDistance: Infinity, flying: 0, timeFlowing: false }, none, true) === null)
  const race = { ...base, mode: 'race' as const, timeFlowing: false }
  check('modes: race tips only once racing', pickTip(race, none, true) === null && pickTip({ ...race, raceTime: RACE_TIP_AFTER_S.stamina }, none, true) === 'stamina' && pickTip({ ...race, raceTime: RACE_TIP_AFTER_S.gate }, new Set(['stamina', 'flow'] as const), true) === 'gate')
  check('modes: the day tip shows for the eagle, not in a race', pickTip({ ...eagle, spotNear: false }, none, true) === 'day' && pickTip({ ...race, timeFlowing: true }, none, true) === null)
  const eagleWords = /\b(flap|tailwind|perch|gold star|race)/i
  const droneWords = /\b(throttle|Press R|Press [1-5]|hover|cinematic)/i
  for (const d of CONTROL_DEVICES) {
    const eagleRows = [...controlsTable(d, 'eagle').rows, ...controlsTable(d, 'race').rows].map((r) => plainControlText(`${r[0]} ${r[1]}`))
    const droneRows = controlsTable(d, 'drone').rows.map((r) => plainControlText(`${r[0]} ${r[1]}`))
    const leaks = [...eagleRows.filter((t) => droneWords.test(t)), ...droneRows.filter((t) => eagleWords.test(t) && !/golden eagle/.test(t))]
    check(`controls by mode: ${d} keeps eagle and drone keys apart`, leaks.length === 0, leaks.join(' | '))
  }
  const kb = (m: 'eagle' | 'race' | 'drone') => controlsTable('keyboard', m).rows.map((r) => r[0])
  check('controls by mode: the eagle list names its keys', ['E', 'Shift', 'V', 'C', 'B', 'M', '?'].every((k) => kb('eagle').includes(k)) && !kb('eagle').includes('Q') && !kb('eagle').includes('1 to 5'))
  check('controls by mode: the race list names Enter, Q and Backspace', ['Enter', 'Q', 'Backspace', 'Esc'].every((k) => kb('race').includes(k)))
  check('controls by mode: the drone list keeps the throttle and places, and names B', ['W / S', '1 to 5', 'B', '?'].every((k) => kb('drone').includes(k)))
  check('controls by mode: the mode follows the eagle and the race phase', controlMode(false, 'racing') === 'drone' && controlMode(true, 'off') === 'eagle' && controlMode(true, 'perch') === 'race' && controlMode(true, 'failed') === 'race')
  check('controls by mode: the drone list is the default', controlsTable('keyboard').rows.length === controlsTable('keyboard', 'drone').rows.length)
}

{
  const lake = DISCOVERIES.find((d) => d.id === 'lake')!
  const night = DISCOVERIES.find((d) => d.id === 'night')!
  check('discoveries: drone keys tell the eagle to switch first', discoveryHint(lake, 'keyboard', true).startsWith('Press B for the drone.') && discoveryHint(lake, 'keyboard', false) === lake.hint('keyboard') && discoveryHint(night, 'keyboard', true) === night.hint('keyboard'))
}

{
  // The eagle's first-run hints: one at a time, each once, steering first.
  const store = new MemoryStore()
  const calm: GuideContext = { flying: 0, ground: false, rising: 0, startDistance: Infinity, card: false }
  const guide = new EagleGuide(store)
  check('guide: nothing before the eagle has flown two seconds', guide.offer(calm) === null)
  check('guide: no rising-air hint before the steering hint', guide.offer({ ...calm, rising: 2 }) === null)
  check('guide: steering first', guide.offer({ ...calm, flying: 3, rising: 2 }) === 'fly')
  check('guide: then rising air', guide.offer({ ...calm, flying: 10, rising: 2 }) === 'rising')
  check('guide: weak rising air says nothing', new EagleGuide(new MemoryStore()).offer({ ...calm, flying: 3 }) === 'fly' && guide.offer({ ...calm, flying: 10, rising: 0.5 }) === null)
  check('guide: a glint far off, not once the race hint is up', guide.offer({ ...calm, flying: 10, startDistance: 250 }) === null && guide.offer({ ...calm, flying: 10, startDistance: GUIDE_GLINT_FAR_M - 10 }) === 'glint')
  check('guide: the first perch', guide.offer({ ...calm, ground: true }) === 'perch')
  check('guide: the race card', guide.offer({ ...calm, ground: true, card: true }) === 'card' && guide.done)
  check('guide: each once, after a reload too', new EagleGuide(store).offer({ ...calm, flying: 10, rising: 3, ground: true, card: true }) === null)
  check('guide: stored as a list', JSON.parse(store.getItem(GUIDE_STORAGE_KEY) ?? '[]').length === 5)
  check('guide: a first visit standing on a perch gets the walking hint before the steering one', new EagleGuide(new MemoryStore()).offer({ ...calm, ground: true }) === 'perch')
  check('guide: blocked storage still guides', new EagleGuide(broken).offer({ ...calm, flying: 3 }) === 'fly')
  const lines = CONTROL_DEVICES.flatMap((d) => GUIDE.map((s) => plainControlText(guideText(s.id, d))))
  const long = lines.filter((t) => t.split(/\s+/).length > 18 || /[\u2013\u2014]/.test(t))
  check('guide: one short line each', long.length === 0, long.join(' | '))
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
if (failures > 0) process.exit(1)
