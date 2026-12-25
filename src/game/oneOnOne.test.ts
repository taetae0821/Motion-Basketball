import { describe, expect, it } from 'vitest'
import { makeHoop, simulateShot } from './physics'
import {
  contestAmount,
  cpuBaseChance,
  DRIBBLE_STEP,
  OneOnOneGame,
  planCpuLaunch,
  pointsFor,
  SHOT_CLOCK,
  START_Z,
  type FrameInput,
  type GameEvent,
} from './oneOnOne'

/** deterministic pseudo-random sequence */
function seeded(seed = 1) {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

const idle: FrameInput = { targetX: null, dribbles: 0, dribbling: false, handsUp: 0, holding: false }
const step = (g: OneOnOneGame, input: Partial<FrameInput>, seconds: number, dt = 1 / 30) => {
  const ev: GameEvent[] = []
  for (let t = 0; t < seconds; t += dt) ev.push(...g.update(dt, { ...idle, ...input }))
  return ev
}

describe('1-on-1: scoring helpers', () => {
  it('1 point inside the arc, 2 beyond', () => {
    expect(pointsFor(5)).toBe(1)
    expect(pointsFor(7)).toBe(2)
  })
  it('computer is better close to the hoop', () => {
    expect(cpuBaseChance(2)).toBeGreaterThan(cpuBaseChance(7))
  })
  it('only a defender between shooter and hoop, close to the line, contests', () => {
    const shooter = { x: 0, z: 6 }
    expect(contestAmount(shooter, { x: 0, z: 5 })).toBeGreaterThan(0.8)
    expect(contestAmount(shooter, { x: 1.5, z: 5 })).toBe(0) // off the line
    expect(contestAmount(shooter, { x: 0, z: 6.5 })).toBe(0) // behind the shooter
    expect(contestAmount(shooter, { x: 0, z: 2 })).toBe(0) // too far away
  })
})

describe('1-on-1: offense', () => {
  it('dribbling moves toward the hoop; without dribbling the player cannot move', () => {
    const g = new OneOnOneGame('normal', seeded())
    g.start()
    step(g, { targetX: 2 }, 0.5) // not dribbling: no sideways move
    expect(g.player.x).toBe(0)
    // defender starts right in front, so step aside first while dribbling
    step(g, { targetX: 2, dribbling: true }, 0.3)
    expect(g.player.x).toBeGreaterThan(0.5)
    const z0 = g.player.z
    g.update(1 / 30, { ...idle, targetX: 2, dribbling: true, dribbles: 1 })
    expect(g.player.z).toBeCloseTo(z0 - DRIBBLE_STEP)
  })
  it('a defender directly in front cuts off the drive', () => {
    const g = new OneOnOneGame('normal', seeded())
    g.start()
    const ev = step(g, { targetX: 0, dribbling: true, dribbles: 1 }, 1)
    expect(ev.some((e) => e.type === 'cutOff')).toBe(true)
    expect(g.player.z).toBeGreaterThan(g.cpu.z + 0.85)
  })
  it('the defender follows sideways with a delay; a quick move gets open', () => {
    const g = new OneOnOneGame('easy', seeded())
    g.start()
    step(g, { targetX: 3, dribbling: true }, 1)
    expect(g.player.x).toBeCloseTo(3, 1)
    expect(Math.abs(g.player.x - g.cpu.x)).toBeGreaterThan(0.8) // still catching up
    step(g, { targetX: 3, dribbling: true }, 4)
    expect(Math.abs(g.player.x - g.cpu.x)).toBeLessThan(0.1) // caught up
  })
  it('picking up the ball ends the dribble (no more movement)', () => {
    const g = new OneOnOneGame('normal', seeded())
    g.start()
    expect(step(g, { holding: true }, 0.1).some((e) => e.type === 'pickedUp')).toBe(true)
    step(g, { targetX: 3, dribbling: true, holding: true, dribbles: 1 }, 0.5)
    expect(g.player.x).toBe(0)
    expect(g.player.z).toBe(START_Z)
  })
  it('a contested shot gets extra error; an open shot does not', () => {
    const g = new OneOnOneGame('normal', seeded(3))
    g.start()
    const contested = g.playerShoots()!
    expect(contested.contest).toBeGreaterThan(0.5)
    const g2 = new OneOnOneGame('normal', seeded(3))
    g2.start()
    g2.cpu = { x: 3, z: 6 }
    const open = g2.playerShoots()!
    expect(open.contest).toBe(0)
    expect(open.yawNoise).toBeCloseTo(0)
    expect(open.speedMul).toBe(1)
    expect(open.blocked).toBe(false)
  })
  it('scores, switches possession and the shot clock turns the ball over', () => {
    const g = new OneOnOneGame('normal', seeded())
    g.start()
    g.cpu = { x: 3, z: 6 }
    const plan = g.playerShoots()!
    expect(g.playerShoots()).toBeNull() // one shot per possession
    const ev = g.resolveShot(true)
    expect(ev[0]).toEqual({ type: 'score', who: 'player', points: plan.points, blocked: false })
    expect(g.score.player).toBe(2) // shot from 7.5 m = beyond the arc
    expect(step(g, {}, 2).some((e) => e.type === 'possession' && e.who === 'cpu')).toBe(true)

    const g2 = new OneOnOneGame('normal', seeded())
    g2.start()
    const ev2 = step(g2, {}, SHOT_CLOCK + 0.2)
    expect(ev2.some((e) => e.type === 'shotClock')).toBe(true)
    expect(g2.phase).toBe('between')
  })
  it('the game ends at the winning score', () => {
    const g = new OneOnOneGame('normal', seeded(), 3)
    g.start()
    g.score.player = 2
    g.cpu = { x: 3, z: 6 }
    g.playerShoots()
    expect(g.resolveShot(true).some((e) => e.type === 'gameOver' && e.winner === 'player')).toBe(true)
    expect(g.phase).toBe('over')
  })
})

describe('1-on-1: defense', () => {
  function toWindup(g: OneOnOneGame, input: (g: OneOnOneGame) => Partial<FrameInput>) {
    g.start()
    g.cpu = { x: 3, z: 6 }
    g.playerShoots()
    g.resolveShot(false)
    step(g, {}, 2)
    expect(g.possession).toBe('cpu')
    for (let i = 0; i < 30 * 12; i++) {
      const ev = g.update(1 / 30, { ...idle, ...input(g) })
      const shot = ev.find((e) => e.type === 'cpuShoot')
      if (shot && shot.type === 'cpuShoot') return shot.plan
    }
    throw new Error('computer never shot')
  }
  it('the computer shoots after a while; good defense lowers its chance', () => {
    const open = toWindup(new OneOnOneGame('normal', seeded(5)), () => ({ targetX: -4 }))
    const guarded = toWindup(new OneOnOneGame('normal', seeded(5)), (g) => ({ targetX: g.cpu.x, handsUp: 1 }))
    expect(open.pressure).toBeLessThan(0.1)
    expect(guarded.pressure).toBeGreaterThan(0.8)
    expect(guarded.probability).toBeLessThan(open.probability * 0.6)
  })
  it('the computer shot physically matches the decided outcome', () => {
    const hoop = makeHoop(0)
    const rng = seeded(9)
    for (const from of [
      { x: 0, y: 2.35, z: 3 },
      { x: 2, y: 2.35, z: 5 },
      { x: -3, y: 2.35, z: 6.5 },
      { x: 1, y: 2.35, z: 7.5 },
    ]) {
      expect(simulateShot(from, planCpuLaunch(from, true, false, rng), hoop).ball.scored).toBe(true)
      expect(simulateShot(from, planCpuLaunch(from, false, false, rng), hoop).ball.scored).toBe(false)
      expect(simulateShot(from, planCpuLaunch(from, false, true, rng), hoop).ball.scored).toBe(false)
    }
  })
})
