import { describe, expect, it } from 'vitest'
import {
  advance,
  aimPoint,
  applyAssist,
  ASSIST_LEVELS,
  shrinkError,
  BALL_RADIUS,
  createBall,
  idealSpeed,
  launchVelocity,
  makeHoop,
  referencePitch,
  RIM_RADIUS,
  simulateShot,
  substep,
} from './physics'
import { initialChallenge, recordShot, STAGES, successRate, type ChallengeState } from './challenge'

const RELEASE = { x: 0, y: 2.0, z: -0.4 }

function shootAt(distance: number, pitch: number, speedFactor = 1, yawDeg = 0) {
  const hoop = makeHoop(distance)
  const speed = idealSpeed(RELEASE, hoop.rimCenter, pitch)! * speedFactor
  const vel = launchVelocity(RELEASE, hoop.rimCenter, { speed, pitchDeg: pitch, yawDeg })
  return simulateShot(RELEASE, vel, hoop)
}

describe('ball physics & scoring', () => {
  it('reference pitch gives a 45° entry and is higher for closer hoops', () => {
    const near = referencePitch(RELEASE, makeHoop(2.5).rimCenter)
    const far = referencePitch(RELEASE, makeHoop(8).rimCenter)
    expect(near).toBeGreaterThan(far)
    expect(far).toBeGreaterThan(45)
  })

  it('an ideal shot with a good arc scores exactly once at every stage distance', () => {
    for (const st of STAGES) {
      const ref = referencePitch(RELEASE, makeHoop(st.distance).rimCenter)
      for (const pitch of [ref - 2, ref, ref + 8]) {
        const { ball, events } = shootAt(st.distance, pitch)
        expect(ball.scored, `d=${st.distance} pitch=${pitch}`).toBe(true)
        expect(events.filter((e) => e === 'score')).toHaveLength(1)
      }
    }
  })

  it('a flat shot hits the front rim even with the exact speed', () => {
    const { ball } = shootAt(2.5, 45)
    expect(ball.scored).toBe(false)
    expect(ball.rimHits).toBeGreaterThan(0)
  })

  it('a short or long shot does not score', () => {
    expect(shootAt(4.6, 56, 0.85).ball.scored).toBe(false)
    expect(shootAt(4.6, 56, 1.2).ball.scored).toBe(false)
  })

  it('a sideways shot misses', () => {
    expect(shootAt(4.6, 56, 1, 8).ball.scored).toBe(false)
  })

  it('a ball dropped through the center scores once', () => {
    const hoop = makeHoop(4)
    const b = createBall({ ...hoop.rimCenter, y: 3.6 }, { x: 0, y: 0, z: 0 })
    let scores = 0
    while (!b.done) scores += substep(b, hoop).filter((e) => e === 'score').length
    expect(scores).toBe(1)
  })

  it('going up through the hoop from below and falling back does not score', () => {
    const hoop = makeHoop(4)
    const b = createBall({ ...hoop.rimCenter, y: 2.2 }, { x: 0, y: 6, z: 0 })
    let scores = 0
    while (!b.done) scores += substep(b, hoop).filter((e) => e === 'score').length
    expect(b.invalid).toBe(true)
    expect(scores).toBe(0)
  })

  it('a ball falling outside the ring does not score', () => {
    const hoop = makeHoop(4)
    const b = createBall({ x: hoop.rimCenter.x + 0.6, y: 3.6, z: hoop.rimCenter.z }, { x: 0, y: 0, z: 0 })
    while (!b.done) substep(b, hoop)
    expect(b.scored).toBe(false)
  })

  it('collides with the rim instead of passing through it', () => {
    const hoop = makeHoop(4)
    // drop directly onto the front of the rim
    const b = createBall({ x: 0, y: 3.5, z: hoop.rimCenter.z + RIM_RADIUS }, { x: 0, y: 0, z: 0 })
    let minDist = Infinity
    while (!b.done && b.time < 2) {
      substep(b, hoop)
      const dx = b.pos.x
      const dz = b.pos.z - (hoop.rimCenter.z + RIM_RADIUS)
      const dy = b.pos.y - hoop.rimCenter.y
      minDist = Math.min(minDist, Math.hypot(dx, dy, dz))
    }
    expect(b.rimHits).toBeGreaterThan(0)
    expect(minDist).toBeGreaterThan(BALL_RADIUS * 0.9)
  })

  it('bounces off the backboard', () => {
    const hoop = makeHoop(4)
    const b = createBall({ x: 0, y: 3.5, z: hoop.board.center.z + 1 }, { x: 0, y: 0, z: -8 })
    while (b.boardHits === 0 && b.time < 1) substep(b, hoop)
    expect(b.boardHits).toBe(1)
    expect(b.vel.z).toBeGreaterThan(0)
    expect(b.pos.z).toBeGreaterThan(hoop.board.center.z)
  })

  it('bounces off the back wall', () => {
    const hoop = makeHoop(4)
    const b = createBall({ x: 2, y: 5, z: hoop.wallZ + 1 }, { x: 0, y: 0, z: -10 })
    while (b.time < 0.5) substep(b, hoop)
    expect(b.pos.z).toBeGreaterThanOrEqual(hoop.wallZ + BALL_RADIUS - 1e-9)
    expect(b.vel.z).toBeGreaterThan(0)
  })

  it('bounces on the floor and eventually finishes', () => {
    const hoop = makeHoop(4)
    const b = createBall({ x: 3, y: 2, z: 0 }, { x: 0, y: 0, z: 0 })
    while (!b.done) substep(b, hoop)
    expect(b.floorHits).toBeGreaterThan(0)
    expect(b.pos.y).toBeGreaterThanOrEqual(BALL_RADIUS - 1e-9)
  })

  it('a miss is resolved on its first floor bounce; a make once it dropped through', () => {
    const miss = shootAt(4.6, 56, 0.8)
    expect(miss.events.indexOf('resolved')).toBe(miss.events.indexOf('floor') + 1)
    const make = shootAt(4.6, 56)
    expect(make.events.indexOf('resolved')).toBeGreaterThan(make.events.indexOf('score'))
    expect(make.events.filter((e) => e === 'resolved')).toHaveLength(1)
  })

  it('is frame-rate independent', () => {
    const hoop = makeHoop(5.8)
    const vel = launchVelocity(RELEASE, hoop.rimCenter, {
      speed: idealSpeed(RELEASE, hoop.rimCenter, 55)!,
      pitchDeg: 55,
      yawDeg: 0,
    })
    const run = (dt: number) => {
      const b = createBall(RELEASE, vel)
      const acc = { t: 0 }
      while (!b.done) advance(b, hoop, dt, acc)
      return b
    }
    const a = run(1 / 30)
    const c = run(1 / 144)
    expect(a.scored).toBe(true)
    expect(c.scored).toBe(true)
  })

  it('positive yaw goes right, pitch sets elevation', () => {
    const v = launchVelocity(RELEASE, makeHoop(4).rimCenter, { speed: 8, pitchDeg: 45, yawDeg: 10 })
    expect(v.x).toBeGreaterThan(0)
    expect(v.z).toBeLessThan(0)
    expect(v.y).toBeCloseTo(8 * Math.sin(Math.PI / 4))
  })

  it('assist pulls near-ideal shots in but keeps large errors and the player angle', () => {
    const hoop = makeHoop(4.6)
    const t = aimPoint(hoop, RELEASE)
    const pitch = referencePitch(RELEASE, hoop.rimCenter)
    const ideal = idealSpeed(RELEASE, t, pitch)!
    const run = (speed: number, yawDeg: number, level = ASSIST_LEVELS.normal) => {
      const p = applyAssist({ speed, pitchDeg: pitch, yawDeg }, RELEASE, t, level)
      expect(p.pitchDeg).toBe(pitch)
      return simulateShot(RELEASE, launchVelocity(RELEASE, t, p), hoop).ball.scored
    }
    expect(run(ideal * 1.08, 3)).toBe(true) // close enough → helped in
    expect(run(ideal * 0.75, 0)).toBe(false) // clearly too weak → still short
    expect(run(ideal * 1.3, 0)).toBe(false) // clearly too strong → still long
    expect(run(ideal, 12)).toBe(false) // clearly sideways
    expect(run(ideal * 0.9, 0)).toBe(true)
    expect(run(ideal * 0.9, 0, ASSIST_LEVELS.off)).toBe(false) // same motion, no help → short
  })

  it('shrinkError is continuous and monotonic', () => {
    let prev = -Infinity
    for (let e = -0.5; e <= 0.5; e += 0.01) {
      const v = shrinkError(e, 0.12)
      expect(v).toBeGreaterThanOrEqual(prev)
      prev = v
    }
    expect(shrinkError(0.12 + 1e-9, 0.12)).toBeCloseTo(shrinkError(0.12, 0.12))
    expect(shrinkError(0.3, 0)).toBe(0.3)
  })
})

describe('challenge progression', () => {
  const play = (s: ChallengeState, results: boolean[]) => {
    let state = s
    const events = []
    for (const r of results) {
      const out = recordShot(state, r)
      state = out.state
      events.push(out.event)
    }
    return { state, events }
  }

  it('advances a stage after the required makes and the distance grows', () => {
    const { state, events } = play(initialChallenge(), [true, false, true, true])
    expect(events).toEqual(['make', 'miss', 'make', 'stageUp'])
    expect(state.stage).toBe(1)
    expect(state.stageMakes).toBe(0)
    expect(STAGES[1].distance).toBeGreaterThan(STAGES[0].distance)
    expect(state.totalAttempts).toBe(4)
    expect(successRate(state)).toBeCloseTo(0.75)
  })

  it('distances strictly increase', () => {
    for (let i = 1; i < STAGES.length; i++) expect(STAGES[i].distance).toBeGreaterThan(STAGES[i - 1].distance)
  })

  it('game over when the required makes become impossible', () => {
    const misses = Array(STAGES[0].maxAttempts - STAGES[0].required + 1).fill(false)
    const { state, events } = play(initialChallenge(), misses)
    expect(state.status).toBe('gameOver')
    expect(events[events.length - 1]).toBe('gameOver')
    // further shots are ignored
    expect(recordShot(state, true).state).toBe(state)
  })

  it('completes after the last stage', () => {
    const all = STAGES.flatMap((s) => Array(s.required).fill(true))
    const { state, events } = play(initialChallenge(), all)
    expect(state.status).toBe('complete')
    expect(events.filter((e) => e === 'stageUp')).toHaveLength(STAGES.length - 1)
    expect(state.score).toBeGreaterThan(0)
  })
})

describe('aim assist across all stages', () => {
  it('normal assist turns a ±10% motion into a make at every distance', () => {
    const from = { x: 0.18, y: 1.95, z: -0.45 }
    for (const st of STAGES) {
      const hoop = makeHoop(st.distance)
      const aim = aimPoint(hoop, from)
      const pitch = referencePitch(from, hoop.rimCenter)
      const ideal = idealSpeed(from, aim, pitch)!
      for (const f of [0.9, 1, 1.1]) {
        const p = applyAssist({ speed: ideal * f, pitchDeg: pitch, yawDeg: 3 }, from, aim, ASSIST_LEVELS.normal)
        const { ball } = simulateShot(from, launchVelocity(from, aim, p), hoop)
        expect(ball.scored, `d=${st.distance} f=${f}`).toBe(true)
      }
    }
  })
})
