import type { ArmSample } from './landmarks'
import { RAISED_HEIGHT } from './wristSnap'

export interface DribbleOptions {
  /** wrist must move this far down then up (shoulder widths) to count */
  minAmplitude: number
  /** turning-point hysteresis (shoulder widths), filters jitter */
  hysteresis: number
  /** the push down must take at most this long (ms) */
  maxDownMs: number
  /** the bottom of the dribble must be below the shoulder by this much (shoulder widths) */
  maxBottomY: number
  /** minimum time between two dribbles (ms) */
  refractoryMs: number
}

export const DEFAULT_DRIBBLE: DribbleOptions = {
  minAmplitude: 0.25,
  hysteresis: 0.06,
  maxDownMs: 600,
  maxBottomY: -0.2,
  refractoryMs: 150,
}

export interface DribbleEvent {
  t: number
  /** depth of the push, shoulder widths */
  amplitude: number
}

/** Counts as dribbling while the last dribble is at most this old. */
export const DRIBBLE_ACTIVE_MS = 1200

/**
 * Detects dribbles from the shooting wrist height: a quick push down below the shoulder
 * followed by the hand coming back up. Uses peak/valley detection with hysteresis, so
 * small tremors don't count and each push counts once.
 */
export class DribbleDetector {
  options: DribbleOptions
  lastDribble = -Infinity
  count = 0
  private dir: 'up' | 'down' = 'up'
  private max: { y: number; t: number } | null = null
  private min: { y: number; t: number } | null = null
  private peak: { y: number; t: number } | null = null

  constructor(options: Partial<DribbleOptions> = {}) {
    this.options = { ...DEFAULT_DRIBBLE, ...options }
  }

  reset() {
    this.dir = 'up'
    this.max = this.min = this.peak = null
    this.lastDribble = -Infinity
    this.count = 0
  }

  isActive(t: number) {
    return t - this.lastDribble <= DRIBBLE_ACTIVE_MS
  }

  /** Feed the wrist height (shoulder widths above the shoulder) or null when not tracked. */
  update(y: number | null, t: number): DribbleEvent | null {
    if (y === null) return null
    const o = this.options
    if (this.dir === 'up') {
      if (!this.max || y >= this.max.y) this.max = { y, t }
      if (y < this.max.y - o.hysteresis) {
        this.peak = this.max
        this.dir = 'down'
        this.min = { y, t }
      }
      return null
    }
    if (!this.min || y <= this.min.y) this.min = { y, t }
    if (y <= this.min.y + o.hysteresis) return null
    // valley found: hand turned back up
    const bottom = this.min
    const top = this.peak
    this.dir = 'up'
    this.max = { y, t }
    if (!top) return null
    const amplitude = top.y - bottom.y
    if (
      amplitude >= o.minAmplitude &&
      bottom.t - top.t <= o.maxDownMs &&
      bottom.y <= o.maxBottomY &&
      bottom.t - this.lastDribble >= o.refractoryMs
    ) {
      this.lastDribble = bottom.t
      this.count++
      return { t: bottom.t, amplitude }
    }
    return null
  }
}

/** 0 = no hands up, 0.5 = one, 1 = both (wrist above the "raised" height of its own shoulder). */
export function handsUp(arm: ArmSample | null, offArm: ArmSample | null): number {
  const up = (a: ArmSample | null) => (a && a.wrist.y > RAISED_HEIGHT ? 1 : 0)
  return (up(arm) + up(offArm)) / 2
}
