/**
 * The named review states the evidence runs capture, as the shot URL each
 * one loads. Plain data, shared by the dev test hooks and `scripts/evidence.ts`.
 */

const SLICE = 'preset=alpgrum&weather=clear&quality=high&shot=1'
/** Above the Alp Grüm slope, looking north-west over Lagh da Palü to the Palü glacier. */
const VISTA_POSE = 'pose=46.3712,10.0352,380,46.3790,10.0080'

export const TEST_STATES = {
  'slice-vista': `${SLICE}&time=noon&${VISTA_POSE}`,
  'slice-train': `${SLICE}&time=noon&trainView=30`,
  'slice-interior': `${SLICE}&time=noon&cam=ride&look=forward`,
  'slice-night': `${SLICE}&time=night&${VISTA_POSE}`,
} as const satisfies Record<string, string>

export type TestState = keyof typeof TEST_STATES

export const TEST_STATE_NAMES = Object.keys(TEST_STATES) as TestState[]

export function isTestState(name: string): name is TestState {
  return Object.hasOwn(TEST_STATES, name)
}
