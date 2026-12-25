import type { ArmSample } from './landmarks'
import { PinchDetector, type PinchOptions } from './pinch'
import {
  computeReleaseFeatures,
  DEFAULT_CALIBRATION,
  DEFAULT_SNAP_REF_SPEED,
  mapFeaturesToShot,
  mapSnapToShot,
  MotionHistory,
  type ShotCalibration,
  type ShotParams,
  type ShotTrigger,
} from './shotMapping'
import {
  aimFromOffArm,
  AimSmoother,
  DEFAULT_AIM_NEUTRAL,
  isAboveHead,
  isRaised,
  WristFlickDetector,
  type Aim,
  type FlickOptions,
} from './wristSnap'
import type { Vec2 } from '../lib/vec'

/** One input frame, produced either by the webcam tracker or the dev (mouse) input. */
export interface TrackingFrame {
  /** ms, monotonic */
  t: number
  /** shooting arm, or null when it isn't tracked reliably */
  arm: ArmSample | null
  /** thumb–index ratio of the shooting hand, or null when the hand isn't found */
  pinch: number | null
  /** signed wrist bend of the shooting hand (deg, + = snapped forward); webcam only */
  flex?: number | null
  /** the other (aiming) arm; webcam only */
  offArm?: ArmSample | null
  /** shooting wrist height for dribbling (looser than `arm`); webcam only */
  wristY?: number | null
  /** body position left/right in the camera image (shoulder widths); webcam only */
  bodyX?: number | null
}

/**
 * waiting: no ball available (previous ball still in flight / game paused)
 * ready:   ball available, waiting for a pinch (pinch mode) / the hand to be raised (snap mode)
 * holding: ball grabbed / raised
 * flying:  shot fired; `armNext()` must be called before another shot is possible
 */
export type ShotState = 'waiting' | 'ready' | 'holding' | 'flying'

export type CancelReason = 'lost' | 'weak' | 'tooShort' | 'lowered'

export type ShotEvent =
  | { type: 'grab'; t: number }
  | { type: 'release'; t: number; shot: ShotParams }
  | { type: 'cancel'; t: number; reason: CancelReason; message: string }
  /** something happened that didn't count as a shot (UI hint only, state unchanged) */
  | { type: 'hint'; t: number; message: string }

export const CANCEL_MESSAGES: Record<CancelReason, string> = {
  lost: '손이나 팔이 인식되지 않아 공을 놓쳤습니다. 다시 잡아 주세요.',
  weak: '동작이 너무 약합니다. 팔을 뻗으면서 손가락을 떼세요.',
  tooShort: '공을 잡자마자 놓았습니다. 잠깐 잡은 뒤 던지세요.',
  lowered: '',
}

export const SNAP_MESSAGES = {
  weak: '손목 스냅이 너무 약합니다. 손목을 더 빠르게 꺾으세요.',
  tooShort: '손을 올리자마자 꺾었습니다. 잠깐 멈춘 뒤 던지세요.',
  notAboveHead: '손목을 머리 위에서 꺾어야 슛이 됩니다. 손을 더 높이 올리세요.',
}

export const LOST_TIMEOUT_MS = 400
export const MIN_HOLD_MS = 150
/** snap mode: the wrist must stay below the "raised" height this long before the ball is lowered */
export const LOWER_TIMEOUT_MS = 300

export interface ControllerOptions {
  trigger: ShotTrigger
  pinch: Partial<PinchOptions>
  flick: Partial<FlickOptions>
  /** flip the wrist-bend sign if the camera reports it the other way round */
  flickInvert: boolean
  offHandAim: boolean
  aimNeutral: Vec2
  /** the user's typical snap speed (deg/s) → power 0.5 */
  snapRefSpeed: number
}

const DEFAULT_OPTIONS: ControllerOptions = {
  trigger: 'pinch',
  pinch: {},
  flick: {},
  flickInvert: false,
  offHandAim: true,
  aimNeutral: DEFAULT_AIM_NEUTRAL,
  snapRefSpeed: DEFAULT_SNAP_REF_SPEED,
}

export class ShotController {
  state: ShotState = 'ready'
  readonly pinch: PinchDetector
  readonly flick: WristFlickDetector
  readonly aimSmoother = new AimSmoother()
  readonly history = new MotionHistory()
  calibration: ShotCalibration
  trigger: ShotTrigger
  flickInvert: boolean
  offHandAim: boolean
  aimNeutral: Vec2
  snapRefSpeed: number
  /** last signed wrist bend (after invert), for the UI */
  flex: number | null = null
  private grabTime = 0
  private lastSeen = 0
  private lastRaised = 0

  constructor(calibration: ShotCalibration = DEFAULT_CALIBRATION, options: Partial<ControllerOptions> = {}) {
    const o = { ...DEFAULT_OPTIONS, ...options }
    this.calibration = { ...calibration }
    this.pinch = new PinchDetector(o.pinch)
    this.flick = new WristFlickDetector(o.flick)
    this.trigger = o.trigger
    this.flickInvert = o.flickInvert
    this.offHandAim = o.offHandAim
    this.aimNeutral = o.aimNeutral
    this.snapRefSpeed = o.snapRefSpeed
  }

  setOptions(o: Partial<ControllerOptions>) {
    if (o.trigger && o.trigger !== this.trigger) {
      this.trigger = o.trigger
      this.reset()
    }
    if (o.pinch) this.pinch.setOptions(o.pinch)
    if (o.flick) this.flick.setOptions(o.flick)
    if (o.flickInvert !== undefined) this.flickInvert = o.flickInvert
    if (o.offHandAim !== undefined) this.offHandAim = o.offHandAim
    if (o.aimNeutral) this.aimNeutral = o.aimNeutral
    if (o.snapRefSpeed) this.snapRefSpeed = o.snapRefSpeed
  }

  /** current (smoothed) off-hand aim, null when the off hand is down or aiming is disabled */
  get aim(): Aim | null {
    return this.offHandAim ? this.aimSmoother.aim : null
  }

  /** Ball is ready to be grabbed again (after a shot / when unpausing). */
  armNext() {
    if (this.state === 'flying' || this.state === 'waiting') {
      this.state = 'ready'
      this.flick.reset()
    }
  }

  /** Disable shooting (pause / ball in flight). */
  suspend() {
    this.state = 'waiting'
  }

  reset() {
    this.state = 'ready'
    this.pinch.reset()
    this.flick.reset()
    this.aimSmoother.reset()
    this.history.clear()
  }

  /** Arm motion right before `releaseTime` → shot, or a cancel reason. */
  private makeShot(releaseTime: number): ShotParams | null {
    const features = computeReleaseFeatures(this.history, releaseTime)
    if (!features) return null
    const shot = mapFeaturesToShot(features, this.calibration, { trigger: this.trigger, aim: this.aim })
    return shot.power < this.calibration.minPower ? null : shot
  }

  update(frame: TrackingFrame): ShotEvent[] {
    this.aimSmoother.update(this.offHandAim ? aimFromOffArm(frame.offArm ?? null, this.aimNeutral) : null, frame.t)
    return this.trigger === 'snap' ? this.updateSnap(frame) : this.updatePinch(frame)
  }

  /**
   * Wrist-snap mode: raising the shooting hand (with the hand visible) picks the ball up;
   * snapping the wrist forward while it is above the head shoots. Only the wrist decides:
   * the snap's speed sets the power, the off hand sets direction and arc (arm motion is ignored).
   */
  private updateSnap(frame: TrackingFrame): ShotEvent[] {
    const events: ShotEvent[] = []
    const arm = frame.arm
    const rawFlex = arm && frame.pinch !== null ? (frame.flex ?? null) : null
    const flex = rawFlex === null ? null : this.flickInvert ? -rawFlex : rawFlex
    const tracked = arm !== null && flex !== null
    this.flex = flex
    if (arm) this.history.push(arm)
    if (tracked) this.lastSeen = frame.t
    if (arm && isRaised(arm)) this.lastRaised = frame.t
    const snap = this.flick.update(flex, frame.t)

    switch (this.state) {
      case 'ready':
        if (tracked && isRaised(arm)) {
          this.state = 'holding'
          this.grabTime = frame.t
          this.lastSeen = frame.t
          this.lastRaised = frame.t
          events.push({ type: 'grab', t: frame.t })
        }
        break
      case 'holding': {
        if (!tracked && frame.t - this.lastSeen > LOST_TIMEOUT_MS) {
          this.state = 'ready'
          events.push({ type: 'cancel', t: frame.t, reason: 'lost', message: CANCEL_MESSAGES.lost })
          break
        }
        if (frame.t - this.lastRaised > LOWER_TIMEOUT_MS) {
          this.state = 'ready'
          events.push({ type: 'cancel', t: frame.t, reason: 'lowered', message: CANCEL_MESSAGES.lowered })
          break
        }
        if (!snap.fired || !arm) break
        if (!isAboveHead(arm)) {
          events.push({ type: 'hint', t: frame.t, message: SNAP_MESSAGES.notAboveHead })
          break
        }
        if (frame.t - this.grabTime < MIN_HOLD_MS) {
          events.push({ type: 'hint', t: frame.t, message: SNAP_MESSAGES.tooShort })
          break
        }
        const shot = mapSnapToShot(snap, this.calibration, this.snapRefSpeed, this.aim)
        if (shot.power < this.calibration.minPower) {
          events.push({ type: 'hint', t: frame.t, message: SNAP_MESSAGES.weak })
          break
        }
        this.state = 'flying'
        events.push({ type: 'release', t: frame.t, shot })
        break
      }
      case 'waiting':
      case 'flying':
        break
    }
    return events
  }

  private updatePinch(frame: TrackingFrame): ShotEvent[] {
    const events: ShotEvent[] = []
    const tracked = frame.arm !== null && frame.pinch !== null
    if (frame.arm) this.history.push(frame.arm)
    if (tracked) this.lastSeen = frame.t
    const p = this.pinch.update(tracked ? frame.pinch : null, frame.t)

    switch (this.state) {
      case 'ready':
        if (tracked && p.closed) {
          this.state = 'holding'
          this.grabTime = p.transitionTime ?? frame.t
          this.lastSeen = frame.t
          events.push({ type: 'grab', t: frame.t })
        }
        break
      case 'holding':
        if (!tracked && frame.t - this.lastSeen > LOST_TIMEOUT_MS) {
          this.state = 'ready'
          this.pinch.reset()
          events.push({ type: 'cancel', t: frame.t, reason: 'lost', message: CANCEL_MESSAGES.lost })
          break
        }
        if (p.changed === 'opened') {
          const releaseTime = p.transitionTime ?? frame.t
          if (releaseTime - this.grabTime < MIN_HOLD_MS) {
            this.state = 'ready'
            events.push({ type: 'cancel', t: frame.t, reason: 'tooShort', message: CANCEL_MESSAGES.tooShort })
            break
          }
          const shot = this.makeShot(releaseTime)
          if (!shot) {
            this.state = 'ready'
            events.push({ type: 'cancel', t: frame.t, reason: 'weak', message: CANCEL_MESSAGES.weak })
            break
          }
          this.state = 'flying'
          events.push({ type: 'release', t: frame.t, shot })
        }
        break
      case 'waiting':
      case 'flying':
        break
    }
    return events
  }
}
