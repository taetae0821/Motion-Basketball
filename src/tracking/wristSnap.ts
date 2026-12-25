import { clamp, type Vec2, type Vec3 } from '../lib/vec'
import type { ArmSample } from './landmarks'

/**
 * Signed wrist bend in degrees, from 3D world landmarks.
 *  - forearm = pose world elbow → wrist
 *  - hand    = hand world wrist (0) → middle-finger knuckle (9)
 * The bend is measured in the plane spanned by the forearm and the direction toward the
 * camera (MediaPipe world: smaller z = closer to the camera):
 *   negative = hand cocked back (fingers pointing away from the camera, ball "set" position)
 *   0        = hand in line with the forearm
 *   positive = hand snapped forward toward the camera / the hoop (follow-through)
 * Returns null when the forearm points almost straight at the camera (bend is undefined).
 */
export function wristFlex(elbow: Vec3, wrist: Vec3, handWrist: Vec3, handKnuckle: Vec3): number | null {
  const f = norm({ x: wrist.x - elbow.x, y: wrist.y - elbow.y, z: wrist.z - elbow.z })
  const d = norm({ x: handKnuckle.x - handWrist.x, y: handKnuckle.y - handWrist.y, z: handKnuckle.z - handWrist.z })
  if (!f || !d) return null
  // toward-camera axis, made perpendicular to the forearm
  const c = { x: 0, y: 0, z: -1 }
  const cf = dot(c, f)
  const fwd = norm({ x: c.x - cf * f.x, y: c.y - cf * f.y, z: c.z - cf * f.z })
  if (!fwd) return null
  return (Math.atan2(dot(d, fwd), dot(d, f)) * 180) / Math.PI
}

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z
function norm(v: Vec3): Vec3 | null {
  const l = Math.hypot(v.x, v.y, v.z)
  return l < 1e-6 ? null : { x: v.x / l, y: v.y / l, z: v.z / l }
}

export interface FlickOptions {
  /** minimum forward bend change (deg) within windowMs that counts as a snap */
  delta: number
  windowMs: number
  /** the hand must end at least this far forward (deg) */
  minEnd: number
  /** minimum average snap speed (deg/s) */
  minSpeed: number
}

export const DEFAULT_FLICK: FlickOptions = { delta: 40, windowMs: 250, minEnd: 0, minSpeed: 0 }

export interface FlickResult {
  fired: boolean
  /** bend change of the detected snap (deg) */
  amount: number
  /** average bend speed of the snap (deg/s) */
  speed: number
}

/** Average speed of a bend change that took `dtMs` (at least one ~60 fps frame). */
export const snapSpeed = (amount: number, dtMs: number) => (amount / Math.max(dtMs, 16)) * 1000

/**
 * Detects a quick forward wrist snap: the bend rises by ≥ delta within windowMs and ends
 * in front of the forearm. Slow movements and cocking the wrist back don't fire.
 * After a snap the history is cleared, so one snap fires exactly once.
 */
export class WristFlickDetector {
  options: FlickOptions
  private hist: { t: number; flex: number }[] = []

  constructor(options: Partial<FlickOptions> = {}) {
    this.options = { ...DEFAULT_FLICK, ...options }
  }

  setOptions(o: Partial<FlickOptions>) {
    this.options = { ...this.options, ...o }
  }

  reset() {
    this.hist = []
  }

  update(flex: number | null, t: number): FlickResult {
    const { windowMs, delta, minEnd, minSpeed } = this.options
    while (this.hist.length && this.hist[0].t < t - windowMs) this.hist.shift()
    if (flex === null) return { fired: false, amount: 0, speed: 0 }
    let min = flex
    let tMin = t
    for (const h of this.hist) {
      if (h.flex <= min && h.t < t) {
        min = h.flex
        tMin = h.t
      }
    }
    this.hist.push({ t, flex })
    const amount = flex - min
    const speed = snapSpeed(amount, t - tMin)
    if (amount >= delta && flex >= minEnd && speed >= minSpeed) {
      this.hist = []
      return { fired: true, amount, speed }
    }
    return { fired: false, amount, speed }
  }
}

/** Shoulder widths the wrist must be above the nose to count as "above the head". */
export const HEAD_MARGIN = 0.25
/** Wrist height above the shoulder (shoulder widths) that counts as "ball raised". */
export const RAISED_HEIGHT = 0.5
/** Fallback head height above the shoulder when the face isn't visible. */
export const DEFAULT_HEAD_HEIGHT = 0.8

export function headHeight(arm: ArmSample) {
  return arm.headY ?? DEFAULT_HEAD_HEIGHT
}

export function isAboveHead(arm: ArmSample) {
  return arm.wrist.y > headHeight(arm) + HEAD_MARGIN
}

export function isRaised(arm: ArmSample) {
  return arm.wrist.y > RAISED_HEIGHT
}

export interface Aim {
  /** sideways angle, degrees (positive = right) */
  yawDeg: number
  /** arc offset, degrees (positive = higher) */
  arcDeg: number
}

export const AIM_YAW_LIMIT = 12
export const AIM_ARC_LIMIT = 15
/** degrees per shoulder width of off-hand movement */
export const AIM_YAW_GAIN = 15
export const AIM_ARC_GAIN = 20
/** default off-hand "center" (wrist relative to its shoulder, shoulder widths): raised in front */
export const DEFAULT_AIM_NEUTRAL: Vec2 = { x: 0, y: 0.7 }

/**
 * Off (guide) hand aiming: raise the non-shooting hand (wrist above its elbow) and move it
 * left/right to aim sideways, up/down to change the arc. Lowered hand → null (no aim).
 */
export function aimFromOffArm(arm: ArmSample | null, neutral: Vec2 = DEFAULT_AIM_NEUTRAL): Aim | null {
  if (!arm || arm.wrist.y <= arm.elbow.y) return null
  return {
    yawDeg: clamp((arm.wrist.x - neutral.x) * AIM_YAW_GAIN, -AIM_YAW_LIMIT, AIM_YAW_LIMIT),
    arcDeg: clamp((arm.wrist.y - neutral.y) * AIM_ARC_GAIN, -AIM_ARC_LIMIT, AIM_ARC_LIMIT),
  }
}

/** Exponentially smoothed aim; drops back to null when the off hand has been down for a while. */
export class AimSmoother {
  aim: Aim | null = null
  private lastSeen = -Infinity
  private lastT = -Infinity

  private readonly tauMs: number
  private readonly holdMs: number

  constructor(tauMs = 120, holdMs = 300) {
    this.tauMs = tauMs
    this.holdMs = holdMs
  }

  update(target: Aim | null, t: number): Aim | null {
    const dt = Math.max(0, t - this.lastT)
    this.lastT = t
    if (target) {
      this.lastSeen = t
      if (!this.aim) this.aim = { ...target }
      else {
        const a = 1 - Math.exp(-dt / this.tauMs)
        this.aim = {
          yawDeg: this.aim.yawDeg + (target.yawDeg - this.aim.yawDeg) * a,
          arcDeg: this.aim.arcDeg + (target.arcDeg - this.aim.arcDeg) * a,
        }
      }
    } else if (t - this.lastSeen > this.holdMs) this.aim = null
    return this.aim
  }

  reset() {
    this.aim = null
    this.lastSeen = -Infinity
  }

  /** Overwrite the current aim (used to latch the aim when the guide hand goes onto the ball). */
  set(aim: Aim | null, t: number) {
    this.aim = aim && { ...aim }
    this.lastSeen = t
  }
}

/** Wrists at most this far apart (shoulder widths) = the guide hand is on the ball. */
export const GUIDE_TOUCH = 0.8
/** At this distance (or when the guide hand isn't seen) the deviation is at its maximum. */
export const GUIDE_FAR = 1.8
export const GUIDE_MIN_DEV = 4
export const GUIDE_MAX_DEV = 12

/**
 * Sideways error (degrees) when the guide hand is not on the ball at release:
 * 0 when the wrists are together, otherwise 4°..12° to a random side (the ball slips off line).
 * `gap` = distance between the wrists in shoulder widths, null = guide hand not visible.
 */
export function guideDeviation(gap: number | null, rng: () => number = Math.random): number {
  if (gap !== null && gap <= GUIDE_TOUCH) return 0
  const g = gap ?? GUIDE_FAR
  const mag = GUIDE_MIN_DEV + (GUIDE_MAX_DEV - GUIDE_MIN_DEV) * clamp((g - GUIDE_TOUCH) / (GUIDE_FAR - GUIDE_TOUCH), 0, 1)
  return (rng() < 0.5 ? -1 : 1) * mag
}
