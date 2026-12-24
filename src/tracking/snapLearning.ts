import { clamp } from '../lib/vec'
import { snapSpeed, type FlickOptions } from './wristSnap'

/**
 * Personal wrist-snap learning.
 *
 * The user records (a) a few of their real wrist snaps and (b) some ordinary hand movement.
 * Every quick wrist bend in either direction is cut out as a "candidate" with its size, speed
 * and duration. `learnSnapModel` then finds which direction is the snap (the fast one) and the
 * thresholds that accept the real snaps while rejecting the ordinary movements.
 */

export interface SnapCandidate {
  /** +1 = bend increased (forward with the default sign), -1 = decreased */
  dir: 1 | -1
  /** size of the bend change, degrees (positive) */
  amount: number
  /** ms from the start of the bend to its peak */
  durationMs: number
  /** average speed, deg/s */
  speed: number
  /** bend angle at the peak, degrees (raw sign) */
  end: number
  /** wrist was above the head at the peak */
  aboveHead: boolean
}

/** bends smaller than this are ignored as noise */
export const CANDIDATE_MIN_AMOUNT = 12
const LOOKBACK_MS = 600
/** a bend ends when it stops progressing for this long, or reverses by REVERSE_DEG */
const SETTLE_MS = 80
const REVERSE_DEG = 4

interface Active {
  dir: 1 | -1
  startT: number
  startFlex: number
  peak: number
  peakT: number
  aboveHead: boolean
}

/** Cuts a stream of wrist-bend angles into candidate movements (both directions). */
export class SnapCandidateFinder {
  private hist: { t: number; flex: number }[] = []
  private active: Active | null = null

  reset() {
    this.hist = []
    this.active = null
  }

  /** Returns a candidate when one just finished. */
  update(flex: number | null, t: number, aboveHead: boolean): SnapCandidate | null {
    const a = this.active
    if (flex === null) {
      return a && t - a.peakT > SETTLE_MS ? this.finish() : null
    }
    if (a) {
      if (a.dir * (flex - a.peak) > 0) {
        a.peak = flex
        a.peakT = t
        a.aboveHead = aboveHead
        return null
      }
      if (a.dir * (a.peak - flex) > REVERSE_DEG || t - a.peakT > SETTLE_MS) {
        const c = this.finish()
        this.hist = [{ t, flex }]
        return c
      }
      return null
    }
    while (this.hist.length && this.hist[0].t < t - LOOKBACK_MS) this.hist.shift()
    let lo = { t, flex }
    let hi = { t, flex }
    for (const h of this.hist) {
      // latest frame at the extreme = where the movement actually started
      if (h.flex <= lo.flex) lo = h
      if (h.flex >= hi.flex) hi = h
    }
    this.hist.push({ t, flex })
    const rise = flex - lo.flex
    const fall = hi.flex - flex
    if (Math.max(rise, fall) >= CANDIDATE_MIN_AMOUNT) {
      const up = rise >= fall
      const from = up ? lo : hi
      this.active = { dir: up ? 1 : -1, startT: from.t, startFlex: from.flex, peak: flex, peakT: t, aboveHead }
    }
    return null
  }

  private finish(): SnapCandidate | null {
    const a = this.active
    this.active = null
    if (!a) return null
    const amount = Math.abs(a.peak - a.startFlex)
    const durationMs = a.peakT - a.startT
    return { dir: a.dir, amount, durationMs, speed: snapSpeed(amount, durationMs), end: a.peak, aboveHead: a.aboveHead }
  }
}

export interface SnapModel {
  /** the snap decreases the raw bend angle → flip the sign */
  invert: boolean
  flick: FlickOptions
  /** median snap speed of the user, deg/s → power 0.5 */
  refSpeed: number
  /** share of recorded snaps the thresholds accept */
  tpr: number
  /** share of ordinary movements (in the snap direction) the thresholds would wrongly accept */
  fpr: number
  positives: number
  negatives: number
}

export const MIN_POSITIVES = 3

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[clamp(Math.floor(q * (s.length - 1)), 0, s.length - 1)]
}

const DELTAS = Array.from({ length: 66 }, (_, i) => 15 + i) // 15..80°
const SPEEDS = Array.from({ length: 41 }, (_, i) => i * 50) // 0..2000°/s

/**
 * Learns snap thresholds from recorded snaps (`snaps`: everything recorded while the user
 * was snapping, including the wind-up in the other direction) and ordinary movement (`others`).
 * Returns null when there are too few snaps.
 */
export function learnSnapModel(snaps: SnapCandidate[], others: SnapCandidate[]): SnapModel | null {
  // the snap direction is the one with the faster movements (cocking back is slower)
  const byDir = (d: 1 | -1) => snaps.filter((c) => c.dir === d)
  const up = byDir(1)
  const down = byDir(-1)
  const score = (cs: SnapCandidate[]) => (cs.length >= MIN_POSITIVES ? median(cs.map((c) => c.speed)) : -1)
  if (score(up) < 0 && score(down) < 0) return null
  const dir: 1 | -1 = score(up) >= score(down) ? 1 : -1
  const pos = dir === 1 ? up : down
  const neg = others.filter((c) => c.dir === dir)

  const rate = (cs: SnapCandidate[], delta: number, speed: number) =>
    cs.length ? cs.filter((c) => c.amount >= delta && c.speed >= speed).length / cs.length : 0

  // maximize accepted snaps while punishing accepted ordinary movements twice as hard
  let best = -Infinity
  let bestPairs: [number, number][] = []
  for (const d of DELTAS) {
    for (const v of SPEEDS) {
      const s = rate(pos, d, v) - 2 * rate(neg, d, v)
      if (s > best + 1e-9) {
        best = s
        bestPairs = [[d, v]]
      } else if (Math.abs(s - best) < 1e-9) bestPairs.push([d, v])
    }
  }
  // middle of the best region = largest margin on both sides
  const delta = median(bestPairs.map((p) => p[0]))
  const nearest = bestPairs.reduce((a, b) => (Math.abs(b[0] - delta) < Math.abs(a[0] - delta) ? b : a))
  const chosenDelta = nearest[0]
  const minSpeed = median(bestPairs.filter((p) => p[0] === chosenDelta).map((p) => p[1]))

  // ends of the snaps, in the snap's own sign
  const ends = pos.map((c) => c.end * dir)
  const minEnd = Math.min(0, Math.round(quantile(ends, 0.1) - 10))
  const windowMs = Math.round(clamp(Math.max(...pos.map((c) => c.durationMs)) * 1.5, 150, 600))

  return {
    invert: dir === -1,
    flick: { delta: chosenDelta, minSpeed, minEnd, windowMs },
    refSpeed: Math.max(50, median(pos.map((c) => c.speed))),
    tpr: rate(pos, chosenDelta, minSpeed),
    fpr: rate(neg, chosenDelta, minSpeed),
    positives: pos.length,
    negatives: neg.length,
  }
}
