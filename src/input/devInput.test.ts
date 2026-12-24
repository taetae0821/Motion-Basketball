import { describe, expect, it } from 'vitest'
import { chargePower, pointerToArm } from './devInput'
import { ShotController } from '../tracking/shotController'

describe('dev mouse → synthetic arm', () => {
  it('reaching further extends the elbow; higher pointer raises elevation', () => {
    const near = pointerToArm(0.5, 0.85, 1.6, 0)
    const far = pointerToArm(0.5, 0.4, 1.6, 0)
    expect(far.elbowAngle).toBeGreaterThan(near.elbowAngle)
    expect(far.elevation).toBeGreaterThan(near.elevation)
    expect(far.elbowAngle).toBeLessThanOrEqual(180)
  })

  it('a mouse drag-and-release goes through the real ShotController and fires once', () => {
    const c = new ShotController({ referenceSpeed: 5, sensitivity: 1, yawBias: 0, minPower: 0.12 })
    const events = []
    let t = 0
    // press near the bottom, drag up over 250ms, release
    for (let i = 0; i < 5; i++, t += 16) events.push(...c.update({ t, arm: pointerToArm(0.5, 0.85, 1.6, t), pinch: 0.1 }))
    for (let i = 0; i <= 15; i++, t += 16) {
      const ny = 0.85 - (i / 15) * 0.4
      events.push(...c.update({ t, arm: pointerToArm(0.5, ny, 1.6, t), pinch: 0.1 }))
    }
    for (let i = 0; i < 3; i++, t += 16) events.push(...c.update({ t, arm: pointerToArm(0.5, 0.45, 1.6, t), pinch: 0.9 }))
    const rel = events.filter((e) => e.type === 'release')
    expect(rel).toHaveLength(1)
    if (rel[0].type !== 'release') throw new Error()
    expect(rel[0].shot.power).toBeGreaterThan(0.3)
    expect(Math.abs(rel[0].shot.yawDeg)).toBeLessThan(1)
  })
})

describe('keyboard power meter', () => {
  it('ping-pongs between 0 and 1', () => {
    expect(chargePower(0)).toBe(0)
    expect(chargePower(0.8)).toBeCloseTo(1)
    expect(chargePower(1.6)).toBeCloseTo(0)
    expect(chargePower(0.4)).toBeCloseTo(0.5)
  })
})
