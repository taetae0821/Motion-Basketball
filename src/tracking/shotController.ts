import type { ArmSample } from './landmarks'
import { PinchDetector, type PinchOptions } from './pinch'
import {
  computeReleaseFeatures,
  DEFAULT_CALIBRATION,
  mapFeaturesToShot,
  MotionHistory,
  type ShotCalibration,
  type ShotParams,
} from './shotMapping'

/** One input frame, produced either by the webcam tracker or the dev (mouse) input. */
export interface TrackingFrame {
  /** ms, monotonic */
  t: number
  /** shooting arm, or null when it isn't tracked reliably */
  arm: ArmSample | null
  /** thumb–index ratio of the shooting hand, or null when the hand isn't found */
  pinch: number | null
}

/**
 * waiting: no ball available (previous ball still in flight / game paused)
 * ready:   ball available, waiting for a pinch
 * holding: ball grabbed
 * flying:  shot fired; `armNext()` must be called before another shot is possible
 */
export type ShotState = 'waiting' | 'ready' | 'holding' | 'flying'

export type CancelReason = 'lost' | 'weak' | 'tooShort'

export type ShotEvent =
  | { type: 'grab'; t: number }
  | { type: 'release'; t: number; shot: ShotParams }
  | { type: 'cancel'; t: number; reason: CancelReason; message: string }

export const CANCEL_MESSAGES: Record<CancelReason, string> = {
  lost: '손이나 팔이 인식되지 않아 공을 놓쳤습니다. 다시 잡아 주세요.',
  weak: '동작이 너무 약합니다. 팔을 뻗으면서 손가락을 떼세요.',
  tooShort: '공을 잡자마자 놓았습니다. 잠깐 잡은 뒤 던지세요.',
}

export const LOST_TIMEOUT_MS = 400
export const MIN_HOLD_MS = 150

export class ShotController {
  state: ShotState = 'ready'
  readonly pinch: PinchDetector
  readonly history = new MotionHistory()
  calibration: ShotCalibration
  private grabTime = 0
  private lastSeen = 0

  constructor(calibration: ShotCalibration = DEFAULT_CALIBRATION, pinchOptions: Partial<PinchOptions> = {}) {
    this.calibration = { ...calibration }
    this.pinch = new PinchDetector(pinchOptions)
  }

  /** Ball is ready to be grabbed again (after a shot / when unpausing). */
  armNext() {
    if (this.state === 'flying' || this.state === 'waiting') this.state = 'ready'
  }

  /** Disable shooting (pause / ball in flight). */
  suspend() {
    this.state = 'waiting'
  }

  reset() {
    this.state = 'ready'
    this.pinch.reset()
    this.history.clear()
  }

  update(frame: TrackingFrame): ShotEvent[] {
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
          const features = computeReleaseFeatures(this.history, releaseTime)
          const shot = features ? mapFeaturesToShot(features, this.calibration) : null
          if (!shot || shot.power < this.calibration.minPower) {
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
