import { describe, expect, it } from 'vitest'
import { ShotController, type TrackingFrame } from './shotController'
import { mapSnapToShot } from './shotMapping'
import { learnSnapModel, SnapCandidateFinder, type SnapCandidate } from './snapLearning'
import { WristFlickDetector } from './wristSnap'

/** Feed a bend-angle trace (one value per 33 ms frame) and collect candidates. */
function cut(trace: number[], t0 = 0, aboveHead = true) {
  const f = new SnapCandidateFinder()
  const out: SnapCandidate[] = []
  trace.forEach((v, i) => {
    const c = f.update(v, t0 + i * 33, aboveHead)
    if (c) out.push(c)
  })
  return out
}

const hold = (v: number, n: number) => Array.from({ length: n }, () => v)
/** linear ramp from a to b over n frames (excluding a) */
const ramp = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 1)) / n)

/** slow cock back, quick snap forward */
const snapTrace = (from = -40, to = 20, snapFrames = 3) => [
  ...hold(0, 5),
  ...ramp(0, from, 10),
  ...hold(from, 5),
  ...ramp(from, to, snapFrames),
  ...hold(to, 6),
]

describe('SnapCandidateFinder', () => {
  it('cuts a cock + snap into two candidates with the right direction, size and speed', () => {
    const cs = cut(snapTrace())
    expect(cs).toHaveLength(2)
    const [cock, snap] = cs
    expect(cock.dir).toBe(-1)
    expect(snap.dir).toBe(1)
    expect(snap.amount).toBeCloseTo(60, 0)
    expect(snap.speed).toBeGreaterThan(cock.speed * 2)
    expect(snap.durationMs).toBeLessThanOrEqual(120)
  })
  it('ignores small jitter', () => {
    const jitter = Array.from({ length: 60 }, (_, i) => Math.sin(i) * 4)
    expect(cut(jitter)).toHaveLength(0)
  })
})

describe('learnSnapModel', () => {
  const snaps = (sign = 1) =>
    [0, 1, 2, 3, 4, 5].flatMap((k) => cut(snapTrace(-40 - k * 3, 20 + k * 2, 3 + (k % 2)).map((v) => v * sign), k * 5000))
  /** ordinary movement: slow, wide bends both ways and small quick wiggles */
  const others = [
    ...cut([...hold(0, 3), ...ramp(0, 50, 20), ...hold(50, 5), ...ramp(50, -30, 25), ...hold(-30, 5)]),
    ...cut([...hold(0, 3), ...ramp(0, 20, 2), ...hold(20, 4), ...ramp(20, 0, 2), ...hold(0, 4), ...ramp(0, 22, 2), ...hold(22, 4)]),
    ...cut([...hold(0, 3), ...ramp(0, 70, 15), ...hold(70, 5)]),
  ]

  it('learns thresholds that accept every snap and reject ordinary movement', () => {
    const m = learnSnapModel(snaps(), others)!
    expect(m).not.toBeNull()
    expect(m.invert).toBe(false)
    expect(m.positives).toBe(6)
    expect(m.tpr).toBe(1)
    expect(m.fpr).toBe(0)
    expect(m.refSpeed).toBeGreaterThan(300)
    // the learned thresholds really separate them in the live detector
    for (const c of others.filter((o) => o.dir === 1)) {
      expect(c.amount >= m.flick.delta && c.speed >= m.flick.minSpeed).toBe(false)
    }
  })
  it('detects a reversed wrist-angle sign from the data', () => {
    const m = learnSnapModel(snaps(-1), others.map((c) => ({ ...c, dir: -c.dir as 1 | -1, end: -c.end })))!
    expect(m.invert).toBe(true)
    expect(m.tpr).toBe(1)
  })
  it('needs enough snaps', () => {
    expect(learnSnapModel(cut(snapTrace()), others)).toBeNull()
  })
  it('a learned model fires on the snap but not on a slow wide bend', () => {
    const m = learnSnapModel(snaps(), others)!
    const d = new WristFlickDetector(m.flick)
    const run = (trace: number[]) => trace.some((v, i) => d.update(v, i * 33).fired)
    expect(run(snapTrace(-45, 20, 3))).toBe(true)
    d.reset()
    expect(run([...hold(0, 3), ...ramp(0, 70, 15), ...hold(70, 5)])).toBe(false)
  })
})

describe('wrist-only shot (snap mode)', () => {
  it('power follows the snap speed relative to the learned reference', () => {
    const slow = mapSnapToShot({ amount: 50, speed: 300 }, undefined, 400)
    const fast = mapSnapToShot({ amount: 50, speed: 600 }, undefined, 400)
    expect(fast.power).toBeGreaterThan(slow.power)
    expect(mapSnapToShot({ amount: 50, speed: 400 }, undefined, 400).power).toBeCloseTo(0.5)
    expect(mapSnapToShot({ amount: 50, speed: 400 }, undefined, 800).power).toBeCloseTo(0.25)
  })
  it('without the aiming hand the shot is straight with the default arc', () => {
    const s = mapSnapToShot({ amount: 50, speed: 400 })
    expect(s.yawDeg).toBe(0)
    expect(s.arcDeg).toBe(0)
  })

  it('arm motion does not change the shot, only the wrist does', () => {
    const shoot = (armSpeed: number, snapFrames: number) => {
      const c = new ShotController(undefined, { trigger: 'snap', offHandAim: false, snapRefSpeed: 400 })
      const frames: TrackingFrame[] = []
      const flex = [...hold(-40, 10), ...ramp(-40, 20, snapFrames), ...hold(20, 3)]
      flex.forEach((f, i) =>
        frames.push({
          t: i * 33,
          arm: {
            t: i * 33,
            wrist: { x: 0, y: 1.2 + i * 0.033 * armSpeed },
            elbow: { x: 0, y: 0.6 },
            elbowAngle: 150,
            elevation: 80,
            headY: 0.8,
          },
          pinch: 1,
          flex: f,
        }),
      )
      const rel = frames.flatMap((f) => c.update(f)).find((e) => e.type === 'release')
      return rel?.type === 'release' ? rel.shot.power : null
    }
    expect(shoot(0, 3)).not.toBeNull()
    expect(shoot(0, 3)).toBeCloseTo(shoot(6, 3)!) // fast arm, same wrist → same power
    expect(shoot(0, 2)!).toBeGreaterThan(shoot(0, 4)!) // faster wrist → more power
  })
})
