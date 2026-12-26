/**
 * How much of the trains each render tier draws, as plain data
 * (`npm run test:trains`). The tier's triangle and draw call caps in
 * `render/settings.ts` bound the sum; these keep the trains' share small.
 */

export interface TrainLevel {
  /** Metres within which a car's cut-down interior is drawn behind its glass; 0 for none. */
  interiorRange: number
  /** Metres within which a car is drawn in full, with bogies, pantograph and gangways. */
  nearDistance: number
  /** Metres within which bogies and wheelsets are drawn with every spring, damper and bolt. */
  detailDistance: number
  /** Whether cars past `nearDistance` cast sun shadows too. */
  farShadows: boolean
}

export const TRAIN_LEVELS: Readonly<Record<'high' | 'ultra', Readonly<TrainLevel>>> = {
  high: { interiorRange: 150, nearDistance: 320, detailDistance: 60, farShadows: false },
  ultra: { interiorRange: 220, nearDistance: 450, detailDistance: 110, farShadows: true },
}

/** Beyond this a train is under two pixels long and is not drawn, in metres. */
export const TRAIN_DRAW_DISTANCE = 9000
