import { describe, expect, it } from 'vitest'
import { releasePoint } from '../game/GameEngine'
import {
  aimPoint,
  applyAssist,
  ASSIST_LEVELS,
  idealSpeed,
  launchVelocity,
  makeHoop,
  pitchFromArc,
  simulateShot,
} from '../game/physics'
import type { ArmSample } from './landmarks'
import { ShotController, type ShotEvent, type TrackingFrame } from './shotController'
import { mapSnapToShot, snapPowerRatio } from './shotMapping'
import { GUIDE_MAX_DEV, GUIDE_MIN_DEV, guideDeviation } from './wristSnap'

describe('wrist speed → power', () => {
  it('the usual snap speed gives exactly the right power; faster = longer, slower = shorter', () => {
    expect(snapPowerRatio(400, 400)).toBeCloseTo(1)
    expect(snapPowerRatio(800, 400)).toBeCloseTo(1.12)
    expect(snapPowerRatio(200, 400)).toBeCloseTo(0.88)
    expect(snapPowerRatio(600, 400)).toBeGreaterThan(snapPowerRatio(500, 400))
  })
  it('a very fast snap is capped (no more balls flying far over the hoop)', () => {
    expect(snapPowerRatio(5000, 400)).toBeLessThanOrEqual(1.2)
    expect(snapPowerRatio(10, 400)).toBeGreaterThanOrEqual(0.75)
  })
  it('the shot carries the ratio and the measured wrist speed', () => {
    const s = mapSnapToShot({ amount: 50, speed: 560 }, undefined, 400)
    expect(s.powerRatio).toBeCloseTo(snapPowerRatio(560, 400))
    expect(s.snap?.speed).toBe(560)
  })

  /** same steps as GameEngine.shoot */
  function shotScores(distance: number, ratio: number, extraYaw = 0) {
    const hoop = makeHoop(distance)
    const from = releasePoint(1)
    const aim = aimPoint(hoop, from)
    const pitchDeg = pitchFromArc(from, hoop.rimCenter, 0)
    const ideal = idealSpeed(from, aim, pitchDeg)!
    const p = applyAssist({ speed: ideal * ratio, pitchDeg, yawDeg: 0 }, from, aim, ASSIST_LEVELS.normal)
    p.yawDeg += extraYaw
    return simulateShot(from, launchVelocity(from, aim, p), hoop).ball.scored
  }

  it('snaps around the usual speed go in at every distance', () => {
    for (const d of [2.5, 4.6, 6.75, 8]) {
      for (const n of [0.6, 1, 2]) expect(shotScores(d, snapPowerRatio(400 * n, 400)), `${d}m ×${n}`).toBe(true)
    }
  })
  it('a much faster snap goes long, a much slower one falls short', () => {
    expect(shotScores(4.6, snapPowerRatio(1600, 400))).toBe(false)
    expect(shotScores(4.6, snapPowerRatio(80, 400))).toBe(false)
  })
  it('the guide-hand error is not removed by the assist', () => {
    expect(shotScores(4.6, 1, GUIDE_MIN_DEV)).toBe(false)
    expect(shotScores(4.6, 1, -GUIDE_MIN_DEV)).toBe(false)
  })
})

describe('guide hand', () => {
  it('no deviation with the hands together, 4°–12° when apart or not visible', () => {
    expect(guideDeviation(0.5)).toBe(0)
    const near = Math.abs(guideDeviation(0.9, () => 0.9))
    const far = Math.abs(guideDeviation(3, () => 0.9))
    expect(near).toBeGreaterThanOrEqual(GUIDE_MIN_DEV)
    expect(far).toBe(GUIDE_MAX_DEV)
    expect(Math.abs(guideDeviation(null, () => 0.1))).toBe(GUIDE_MAX_DEV)
    expect(Math.sign(guideDeviation(2, () => 0.1))).toBe(-1)
    expect(Math.sign(guideDeviation(2, () => 0.9))).toBe(1)
  })

  const arm = (t: number, y: number): ArmSample => ({
    t,
    wrist: { x: 0.1, y },
    elbow: { x: 0.2, y: 0.6 },
    elbowAngle: 150,
    elevation: 80,
    headY: 0.8,
  })
  const offArmAt = (x: number, y: number): ArmSample => ({ t: 0, wrist: { x, y }, elbow: { x: 0, y: 0 }, elbowAngle: 90, elevation: 60 })

  /** raise, aim with the off hand, then (optionally) put it on the ball, then snap */
  function play(guideOnBall: boolean) {
    const c = new ShotController(undefined, { trigger: 'snap', offHandAim: true, guideRequired: true, rng: () => 0.9 })
    const ev: ShotEvent[] = []
    let t = 0
    const push = (f: Partial<TrackingFrame>, flex: number, y = 1.2) => {
      ev.push(...c.update({ t, arm: arm(t, y), pinch: 1, flex, ...f }))
      t += 33
    }
    // aiming: off hand raised to the right, wrists apart
    for (let i = 0; i < 15; i++) push({ offArm: offArmAt(0.5, 1.0), handGap: 1.6 }, -40)
    const aimBefore = { ...c.aim! }
    // the off hand moves onto the ball (its position now says something else)
    for (let i = 0; i < 8; i++)
      push({ offArm: offArmAt(1.4, 1.3), handGap: guideOnBall ? 0.4 : 1.6 }, -40)
    for (const [k, f] of [-35, -15, 10, 25].entries())
      push({ offArm: offArmAt(1.4, 1.3), handGap: guideOnBall ? 0.4 : 1.6 }, f, 1.3 + k * 0.1)
    const rel = ev.find((e) => e.type === 'release')
    return { c, aimBefore, rel: rel?.type === 'release' ? rel.shot : null }
  }

  it('guide hand on the ball: aim stays as it was set, no deviation', () => {
    const { rel, aimBefore } = play(true)
    expect(rel).not.toBeNull()
    expect(rel!.guideMissed).toBeUndefined()
    expect(rel!.extraYawDeg).toBeUndefined()
    expect(rel!.yawDeg).toBeCloseTo(aimBefore.yawDeg, 0)
    expect(rel!.arcDeg).toBeCloseTo(aimBefore.arcDeg, 0)
  })
  it('guide hand off the ball: the shot goes off line', () => {
    const { rel } = play(false)
    expect(rel!.guideMissed).toBe(true)
    expect(Math.abs(rel!.extraYawDeg!)).toBeGreaterThanOrEqual(GUIDE_MIN_DEV)
  })
  it('the rule can be turned off', () => {
    const c = new ShotController(undefined, { trigger: 'snap', guideRequired: false })
    let rel: ShotEvent | undefined
    let t = 0
    for (const f of [...Array(12).fill(-40), -35, -15, 10, 25]) {
      rel = c.update({ t, arm: arm(t, 1.2 + (t > 380 ? 0.3 : 0)), pinch: 1, flex: f, handGap: 2 }).find((e) => e.type === 'release') ?? rel
      t += 33
    }
    expect(rel?.type === 'release' && rel.shot.guideMissed).toBeFalsy()
  })
})

describe('adaptive reference speed', () => {
  it('follows the player: someone who always snaps hard gets normal power after a few shots', async () => {
    const { adaptiveRef } = await import('./shotController')
    expect(adaptiveRef(900, [])).toBe(900)
    const hard = [1800, 1750, 1850, 1800, 1820]
    const ref = adaptiveRef(900, hard)
    expect(ref).toBeGreaterThan(1700)
    expect(snapPowerRatio(1800, ref)).toBeCloseTo(1, 1)
    // the first hard snap with the default reference is only a little long, not over the hoop
    expect(snapPowerRatio(1800, 900)).toBeLessThanOrEqual(1.12 + 1e-9)
  })
})
