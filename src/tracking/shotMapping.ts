import { clamp, lerp, regressionSlope, type Vec2 } from '../lib/vec'
import type { ArmSample } from './landmarks'
import type { Aim } from './wristSnap'

/** Ring buffer of recent arm samples with timestamps (ms). */
export class MotionHistory {
  private samples: ArmSample[] = []
  private readonly keepMs: number

  constructor(keepMs = 1200) {
    this.keepMs = keepMs
  }

  push(s: ArmSample) {
    const last = this.samples[this.samples.length - 1]
    // drop out-of-order / duplicate timestamps (camera frames may repeat)
    if (last && s.t <= last.t) return
    this.samples.push(s)
    const cutoff = s.t - this.keepMs
    while (this.samples.length && this.samples[0].t < cutoff) this.samples.shift()
  }

  clear() {
    this.samples = []
  }

  get length() {
    return this.samples.length
  }

  latest(): ArmSample | undefined {
    return this.samples[this.samples.length - 1]
  }

  /** Samples with t in [tEnd - windowMs, tEnd]. */
  window(tEnd: number, windowMs: number): ArmSample[] {
    return this.samples.filter((s) => s.t <= tEnd && s.t >= tEnd - windowMs)
  }
}

export interface ReleaseFeatures {
  /** wrist velocity, shoulder widths / second (x = player's right, y = up) */
  wristVel: Vec2
  /** elbow angle change rate, degrees / second (positive = extending) */
  extensionRate: number
  elbowAngle: number
  elevation: number
  /** combined motion speed used for power, shoulder widths / second */
  motionSpeed: number
  sampleCount: number
}

export const RELEASE_WINDOW_MS = 160
/** deg/s of elbow extension that counts as 1 shoulder-width/s of motion */
const EXTENSION_TO_SPEED = 300

/**
 * Measures the arm motion right before the fingers opened. Uses a least-squares fit over
 * timestamped samples, so the result doesn't depend on the camera frame rate.
 */
export function computeReleaseFeatures(
  history: MotionHistory,
  releaseTime: number,
  windowMs = RELEASE_WINDOW_MS,
): ReleaseFeatures | null {
  let win = history.window(releaseTime, windowMs)
  if (win.length < 2) win = history.window(releaseTime, windowMs * 2)
  if (win.length < 2) return null
  const ts = win.map((s) => s.t / 1000)
  const vx = regressionSlope(ts, win.map((s) => s.wrist.x))
  const vy = regressionSlope(ts, win.map((s) => s.wrist.y))
  const extensionRate = regressionSlope(ts, win.map((s) => s.elbowAngle))
  const last = win[win.length - 1]
  const motionSpeed = Math.hypot(vx, Math.max(vy, 0)) + Math.max(extensionRate, 0) / EXTENSION_TO_SPEED
  return {
    wristVel: { x: vx, y: vy },
    extensionRate,
    elbowAngle: last.elbowAngle,
    elevation: last.elevation,
    motionSpeed,
    sampleCount: win.length,
  }
}

export interface ShotCalibration {
  /** motionSpeed (shoulder widths/s) of the player's "normal" shot → maps to power 0.5 */
  referenceSpeed: number
  /** user sensitivity multiplier */
  sensitivity: number
  /** natural sideways bias of the player's shot (degrees), subtracted from yaw */
  yawBias: number
  /** releases weaker than this are treated as "not a shot" */
  minPower: number
}

export const DEFAULT_CALIBRATION: ShotCalibration = {
  referenceSpeed: 4,
  sensitivity: 1,
  yawBias: 0,
  minPower: 0.12,
}

export const SPEED_MIN = 3.5
export const SPEED_MAX = 12
/** arm elevation (deg) that produces the default arc */
export const NEUTRAL_ELEVATION = 55
/** wrist-snap shots are always released above the head, so their neutral elevation is higher */
export const NEUTRAL_ELEVATION_SNAP = 75
export const ARC_LIMIT = 15
export const YAW_LIMIT = 15

export interface ShotParams {
  /** 0..1.25 */
  power: number
  /** ball launch speed, m/s */
  speed: number
  /**
   * arc offset in degrees relative to the distance's reference arc (positive = higher arc).
   * The game turns this into an absolute launch angle once it knows where the hoop is.
   */
  arcDeg: number
  /** sideways angle, degrees (positive = right) */
  yawDeg: number
  hints: string[]
  features: ReleaseFeatures | null
  /** true when arc / sideways angle came from the off-hand aim */
  aimed: boolean
  /** wrist snap that fired the shot (snap mode) */
  snap?: { amount: number; speed: number }
  /**
   * launch speed relative to the ideal speed for the current distance (1 = exactly right).
   * When set, the game uses this instead of the absolute `speed`.
   */
  powerRatio?: number
  /** sideways error added after the aim assist (guide hand not on the ball) */
  extraYawDeg?: number
  /** the guide hand was off the ball at release */
  guideMissed?: boolean
}

export type ShotTrigger = 'snap' | 'pinch'

export interface MapOptions {
  trigger?: ShotTrigger
  /** off-hand aim at release; replaces the arm-derived arc and sideways angle */
  aim?: Aim | null
}

/** Raw yaw (before bias) from sideways wrist motion. */
export function rawYaw(f: ReleaseFeatures): number {
  return (Math.atan2(f.wristVel.x, Math.max(f.wristVel.y, 1)) * 180) / Math.PI * 0.6
}

/**
 * Maps the measured arm motion to launch parameters:
 * - power ← wrist speed + elbow extension speed (relative to calibrated reference)
 * - power penalty ← elbow not extended at release
 * - arc (launch angle offset) ← arm elevation at release
 * - left/right ← sideways wrist velocity
 */
export function mapFeaturesToShot(
  f: ReleaseFeatures,
  cal: ShotCalibration = DEFAULT_CALIBRATION,
  opts: MapOptions = {},
): ShotParams {
  const hints: string[] = []
  let power = clamp((0.5 * f.motionSpeed * cal.sensitivity) / Math.max(cal.referenceSpeed, 0.1), 0, 1.25)
  if (f.elbowAngle < 130) {
    power *= lerp(0.6, 1, clamp((f.elbowAngle - 90) / 40, 0, 1))
    hints.push('팔을 끝까지 펴면서 던지세요')
  }
  const neutral = opts.trigger === 'snap' ? NEUTRAL_ELEVATION_SNAP : NEUTRAL_ELEVATION
  const aim = opts.aim ?? null
  const arcDeg = aim ? aim.arcDeg : clamp((f.elevation - neutral) * 0.5, -ARC_LIMIT, ARC_LIMIT)
  if (!aim && f.elevation < 30) hints.push('팔을 더 위로 뻗어 보세요')
  const yawDeg = aim ? aim.yawDeg : clamp(rawYaw(f) - cal.yawBias, -YAW_LIMIT, YAW_LIMIT)
  return {
    aimed: aim !== null,
    power,
    speed: SPEED_MIN + Math.min(power, 1.25) * (SPEED_MAX - SPEED_MIN),
    arcDeg,
    yawDeg,
    hints,
    features: f,
  }
}

/** Default wrist-snap speed (deg/s) that maps to power 0.5, until the user's own snaps are learned. */
/** typical measured snap speed at 30 fps webcams (a snap is only 2–4 frames long) */
export const DEFAULT_SNAP_REF_SPEED = 900
/** how strongly the wrist speed changes the power: doubling the speed = +12 % launch speed */
export const SNAP_POWER_GAIN = 0.12
export const SNAP_RATIO_MIN = 0.75
/** capped low so an extra-hard snap only goes a little long instead of over the hoop */
export const SNAP_RATIO_MAX = 1.2

/**
 * Wrist speed → launch speed relative to the ideal one for the distance. The player's usual
 * snap speed (`refSpeed`) gives exactly the right power; faster goes long, slower falls short,
 * on a log scale so a much faster snap doesn't send the ball far over the hoop.
 */
export function snapPowerRatio(speed: number, refSpeed: number, sensitivity = 1): number {
  const n = Math.max((speed * sensitivity) / Math.max(refSpeed, 1), 1e-3)
  return clamp(1 + SNAP_POWER_GAIN * Math.log2(n), SNAP_RATIO_MIN, SNAP_RATIO_MAX)
}

/**
 * Wrist-only shot: power comes from how fast the wrist snapped (relative to the user's learned
 * snap speed); direction and arc come from the off-hand aim, or straight / default arc without it.
 */
export function mapSnapToShot(
  snap: { amount: number; speed: number },
  cal: ShotCalibration = DEFAULT_CALIBRATION,
  refSpeed = DEFAULT_SNAP_REF_SPEED,
  aim: Aim | null = null,
): ShotParams {
  const power = clamp((0.5 * snap.speed * cal.sensitivity) / Math.max(refSpeed, 1), 0, 1.25)
  return {
    power,
    powerRatio: snapPowerRatio(snap.speed, refSpeed, cal.sensitivity),
    speed: SPEED_MIN + power * (SPEED_MAX - SPEED_MIN),
    arcDeg: aim ? aim.arcDeg : 0,
    yawDeg: aim ? aim.yawDeg : 0,
    hints: [],
    features: null,
    aimed: aim !== null,
    snap: { amount: snap.amount, speed: snap.speed },
  }
}
