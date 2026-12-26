// Pure-TS per-wheel audio parameter mapping for Bernina Drive Mode.
// Maps individual tire slip, load, surface kind, and suspension jolts to
// engine synth pitch/load, progressive pre-breakaway tire scrub/squeal,
// per-wheel gravel/snow/mud/water rumble, wind rush, and impact/thud one-shots.
import type { DriveState } from './physics'

export interface DriveSoundParams {
  /** Fundamental firing frequency for 4-cyl boxer (2 events/rev), Hz. */
  engineFreqHz: number
  /** Engine volume 0..1. */
  engineGain: number
  /** Throttle load 0..1 (opens lowpass filter and upper harmonics). */
  engineLoad: number
  /** Tire scrub / squeal gain 0..1 (begins softly before peak slip so you hear traction drop). */
  squealGain: number
  /** Tire squeal centre frequency, Hz. */
  squealFreqHz: number
  /** Per-wheel unpaved / shoulder / rail / snow / water rumble gain 0..1. */
  rumbleGain: number
  /** Rumble lowpass cutoff Hz (higher for gravel/rails, deeper for snow/grass). */
  rumbleFreqHz: number
  /** Aerodynamic wind rush gain 0..1. */
  windGain: number
  /** Impact one-shot trigger intensity 0..1 (latched with impactCount so 20 Hz audio never drops hits). */
  impactIntensity: number
  impactCount: number
  impactKind: 'wall' | 'vehicle'
  /** Heavy suspension landing thud one-shot trigger (latched with landingCount). */
  landingIntensity: number
  landingCount: number
  /** Per-wheel suspension bump/rail thud one-shot trigger (latched with bumpCount). */
  bumpIntensity: number
  bumpCount: number
}

export function createDriveSoundParams(): DriveSoundParams {
  return {
    engineFreqHz: 55,
    engineGain: 0,
    engineLoad: 0,
    squealGain: 0,
    squealFreqHz: 860,
    rumbleGain: 0,
    rumbleFreqHz: 190,
    windGain: 0,
    impactIntensity: 0,
    impactCount: 0,
    impactKind: 'wall',
    landingIntensity: 0,
    landingCount: 0,
    bumpIntensity: 0,
    bumpCount: 0,
  }
}

export function computeDriveSound(car: DriveState, out: DriveSoundParams): DriveSoundParams {
  // 4-cylinder boxer firing frequency: RPM / 60 * 2 (850 RPM -> ~28 Hz, 7400 RPM -> ~247 Hz).
  // Fade engine audio smoothly as deep water floods the engine bay.
  const engineAlive = Math.max(0, 1 - car.floodLevel * 1.35)
  out.engineFreqHz = Math.max(28, (car.rpm / 60) * 2)
  out.engineLoad = Math.min(1, car.throttleOut * 0.85 + car.rpmNorm * 0.25) * engineAlive
  out.engineGain = (0.22 + car.rpmNorm * 0.45 + car.throttleOut * 0.22) * (0.15 + 0.85 * engineAlive)

  const speedFactor = Math.min(1, car.speedKmh / 22)
  let squealAccum = 0
  let squealWeight = 0
  let peakWheelSlip = 0
  let rumbleAccum = 0
  let rumbleFreqSum = 0
  let rumbleWeight = 0

  for (let i = 0; i < 4; i++) {
    const w = car.wheels[i]!
    if (!w.grounded) continue
    const loadNorm = Math.min(1.6, w.loadN / 3100)
    const hardSurface = w.surface === 'asphalt' || w.surface === 'bridge' || w.surface === 'rock'

    if (hardSurface) {
      // Progressive scrub begins right near peak grip (86%) so normal straight-line driving stays silent
      // while spirited cornering and breakaway slides give clear auditory traction feedback.
      const wheelSlipVoice = Math.max(0, (w.slip - 0.86) / 0.58)
      if (wheelSlipVoice > 0) {
        squealAccum += Math.min(1.2, wheelSlipVoice) * loadNorm
        squealWeight += loadNorm
        if (w.slip > peakWheelSlip) peakWheelSlip = w.slip
      }
    } else {
      // Any individual wheel dipping onto gravel shoulder, grass, snow, mud, water, or rail ballast creates surface sound.
      const surfAmp =
        w.surface === 'water'
          ? 1.05
          : w.surface === 'gravel'
            ? 0.92
            : w.surface === 'mud'
              ? 0.88
              : w.surface === 'snow'
                ? 0.76
                : 0.72
      const surfFreq =
        w.surface === 'gravel'
          ? 340
          : w.surface === 'water'
            ? 290
            : w.surface === 'mud'
              ? 220
              : w.surface === 'snow'
                ? 165
                : 195
      const slipBoost = 1 + Math.min(0.6, w.slip * 0.35)
      rumbleAccum += surfAmp * slipBoost * 0.25
      rumbleFreqSum += surfFreq * surfAmp
      rumbleWeight += surfAmp
    }

    if (w.onTrack) {
      rumbleAccum += 0.28
      rumbleFreqSum += 390
      rumbleWeight += 1
    }
  }

  // Also include aggregate driftSlip as a fallback when tests populate car.driftSlip directly.
  const perWheelSqueal = squealWeight > 0 ? Math.min(1, (squealAccum / Math.max(1, squealWeight)) * 1.15) : 0
  const fallbackSqueal =
    car.surface === 'asphalt' || car.surface === 'bridge'
      ? Math.max(0, (car.driftSlip - 0.18) * 1.25)
      : 0
  const squealRaw = Math.max(perWheelSqueal, fallbackSqueal)
  out.squealGain = Math.min(1, squealRaw * speedFactor)
  out.squealFreqHz = 740 + Math.min(1.4, Math.max(peakWheelSlip, car.driftSlip)) * 310

  const rumbleSpeed = Math.min(1, car.speedKmh / 48)
  const waterWash = car.waterDepth > 0.06 ? Math.min(0.65, (car.speedKmh / 18) * 0.55 + (car.floating ? 0.22 : 0)) : 0
  out.rumbleGain = Math.min(1, Math.max(rumbleAccum * rumbleSpeed, waterWash))
  out.rumbleFreqHz = rumbleWeight > 0 ? rumbleFreqSum / rumbleWeight : car.waterDepth > 0.06 ? 290 : 190

  out.windGain = Math.min(1, Math.max(0, (car.speedKmh - 40) / 140))

  if (car.impactCount !== out.impactCount) {
    out.impactCount = car.impactCount
    out.impactIntensity = car.impact.intensity
    out.impactKind = car.impact.kind
  }
  if (car.landingCount !== out.landingCount) {
    out.landingCount = car.landingCount
    out.landingIntensity = car.landingIntensity
  }
  if (car.bumpCount !== out.bumpCount) {
    out.bumpCount = car.bumpCount
    out.bumpIntensity = car.bumpIntensity
  }

  return out
}
