import { describe, expect, it } from 'vitest'
import { canonicalHand, DEFAULT_HAND_VIEW, handToCamera, palmBallPoint } from './virtualHand'

const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

describe('virtual hand mapping', () => {
  const world = canonicalHand('right')
  const at = (x: number, y: number) => handToCamera([{ x, y, z: 0 }], world)

  it('has the 21 MediaPipe points', () => {
    expect(world).toHaveLength(21)
    expect(canonicalHand('left')).toHaveLength(21)
  })
  it('the hand appears where it is in the mirrored preview', () => {
    // image-left (x small) = the player's right side of the screen
    expect(at(0.2, 0.5)[0].x).toBeGreaterThan(0)
    expect(at(0.8, 0.5)[0].x).toBeLessThan(0)
    // raised hand (small y) = upper part of the screen
    expect(at(0.5, 0.1)[0].y).toBeGreaterThan(at(0.5, 0.9)[0].y)
    // always in front of the eye
    expect(at(0.5, 0.5)[0].z).toBeCloseTo(-DEFAULT_HAND_VIEW.depth)
  })
  it('keeps the real hand proportions (rigid turn, no mirroring of the shape)', () => {
    const cam = at(0.5, 0.5)
    const s = DEFAULT_HAND_VIEW.scale
    for (const [i, j] of [[0, 9], [5, 17], [4, 8], [0, 20]]) {
      expect(dist(cam[i], cam[j])).toBeCloseTo(dist(world[i], world[j]) * s, 6)
    }
    // fingers pointing up for the webcam also point up for the player
    expect(cam[12].y).toBeGreaterThan(cam[0].y)
  })
  it('fingers closer to the webcam are further from the eye', () => {
    const curled = canonicalHand('right', 0.8)
    const cam = handToCamera([{ x: 0.5, y: 0.5, z: 0 }], curled)
    // curling bends fingertips toward the webcam (−z in MediaPipe) → further from the eye
    expect(cam[8].z).toBeLessThan(cam[5].z)
  })
  it('a held ball sits in front of the palm', () => {
    const cam = at(0.5, 0.5)
    const b = palmBallPoint(cam, 0.12)
    expect(b.z).toBeLessThan(cam[9].z)
  })
})
