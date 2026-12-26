import * as THREE from 'three'
import { clamp, type Vec3 } from '../lib/vec'
import type { ArmSample } from '../tracking/landmarks'
import {
  advance,
  aimPoint,
  applyAssist,
  BALL_RADIUS,
  BOARD_HALF,
  createBall,
  idealSpeed,
  launchVelocity,
  makeHoop,
  pitchFromArc,
  RIM_RADIUS,
  WALL_BEHIND_RIM,
  type AssistLevel,
  type BallSim,
  type Hoop,
} from './physics'

import { HandRig, palmBallPoint } from './virtualHand'

export type BallPhase = 'ready' | 'held' | 'flying' | 'resolving'

export interface ShotInput {
  speed: number
  arcDeg: number
  yawDeg: number
  /** launch speed relative to the ideal speed for this distance; overrides `speed` when set */
  powerRatio?: number
  /** sideways error added after the aim assist (cannot be assisted away) */
  extraYawDeg?: number
}

export interface ShotResult {
  made: boolean
  swish: boolean
  rimHits: number
  boardHits: number
  /** final launch values after assist */
  pitchDeg: number
  speed: number
  yawDeg: number
  /** rough reason for a miss, relative to the ideal shot */
  missHint: 'short' | 'long' | 'left' | 'right' | null
}

/** Classifies a miss by comparing the launch with the ideal shot for the same arc. */
export function classifyMiss(speedRatio: number, yawDeg: number): ShotResult['missHint'] {
  const speedErr = speedRatio - 1
  // ~1° sideways is about as bad as ~1.5% speed error at mid range
  if (Math.abs(yawDeg) * 0.015 > Math.abs(speedErr)) return yawDeg > 0 ? 'right' : 'left'
  return speedErr < 0 ? 'short' : 'long'
}

/** Computer player shown on the court (court coordinates: rim at the origin, z toward half court). */
export interface OpponentView {
  x: number
  z: number
  /** point the figure faces (court coordinates) */
  faceX: number
  faceZ: number
  armsUp: boolean
  /** 0..1, raises the ball overhead (shot wind-up) */
  windup?: number
  /** draw see-through (when it stands between the camera and the hoop) */
  ghost?: boolean
}

export interface EngineEvents {
  onScore?: () => void
  onRim?: () => void
  onShotResolved?: (r: ShotResult) => void
}

const EYE_HEIGHT = 1.65
/** seconds between the outcome being known and the next ball */
const RESOLVE_DELAY = 0.9

export function releasePoint(side: 1 | -1): Vec3 {
  return { x: side * 0.2, y: 1.95, z: -0.45 }
}

function makeBallTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 256
  const g = c.getContext('2d')!
  const grad = g.createLinearGradient(0, 0, 0, 256)
  grad.addColorStop(0, '#f08a3c')
  grad.addColorStop(1, '#d4621f')
  g.fillStyle = grad
  g.fillRect(0, 0, 512, 256)
  // pebbles
  g.fillStyle = 'rgba(0,0,0,0.06)'
  for (let i = 0; i < 2500; i++) g.fillRect(Math.random() * 512, Math.random() * 256, 2, 2)
  g.strokeStyle = '#1a1a1a'
  g.lineWidth = 6
  const line = (y: number) => {
    g.beginPath()
    g.moveTo(0, y)
    g.lineTo(512, y)
    g.stroke()
  }
  line(128)
  for (const x of [128, 384]) {
    g.beginPath()
    g.moveTo(x, 0)
    g.lineTo(x, 256)
    g.stroke()
  }
  for (const x0 of [0, 256]) {
    g.beginPath()
    for (let y = 0; y <= 256; y += 4) {
      const x = x0 + 64 + Math.sin((y / 256) * Math.PI) * 50
      if (y === 0) g.moveTo(x, y)
      else g.lineTo(x, y)
    }
    g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** Wood floor with court markings; the rim center is at the texture's local origin. */
function makeCourtTexture(): THREE.CanvasTexture {
  // 15 m wide × 20 m deep area, 40 px per meter
  const PPM = 40
  const W = 15 * PPM
  const H = 20 * PPM
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!
  for (let x = 0; x < W; x += 12) {
    const shade = 180 + ((x * 7919) % 40)
    g.fillStyle = `rgb(${shade}, ${Math.round(shade * 0.68)}, ${Math.round(shade * 0.4)})`
    g.fillRect(x, 0, 12, H)
  }
  g.strokeStyle = 'rgba(0,0,0,0.12)'
  for (let x = 0; x < W; x += 12) {
    g.beginPath()
    g.moveTo(x, 0)
    g.lineTo(x, H)
    g.stroke()
  }
  // coordinates: rim center at (W/2, baselineY + 1.575 m)
  const baseline = 1.0 * PPM
  const rimY = baseline + 1.575 * PPM
  const cx = W / 2
  g.strokeStyle = '#ffffff'
  g.lineWidth = 0.05 * PPM
  // baseline
  g.beginPath()
  g.moveTo(0, baseline)
  g.lineTo(W, baseline)
  g.stroke()
  // paint
  g.fillStyle = 'rgba(160, 40, 40, 0.55)'
  g.fillRect(cx - 2.45 * PPM, baseline, 4.9 * PPM, 5.8 * PPM)
  g.strokeRect(cx - 2.45 * PPM, baseline, 4.9 * PPM, 5.8 * PPM)
  // free-throw circle
  g.beginPath()
  g.arc(cx, baseline + 5.8 * PPM, 1.8 * PPM, 0, Math.PI * 2)
  g.stroke()
  // three-point line
  g.beginPath()
  const r3 = 6.75 * PPM
  const side = 6.6 * PPM
  const ang = Math.asin(side / r3)
  g.moveTo(cx - side, baseline)
  g.lineTo(cx - side, rimY + Math.cos(ang) * r3)
  g.arc(cx, rimY, r3, Math.PI / 2 + ang, Math.PI / 2 - ang, true)
  g.lineTo(cx + side, baseline)
  g.stroke()
  // stage distance marks (dots) every meter along the center line
  g.fillStyle = 'rgba(255,255,255,0.5)'
  for (let m = 2; m <= 9; m++) {
    g.beginPath()
    g.arc(cx, rimY + m * PPM, 0.06 * PPM, 0, Math.PI * 2)
    g.fill()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return tex
}

export class GameEngine {
  readonly renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(66, 1, 0.05, 100)
  private arena = new THREE.Group()
  private ballMesh: THREE.Mesh
  private shadowBlob: THREE.Mesh
  private net: THREE.LineSegments
  private trail: THREE.Line
  private trailPositions: Float32Array
  private trailCount = 0
  private readonly maxTrail = 400
  private disposables: { dispose(): void }[] = []
  private resizeObs: ResizeObserver
  private raf = 0
  private lastTime = 0
  private acc = { t: 0 }
  private netPulse = 0

  private hoop: Hoop = makeHoop(4)
  private distance = 4
  private side: 1 | -1 = 1
  private sim: BallSim | null = null
  private resolveTimer = 0
  private lastShot = { pitchDeg: 0, speed: 0, yawDeg: 0, speedRatio: 1 }
  private hand: ArmSample | null = null
  /** player position on the court: x sideways, z distance from the rim plane */
  private court = { x: 0, z: 4 }
  private lookMode: 'hoop' | Vec3 = 'hoop'
  private lookCur = new THREE.Vector3(0, 2, -4)
  private opponent: THREE.Group
  private opponentParts: { armL: THREE.Group; armR: THREE.Group; mats: THREE.MeshStandardMaterial[] }
  /** ball held / dribbled by the computer (court coordinates), overrides the player's ball */
  private npcBall: Vec3 | null = null
  private dribbleT = -1
  private ballVisible = true
  /** first-person virtual hands (children of the camera) */
  private handRigs: { shooting: HandRig; guide: HandRig }
  phase: BallPhase = 'ready'
  paused = false
  private container: HTMLElement
  private events: EngineEvents

  constructor(container: HTMLElement, events: EngineEvents = {}) {
    this.container = container
    this.events = events
    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    container.appendChild(this.renderer.domElement)
    this.renderer.domElement.style.display = 'block'

    this.scene.background = new THREE.Color('#1c2433')
    this.scene.fog = new THREE.Fog('#1c2433', 18, 40)

    const hemi = new THREE.HemisphereLight('#dde6ff', '#5a4632', 1.1)
    this.scene.add(hemi)
    const sun = new THREE.DirectionalLight('#ffffff', 2.2)
    sun.position.set(3, 9, 2)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    const sc = sun.shadow.camera
    sc.left = -8
    sc.right = 8
    sc.top = 8
    sc.bottom = -12
    sc.far = 30
    this.scene.add(sun)
    this.scene.add(sun.target)
    sun.target.position.set(0, 0, -5)

    this.buildArena()
    this.scene.add(this.arena)
    // virtual hands live in camera space
    this.scene.add(this.camera)
    const skin = this.track(
      new THREE.MeshStandardMaterial({ color: '#e3a982', roughness: 0.6, metalness: 0, side: THREE.DoubleSide }),
    )
    this.handRigs = {
      shooting: new HandRig(skin, (o) => this.track(o)),
      guide: new HandRig(skin, (o) => this.track(o)),
    }
    this.camera.add(this.handRigs.shooting.group, this.handRigs.guide.group)
    const fig = this.buildFigure()
    this.opponent = fig.group
    this.opponentParts = fig
    this.opponent.visible = false
    this.arena.add(this.opponent)

    // ball
    const ballTex = makeBallTexture()
    const ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 40, 24)
    const ballMat = new THREE.MeshStandardMaterial({ map: ballTex, roughness: 0.75 })
    this.ballMesh = new THREE.Mesh(ballGeo, ballMat)
    this.ballMesh.castShadow = true
    this.scene.add(this.ballMesh)
    this.disposables.push(ballTex, ballGeo, ballMat)

    const blobGeo = new THREE.CircleGeometry(BALL_RADIUS * 1.1, 24)
    const blobMat = new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.3, depthWrite: false })
    this.shadowBlob = new THREE.Mesh(blobGeo, blobMat)
    this.shadowBlob.rotation.x = -Math.PI / 2
    this.scene.add(this.shadowBlob)
    this.disposables.push(blobGeo, blobMat)

    // net (child of arena hoop group, created in buildArena) is assigned there
    this.net = this.arena.getObjectByName('net') as THREE.LineSegments

    // trajectory
    this.trailPositions = new Float32Array(this.maxTrail * 3)
    const trailGeo = new THREE.BufferGeometry()
    trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3))
    trailGeo.setDrawRange(0, 0)
    const trailMat = new THREE.LineBasicMaterial({ color: '#ffd166', transparent: true, opacity: 0.85 })
    this.trail = new THREE.Line(trailGeo, trailMat)
    this.trail.frustumCulled = false
    this.scene.add(this.trail)
    this.disposables.push(trailGeo, trailMat)

    this.resizeObs = new ResizeObserver(() => this.resize())
    this.resizeObs.observe(container)
    this.resize()
    this.setDistance(4, 1)
    this.lastTime = performance.now()
    this.raf = requestAnimationFrame(this.tick)
  }

  private track<T extends { dispose(): void }>(o: T): T {
    this.disposables.push(o)
    return o
  }

  private buildArena() {
    const floorTex = this.track(makeCourtTexture())
    const floorGeo = this.track(new THREE.PlaneGeometry(15, 20))
    const floorMat = this.track(new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.55 }))
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.rotation.x = -Math.PI / 2
    // texture: baseline 1 m from far edge, rim 1.575 m in front of baseline → rim at local z=0
    floor.position.set(0, 0, 10 - 1 - 1.575) // plane center relative to the rim center
    floor.receiveShadow = true
    this.arena.add(floor)

    // surrounding dark floor
    const outerGeo = this.track(new THREE.PlaneGeometry(60, 60))
    const outerMat = this.track(new THREE.MeshStandardMaterial({ color: '#2a2f3a', roughness: 0.9 }))
    const outer = new THREE.Mesh(outerGeo, outerMat)
    outer.rotation.x = -Math.PI / 2
    outer.position.y = -0.01
    outer.receiveShadow = true
    this.arena.add(outer)

    // back wall
    const wallGeo = this.track(new THREE.PlaneGeometry(40, 12))
    const wallMat = this.track(new THREE.MeshStandardMaterial({ color: '#34436a', roughness: 0.95 }))
    const wall = new THREE.Mesh(wallGeo, wallMat)
    wall.position.set(0, 6, -WALL_BEHIND_RIM)
    this.arena.add(wall)
    const bandGeo = this.track(new THREE.PlaneGeometry(40, 0.8))
    const bandMat = this.track(new THREE.MeshStandardMaterial({ color: '#9a3412', roughness: 0.8 }))
    const band = new THREE.Mesh(bandGeo, bandMat)
    band.position.set(0, 0.4, -WALL_BEHIND_RIM + 0.01)
    this.arena.add(band)
    // side walls
    for (const sx of [-7.5, 7.5]) {
      const side = new THREE.Mesh(wallGeo, wallMat)
      side.rotation.y = sx < 0 ? Math.PI / 2 : -Math.PI / 2
      side.position.set(sx, 6, 10)
      this.arena.add(side)
      const sb = new THREE.Mesh(bandGeo, bandMat)
      sb.rotation.y = side.rotation.y
      sb.position.set(sx + (sx < 0 ? 0.01 : -0.01), 0.4, 10)
      this.arena.add(sb)
    }

    // backboard (local: rim center at origin, y up in world units)
    const boardGeo = this.track(new THREE.BoxGeometry(BOARD_HALF.x * 2, BOARD_HALF.y * 2, BOARD_HALF.z * 2))
    const boardMat = this.track(
      new THREE.MeshPhysicalMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, roughness: 0.1 }),
    )
    const board = new THREE.Mesh(boardGeo, boardMat)
    const h0 = makeHoop(0)
    board.position.set(0, h0.board.center.y, h0.board.center.z)
    board.castShadow = true
    this.arena.add(board)
    // board frame & target square
    const edge = (w: number, hgt: number, color: string, z: number, y: number) => {
      const shape = new THREE.Shape()
      shape.moveTo(-w / 2, -hgt / 2)
      shape.lineTo(w / 2, -hgt / 2)
      shape.lineTo(w / 2, hgt / 2)
      shape.lineTo(-w / 2, hgt / 2)
      shape.lineTo(-w / 2, -hgt / 2)
      const geo = this.track(new THREE.BufferGeometry().setFromPoints(shape.getPoints()))
      const mat = this.track(new THREE.LineBasicMaterial({ color }))
      const l = new THREE.Line(geo, mat)
      l.position.set(0, y, z)
      this.arena.add(l)
    }
    const front = h0.board.center.z + BOARD_HALF.z + 0.002
    edge(BOARD_HALF.x * 2 - 0.02, BOARD_HALF.y * 2 - 0.02, '#ffffff', front, h0.board.center.y)
    for (const [w, hh] of [[0.59, 0.45], [0.57, 0.43]]) edge(w, hh, '#e11d48', front, h0.rimCenter.y + 0.225)

    // pole + arm
    const poleMat = this.track(new THREE.MeshStandardMaterial({ color: '#3b4252', metalness: 0.4, roughness: 0.5 }))
    const poleGeo = this.track(new THREE.CylinderGeometry(0.09, 0.11, 3.4, 16))
    const pole = new THREE.Mesh(poleGeo, poleMat)
    pole.position.set(0, 1.7, h0.board.center.z - 1.3)
    pole.castShadow = true
    this.arena.add(pole)
    const armGeo = this.track(new THREE.BoxGeometry(0.12, 0.12, 1.3))
    const arm = new THREE.Mesh(armGeo, poleMat)
    arm.position.set(0, 3.3, h0.board.center.z - 0.65)
    this.arena.add(arm)
    const padGeo = this.track(new THREE.BoxGeometry(0.4, 1.6, 0.4))
    const padMat = this.track(new THREE.MeshStandardMaterial({ color: '#1e3a8a' }))
    const pad = new THREE.Mesh(padGeo, padMat)
    pad.position.set(0, 0.8, h0.board.center.z - 1.3)
    this.arena.add(pad)

    // rim
    const rimGeo = this.track(new THREE.TorusGeometry(RIM_RADIUS, 0.012, 12, 48))
    const rimMat = this.track(new THREE.MeshStandardMaterial({ color: '#ff5a1f', metalness: 0.5, roughness: 0.4 }))
    const rim = new THREE.Mesh(rimGeo, rimMat)
    rim.rotation.x = Math.PI / 2
    rim.position.set(0, h0.rimCenter.y, 0)
    rim.castShadow = true
    this.arena.add(rim)
    const bracketGeo = this.track(new THREE.BoxGeometry(0.1, 0.03, 0.15))
    const bracket = new THREE.Mesh(bracketGeo, rimMat)
    bracket.position.set(0, h0.rimCenter.y, -RIM_RADIUS - 0.075)
    this.arena.add(bracket)

    // net: tapered mesh of line segments
    const pts: number[] = []
    const N = 16
    const rows = 5
    const netH = 0.42
    const rAt = (k: number) => RIM_RADIUS - (RIM_RADIUS - 0.14) * (k / rows)
    for (let k = 0; k < rows; k++) {
      for (let i = 0; i < N; i++) {
        const a0 = ((i + (k % 2) * 0.5) / N) * Math.PI * 2
        const a1 = ((i + ((k + 1) % 2) * 0.5) / N) * Math.PI * 2
        const y0 = -(k / rows) * netH
        const y1 = -((k + 1) / rows) * netH
        pts.push(Math.cos(a0) * rAt(k), y0, Math.sin(a0) * rAt(k))
        pts.push(Math.cos(a1 + Math.PI / N) * rAt(k + 1), y1, Math.sin(a1 + Math.PI / N) * rAt(k + 1))
        pts.push(Math.cos(a0) * rAt(k), y0, Math.sin(a0) * rAt(k))
        pts.push(Math.cos(a1 - Math.PI / N) * rAt(k + 1), y1, Math.sin(a1 - Math.PI / N) * rAt(k + 1))
      }
    }
    const netGeo = this.track(new THREE.BufferGeometry())
    netGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    const netMat = this.track(new THREE.LineBasicMaterial({ color: '#f8fafc', transparent: true, opacity: 0.85 }))
    const net = new THREE.LineSegments(netGeo, netMat)
    net.name = 'net'
    net.position.set(0, h0.rimCenter.y, 0)
    this.arena.add(net)
  }

  /** Simple low-poly basketball player (built once, posed every frame). */
  private buildFigure() {
    const group = new THREE.Group()
    const jersey = this.track(new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.7, transparent: true }))
    const skin = this.track(new THREE.MeshStandardMaterial({ color: '#c68642', roughness: 0.8, transparent: true }))
    const shorts = this.track(new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.8, transparent: true }))
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z = 0) => {
      const m = new THREE.Mesh(this.track(geo), mat)
      m.position.set(x, y, z)
      m.castShadow = true
      return m
    }
    group.add(mesh(new THREE.CapsuleGeometry(0.22, 0.5, 6, 12), jersey, 0, 1.25))
    group.add(mesh(new THREE.SphereGeometry(0.12, 16, 12), skin, 0, 1.78))
    group.add(mesh(new THREE.CylinderGeometry(0.2, 0.22, 0.25, 12), shorts, 0, 0.88))
    for (const x of [-0.11, 0.11]) group.add(mesh(new THREE.CylinderGeometry(0.075, 0.06, 0.8, 10), skin, x, 0.42))
    const arm = (x: number) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, 1.52, 0)
      pivot.add(mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.68, 10), skin, 0, -0.34))
      group.add(pivot)
      return pivot
    }
    const armL = arm(-0.29)
    const armR = arm(0.29)
    return { group, armL, armR, mats: [jersey, skin, shorts] }
  }

  /** Shows / hides the computer player. */
  setOpponent(o: OpponentView | null) {
    this.opponent.visible = o !== null
    if (!o) return
    const g = this.opponent
    g.position.set(o.x, 0, o.z)
    // the figure's front is +z in its local frame
    g.rotation.y = Math.atan2(o.faceX - o.x, o.faceZ - o.z)
    const { armL, armR, mats } = this.opponentParts
    const w = o.windup ?? 0
    const up = o.armsUp ? Math.PI * 0.95 : w > 0 ? Math.PI * (0.55 + 0.4 * w) : 0.35
    armL.rotation.x = -up
    armR.rotation.x = -up
    armL.rotation.z = o.armsUp ? -0.15 : -0.12
    armR.rotation.z = o.armsUp ? 0.15 : 0.12
    for (const m of mats) m.opacity = o.ghost ? 0.45 : 1
  }

  /**
   * First-person hands from tracking, as 21 points each in camera space (see handToCamera).
   * null hides that hand.
   */
  setHandPoses(shooting: Vec3[] | null, guide: Vec3[] | null) {
    this.handRigs.shooting.update(shooting)
    this.handRigs.guide.update(guide)
  }

  get cameraFov() {
    return this.camera.fov
  }

  get cameraAspect() {
    return this.camera.aspect
  }

  /** World position of a ball held in the virtual shooting hand, or null without a hand. */
  private ballInHand(): Vec3 | null {
    const pts = this.handRigs.shooting.points
    if (!pts) return null
    const local = palmBallPoint(pts, BALL_RADIUS)
    this.camera.updateMatrixWorld()
    const v = this.camera.localToWorld(new THREE.Vector3(local.x, local.y, local.z))
    return { x: v.x, y: v.y, z: v.z }
  }

  /** Ball held or dribbled by the computer, in court coordinates (null = the player's ball). */
  setNpcBall(p: Vec3 | null) {
    this.npcBall = p
  }

  /** Hides the player's ball (e.g. between possessions). */
  setBallVisible(v: boolean) {
    this.ballVisible = v
    this.ballMesh.visible = v
  }

  /** One dribble bounce of the player's ball (visual). */
  dribble() {
    this.dribbleT = 0
  }

  /**
   * Places the player on the court (x sideways, z = distance from the rim plane). Physics stays
   * relative to the player, so the hoop and the arena are moved instead of the camera.
   */
  setCourtPos(x: number, z: number) {
    this.court = { x, z }
    this.distance = z
    this.hoop = makeHoop(z, -x)
    this.arena.position.set(-x, 0, -z)
    this.camera.position.set(0, EYE_HEIGHT, 0.35)
    if (this.phase !== 'flying' && this.phase !== 'resolving') this.placeBallAtHand()
  }

  getCourtPos() {
    return { ...this.court }
  }

  /** Where the camera looks: the hoop, or a court point (smoothly turns). */
  setLook(target: 'hoop' | Vec3, snap = false) {
    this.lookMode = target
    if (snap) {
      this.lookCur.copy(this.lookGoal())
      this.camera.lookAt(this.lookCur)
    }
  }

  private lookGoal(): THREE.Vector3 {
    const t = this.lookMode === 'hoop' ? { x: 0, y: 2.0, z: 0 } : this.lookMode
    return new THREE.Vector3(t.x - this.court.x, t.y, t.z - this.court.z)
  }

  /** Launches the computer's shot from a court position. */
  shootNpc(from: Vec3, vel: Vec3): boolean {
    if (this.phase === 'flying' || this.phase === 'resolving' || this.paused) return false
    const p = { x: from.x - this.court.x, y: from.y, z: from.z - this.court.z }
    this.npcBall = null
    this.sim = createBall(p, vel)
    this.lastShot = { pitchDeg: 0, speed: Math.hypot(vel.x, vel.y, vel.z), yawDeg: 0, speedRatio: 1 }
    this.acc.t = 0
    this.phase = 'flying'
    this.ballVisible = true
    this.ballMesh.visible = true
    this.trailCount = 0
    this.pushTrail(p)
    return true
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(w, h, false)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  /** Moves the hoop to `distance` meters in front of the player. */
  setDistance(distance: number, side: 1 | -1 = this.side) {
    this.side = side
    this.setCourtPos(0, distance)
    this.setLook('hoop', true)
  }

  getDistance() {
    return this.distance
  }

  setHandSide(side: 1 | -1) {
    this.side = side
    this.placeBallAtHand()
  }

  /** Ball shown in the player's hand ('held') or waiting below it ('ready'). */
  setPhase(phase: 'ready' | 'held') {
    if (this.phase === 'flying' || this.phase === 'resolving') return
    this.phase = phase
    this.placeBallAtHand()
  }

  /** Latest arm sample, to move the held ball with the hand (visual only). */
  setHandSample(s: ArmSample | null) {
    this.hand = s
  }

  private placeBallAtHand(t = performance.now() / 1000) {
    if (this.phase === 'flying' || this.phase === 'resolving') return
    this.ballMesh.visible = this.ballVisible
    if (this.npcBall) {
      const b = this.npcBall
      this.ballMesh.position.set(b.x - this.court.x, b.y, b.z - this.court.z)
      this.shadowBlob.visible = true
      this.shadowBlob.position.set(b.x - this.court.x, 0.005, b.z - this.court.z)
      return
    }
    const r = releasePoint(this.side)
    if (this.dribbleT >= 0 && this.phase === 'ready') {
      // bounce: hand (1.0 m) → floor → hand in 0.45 s, in front of the player
      const k = this.dribbleT / 0.45
      const y = BALL_RADIUS + (1.0 - BALL_RADIUS) * Math.abs(Math.cos(k * Math.PI))
      this.ballMesh.position.set(this.side * 0.3, y, -1.3)
      this.shadowBlob.visible = true
      this.shadowBlob.position.set(this.side * 0.3, 0.005, -1.3)
      return
    }
    const inHand = this.phase === 'held' ? this.ballInHand() : null
    if (inHand) {
      this.ballMesh.position.set(inHand.x, inHand.y, inHand.z)
      this.shadowBlob.visible = false
      return
    }
    let x = r.x
    let y = r.y
    if (this.phase === 'held') {
      if (this.hand) {
        x += clamp(this.hand.wrist.x * 0.12, -0.15, 0.15)
        y += clamp(this.hand.wrist.y * 0.12, -0.35, 0.2)
      }
    } else {
      y -= 0.3 + Math.sin(t * 3) * 0.02
    }
    this.ballMesh.position.set(x, y, r.z)
    this.shadowBlob.visible = false
  }

  /** Launches the ball. Returns false if a ball is already in the air. */
  shoot(input: ShotInput, assist: AssistLevel): boolean {
    if (this.phase === 'flying' || this.phase === 'resolving' || this.paused) return false
    // launch from the virtual hand when it holds the ball (kept in a sensible range)
    const hand = this.phase === 'held' ? this.ballInHand() : null
    const from = hand
      ? { x: clamp(hand.x, -0.6, 0.6), y: clamp(hand.y, 1.4, 2.4), z: Math.min(hand.z, -0.25) }
      : releasePoint(this.side)
    const aim = aimPoint(this.hoop, from)
    const pitchDeg = pitchFromArc(from, this.hoop.rimCenter, input.arcDeg)
    const idealForShot = idealSpeed(from, aim, pitchDeg)
    // absolute speeds (keyboard, mouse, pinch) are tuned for the standard release point:
    // keep the same ratio to the ideal speed when the ball leaves from somewhere else
    let ratio = input.powerRatio
    if (ratio === undefined && hand) {
      const std = releasePoint(this.side)
      const stdIdeal = idealSpeed(std, aimPoint(this.hoop, std), pitchFromArc(std, this.hoop.rimCenter, input.arcDeg))
      if (stdIdeal) ratio = input.speed / stdIdeal
    }
    const speed = ratio !== undefined && idealForShot ? idealForShot * ratio : input.speed
    const p = applyAssist({ speed, pitchDeg, yawDeg: input.yawDeg }, from, aim, assist)
    p.yawDeg += input.extraYawDeg ?? 0
    const vel = launchVelocity(from, aim, p)
    this.sim = createBall(from, vel)
    const ideal = idealSpeed(from, aim, p.pitchDeg)
    this.lastShot = { pitchDeg: p.pitchDeg, speed: p.speed, yawDeg: p.yawDeg, speedRatio: ideal ? p.speed / ideal : 1 }
    this.acc.t = 0
    this.phase = 'flying'
    this.ballVisible = true
    this.ballMesh.visible = true
    this.trailCount = 0
    this.pushTrail(from)
    return true
  }

  private pushTrail(p: Vec3) {
    if (this.trailCount >= this.maxTrail) return
    this.trailPositions.set([p.x, p.y, p.z], this.trailCount * 3)
    this.trailCount++
    const geo = this.trail.geometry
    geo.setDrawRange(0, this.trailCount)
    ;(geo.attributes.position as THREE.BufferAttribute).needsUpdate = true
  }

  clearTrail() {
    this.trailCount = 0
    this.trail.geometry.setDrawRange(0, 0)
  }

  setPaused(p: boolean) {
    this.paused = p
    this.lastTime = performance.now()
  }

  /** Cancels any ball in flight and puts a new ball in the hand. */
  resetBall() {
    this.sim = null
    this.phase = 'ready'
    this.resolveTimer = 0
    this.clearTrail()
    this.placeBallAtHand()
  }

  private tick = (now: number) => {
    this.raf = requestAnimationFrame(this.tick)
    const dt = Math.min((now - this.lastTime) / 1000, 0.1)
    this.lastTime = now
    if (!this.paused) this.update(dt, now / 1000)
    this.renderer.render(this.scene, this.camera)
  }

  private update(dt: number, t: number) {
    if (this.dribbleT >= 0) {
      this.dribbleT += dt
      if (this.dribbleT > 0.45) this.dribbleT = -1
    }
    this.lookCur.lerp(this.lookGoal(), 1 - Math.exp(-dt * 5))
    this.camera.lookAt(this.lookCur)
    if (this.phase === 'ready' || this.phase === 'held') this.placeBallAtHand(t)
    const sim = this.sim
    if (sim && (this.phase === 'flying' || this.phase === 'resolving')) {
      if (!sim.done) {
        const events = advance(sim, this.hoop, dt, this.acc)
        if (events.includes('resolved') && this.phase === 'flying') {
          this.phase = 'resolving'
          this.resolveTimer = RESOLVE_DELAY
        }
        for (const e of events) {
          if (e === 'score') {
            this.netPulse = 1
            this.events.onScore?.()
          } else if (e === 'rim') this.events.onRim?.()
        }
        this.pushTrail(sim.pos)
        // spin around the horizontal axis perpendicular to travel
        const sp = Math.hypot(sim.vel.x, sim.vel.z)
        this.ballMesh.rotation.x -= (sp / BALL_RADIUS) * dt * 0.3
      }
      // sim positions are relative to the player; the arena is moved, physics hoop matches
      this.ballMesh.position.set(sim.pos.x, sim.pos.y, sim.pos.z)
      this.shadowBlob.visible = true
      this.shadowBlob.position.set(sim.pos.x, 0.005, sim.pos.z)
      const hgt = Math.max(sim.pos.y - BALL_RADIUS, 0)
      ;(this.shadowBlob.material as THREE.MeshBasicMaterial).opacity = clamp(0.35 - hgt * 0.08, 0.05, 0.35)

      if (this.phase === 'resolving') {
        this.resolveTimer -= dt
        if (this.resolveTimer <= 0) {
          const result: ShotResult = {
            made: sim.scored,
            swish: sim.scored && sim.rimHits === 0 && sim.boardHits === 0,
            rimHits: sim.rimHits,
            boardHits: sim.boardHits,
            pitchDeg: this.lastShot.pitchDeg,
            speed: this.lastShot.speed,
            yawDeg: this.lastShot.yawDeg,
            missHint: sim.scored ? null : classifyMiss(this.lastShot.speedRatio, this.lastShot.yawDeg),
          }
          this.sim = null
          this.phase = 'ready'
          this.placeBallAtHand(t)
          this.events.onShotResolved?.(result)
        }
      }
    }
    // net swish animation
    if (this.netPulse > 0) {
      this.netPulse = Math.max(0, this.netPulse - dt * 2.5)
      const s = 1 + Math.sin(this.netPulse * Math.PI) * 0.25
      this.net.scale.set(1 - (s - 1) * 0.4, s, 1 - (s - 1) * 0.4)
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf)
    this.resizeObs.disconnect()
    for (const d of this.disposables) d.dispose()
    this.disposables = []
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
