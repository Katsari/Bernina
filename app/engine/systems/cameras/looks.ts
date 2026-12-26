/** Which way a ride looks at the start, as seen facing the way the train runs (`?look=`). */
export const RIDE_LOOKS = ['forward', 'left', 'right', 'back', 'up', 'ahead-left', 'ahead-right'] as const
export type RideLook = (typeof RIDE_LOOKS)[number]
