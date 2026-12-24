import { toPlayerSpace, type LM } from './landmarks'

/** MediaPipe Hand indices. */
export const HAND = { WRIST: 0, THUMB_TIP: 4, INDEX_TIP: 8, MIDDLE_MCP: 9 } as const

/**
 * Thumb-tip ↔ index-tip distance divided by hand size (wrist ↔ middle-finger MCP),
 * so the value doesn't depend on how far the hand is from the camera.
 * Returns null when landmarks are missing or the hand is degenerate.
 */
export function pinchRatio(hand: LM[] | undefined, aspect: number): number | null {
  if (!hand || hand.length < 21) return null
  const p = (i: number) => toPlayerSpace(hand[i], aspect)
  const t = p(HAND.THUMB_TIP)
  const i = p(HAND.INDEX_TIP)
  const w = p(HAND.WRIST)
  const m = p(HAND.MIDDLE_MCP)
  const size = Math.hypot(w.x - m.x, w.y - m.y)
  if (size < 1e-4) return null
  return Math.hypot(t.x - i.x, t.y - i.y) / size
}

/**
 * Picks the detected hand belonging to the shooting arm: the hand whose wrist landmark is
 * closest to the pose wrist (handedness labels are unreliable with mirroring, proximity isn't).
 * `maxDist` is in normalized image units (aspect corrected).
 */
export function pickHandForWrist(
  hands: LM[][],
  poseWrist: LM | null | undefined,
  aspect: number,
  maxDist = 0.15,
): number {
  if (!poseWrist) return -1
  const pw = toPlayerSpace(poseWrist, aspect)
  let best = -1
  let bestD = maxDist
  hands.forEach((h, idx) => {
    if (!h || h.length < 21) return
    const hw = toPlayerSpace(h[HAND.WRIST], aspect)
    const d = Math.hypot(hw.x - pw.x, hw.y - pw.y)
    if (d <= bestD) {
      bestD = d
      best = idx
    }
  })
  return best
}

export interface PinchOptions {
  /** ratio below which the fingers count as touching */
  closeThreshold: number
  /** ratio above which the fingers count as apart (must be > closeThreshold: hysteresis) */
  openThreshold: number
  /** consecutive frames required to confirm a close */
  closeFrames: number
  /** consecutive frames required to confirm an open */
  openFrames: number
}

export const DEFAULT_PINCH: PinchOptions = {
  closeThreshold: 0.35,
  openThreshold: 0.55,
  closeFrames: 3,
  openFrames: 2,
}

export interface PinchUpdate {
  closed: boolean
  /** set on the frame the state flips */
  changed: 'closed' | 'opened' | null
  /** timestamp of the first frame of the confirmed transition (actual finger movement time) */
  transitionTime: number | null
}

/**
 * Debounced pinch detector with hysteresis:
 * - between closeThreshold and openThreshold the current state is kept (finger jitter tolerant)
 * - a state flip needs N consecutive frames beyond the threshold
 * - a missing hand (null ratio) keeps the state and resets pending counters
 */
export class PinchDetector {
  private opts: PinchOptions
  closed = false
  private pending = 0
  private pendingSince: number | null = null

  constructor(opts: Partial<PinchOptions> = {}) {
    this.opts = { ...DEFAULT_PINCH, ...opts }
    if (this.opts.openThreshold <= this.opts.closeThreshold) {
      this.opts.openThreshold = this.opts.closeThreshold + 0.05
    }
  }

  setOptions(opts: Partial<PinchOptions>) {
    this.opts = { ...this.opts, ...opts }
    if (this.opts.openThreshold <= this.opts.closeThreshold) {
      this.opts.openThreshold = this.opts.closeThreshold + 0.05
    }
  }

  get options(): Readonly<PinchOptions> {
    return this.opts
  }

  reset() {
    this.closed = false
    this.pending = 0
    this.pendingSince = null
  }

  update(ratio: number | null, t: number): PinchUpdate {
    const none: PinchUpdate = { closed: this.closed, changed: null, transitionTime: null }
    if (ratio === null || !Number.isFinite(ratio)) {
      this.pending = 0
      this.pendingSince = null
      return none
    }
    const wantsFlip = this.closed ? ratio > this.opts.openThreshold : ratio < this.opts.closeThreshold
    if (!wantsFlip) {
      this.pending = 0
      this.pendingSince = null
      return none
    }
    if (this.pending === 0) this.pendingSince = t
    this.pending++
    const needed = this.closed ? this.opts.openFrames : this.opts.closeFrames
    if (this.pending < needed) return none
    this.closed = !this.closed
    const transitionTime = this.pendingSince ?? t
    this.pending = 0
    this.pendingSince = null
    return { closed: this.closed, changed: this.closed ? 'closed' : 'opened', transitionTime }
  }
}
