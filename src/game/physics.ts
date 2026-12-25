import { DEG, type Vec3 } from '../lib/vec'

/**
 * Self-contained ball physics (no engine dependency, deterministic, unit-testable).
 * World: meters, y up, the player stands near the origin facing -z, hoop at z = -distance.
 */
export const GRAVITY = 9.81
export const BALL_RADIUS = 0.12
export const RIM_HEIGHT = 3.05
export const RIM_RADIUS = 0.2286 // inner radius of an official rim (45.7 cm diameter)
export const RIM_TUBE = 0.01
/** horizontal distance between rim center and backboard face */
export const RIM_TO_BOARD = 0.375
export const BOARD_HALF = { x: 0.915, y: 0.535, z: 0.025 }
export const BOARD_BOTTOM = 2.9
export const SUBSTEP = 1 / 240
export const MAX_SHOT_TIME = 5

const RESTITUTION = { rim: 0.55, board: 0.6, floor: 0.62 }

/** gym back wall, measured from the rim center */
export const WALL_BEHIND_RIM = 4

export interface Hoop {
  rimCenter: Vec3
  board: { center: Vec3; half: Vec3 }
  /** z of the back wall plane */
  wallZ: number
}

export function makeHoop(distance: number, offsetX = 0): Hoop {
  const z = -distance
  return {
    rimCenter: { x: offsetX, y: RIM_HEIGHT, z },
    board: {
      center: { x: offsetX, y: BOARD_BOTTOM + BOARD_HALF.y, z: z - RIM_TO_BOARD - BOARD_HALF.z },
      half: { ...BOARD_HALF },
    },
    wallZ: z - WALL_BEHIND_RIM,
  }
}

export interface BallSim {
  pos: Vec3
  vel: Vec3
  time: number
  scored: boolean
  /** the ball went up through the hoop from below: it can no longer score */
  invalid: boolean
  floorHits: number
  rimHits: number
  boardHits: number
  /** the outcome is decided (scored and dropped through, or touched the floor) */
  resolved: boolean
  /** simulation stopped (ball at rest / out of play / timeout) */
  done: boolean
}

export type StepEvent = 'score' | 'rim' | 'board' | 'floor' | 'resolved' | 'done'

export function createBall(pos: Vec3, vel: Vec3): BallSim {
  return {
    pos: { ...pos },
    vel: { ...vel },
    time: 0,
    scored: false,
    invalid: false,
    floorHits: 0,
    rimHits: 0,
    boardHits: 0,
    resolved: false,
    done: false,
  }
}

/** Reflect the velocity along normal n (unit) if moving into the surface. */
function bounce(b: BallSim, nx: number, ny: number, nz: number, e: number, friction: number): boolean {
  const vn = b.vel.x * nx + b.vel.y * ny + b.vel.z * nz
  if (vn >= 0) return false
  // split into normal & tangential parts
  const tx = b.vel.x - vn * nx
  const ty = b.vel.y - vn * ny
  const tz = b.vel.z - vn * nz
  b.vel.x = tx * friction - e * vn * nx
  b.vel.y = ty * friction - e * vn * ny
  b.vel.z = tz * friction - e * vn * nz
  return true
}

function collideRim(b: BallSim, hoop: Hoop): boolean {
  const c = hoop.rimCenter
  const dx = b.pos.x - c.x
  const dz = b.pos.z - c.z
  const rh = Math.hypot(dx, dz)
  const ux = rh > 1e-9 ? dx / rh : 1
  const uz = rh > 1e-9 ? dz / rh : 0
  // closest point on the rim circle
  const qx = c.x + ux * RIM_RADIUS
  const qy = c.y
  const qz = c.z + uz * RIM_RADIUS
  let nx = b.pos.x - qx
  let ny = b.pos.y - qy
  let nz = b.pos.z - qz
  const d = Math.hypot(nx, ny, nz)
  const minD = BALL_RADIUS + RIM_TUBE
  if (d >= minD || d < 1e-9) return false
  nx /= d
  ny /= d
  nz /= d
  const push = minD - d
  b.pos.x += nx * push
  b.pos.y += ny * push
  b.pos.z += nz * push
  return bounce(b, nx, ny, nz, RESTITUTION.rim, 0.85)
}

function collideBoard(b: BallSim, hoop: Hoop): boolean {
  const { center: c, half: h } = hoop.board
  const cx = Math.max(c.x - h.x, Math.min(b.pos.x, c.x + h.x))
  const cy = Math.max(c.y - h.y, Math.min(b.pos.y, c.y + h.y))
  const cz = Math.max(c.z - h.z, Math.min(b.pos.z, c.z + h.z))
  let nx = b.pos.x - cx
  let ny = b.pos.y - cy
  let nz = b.pos.z - cz
  const d = Math.hypot(nx, ny, nz)
  if (d >= BALL_RADIUS) return false
  if (d < 1e-9) {
    // center inside the board: push out through the front face
    nx = 0
    ny = 0
    nz = 1
    b.pos.z = c.z + h.z + BALL_RADIUS
  } else {
    nx /= d
    ny /= d
    nz /= d
    const push = BALL_RADIUS - d
    b.pos.x += nx * push
    b.pos.y += ny * push
    b.pos.z += nz * push
  }
  return bounce(b, nx, ny, nz, RESTITUTION.board, 0.9)
}

function collideWall(b: BallSim, hoop: Hoop): boolean {
  if (b.pos.z - BALL_RADIUS >= hoop.wallZ) return false
  b.pos.z = hoop.wallZ + BALL_RADIUS
  return bounce(b, 0, 0, 1, 0.5, 0.9)
}

function collideFloor(b: BallSim): boolean {
  if (b.pos.y >= BALL_RADIUS) return false
  b.pos.y = BALL_RADIUS
  return bounce(b, 0, 1, 0, RESTITUTION.floor, 0.85)
}

/** Advance one fixed substep. Returns events that happened in it. */
export function substep(b: BallSim, hoop: Hoop, dt = SUBSTEP): StepEvent[] {
  if (b.done) return []
  const events: StepEvent[] = []
  const prev = { ...b.pos }
  b.vel.y -= GRAVITY * dt
  b.pos.x += b.vel.x * dt
  b.pos.y += b.vel.y * dt
  b.pos.z += b.vel.z * dt
  b.time += dt

  if (collideRim(b, hoop)) {
    b.rimHits++
    events.push('rim')
  }
  if (collideBoard(b, hoop)) {
    b.boardHits++
    events.push('board')
  }
  collideWall(b, hoop)
  if (collideFloor(b)) {
    b.floorHits++
    events.push('floor')
  }

  // Scoring: ball center crosses the rim plane inside the ring.
  const c = hoop.rimCenter
  const crossedDown = prev.y >= c.y && b.pos.y < c.y
  const crossedUp = prev.y < c.y && b.pos.y >= c.y
  if (crossedDown || crossedUp) {
    const k = (c.y - prev.y) / (b.pos.y - prev.y)
    const x = prev.x + (b.pos.x - prev.x) * k
    const z = prev.z + (b.pos.z - prev.z) * k
    const inside = Math.hypot(x - c.x, z - c.z) < RIM_RADIUS
    if (inside && crossedUp) b.invalid = true
    if (inside && crossedDown && !b.invalid && !b.scored) {
      b.scored = true
      events.push('score')
    }
  }

  // A ball can't go in after touching the floor, so the result is known on the first bounce.
  if (!b.resolved && (b.floorHits >= 1 || (b.scored && b.pos.y < 1.8))) {
    b.resolved = true
    events.push('resolved')
  }

  const speed = Math.hypot(b.vel.x, b.vel.y, b.vel.z)
  // bounds relative to the hoop (works for any coordinate origin)
  const outOfPlay = Math.abs(b.pos.x - c.x) > 20 || b.pos.z > c.z + 20 || b.pos.z < c.z - 10
  if (b.time > MAX_SHOT_TIME || outOfPlay || b.floorHits >= 4 || (b.floorHits >= 1 && speed < 0.5)) {
    if (!b.resolved) {
      b.resolved = true
      events.push('resolved')
    }
    b.done = true
    events.push('done')
  }
  return events
}

/** Advance by an arbitrary frame time using fixed substeps (frame-rate independent). */
export function advance(b: BallSim, hoop: Hoop, frameDt: number, acc = { t: 0 }): StepEvent[] {
  const events: StepEvent[] = []
  acc.t += Math.min(frameDt, 0.1) // clamp huge gaps (tab switch)
  while (acc.t >= SUBSTEP && !b.done) {
    events.push(...substep(b, hoop))
    acc.t -= SUBSTEP
  }
  return events
}

export interface LaunchParams {
  speed: number
  pitchDeg: number
  yawDeg: number
}

/** Speed needed to hit `target` from `from` with launch angle pitch (no drag). null = impossible. */
export function idealSpeed(from: Vec3, target: Vec3, pitchDeg: number): number | null {
  const D = Math.hypot(target.x - from.x, target.z - from.z)
  const h = target.y - from.y
  const th = pitchDeg * DEG
  const denom = 2 * Math.cos(th) ** 2 * (D * Math.tan(th) - h)
  if (denom <= 0) return null
  return Math.sqrt((GRAVITY * D * D) / denom)
}

export const REFERENCE_ENTRY_DEG = 45
/** shooters aim slightly past the rim center: balances front-rim / back-rim margins */
export const AIM_BEHIND_CENTER = 0.07

/** Point the ideal trajectory passes through: rim center pushed slightly away from the shooter. */
export function aimPoint(hoop: Hoop, from: Vec3): Vec3 {
  const c = hoop.rimCenter
  const dx = c.x - from.x
  const dz = c.z - from.z
  const l = Math.hypot(dx, dz) || 1
  return { x: c.x + (dx / l) * AIM_BEHIND_CENTER, y: c.y, z: c.z + (dz / l) * AIM_BEHIND_CENTER }
}

/**
 * Launch angle whose parabola through `target` enters at `entryDeg` below horizontal.
 * For a parabola through both points: tan(entry) = tan(launch) − 2h/D.
 */
export function referencePitch(from: Vec3, target: Vec3, entryDeg = REFERENCE_ENTRY_DEG): number {
  const D = Math.max(Math.hypot(target.x - from.x, target.z - from.z), 0.1)
  const h = target.y - from.y
  return Math.atan(Math.tan(entryDeg * DEG) + (2 * h) / D) / DEG
}

export const PITCH_MIN = 25
export const PITCH_MAX = 78

/** Absolute launch angle from the player's arc offset. */
export function pitchFromArc(from: Vec3, target: Vec3, arcDeg: number): number {
  return Math.max(PITCH_MIN, Math.min(PITCH_MAX, referencePitch(from, target) + arcDeg))
}

/** Launch velocity vector: yaw is relative to the straight line toward the target (positive = right). */
export function launchVelocity(from: Vec3, target: Vec3, p: LaunchParams): Vec3 {
  let fx = target.x - from.x
  let fz = target.z - from.z
  const fl = Math.hypot(fx, fz) || 1
  fx /= fl
  fz /= fl
  // right-hand perpendicular in the horizontal plane (facing -z, right is +x)
  const rx = -fz
  const rz = fx
  const yaw = p.yawDeg * DEG
  const pitch = p.pitchDeg * DEG
  const hx = fx * Math.cos(yaw) + rx * Math.sin(yaw)
  const hz = fz * Math.cos(yaw) + rz * Math.sin(yaw)
  const ch = Math.cos(pitch) * p.speed
  return { x: hx * ch, y: Math.sin(pitch) * p.speed, z: hz * ch }
}

export interface AssistLevel {
  /** relative speed error that is "forgiven" (0.12 = ±12%) */
  speedTol: number
  /** sideways error in degrees that is forgiven */
  yawTol: number
}

export const ASSIST_LEVELS = {
  easy: { speedTol: 0.18, yawTol: 8 },
  normal: { speedTol: 0.12, yawTol: 5 },
  hard: { speedTol: 0.06, yawTol: 2.5 },
  off: { speedTol: 0, yawTol: 0 },
} satisfies Record<string, AssistLevel>

export type AssistName = keyof typeof ASSIST_LEVELS

/** fraction of the error kept inside the tolerance band */
const ASSIST_RESIDUAL = 0.05

/**
 * Dead-zone shrink: errors inside ±tol are reduced to 5%, errors outside lose (0.95·tol).
 * Continuous and monotonic, so a weaker/stronger motion is always shorter/longer.
 */
export function shrinkError(err: number, tol: number): number {
  if (tol <= 0) return err
  const a = Math.abs(err)
  const out = a <= tol ? a * ASSIST_RESIDUAL : a - tol * (1 - ASSIST_RESIDUAL)
  return Math.sign(err) * out
}

/**
 * Aim assist for a single webcam (which can't measure force precisely): a motion close to the
 * ideal one is pulled onto it, a clearly too weak / strong / sideways one still misses that way.
 * The launch angle always stays the player's.
 */
export function applyAssist(p: LaunchParams, from: Vec3, target: Vec3, level: AssistLevel): LaunchParams {
  const ideal = idealSpeed(from, target, p.pitchDeg)
  const speed = ideal === null ? p.speed : ideal * (1 + shrinkError(p.speed / ideal - 1, level.speedTol))
  return { pitchDeg: p.pitchDeg, speed, yawDeg: shrinkError(p.yawDeg, level.yawTol) }
}

/** Run a full shot to completion (used by tests and trajectory preview). */
export function simulateShot(from: Vec3, vel: Vec3, hoop: Hoop, maxTime = MAX_SHOT_TIME) {
  const b = createBall(from, vel)
  const events: StepEvent[] = []
  const path: Vec3[] = [{ ...b.pos }]
  let i = 0
  while (!b.done && b.time < maxTime) {
    events.push(...substep(b, hoop))
    if (++i % 8 === 0) path.push({ ...b.pos })
  }
  return { ball: b, events, path }
}
