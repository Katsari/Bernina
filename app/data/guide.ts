// The eagle's first-run hints. No Vue or DOM, so `npm run test:tips` checks them in Node.
import { say, type ControlDevice } from './controls'
import type { KeyValueStore } from './tips'

export type GuideId = 'fly' | 'rising' | 'glint' | 'perch' | 'card'

export const GUIDE_STORAGE_KEY = 'bernina.eagle.guide'

/** Seconds of eagle flight before the first hint, so the view comes first. */
export const GUIDE_FLY_AFTER_S = 2
/** Rising air, m/s, strong enough to carry the eagle up without wingbeats. */
export const GUIDE_RISING_MS = 1
/** Metres: inside this a start perch's glint reads well; inside `START_HINT_REACH` (300 m) the race's own hint takes over. */
export const GUIDE_GLINT_FAR_M = 2000
export const GUIDE_GLINT_NEAR_M = 320
/** Seconds each hint stays up; the first one longer, since it is read while learning to fly. */
export const GUIDE_SHOW_S = 6
export const GUIDE_FLY_SHOW_S = 9

export interface GuideContext {
  /** Seconds the eagle has flown on this visit. */
  flying: number
  /** True while the eagle stands or walks. */
  ground: boolean
  /** Rising air under the eagle, m/s. */
  rising: number
  /** Metres to the nearest start perch in free flight; Infinity otherwise. */
  startDistance: number
  /** True while the race card is up on a start perch. */
  card: boolean
}

interface GuideStep {
  id: GuideId
  when(c: GuideContext): boolean
  text(device: ControlDevice): string
}

/** In priority order: the moment that passes first comes first. */
export const GUIDE: readonly GuideStep[] = [
  {
    id: 'card',
    when: (c) => c.card,
    text: (d) =>
      say(
        d,
        'The train gets a head start. Press Enter, then beat it to the next station.',
        'The train gets a head start. Tap Get ready, then beat it to the next station.',
        (b) => `The train gets a head start. Press ${b('north')}, then beat it to the next station.`,
      ),
  },
  {
    id: 'perch',
    when: (c) => c.ground,
    text: (d) =>
      say(
        d,
        'Walk with W A S D, hold Shift to run. Press Space to hop, hold it to fly.',
        'Walk with your left thumb, hold Run to run. Tap Hop to hop, hold it to fly.',
        (b) => `Walk with ${b('lstick')}. Press ${b('south')} to hop, hold it to fly.`,
      ),
  },
  {
    id: 'glint',
    when: (c) => !c.ground && c.startDistance <= GUIDE_GLINT_FAR_M && c.startDistance > GUIDE_GLINT_NEAR_M,
    text: () => 'A gold glint marks a race start. Fly to it to race a train.',
  },
  {
    id: 'rising',
    when: (c) => !c.ground && c.rising >= GUIDE_RISING_MS,
    text: () => 'Rising air. Stop flapping and let it lift you.',
  },
  {
    id: 'fly',
    when: (c) => !c.ground && c.flying >= GUIDE_FLY_AFTER_S,
    text: (d) =>
      say(
        d,
        'Steer with the mouse or A and D. W or Space flaps, S brakes, Shift dives.',
        'Steer with your thumbs: the left half climbs and dives, the right half turns. Hold Flap to flap.',
        (b) => `Steer with ${b('lstick')}. ${b('r2')} flaps, ${b('l2')} brakes, ${b('rstick')} down dives.`,
      ),
  },
]

export function guideText(id: GuideId, device: ControlDevice): string {
  return GUIDE.find((step) => step.id === id)!.text(device)
}

/** Each hint shows once ever; one `offer` returns is stored as seen at once, so a reload cannot bring it back. */
export class EagleGuide {
  private readonly seen: Set<GuideId>

  constructor(private readonly store: KeyValueStore | null) {
    this.seen = new Set(readSeen(store))
  }

  get done(): boolean {
    return GUIDE.every((step) => this.seen.has(step.id))
  }

  offer(c: GuideContext): GuideId | null {
    // The steering hint comes before any other, since the rest assume the player can fly.
    const first = this.seen.has('fly') ? GUIDE : GUIDE.filter((step) => step.id === 'fly' || step.id === 'card' || step.id === 'perch')
    const step = first.find((s) => !this.seen.has(s.id) && s.when(c))
    if (!step) return null
    this.seen.add(step.id)
    try {
      this.store?.setItem(GUIDE_STORAGE_KEY, JSON.stringify([...this.seen]))
    } catch {
      // Full or blocked storage: the hints are remembered for this visit only.
    }
    return step.id
  }
}

function readSeen(store: KeyValueStore | null): GuideId[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(GUIDE_STORAGE_KEY) ?? '[]')
    const ids = GUIDE.map((step) => step.id) as string[]
    return Array.isArray(parsed) ? parsed.filter((id): id is GuideId => typeof id === 'string' && ids.includes(id)) : []
  } catch {
    return []
  }
}
