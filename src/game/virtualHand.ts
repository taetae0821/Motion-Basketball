import * as THREE from 'three'
import type { Vec3 } from '../lib/vec'

/** Minimal landmark shape (MediaPipe normalized or world landmark). */
interface LMLike {
  x: number
  y: number
  z: number
}

/** MediaPipe hand skeleton: pairs of landmark indices. */
export const HAND_BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
]
const PALM = [0, 1, 5, 9, 13, 17]

export interface HandView {
  /** camera field of view (vertical, degrees) */
  fovDeg: number
  /** game canvas aspect (width / height) */
  aspect: number
  /** distance in front of the eye where the wrist is placed, meters */
  depth: number
  /** size multiplier for the hand shape */
  scale: number
}

export const DEFAULT_HAND_VIEW: HandView = { fovDeg: 66, aspect: 16 / 9, depth: 0.55, scale: 1.1 }

/**
 * Converts one tracked hand into the player's first-person camera space (three.js camera:
 * x right, y up, looking toward −z).
 *
 * - Where: the wrist goes where the hand appears in the mirrored webcam preview (image-left =
 *   player's right), at a fixed distance in front of the eye.
 * - Shape: the metric 3D hand landmarks give the finger pose. The webcam faces the player, the
 *   virtual eye looks the other way, so the hand is turned around: player-right = −x(image),
 *   up = −y, toward the eye = +z (MediaPipe: larger z = farther from the webcam). This is a pure
 *   rotation, so the hand keeps its real proportions and the player sees the back of the hand.
 */
export function handToCamera(image: LMLike[], world: LMLike[], view: HandView = DEFAULT_HAND_VIEW): Vec3[] {
  const h = 2 * view.depth * Math.tan((view.fovDeg * Math.PI) / 360)
  const w = h * view.aspect
  const wrist = image[0]
  const anchor = { x: (1 - wrist.x - 0.5) * w, y: (0.5 - wrist.y) * h, z: -view.depth }
  const w0 = world[0]
  return world.map((p) => ({
    x: anchor.x - (p.x - w0.x) * view.scale,
    y: anchor.y - (p.y - w0.y) * view.scale,
    z: anchor.z + (p.z - w0.z) * view.scale,
  }))
}

/**
 * A plausible right/left hand in MediaPipe world coordinates (meters, wrist at the origin,
 * fingers pointing up, palm facing the webcam). `curl` 0 = open, 1 = fist. Used by the
 * developer (mouse) input, where there is no real hand.
 */
export function canonicalHand(side: 'right' | 'left', curl = 0.15): Vec3[] {
  // finger base offsets (x: across the palm as seen by the webcam, y up = negative)
  const mirror = side === 'right' ? 1 : -1
  const bases: [number, number][] = [
    [0.03, -0.035], // thumb CMC
    [0.025, -0.09], // index MCP
    [0.0, -0.095], // middle
    [-0.022, -0.09], // ring
    [-0.042, -0.08], // pinky
  ]
  const lengths = [
    [0.035, 0.032, 0.028],
    [0.045, 0.026, 0.022],
    [0.05, 0.03, 0.024],
    [0.046, 0.028, 0.022],
    [0.036, 0.021, 0.019],
  ]
  const pts: Vec3[] = [{ x: 0, y: 0, z: 0 }]
  bases.forEach(([bx, by], f) => {
    let x = bx * mirror
    let y = by
    let z = 0
    pts.push({ x, y, z })
    // thumb points out sideways, other fingers up; curl bends them toward the webcam (−z)
    const spread = f === 0 ? 0.9 * mirror : (2 - f) * 0.08 * mirror
    let bend = 0
    for (const len of lengths[f]) {
      bend += curl * 0.9
      const dirX = Math.sin(spread) * Math.cos(bend)
      const dirY = -Math.cos(spread) * Math.cos(bend)
      const dirZ = -Math.sin(bend)
      x += dirX * len
      y += dirY * len
      z += dirZ * len
      pts.push({ x, y, z })
    }
  })
  // thumb base belongs between wrist and index: index order 0..20 already matches MediaPipe
  return pts
}

/** Point in front of the palm where a held ball sits (camera space). */
export function palmBallPoint(hand: Vec3[], ballRadius: number): Vec3 {
  let x = 0
  let y = 0
  let z = 0
  for (const i of PALM) {
    x += hand[i].x
    y += hand[i].y
    z += hand[i].z
  }
  const n = PALM.length
  // a little above the palm and further from the eye (the ball rests on the fingers)
  return { x: x / n, y: y / n + ballRadius * 0.35, z: z / n - ballRadius - 0.02 }
}

/** Three.js mesh rig for one hand (joints + bones + palm), updated from 21 camera-space points. */
export class HandRig {
  readonly group = new THREE.Group()
  private joints: THREE.Mesh[] = []
  private bones: THREE.Mesh[] = []
  private palm: THREE.Mesh
  private smoothed: Vec3[] | null = null
  private readonly up = new THREE.Vector3(0, 1, 0)

  constructor(material: THREE.Material, track: <T extends { dispose(): void }>(o: T) => T) {
    const jointGeo = track(new THREE.SphereGeometry(1, 12, 8))
    const boneGeo = track(new THREE.CylinderGeometry(1, 1, 1, 10))
    for (let i = 0; i < 21; i++) {
      const m = new THREE.Mesh(jointGeo, material)
      const r = i === 0 ? 0.014 : [4, 8, 12, 16, 20].includes(i) ? 0.0085 : 0.0105
      m.scale.setScalar(r)
      this.joints.push(m)
      this.group.add(m)
    }
    for (let i = 0; i < HAND_BONES.length; i++) {
      const m = new THREE.Mesh(boneGeo, material)
      this.bones.push(m)
      this.group.add(m)
    }
    const palmGeo = track(new THREE.BufferGeometry())
    palmGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(PALM.length * 3), 3))
    // fan triangles around the palm outline
    const idx: number[] = []
    for (let i = 1; i < PALM.length - 1; i++) idx.push(0, i, i + 1)
    palmGeo.setIndex(idx)
    this.palm = new THREE.Mesh(palmGeo, material)
    this.group.add(this.palm)
    this.group.visible = false
    // hands are drawn over the scene's far objects but still depth-tested among themselves
    this.group.renderOrder = 10
  }

  /** Update from 21 camera-space points (null hides the hand). */
  update(points: Vec3[] | null, smoothing = 0.55) {
    if (!points) {
      this.group.visible = false
      this.smoothed = null
      return
    }
    if (!this.smoothed) this.smoothed = points.map((p) => ({ ...p }))
    else {
      const a = smoothing
      this.smoothed.forEach((s, i) => {
        s.x += (points[i].x - s.x) * a
        s.y += (points[i].y - s.y) * a
        s.z += (points[i].z - s.z) * a
      })
    }
    const p = this.smoothed
    this.group.visible = true
    p.forEach((q, i) => this.joints[i].position.set(q.x, q.y, q.z))
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const dir = new THREE.Vector3()
    HAND_BONES.forEach(([i, j], k) => {
      a.set(p[i].x, p[i].y, p[i].z)
      b.set(p[j].x, p[j].y, p[j].z)
      dir.subVectors(b, a)
      const len = dir.length()
      const bone = this.bones[k]
      const r = i === 0 || PALM.includes(j) ? 0.011 : 0.0095
      bone.position.addVectors(a, b).multiplyScalar(0.5)
      bone.scale.set(r, Math.max(len, 1e-4), r)
      if (len > 1e-6) bone.quaternion.setFromUnitVectors(this.up, dir.normalize())
    })
    const pos = this.palm.geometry.attributes.position as THREE.BufferAttribute
    PALM.forEach((li, k) => pos.setXYZ(k, p[li].x, p[li].y, p[li].z))
    pos.needsUpdate = true
    this.palm.geometry.computeVertexNormals()
    this.palm.geometry.computeBoundingSphere()
  }

  /** latest smoothed points (camera space) */
  get points(): Vec3[] | null {
    return this.group.visible ? this.smoothed : null
  }
}
