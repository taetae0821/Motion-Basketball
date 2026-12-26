import { clamp } from '../lib/vec'
import type { ArmSample } from '../tracking/landmarks'
import type { TrackingFrame } from '../tracking/shotController'
import { SPEED_MAX, SPEED_MIN } from '../tracking/shotMapping'
import type { ShotInput } from '../game/GameEngine'

/** virtual arm length in shoulder widths (upper arm + forearm) */
const ARM_LENGTH = 2.4

/**
 * Pure mapping from a pointer position (0..1 inside the element) to a synthetic arm sample.
 * A virtual shoulder sits at the bottom center; pointer distance from it sets the elbow angle
 * (law of cosines with equal segments) and pointer height on screen sets the arm elevation.
 */
export function pointerToArm(nx: number, ny: number, aspect: number, t: number): ArmSample {
  const sw = 0.2 // shoulder width, as a fraction of element height
  let x = ((nx - 0.5) * aspect) / sw
  let y = (0.95 - ny) / sw
  const d = Math.hypot(x, y)
  if (d > ARM_LENGTH) {
    x *= ARM_LENGTH / d
    y *= ARM_LENGTH / d
  }
  const reach = Math.min(d, ARM_LENGTH) / ARM_LENGTH
  const elbowAngle = (2 * Math.asin(clamp(reach, 0, 1)) * 180) / Math.PI
  // release height on screen sets the arm elevation: mid-screen = neutral arc
  const elevation = 25 + 60 * clamp((0.95 - ny) / 0.9, 0, 1)
  return { t, wrist: { x, y }, elbow: { x: x / 2, y: y / 2 }, elbowAngle, elevation }
}

/**
 * Developer input: hold the mouse button (= fingers pinched), drag upward and release
 * (= fingers open). Produces the same TrackingFrames as the webcam so the real
 * ShotController / mapping code is exercised.
 */
export class DevMouseInput {
  private el: HTMLElement
  private nx = 0.5
  private ny = 0.9
  private down = false
  private inside = false

  constructor(el: HTMLElement) {
    this.el = el
    el.addEventListener('pointerdown', this.onDown)
    window.addEventListener('pointermove', this.onMove)
    window.addEventListener('pointerup', this.onUp)
    el.addEventListener('pointerenter', this.onEnter)
    el.addEventListener('pointerleave', this.onLeave)
  }

  private setPos(e: PointerEvent) {
    const r = this.el.getBoundingClientRect()
    this.nx = clamp((e.clientX - r.left) / r.width, 0, 1)
    this.ny = clamp((e.clientY - r.top) / r.height, 0, 1)
  }

  private onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    this.setPos(e)
    this.down = true
  }
  private onMove = (e: PointerEvent) => this.setPos(e)
  private onUp = (e: PointerEvent) => {
    this.setPos(e)
    this.down = false
  }
  private onEnter = () => (this.inside = true)
  private onLeave = () => (this.inside = false)

  get isDown() {
    return this.down
  }

  /** pointer position inside the element (0..1, screen orientation) */
  get pointer() {
    return { nx: this.nx, ny: this.ny }
  }

  get hovering() {
    return this.inside
  }

  frame(t: number): TrackingFrame {
    const r = this.el.getBoundingClientRect()
    const aspect = r.width / Math.max(r.height, 1)
    return { t, arm: pointerToArm(this.nx, this.ny, aspect, t), pinch: this.down ? 0.1 : 0.9 }
  }

  dispose() {
    this.el.removeEventListener('pointerdown', this.onDown)
    window.removeEventListener('pointermove', this.onMove)
    window.removeEventListener('pointerup', this.onUp)
    this.el.removeEventListener('pointerenter', this.onEnter)
    this.el.removeEventListener('pointerleave', this.onLeave)
  }
}

export interface KeyboardState {
  charging: boolean
  power: number
  arcDeg: number
  yawDeg: number
}

/** Power meter: ping-pongs 0 → 1 → 0 with the given period (seconds). */
export function chargePower(heldSeconds: number, period = 1.6): number {
  const p = (heldSeconds / (period / 2)) % 2
  return p <= 1 ? p : 2 - p
}

/**
 * Developer keyboard: hold Space to charge power, release to shoot.
 * ←/→ aim sideways, ↑/↓ change the arc. Bypasses tracking entirely (deterministic testing).
 */
export class DevKeyboard {
  state: KeyboardState = { charging: false, power: 0, arcDeg: 0, yawDeg: 0 }
  private chargeStart = 0
  private onShoot: (s: ShotInput) => void
  private onChange: () => void

  constructor(onShoot: (s: ShotInput) => void, onChange: () => void) {
    this.onShoot = onShoot
    this.onChange = onChange
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return
    const s = this.state
    switch (e.code) {
      case 'Space':
        e.preventDefault()
        if (!s.charging) {
          s.charging = true
          this.chargeStart = performance.now()
        }
        break
      case 'ArrowLeft':
        s.yawDeg = clamp(s.yawDeg - 1, -15, 15)
        break
      case 'ArrowRight':
        s.yawDeg = clamp(s.yawDeg + 1, -15, 15)
        break
      case 'ArrowUp':
        s.arcDeg = clamp(s.arcDeg + 1, -15, 15)
        break
      case 'ArrowDown':
        s.arcDeg = clamp(s.arcDeg - 1, -15, 15)
        break
      default:
        return
    }
    e.preventDefault()
    this.onChange()
  }

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || !this.state.charging) return
    e.preventDefault()
    const s = this.state
    s.power = chargePower((performance.now() - this.chargeStart) / 1000)
    s.charging = false
    this.onShoot({ speed: SPEED_MIN + s.power * (SPEED_MAX - SPEED_MIN), arcDeg: s.arcDeg, yawDeg: s.yawDeg })
    this.onChange()
  }

  /** current meter value while charging */
  livePower(): number {
    return this.state.charging ? chargePower((performance.now() - this.chargeStart) / 1000) : this.state.power
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
  }
}

/**
 * Developer keys for 1-on-1 (no webcam): A/D move left/right (on screen), W dribbles once,
 * hold H to raise both hands. Shots still use the mouse drag / Space.
 */
export class DevCourtKeys {
  /** player's sideways position in front of the "camera", shoulder widths (like bodyX) */
  bodyX = 0
  private left = false
  private right = false
  private pendingDribbles = 0
  hands = false

  constructor() {
    window.addEventListener('keydown', this.onDown)
    window.addEventListener('keyup', this.onUp)
  }

  private onDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return
    if (e.code === 'KeyA') this.left = true
    else if (e.code === 'KeyD') this.right = true
    else if (e.code === 'KeyW' && !e.repeat) this.pendingDribbles++
    else if (e.code === 'KeyH') this.hands = true
  }

  private onUp = (e: KeyboardEvent) => {
    if (e.code === 'KeyA') this.left = false
    else if (e.code === 'KeyD') this.right = false
    else if (e.code === 'KeyH') this.hands = false
  }

  /** Advance held keys; returns dribbles pressed since the last call. */
  step(dt: number): number {
    const dir = (this.right ? 1 : 0) - (this.left ? 1 : 0)
    this.bodyX = clamp(this.bodyX + dir * 3 * dt, -4, 4)
    const n = this.pendingDribbles
    this.pendingDribbles = 0
    return n
  }

  dispose() {
    window.removeEventListener('keydown', this.onDown)
    window.removeEventListener('keyup', this.onUp)
  }
}
