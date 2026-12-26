// No Vue or DOM, so `npm run test:tips` checks the chip's words in Node.
import type { SpotNeed } from '../engine/api/state'
import { needWords } from '../engine/missions/spots'
import { say, type ControlDevice } from './controls'

export type ChipIcon = 'camera' | 'night' | 'dawn' | 'sun' | 'snow' | 'weather' | 'ride' | 'train' | 'ibex' | 'dog'

export const CHIP_ICONS: Record<ChipIcon, string> = {
  camera: 'M4 8h3l1.5-2h7L17 8h3v11H4z M12 9.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  night: 'M15 4a8 8 0 1 0 5 12a7 7 0 0 1-5-12z',
  dawn: 'M3 18h18 M7 18a5 5 0 0 1 10 0 M12 6v3 M5 11l2 1.5 M19 11l-2 1.5 M9 21h6',
  sun: 'M3 16h18 M6.5 16a5.5 5.5 0 0 1 11 0 M12 5v3 M4.5 9l2 1.5 M19.5 9l-2 1.5 M6 20h12',
  snow: 'M12 3v18 M4.2 7.5l15.6 9 M4.2 16.5l15.6-9 M9.5 4.5L12 7l2.5-2.5 M9.5 19.5L12 17l2.5 2.5',
  weather: 'M7 18a4 4 0 0 1-.5-8a6 6 0 0 1 11.5 1.5a3.3 3.3 0 0 1-.5 6.5z',
  ride: 'M6 4h12v11H6z M6 11h12 M8.5 18.5l-1.5 2 M15.5 18.5l1.5 2 M9 15v3 M15 15v3',
  train: 'M3 17h18 M5 7h14v8H5z M5 11h14 M8 7v4 M12 7v4 M16 7v4 M7 17l-1 3 M17 17l1 3',
  ibex: 'M9 11c-3-2-4-5-3-8c2 2 3 4 3 6 M15 11c3-2 4-5 3-8c-2 2-3 4-3 6 M8 12h8l-1 5-3 3-3-3z',
  dog: 'M12 13c-3 0-5 2.5-5 5c0 1.5 1.5 2 5 2s5-.5 5-2c0-2.5-2-5-5-5z M6.5 8.5a1.5 2 0 1 0 0 .01 M17.5 8.5a1.5 2 0 1 0 0 .01 M10 5a1.5 2 0 1 0 0 .01 M14 5a1.5 2 0 1 0 0 .01',
}

export function needIcon(need: SpotNeed): ChipIcon {
  const [kind, value] = need.split(':') as [string, string]
  if (kind === 'time') return value === 'night' || value === 'dusk' ? 'night' : value === 'dawn' ? 'dawn' : 'sun'
  if (kind === 'weather') return value === 'snow' ? 'snow' : 'weather'
  if (kind === 'camera') return 'ride'
  return value as 'train' | 'ibex' | 'dog'
}

const NEED_LABELS: Record<string, string> = {
  dawn: 'Dawn',
  morning: 'Morning',
  noon: 'Noon',
  golden: 'Golden hour',
  dusk: 'Dusk',
  night: 'Night',
  clear: 'Clear sky',
  fog: 'Fog',
  overcast: 'Overcast',
  rain: 'Rain',
  snow: 'Snow',
  storm: 'Storm',
}

export function needLabel(need: SpotNeed): string {
  const [kind, value] = need.split(':') as [string, string]
  if (kind === 'camera') return value === 'ride' ? 'From a train' : `${value} camera`
  if (kind === 'subject') return value === 'ibex' ? 'An ibex in view' : value === 'dog' ? 'The dog in view' : 'A train in view'
  return NEED_LABELS[value] ?? value
}

export interface PostcardChip {
  /** 'off': no spot near; 'spot': near, nothing known missing; 'need': a condition missing; 'ready': the shot counts. */
  mode: 'off' | 'spot' | 'need' | 'ready'
  title: string
  need: string
  needIcon: ChipIcon | null
  cue: string
}

/** @param near The engine's `spotNear`: the spot's title, '' when none. */
export function postcardChip(near: string, aligned: boolean, need: SpotNeed | '', device: ControlDevice): PostcardChip {
  if (!near) return { mode: 'off', title: '', need: '', needIcon: null, cue: '' }
  if (need) return { mode: 'need', title: 'Postcard spot', need: needWords(need), needIcon: needIcon(need), cue: '' }
  if (!aligned) return { mode: 'spot', title: 'Postcard spot', need: '', needIcon: null, cue: '' }
  return { mode: 'ready', title: `Postcard: ${near}`, need: '', needIcon: null, cue: say(device, 'Press P', 'Tap Photo', (b) => `Press ${b('south')}`) }
}

export const LIVING_HINT = 'Time and weather change on their own: wait for them, or set them in Menu, Time and Weather.'
