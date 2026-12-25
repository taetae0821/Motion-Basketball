import { clamp, lerp, type Vec3 } from '../lib/vec'
import { aimPoint, idealSpeed, launchVelocity, makeHoop, pitchFromArc, simulateShot } from './physics'

/**
 * 1-on-1 against the computer (pure game logic, no rendering).
 *
 * Court coordinates ("rim-local"): meters, x = right when facing the hoop, z = distance from the
 * rim center toward half court (> 0), y up. The hoop is `makeHoop(0)`.
 *
 * Offense (player has the ball): dribble to move. Every dribble steps toward the hoop, and
 * stepping left/right in front of the camera moves sideways while dribbling. The defender
 * follows with a reaction delay and blocks the way forward when it is right in front.
 * Raising the ball (pick-up) ends the dribble; then shoot. A defender close and in the shot
 * line contests the shot (more error) and may block it.
 *
 * Defense (computer has the ball): step left/right to stay between the attacker and the hoop,
 * and raise both hands when it shoots to contest / block.
 */

export type Possession = 'player' | 'cpu'
export type OneOnOnePhase = 'offense' | 'playerShot' | 'defense' | 'cpuWindup' | 'cpuShot' | 'between' | 'over'
export type CpuLevel = 'easy' | 'normal' | 'hard'

export interface CpuParams {
  /** defender / attacker lateral speed, m/s */
  speed: number
  /** defender reaction delay, s */
  reaction: number
  /** attacker shooting skill multiplier */
  skill: number
  /** how strongly the defender contests player shots */
  contest: number
}

export const CPU_LEVELS: Record<CpuLevel, CpuParams> = {
  easy: { speed: 1.1, reaction: 0.6, skill: 0.75, contest: 0.7 },
  normal: { speed: 1.6, reaction: 0.4, skill: 1, contest: 1 },
  hard: { speed: 2.2, reaction: 0.25, skill: 1.2, contest: 1.25 },
}

export const WIN_SCORE = 7
export const THREE_POINT_DIST = 6.75
export const SHOT_CLOCK = 12
export const START_Z = 7.5
export const DRIBBLE_STEP = 0.45
export const MIN_Z = 1.6
export const COURT_HALF_X = 4
/** defender keeps this gap in front of the ball handler */
export const GUARD_GAP = 1.1
/** on defense the player stays a bit further back, so the attacker fits on screen */
export const DEFENSE_GAP = 1.5
/** two players closer than this sideways are "in front" of each other */
export const IN_FRONT_X = 0.65
const PLAYER_MOVE_SPEED = 3.2
const CPU_WINDUP = 0.7
const BETWEEN_TIME = 1.6

export interface Pos {
  x: number
  z: number
}

export interface FrameInput {
  /** where the player is standing left/right (court meters), null = not tracked */
  targetX: number | null
  /** number of dribbles detected this frame */
  dribbles: number
  /** the player dribbled recently (allowed to move on offense) */
  dribbling: boolean
  /** 0..1, hands raised (defense contest) */
  handsUp: number
  /** the player picked the ball up (shot ready) */
  holding: boolean
}

export interface CpuShotPlan {
  /** release point, court coordinates */
  from: Vec3
  /** launch velocity, court coordinates */
  vel: Vec3
  make: boolean
  blocked: boolean
  points: number
  /** 0..1, how well the player defended */
  pressure: number
  probability: number
}

export type GameEvent =
  | { type: 'possession'; who: Possession }
  | { type: 'dribble'; moved: boolean }
  | { type: 'cutOff' }
  | { type: 'pickedUp' }
  | { type: 'shotClock' }
  | { type: 'cpuWindup' }
  | { type: 'cpuShoot'; plan: CpuShotPlan }
  | { type: 'score'; who: Possession; points: number; blocked: boolean }
  | { type: 'miss'; who: Possession; blocked: boolean }
  | { type: 'gameOver'; winner: Possession }

export interface PlayerShotPlan {
  /** 0..1 */
  contest: number
  blocked: boolean
  points: number
  /** extra sideways error, degrees */
  yawNoise: number
  /** launch speed multiplier (blocked shots fall short) */
  speedMul: number
}

export const pointsFor = (dist: number) => (dist >= THREE_POINT_DIST ? 2 : 1)

/** Base make chance of the computer from a distance (before skill and defense). */
export function cpuBaseChance(dist: number): number {
  const pts: [number, number][] = [
    [1.5, 0.72],
    [3, 0.58],
    [5, 0.45],
    [7, 0.35],
    [8.5, 0.26],
  ]
  if (dist <= pts[0][0]) return pts[0][1]
  for (let i = 1; i < pts.length; i++) {
    const [d1, p1] = pts[i]
    const [d0, p0] = pts[i - 1]
    if (dist <= d1) return lerp(p0, p1, (dist - d0) / (d1 - d0))
  }
  return pts[pts.length - 1][1]
}

/** How much a defender at `d` contests a shot from `shooter` (0..1), before the level factor. */
export function contestAmount(shooter: Pos, d: Pos): number {
  // only a defender between the shooter and the hoop contests
  if (d.z >= shooter.z || d.z < 0) return 0
  const lx = -shooter.x
  const lz = -shooter.z
  const len = Math.hypot(lx, lz) || 1
  // perpendicular distance from the shot line
  const perp = Math.abs((d.x - shooter.x) * lz - (d.z - shooter.z) * lx) / len
  const sep = Math.hypot(d.x - shooter.x, d.z - shooter.z)
  return clamp(1 - perp / 0.9, 0, 1) * clamp((2.3 - sep) / 1.3, 0, 1)
}

/**
 * Launch velocity for a computer shot that physically makes or misses (verified with the
 * ball simulation, so what the player sees matches the decided outcome).
 */
export function planCpuLaunch(from: Vec3, make: boolean, blocked: boolean, rng: () => number): Vec3 {
  const hoop = makeHoop(0)
  if (blocked) return { x: (rng() - 0.5) * 2, y: 2, z: 2.5 + rng() } // swatted back out
  const aim = aimPoint(hoop, from)
  const pitchDeg = pitchFromArc(from, hoop.rimCenter, (rng() - 0.5) * 6)
  const ideal = idealSpeed(from, aim, pitchDeg) ?? 8
  const tryRatio = (ratio: number, yawDeg: number) => {
    const vel = launchVelocity(from, aim, { speed: ideal * ratio, pitchDeg, yawDeg })
    return { vel, scored: simulateShot(from, vel, hoop).ball.scored }
  }
  if (make) {
    for (const r of [1, 0.997, 1.003, 0.994, 1.006, 0.99, 1.01, 0.985, 1.015]) {
      const s = tryRatio(r, 0)
      if (s.scored) return s.vel
    }
    return tryRatio(1, 0).vel
  }
  for (let i = 0; i < 20; i++) {
    const sign = rng() < 0.5 ? -1 : 1
    const s = tryRatio(1 + sign * (0.035 + rng() * 0.05), (rng() - 0.5) * 3)
    if (!s.scored) return s.vel
  }
  return tryRatio(0.8, 0).vel
}

export class OneOnOneGame {
  phase: OneOnOnePhase = 'between'
  possession: Possession = 'player'
  score = { player: 0, cpu: 0 }
  player: Pos = { x: 0, z: START_Z }
  /** the computer player: defender on offense, attacker on defense */
  cpu: Pos = { x: 0, z: START_Z - GUARD_GAP }
  shotClock = SHOT_CLOCK
  pickedUp = false
  /** the computer raises its arms (contesting a shot) */
  cpuArmsUp = false
  /** 0..1 during the computer's shot wind-up */
  windup = 0
  readonly level: CpuParams
  private rng: () => number
  private timer = 0
  private t = 0
  private playerXHistory: { t: number; x: number }[] = []
  private cpuTarget: Pos = { x: 0, z: 5 }
  private retargetAt = 0
  private shootAt = 0
  private pressureAcc = 0
  private handsAcc = 0
  private pendingShot: { who: Possession; points: number; blocked: boolean } | null = null
  private next: Possession = 'player'
  winScore: number

  constructor(level: CpuLevel = 'normal', rng: () => number = Math.random, winScore = WIN_SCORE) {
    this.level = CPU_LEVELS[level]
    this.rng = rng
    this.winScore = winScore
  }

  /** Starts the game (or a rematch) with the player's ball. */
  start(): GameEvent[] {
    this.score = { player: 0, cpu: 0 }
    return this.startPossession('player')
  }

  private startPossession(who: Possession): GameEvent[] {
    this.possession = who
    this.pickedUp = false
    this.cpuArmsUp = false
    this.windup = 0
    this.shotClock = SHOT_CLOCK
    this.pendingShot = null
    this.playerXHistory = []
    if (who === 'player') {
      this.phase = 'offense'
      this.player = { x: 0, z: START_Z }
      this.cpu = { x: 0, z: START_Z - GUARD_GAP }
    } else {
      this.phase = 'defense'
      const ax = (this.rng() - 0.5) * 4
      this.cpu = { x: ax, z: START_Z }
      this.player = { x: ax, z: START_Z - DEFENSE_GAP }
      this.retargetAt = this.t
      this.shootAt = this.t + 2.5 + this.rng() * 3.5
    }
    return [{ type: 'possession', who }]
  }

  /** points of a shot from the player's current spot */
  get playerPoints() {
    return pointsFor(Math.hypot(this.player.x, this.player.z))
  }

  update(dt: number, input: FrameInput): GameEvent[] {
    this.t += dt
    const ev: GameEvent[] = []
    switch (this.phase) {
      case 'offense':
        this.updateOffense(dt, input, ev)
        break
      case 'defense':
      case 'cpuWindup':
        this.updateDefense(dt, input, ev)
        break
      case 'between':
        this.timer -= dt
        if (this.timer <= 0) ev.push(...this.startPossession(this.next))
        break
      default:
        break
    }
    return ev
  }

  private moveToward(cur: number, target: number, maxStep: number) {
    return cur + clamp(target - cur, -maxStep, maxStep)
  }

  private updateOffense(dt: number, input: FrameInput, ev: GameEvent[]) {
    this.shotClock -= dt
    if (this.shotClock <= 0) {
      ev.push({ type: 'shotClock' })
      this.endPossession('cpu')
      return
    }
    if (input.holding && !this.pickedUp) {
      this.pickedUp = true
      ev.push({ type: 'pickedUp' })
    }
    if (!this.pickedUp) {
      if (input.dribbling && input.targetX !== null) {
        const tx = clamp(input.targetX, -COURT_HALF_X, COURT_HALF_X)
        this.player.x = this.moveToward(this.player.x, tx, PLAYER_MOVE_SPEED * dt)
      }
      for (let i = 0; i < input.dribbles; i++) {
        const want = Math.max(MIN_Z, this.player.z - DRIBBLE_STEP)
        const d = this.cpu
        const inFront = Math.abs(this.player.x - d.x) < IN_FRONT_X && d.z < this.player.z
        const limit = inFront ? d.z + 0.9 : -Infinity
        const z = Math.max(want, limit)
        const moved = z < this.player.z - 1e-6
        if (inFront && want < limit) ev.push({ type: 'cutOff' })
        this.player.z = Math.min(this.player.z, z)
        ev.push({ type: 'dribble', moved })
      }
    }
    this.updateDefender(dt)
  }

  /** Computer defender: follows the ball handler's position from `reaction` seconds ago. */
  private updateDefender(dt: number) {
    this.playerXHistory.push({ t: this.t, x: this.player.x })
    while (this.playerXHistory.length > 2 && this.playerXHistory[1].t <= this.t - this.level.reaction)
      this.playerXHistory.shift()
    const seen = this.playerXHistory[0].x
    const d = this.cpu
    // a beaten defender (ball handler already past it) recovers more slowly
    const beaten = d.z > this.player.z - 0.3
    const speed = this.level.speed * (beaten ? 0.6 : 1)
    d.x = this.moveToward(d.x, seen, speed * dt)
    d.z = this.moveToward(d.z, Math.max(this.player.z - GUARD_GAP, 0.7), 2.5 * dt)
    this.cpuArmsUp = this.pickedUp && contestAmount(this.player, d) > 0.2
  }

  private updateDefense(dt: number, input: FrameInput, ev: GameEvent[]) {
    const a = this.cpu
    // the player slides left/right freely on defense (no dribble needed)
    if (input.targetX !== null) {
      this.player.x = this.moveToward(this.player.x, clamp(input.targetX, -COURT_HALF_X, COURT_HALF_X), 3.5 * dt)
    }
    this.player.z = Math.max(a.z - DEFENSE_GAP, 0.6)
    const alignment = clamp(1 - Math.abs(this.player.x - a.x) / 0.9, 0, 1)

    if (this.phase === 'defense') {
      if (this.t >= this.retargetAt) {
        this.cpuTarget = { x: (this.rng() - 0.5) * 6, z: 2.2 + this.rng() * 5 }
        this.retargetAt = this.t + 0.8 + this.rng() * 0.8
      }
      a.x = this.moveToward(a.x, this.cpuTarget.x, this.level.speed * dt)
      let tz = this.moveToward(a.z, this.cpuTarget.z, this.level.speed * 0.8 * dt)
      // a well-positioned defender cuts off the drive
      if (Math.abs(this.player.x - a.x) < IN_FRONT_X) tz = Math.max(tz, Math.min(a.z, this.player.z + DEFENSE_GAP))
      a.z = clamp(tz, 1.4, 8)
      if (this.t >= this.shootAt) {
        this.phase = 'cpuWindup'
        this.windup = 0
        this.pressureAcc = 0
        this.handsAcc = 0
        ev.push({ type: 'cpuWindup' })
      }
      return
    }

    // wind-up: the player's contest is measured over the whole wind-up
    this.windup = Math.min(1, this.windup + dt / CPU_WINDUP)
    this.pressureAcc += alignment * dt
    this.handsAcc += input.handsUp * alignment * dt
    if (this.windup < 1) return
    const align = this.pressureAcc / CPU_WINDUP
    const hands = this.handsAcc / CPU_WINDUP
    const pressure = clamp(align * 0.35 + hands * 0.65, 0, 1)
    const dist = Math.hypot(a.x, a.z)
    const probability = clamp(cpuBaseChance(dist) * this.level.skill * (1 - 0.7 * pressure), 0.03, 0.95)
    const blocked = this.rng() < 0.35 * hands
    const make = !blocked && this.rng() < probability
    const from: Vec3 = { x: a.x, y: 2.35, z: a.z }
    const plan: CpuShotPlan = {
      from,
      vel: planCpuLaunch(from, make, blocked, this.rng),
      make,
      blocked,
      points: pointsFor(dist),
      pressure,
      probability,
    }
    this.phase = 'cpuShot'
    this.pendingShot = { who: 'cpu', points: plan.points, blocked }
    ev.push({ type: 'cpuShoot', plan })
  }

  /** The player released a shot on offense. Returns how the defense affects it, or null if not allowed. */
  playerShoots(): PlayerShotPlan | null {
    if (this.phase !== 'offense') return null
    const contest = clamp(contestAmount(this.player, this.cpu) * this.level.contest, 0, 1)
    const blocked = contest > 0.5 && this.rng() < 0.4 * contest * contest
    const points = this.playerPoints
    this.phase = 'playerShot'
    this.cpuArmsUp = contest > 0.2
    this.pendingShot = { who: 'player', points, blocked }
    return {
      contest,
      blocked,
      points,
      yawNoise: (this.rng() * 2 - 1) * 7 * contest,
      speedMul: blocked ? 0.45 : 1 + (this.rng() * 2 - 1) * 0.07 * contest,
    }
  }

  /** The ball of the pending shot came to rest; `made` = it went in. */
  resolveShot(made: boolean): GameEvent[] {
    const shot = this.pendingShot
    if (!shot || (this.phase !== 'playerShot' && this.phase !== 'cpuShot')) return []
    this.pendingShot = null
    const ev: GameEvent[] = []
    const ok = made && !shot.blocked
    if (ok) {
      this.score[shot.who] += shot.points
      ev.push({ type: 'score', who: shot.who, points: shot.points, blocked: false })
    } else ev.push({ type: 'miss', who: shot.who, blocked: shot.blocked })
    if (this.score[shot.who] >= this.winScore) {
      this.phase = 'over'
      ev.push({ type: 'gameOver', winner: shot.who })
      return ev
    }
    this.endPossession(shot.who === 'player' ? 'cpu' : 'player')
    return ev
  }

  private endPossession(next: Possession) {
    this.phase = 'between'
    this.timer = BETWEEN_TIME
    this.next = next
    this.cpuArmsUp = false
  }
}
