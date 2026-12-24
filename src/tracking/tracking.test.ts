import { describe, expect, it } from 'vitest'
import { angleAt, regressionSlope } from '../lib/vec'
import { evaluateArm, POSE, toPlayerSpace, type ArmSample, type LM } from './landmarks'
import { pickHandForWrist, pinchRatio, PinchDetector, HAND } from './pinch'
import { ShotController, LOST_TIMEOUT_MS, type TrackingFrame } from './shotController'
import { analyzeFrame, HAND_MISSING_MESSAGE } from './frameBuilder'
import { computeReleaseFeatures, mapFeaturesToShot, MotionHistory, DEFAULT_CALIBRATION } from './shotMapping'

const lm = (x: number, y: number, z = 0, visibility = 0.99): LM => ({ x, y, z, visibility })

describe('angleAt (elbow angle)', () => {
  it('computes right angle and straight arm', () => {
    expect(angleAt({ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(90)
    expect(angleAt({ x: -1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(180)
    expect(angleAt({ x: 1, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(45)
  })
  it('works in 3D', () => {
    expect(angleAt({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 })).toBeCloseTo(90)
  })
  it('returns 0 for degenerate input', () => {
    expect(angleAt({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBe(0)
  })
})

describe('regressionSlope', () => {
  it('recovers a linear slope, independent of uneven sampling', () => {
    const ts = [0, 0.01, 0.035, 0.05, 0.09]
    expect(regressionSlope(ts, ts.map((t) => 3 * t + 1))).toBeCloseTo(3)
  })
})

describe('toPlayerSpace (mirroring)', () => {
  it('maps image-left to player-right and flips y', () => {
    const a = toPlayerSpace({ x: 0.2, y: 0.3 }, 1)
    const b = toPlayerSpace({ x: 0.4, y: 0.3 }, 1)
    expect(a.x).toBeGreaterThan(b.x) // further left in the raw image = more to the player's right
    expect(toPlayerSpace({ x: 0.5, y: 0.1 }, 1).y).toBeCloseTo(0.9)
  })
})

/** Build a 33-landmark pose; image coords (raw camera, unmirrored). */
function makePose(overrides: Record<number, LM> = {}): LM[] {
  const pose = Array.from({ length: 33 }, () => lm(0.5, 0.5))
  pose[POSE.RIGHT_SHOULDER] = lm(0.4, 0.5) // subject's right appears on image left
  pose[POSE.LEFT_SHOULDER] = lm(0.6, 0.5)
  pose[POSE.RIGHT_ELBOW] = lm(0.3, 0.5)
  pose[POSE.RIGHT_WRIST] = lm(0.3, 0.4)
  pose[POSE.LEFT_ELBOW] = lm(0.7, 0.6)
  pose[POSE.LEFT_WRIST] = lm(0.7, 0.7)
  for (const [k, v] of Object.entries(overrides)) pose[Number(k)] = v
  return pose
}

describe('evaluateArm', () => {
  it('computes elbow angle and normalized wrist for the right arm', () => {
    const ev = evaluateArm(makePose(), undefined, 'right', 1, 0)
    expect(ev.ok).toBe(true)
    expect(ev.sample!.elbowAngle).toBeCloseTo(90)
    // wrist is to the player's right of the shoulder and above it
    expect(ev.sample!.wrist.x).toBeGreaterThan(0)
    expect(ev.sample!.wrist.y).toBeGreaterThan(0)
    expect(ev.shoulderWidth).toBeCloseTo(0.2)
    expect(ev.sample!.wrist.x).toBeCloseTo(0.5) // 0.1 / 0.2 shoulder widths
  })
  it('uses the other arm when left is selected', () => {
    const ev = evaluateArm(makePose(), undefined, 'left', 1, 0)
    expect(ev.ok).toBe(true)
    expect(ev.sample!.elbowAngle).toBeCloseTo(135)
    expect(ev.sample!.wrist.y).toBeLessThan(0) // left wrist hangs down
  })
  it('prefers 3D world landmarks for the angle when present', () => {
    const world = Array.from({ length: 33 }, () => lm(0, 0, 0))
    world[POSE.RIGHT_SHOULDER] = lm(0, 0, 0)
    world[POSE.RIGHT_ELBOW] = lm(0, 0, -0.3) // pointing at camera
    world[POSE.RIGHT_WRIST] = lm(0, 0, -0.6)
    const ev = evaluateArm(makePose(), world, 'right', 1, 0)
    expect(ev.sample!.elbowAngle).toBeCloseTo(180)
    expect(ev.sample!.elevation).toBeCloseTo(0)
  })
  it('reports low confidence and out-of-frame', () => {
    const low = evaluateArm(makePose({ [POSE.RIGHT_WRIST]: lm(0.3, 0.4, 0, 0.2) }), undefined, 'right', 1, 0)
    expect(low.ok).toBe(false)
    expect(low.issues).toContain('lowConfidence')
    const out = evaluateArm(makePose({ [POSE.RIGHT_WRIST]: lm(0.3, -0.05) }), undefined, 'right', 1, 0)
    expect(out.issues).toContain('outOfFrame')
    expect(evaluateArm(undefined, undefined, 'right', 1, 0).issues).toEqual(['noPose'])
  })
})

function makeHand(wrist: [number, number], pinchGap: number, size = 0.1): LM[] {
  const h = Array.from({ length: 21 }, () => lm(wrist[0], wrist[1]))
  h[HAND.WRIST] = lm(wrist[0], wrist[1])
  h[HAND.MIDDLE_MCP] = lm(wrist[0], wrist[1] - size)
  h[HAND.THUMB_TIP] = lm(wrist[0] - pinchGap / 2, wrist[1] - size * 1.5)
  h[HAND.INDEX_TIP] = lm(wrist[0] + pinchGap / 2, wrist[1] - size * 1.5)
  return h
}

describe('pinchRatio', () => {
  it('is normalized by hand size (independent of distance to camera)', () => {
    const near = pinchRatio(makeHand([0.5, 0.5], 0.05, 0.2), 1)!
    const far = pinchRatio(makeHand([0.5, 0.5], 0.025, 0.1), 1)!
    expect(near).toBeCloseTo(0.25)
    expect(far).toBeCloseTo(near)
  })
  it('returns null for missing hand', () => {
    expect(pinchRatio(undefined, 1)).toBeNull()
  })
})

describe('pickHandForWrist', () => {
  it('chooses the hand closest to the pose wrist, ignoring far hands', () => {
    const hands = [makeHand([0.7, 0.7], 0.1), makeHand([0.31, 0.41], 0.1)]
    expect(pickHandForWrist(hands, lm(0.3, 0.4), 1)).toBe(1)
    expect(pickHandForWrist([makeHand([0.9, 0.9], 0.1)], lm(0.3, 0.4), 1)).toBe(-1)
  })
})

describe('PinchDetector', () => {
  it('needs several frames to close and uses hysteresis', () => {
    const d = new PinchDetector({ closeThreshold: 0.3, openThreshold: 0.5, closeFrames: 3, openFrames: 2 })
    expect(d.update(0.1, 0).changed).toBeNull()
    expect(d.update(0.1, 16).changed).toBeNull()
    const u = d.update(0.1, 33)
    expect(u.changed).toBe('closed')
    expect(u.transitionTime).toBe(0)
    // jitter between thresholds keeps it closed
    for (let i = 0; i < 10; i++) expect(d.update(0.45, 50 + i * 16).closed).toBe(true)
    // a single spike above open threshold is ignored
    d.update(0.6, 300)
    expect(d.update(0.4, 316).closed).toBe(true)
    d.update(0.6, 400)
    const o = d.update(0.7, 416)
    expect(o.changed).toBe('opened')
    expect(o.transitionTime).toBe(400)
  })
  it('a lost hand does not change state', () => {
    const d = new PinchDetector({ closeFrames: 1 })
    d.update(0.1, 0)
    expect(d.closed).toBe(true)
    expect(d.update(null, 10).closed).toBe(true)
  })
})

describe('release features and mapping', () => {
  const sample = (t: number, x: number, y: number, elbowAngle: number, elevation = 55): ArmSample => ({
    t,
    wrist: { x, y },
    elbow: { x: 0, y: 0 },
    elbowAngle,
    elevation,
  })

  it('measures wrist velocity in shoulder widths per second', () => {
    const h = new MotionHistory()
    for (let i = 0; i <= 10; i++) h.push(sample(i * 20, 0, i * 0.1, 90 + i * 6)) // 5 sw/s up, 300 deg/s
    const f = computeReleaseFeatures(h, 200)!
    expect(f.wristVel.y).toBeCloseTo(5)
    expect(f.extensionRate).toBeCloseTo(300)
    expect(f.motionSpeed).toBeCloseTo(6)
  })

  it('faster arm → faster ball, higher arm → higher launch angle, sideways → yaw', () => {
    const base = { wristVel: { x: 0, y: 4 }, extensionRate: 0, elbowAngle: 170, elevation: 50, motionSpeed: 4, sampleCount: 8 }
    const slow = mapFeaturesToShot(base)
    const fast = mapFeaturesToShot({ ...base, motionSpeed: 7 })
    expect(fast.speed).toBeGreaterThan(slow.speed)
    expect(slow.power).toBeCloseTo(0.5)
    const high = mapFeaturesToShot({ ...base, elevation: 80 })
    expect(high.arcDeg).toBeGreaterThan(slow.arcDeg)
    const right = mapFeaturesToShot({ ...base, wristVel: { x: 2, y: 4 } })
    const left = mapFeaturesToShot({ ...base, wristVel: { x: -2, y: 4 } })
    expect(right.yawDeg).toBeGreaterThan(0)
    expect(left.yawDeg).toBeLessThan(0)
    const bent = mapFeaturesToShot({ ...base, elbowAngle: 100 })
    expect(bent.power).toBeLessThan(slow.power)
    expect(bent.hints.length).toBeGreaterThan(0)
  })

  it('calibration reference speed rescales power', () => {
    const f = { wristVel: { x: 0, y: 2 }, extensionRate: 0, elbowAngle: 170, elevation: 50, motionSpeed: 2, sampleCount: 8 }
    expect(mapFeaturesToShot(f, { ...DEFAULT_CALIBRATION, referenceSpeed: 2 }).power).toBeCloseTo(0.5)
  })
})

describe('ShotController state machine', () => {
  const arm = (t: number, y: number, elbowAngle = 160): ArmSample => ({
    t,
    wrist: { x: 0, y },
    elbow: { x: 0, y: 0 },
    elbowAngle,
    elevation: 60,
  })
  const frame = (t: number, pinch: number | null, y = 0, tracked = true): TrackingFrame => ({
    t,
    arm: tracked ? arm(t, y) : null,
    pinch,
  })

  /** grab, move the arm up fast for 300ms, then open the fingers */
  function shoot(c: ShotController, t0: number) {
    const ev = []
    let t = t0
    for (let i = 0; i < 4; i++, t += 16) ev.push(...c.update(frame(t, 0.1, 0)))
    for (let i = 0; i < 18; i++, t += 16) ev.push(...c.update(frame(t, 0.1, (i * 16) / 1000 * 5)))
    for (let i = 0; i < 4; i++, t += 16) ev.push(...c.update(frame(t, 0.9, 1.5)))
    return { ev, t }
  }

  it('grab → release fires exactly once', () => {
    const c = new ShotController()
    const { ev, t } = shoot(c, 0)
    expect(ev.filter((e) => e.type === 'grab')).toHaveLength(1)
    const releases = ev.filter((e) => e.type === 'release')
    expect(releases).toHaveLength(1)
    expect(c.state).toBe('flying')
    // more open / close frames while flying never fire again
    for (let i = 0; i < 20; i++) expect(c.update(frame(t + i * 16, i % 2 ? 0.1 : 0.9))).toEqual([])
    const rel = releases[0]
    if (rel.type !== 'release') throw new Error()
    expect(rel.shot.speed).toBeGreaterThan(5)
  })

  it('cannot shoot without grabbing (no pinch ever)', () => {
    const c = new ShotController()
    const ev = []
    for (let i = 0; i < 30; i++) ev.push(...c.update(frame(i * 16, 0.9, i * 0.1)))
    expect(ev).toEqual([])
    expect(c.state).toBe('ready')
  })

  it('cannot grab while the hand is not detected', () => {
    const c = new ShotController()
    for (let i = 0; i < 10; i++) c.update(frame(i * 16, null))
    expect(c.state).toBe('ready')
  })

  it('losing tracking while holding cancels instead of shooting', () => {
    const c = new ShotController()
    for (let i = 0; i < 5; i++) c.update(frame(i * 16, 0.1))
    expect(c.state).toBe('holding')
    const ev = []
    for (let t = 100; t < 100 + LOST_TIMEOUT_MS + 100; t += 16) ev.push(...c.update(frame(t, null, 0, false)))
    expect(ev.map((e) => e.type)).toEqual(['cancel'])
    expect(c.state).toBe('ready')
  })

  it('opening fingers without arm motion is a weak cancel, not a shot', () => {
    const c = new ShotController()
    const ev = []
    for (let i = 0; i < 30; i++) ev.push(...c.update(frame(i * 16, 0.1, 0)))
    for (let i = 30; i < 34; i++) ev.push(...c.update(frame(i * 16, 0.9, 0)))
    expect(ev.map((e) => e.type)).toEqual(['grab', 'cancel'])
  })

  it('armNext allows the next shot', () => {
    const c = new ShotController()
    const first = shoot(c, 0)
    c.armNext()
    expect(c.state).toBe('ready')
    const second = shoot(c, first.t + 500)
    expect(second.ev.filter((e) => e.type === 'release')).toHaveLength(1)
  })
})

describe('analyzeFrame (pose + hand → TrackingFrame)', () => {
  it('links the hand nearest to the shooting wrist and reports the pinch', () => {
    const pose = makePose()
    const nearRight = makeHand([0.3, 0.4], 0.01) // at the right wrist, pinched
    const leftHand = makeHand([0.7, 0.7], 0.2) // other hand, open
    const a = analyzeFrame({ pose, poseWorld: undefined, hands: [leftHand, nearRight] }, 'right', 1, 5)
    expect(a.handIndex).toBe(1)
    expect(a.frame.pinch!).toBeLessThan(0.3)
    expect(a.frame.arm).not.toBeNull()
    expect(a.problem).toBeNull()
    const b = analyzeFrame({ pose, poseWorld: undefined, hands: [leftHand, nearRight] }, 'left', 1, 5)
    expect(b.handIndex).toBe(0)
  })
  it('reports a missing hand and gives no pinch to the controller', () => {
    const a = analyzeFrame({ pose: makePose(), poseWorld: undefined, hands: [] }, 'right', 1, 0)
    expect(a.frame.pinch).toBeNull()
    expect(a.problem).toBe(HAND_MISSING_MESSAGE)
  })
  it('an untracked arm yields an empty frame with a Korean hint', () => {
    const a = analyzeFrame({ pose: undefined, poseWorld: undefined, hands: [] }, 'right', 1, 0)
    expect(a.frame.arm).toBeNull()
    expect(a.problem).toMatch(/인식/)
  })
})
