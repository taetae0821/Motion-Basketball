import { describe, expect, it } from 'vitest'
import { analyzeFrame } from './frameBuilder'
import { POSE, type ArmSample, type LM } from './landmarks'
import { HAND } from './pinch'
import { ShotController, SNAP_MESSAGES, type ShotEvent, type TrackingFrame } from './shotController'
import { mapFeaturesToShot, type ReleaseFeatures } from './shotMapping'
import {
  AIM_ARC_LIMIT,
  aimFromOffArm,
  AimSmoother,
  isAboveHead,
  WristFlickDetector,
  wristFlex,
} from './wristSnap'

// MediaPipe world coordinates: y down, smaller z = closer to the camera
const elbow = { x: 0, y: 0, z: 0 }
const wristUp = { x: 0, y: -0.25, z: 0 } // forearm pointing straight up
const hw = { x: 0, y: 0, z: 0 }

describe('wristFlex (signed wrist bend)', () => {
  it('is 0 when the hand is in line with the forearm', () => {
    expect(wristFlex(elbow, wristUp, hw, { x: 0, y: -0.1, z: 0 })).toBeCloseTo(0)
  })
  it('is negative when cocked back (fingers away from the camera)', () => {
    expect(wristFlex(elbow, wristUp, hw, { x: 0, y: 0, z: 0.1 })).toBeCloseTo(-90)
    expect(wristFlex(elbow, wristUp, hw, { x: 0, y: -0.1, z: 0.1 })).toBeCloseTo(-45)
  })
  it('is positive when snapped forward toward the camera', () => {
    expect(wristFlex(elbow, wristUp, hw, { x: 0, y: -0.1, z: -0.1 })).toBeCloseTo(45)
    expect(wristFlex(elbow, wristUp, hw, { x: 0, y: 0, z: -0.1 })).toBeCloseTo(90)
  })
  it('ignores sideways hand tilt', () => {
    expect(wristFlex(elbow, wristUp, hw, { x: 0.1, y: -0.1, z: 0 })).toBeCloseTo(0)
  })
  it('is undefined when the forearm points at the camera', () => {
    expect(wristFlex(elbow, { x: 0, y: 0, z: -0.25 }, hw, { x: 0, y: -0.1, z: 0 })).toBeNull()
  })
})

describe('WristFlickDetector', () => {
  const run = (d: WristFlickDetector, seq: [number, number | null][]) => seq.map(([t, f]) => d.update(f, t).fired)

  it('fires exactly once on a quick forward snap', () => {
    const d = new WristFlickDetector()
    const fired = run(d, [
      [0, -40],
      [33, -35],
      [66, -10],
      [100, 15],
      [133, 25],
      [166, 30],
    ])
    expect(fired.filter(Boolean)).toHaveLength(1)
    expect(fired[3]).toBe(true)
  })
  it('does not fire on a slow bend', () => {
    const d = new WristFlickDetector()
    const seq: [number, number][] = []
    for (let i = 0; i <= 20; i++) seq.push([i * 40, -40 + i * 2.5]) // 50° over 800 ms
    expect(run(d, seq).some(Boolean)).toBe(false)
  })
  it('does not fire when cocking the wrist back', () => {
    const d = new WristFlickDetector()
    expect(run(d, [[0, 10], [33, -20], [66, -50], [100, -60]]).some(Boolean)).toBe(false)
  })
  it('requires the hand to end in front of the forearm', () => {
    const d = new WristFlickDetector({ delta: 30 })
    expect(run(d, [[0, -80], [50, -50], [100, -20]]).some(Boolean)).toBe(false)
  })
  it('skips frames without a hand but keeps the time window', () => {
    const d = new WristFlickDetector()
    expect(run(d, [[0, -40], [33, null], [66, null], [100, 10]])[3]).toBe(true)
    d.reset()
    expect(run(d, [[1000, -40], [1400, 10]]).some(Boolean)).toBe(false) // too slow
  })
})

const sample = (t: number, wristY: number, extra: Partial<ArmSample> = {}): ArmSample => ({
  t,
  wrist: { x: 0.1, y: wristY },
  elbow: { x: 0.2, y: 0.6 },
  elbowAngle: 150,
  elevation: 80,
  headY: 0.8,
  ...extra,
})

describe('off-hand aim', () => {
  const neutral = { x: 0, y: 0.7 }
  const off = (x: number, y: number): ArmSample => ({
    t: 0,
    wrist: { x, y },
    elbow: { x: -0.3, y: 0 },
    elbowAngle: 90,
    elevation: 40,
  })
  it('is off while the hand is lowered (wrist below elbow)', () => {
    expect(aimFromOffArm(off(0, -0.5), neutral)).toBeNull()
    expect(aimFromOffArm(null, neutral)).toBeNull()
  })
  it('is centered at the neutral position', () => {
    const a = aimFromOffArm(off(0, 0.7), neutral)!
    expect(a.yawDeg).toBeCloseTo(0)
    expect(a.arcDeg).toBeCloseTo(0)
  })
  it('moving the hand right aims right, raising it raises the arc', () => {
    const a = aimFromOffArm(off(0.3, 1.0), neutral)!
    expect(a.yawDeg).toBeGreaterThan(0)
    expect(a.arcDeg).toBeGreaterThan(0)
    const b = aimFromOffArm(off(-0.3, 0.4), neutral)!
    expect(b.yawDeg).toBeLessThan(0)
    expect(b.arcDeg).toBeLessThan(0)
  })
  it('is clamped', () => {
    expect(aimFromOffArm(off(0, 5), neutral)!.arcDeg).toBe(AIM_ARC_LIMIT)
  })
  it('smoother follows the target and clears after the hand has been down', () => {
    const s = new AimSmoother(100, 300)
    s.update({ yawDeg: 0, arcDeg: 0 }, 0)
    for (let t = 16; t <= 600; t += 16) s.update({ yawDeg: 10, arcDeg: -5 }, t)
    expect(s.aim!.yawDeg).toBeCloseTo(10, 1)
    s.update(null, 700)
    expect(s.aim).not.toBeNull() // short dropouts keep the aim
    s.update(null, 1000)
    expect(s.aim).toBeNull()
  })
})

describe('mapFeaturesToShot with aim / snap', () => {
  const f: ReleaseFeatures = {
    wristVel: { x: 1, y: 3 },
    extensionRate: 200,
    elbowAngle: 160,
    elevation: 80,
    motionSpeed: 4,
    sampleCount: 5,
  }
  it('off-hand aim replaces the arm-derived arc and sideways angle, not the power', () => {
    const plain = mapFeaturesToShot(f)
    const aimed = mapFeaturesToShot(f, undefined, { aim: { yawDeg: -7, arcDeg: 4 } })
    expect(aimed.yawDeg).toBe(-7)
    expect(aimed.arcDeg).toBe(4)
    expect(aimed.aimed).toBe(true)
    expect(aimed.power).toBeCloseTo(plain.power)
    expect(plain.aimed).toBe(false)
  })
  it('snap shots use a higher neutral elevation (released above the head)', () => {
    expect(mapFeaturesToShot(f, undefined, { trigger: 'snap' }).arcDeg).toBeLessThan(mapFeaturesToShot(f).arcDeg)
    expect(mapFeaturesToShot({ ...f, elevation: 75 }, undefined, { trigger: 'snap' }).arcDeg).toBeCloseTo(0)
  })
})

describe('ShotController (wrist-snap mode)', () => {
  const make = () => new ShotController(undefined, { trigger: 'snap', offHandAim: true })
  const frame = (t: number, wristY: number, flex: number | null, extra: Partial<TrackingFrame> = {}): TrackingFrame => ({
    t,
    arm: sample(t, wristY),
    pinch: 1,
    flex,
    ...extra,
  })
  const feed = (c: ShotController, frames: TrackingFrame[]) => frames.flatMap((f) => c.update(f))
  const types = (ev: ShotEvent[]) => ev.map((e) => e.type)

  /** raise the hand (cocked), then extend upward while snapping the wrist */
  function snapShot(c: ShotController, t0: number, topY = 1.2, extra: Partial<TrackingFrame> = {}) {
    const fs: TrackingFrame[] = []
    for (let i = 0; i < 10; i++) fs.push(frame(t0 + i * 33, topY, -40, extra))
    const t1 = t0 + 330
    fs.push(frame(t1, topY + 0.1, -35, extra))
    fs.push(frame(t1 + 33, topY + 0.25, -15, extra))
    fs.push(frame(t1 + 66, topY + 0.45, 10, extra))
    fs.push(frame(t1 + 99, topY + 0.6, 25, extra))
    return feed(c, fs)
  }

  it('raising the hand grabs, a snap above the head shoots exactly once', () => {
    const c = make()
    const ev = snapShot(c, 0)
    expect(types(ev)).toEqual(['grab', 'release'])
    expect(c.state).toBe('flying')
    // another snap while the ball is flying does nothing
    expect(snapShot(c, 1000).filter((e) => e.type === 'release')).toHaveLength(0)
    c.armNext()
    expect(snapShot(c, 2000).filter((e) => e.type === 'release')).toHaveLength(1)
  })
  it('a snap below the head is not a shot', () => {
    const c = make()
    const ev = snapShot(c, 0, 0.55) // raised above the shoulder but under the head
    expect(isAboveHead(sample(0, 0.55))).toBe(false)
    expect(types(ev)).toContain('grab')
    expect(types(ev)).not.toContain('release')
    expect(ev.find((e) => e.type === 'hint')).toMatchObject({ message: SNAP_MESSAGES.notAboveHead })
    expect(c.state).toBe('holding')
  })
  it('no shot without a detected hand', () => {
    const c = make()
    const ev = snapShot(c, 0, 1.2, { pinch: null })
    expect(ev).toHaveLength(0)
    expect(c.state).toBe('ready')
  })
  it('lowering the arm puts the ball down silently', () => {
    const c = make()
    feed(c, [frame(0, 1.2, -30), frame(33, 1.2, -30)])
    expect(c.state).toBe('holding')
    const ev = feed(c, [frame(100, 0, -30), frame(300, 0, -30), frame(500, 0, -30)])
    expect(ev).toEqual([expect.objectContaining({ type: 'cancel', reason: 'lowered', message: '' })])
    expect(c.state).toBe('ready')
  })
  it('uses the off-hand aim for direction and arc', () => {
    const c = make()
    const offArm: ArmSample = { t: 0, wrist: { x: 0.4, y: 1.0 }, elbow: { x: 0, y: 0 }, elbowAngle: 90, elevation: 60 }
    const ev = snapShot(c, 0, 1.2, { offArm })
    const rel = ev.find((e) => e.type === 'release')
    expect(rel?.type).toBe('release')
    if (rel?.type !== 'release') return
    expect(rel.shot.aimed).toBe(true)
    expect(rel.shot.yawDeg).toBeCloseTo(c.aim!.yawDeg)
    expect(rel.shot.yawDeg).toBeGreaterThan(0)
    expect(rel.shot.arcDeg).toBeGreaterThan(0)
  })
  it('aim can be disabled', () => {
    const c = new ShotController(undefined, { trigger: 'snap', offHandAim: false })
    const offArm: ArmSample = { t: 0, wrist: { x: 0.4, y: 1.0 }, elbow: { x: 0, y: 0 }, elbowAngle: 90, elevation: 60 }
    const rel = snapShot(c, 0, 1.2, { offArm }).find((e) => e.type === 'release')
    expect(rel?.type === 'release' && rel.shot.aimed).toBe(false)
  })
  it('the wrist-bend sign can be inverted', () => {
    const c = new ShotController(undefined, { trigger: 'snap', flickInvert: true })
    const fs: TrackingFrame[] = []
    for (let i = 0; i < 10; i++) fs.push(frame(i * 33, 1.2, 40))
    ;[35, 15, -10, -25].forEach((f, i) => fs.push(frame(330 + i * 33, 1.3 + i * 0.15, f)))
    expect(types(feed(c, fs))).toEqual(['grab', 'release'])
  })
})

describe('analyzeFrame (wrist bend + off arm)', () => {
  const lm = (x: number, y: number, z = 0, visibility = 0.99): LM => ({ x, y, z, visibility })
  it('measures the wrist bend from 3D pose + hand landmarks and evaluates the off arm', () => {
    const pose = Array.from({ length: 33 }, () => lm(0.5, 0.5))
    pose[POSE.NOSE] = lm(0.5, 0.3)
    pose[POSE.RIGHT_SHOULDER] = lm(0.4, 0.5)
    pose[POSE.LEFT_SHOULDER] = lm(0.6, 0.5)
    pose[POSE.RIGHT_ELBOW] = lm(0.35, 0.35)
    pose[POSE.RIGHT_WRIST] = lm(0.35, 0.15)
    pose[POSE.LEFT_ELBOW] = lm(0.7, 0.5)
    pose[POSE.LEFT_WRIST] = lm(0.7, 0.35)
    const world = pose.map(() => lm(0, 0))
    world[POSE.RIGHT_ELBOW] = lm(0, 0)
    world[POSE.RIGHT_WRIST] = lm(0, -0.25)
    const hand = Array.from({ length: 21 }, () => lm(0.35, 0.12))
    hand[HAND.WRIST] = lm(0.35, 0.15)
    hand[HAND.MIDDLE_MCP] = lm(0.35, 0.1)
    hand[HAND.THUMB_TIP] = lm(0.33, 0.1)
    hand[HAND.INDEX_TIP] = lm(0.37, 0.08)
    const handWorld = Array.from({ length: 21 }, () => lm(0, 0))
    handWorld[HAND.MIDDLE_MCP] = lm(0, -0.06, 0.06) // cocked back 45°
    const a = analyzeFrame({ pose, poseWorld: world, hands: [hand], handsWorld: [handWorld] }, 'right', 1, 0)
    expect(a.flex).toBeCloseTo(-45)
    expect(a.frame.flex).toBeCloseTo(-45)
    expect(a.arm.sample!.headY).toBeGreaterThan(0)
    expect(a.offArm.ok).toBe(true)
    expect(a.frame.offArm!.wrist.y).toBeGreaterThan(a.frame.offArm!.elbow.y)
  })
})
