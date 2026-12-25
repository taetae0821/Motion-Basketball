import { describe, expect, it } from 'vitest'
import { DribbleDetector, handsUp } from './dribble'
import { bodyMeasures, POSE, type ArmSample, type LM } from './landmarks'

/** wrist height trace for n dribbles: hand bouncing between top and bottom, 30 fps */
function dribbles(n: number, top = -0.8, bottom = -1.3, periodMs = 500) {
  const out: [number, number][] = []
  const dt = 33
  for (let t = 0; t < n * periodMs + 200; t += dt) {
    const phase = (t % periodMs) / periodMs
    out.push([t, top + (bottom - top) * Math.sin(phase * Math.PI)])
  }
  return out
}

const run = (d: DribbleDetector, trace: [number, number | null][]) => trace.filter(([t, y]) => d.update(y, t)).length

describe('DribbleDetector', () => {
  it('counts each push down / back up once', () => {
    const d = new DribbleDetector()
    expect(run(d, dribbles(5))).toBe(5)
    expect(d.count).toBe(5)
  })
  it('ignores small tremors', () => {
    const d = new DribbleDetector()
    expect(run(d, dribbles(5, -0.8, -0.9))).toBe(0)
  })
  it('ignores motion above the shoulder (that is not a dribble)', () => {
    const d = new DribbleDetector()
    expect(run(d, dribbles(5, 0.8, 0.3))).toBe(0)
  })
  it('ignores a slow lowering of the hand', () => {
    const d = new DribbleDetector()
    const slow: [number, number][] = []
    for (let t = 0; t < 3000; t += 33) slow.push([t, -0.2 - 0.6 * Math.sin((t / 3000) * Math.PI)])
    expect(run(d, slow)).toBe(0)
  })
  it('keeps working through dropped frames and reports activity', () => {
    const d = new DribbleDetector()
    const tr: [number, number | null][] = dribbles(3).map(([t, y], i) => [t, i % 4 === 1 ? null : y])
    expect(run(d, tr)).toBe(3)
    expect(d.isActive(1500)).toBe(true)
    expect(d.isActive(5000)).toBe(false)
  })
})

describe('handsUp', () => {
  const arm = (y: number): ArmSample => ({ t: 0, wrist: { x: 0, y }, elbow: { x: 0, y: 0 }, elbowAngle: 160, elevation: 80 })
  it('counts raised hands', () => {
    expect(handsUp(arm(1.2), arm(1.1))).toBe(1)
    expect(handsUp(arm(1.2), arm(-0.5))).toBe(0.5)
    expect(handsUp(arm(-1), null)).toBe(0)
  })
})

describe('bodyMeasures', () => {
  const lm = (x: number, y: number, visibility = 0.99): LM => ({ x, y, z: 0, visibility })
  const pose = (cx: number, wristY: number) => {
    const p = Array.from({ length: 33 }, () => lm(0.5, 0.5))
    p[POSE.RIGHT_SHOULDER] = lm(cx - 0.1, 0.4)
    p[POSE.LEFT_SHOULDER] = lm(cx + 0.1, 0.4)
    p[POSE.RIGHT_WRIST] = lm(cx - 0.12, wristY, 0.5)
    return p
  }
  it('stepping to the player right (image left) gives positive bodyX', () => {
    expect(bodyMeasures(pose(0.5, 0.6), 'right', 1).bodyX).toBeCloseTo(0)
    expect(bodyMeasures(pose(0.3, 0.6), 'right', 1).bodyX!).toBeGreaterThan(0.5)
  })
  it('measures the wrist even when it is slightly below the frame', () => {
    const m = bodyMeasures(pose(0.5, 1.05), 'right', 1)
    expect(m.wristY!).toBeLessThan(-2)
  })
})
