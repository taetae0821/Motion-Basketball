import { canonicalHand, handToCamera, type HandView } from '../game/virtualHand'
import type { Vec3 } from '../lib/vec'
import type { ShootingHand } from '../tracking/landmarks'
import type { VisionUpdate } from '../tracking/webcamSession'

export interface HandPoses {
  shooting: Vec3[] | null
  guide: Vec3[] | null
}

export const NO_HANDS: HandPoses = { shooting: null, guide: null }

/** Tracked hands of one webcam frame → camera-space points for the virtual hands. */
export function trackedHandPoses(u: VisionUpdate, view: HandView): HandPoses {
  const { result, analysis } = u
  const pose = (i: number) => {
    const img = result.hands[i]
    const world = result.handsWorld?.[i]
    return i >= 0 && img && world && img.length >= 21 && world.length >= 21 ? handToCamera(img, world, view) : null
  }
  return { shooting: pose(analysis.handIndex), guide: pose(analysis.offHandIndex) }
}

/**
 * Developer input: a canonical hand that follows the mouse (pointer in screen coordinates,
 * 0..1). The hand closes a little while the button is held (= ball grabbed).
 */
export function devHandPose(nx: number, ny: number, side: ShootingHand, pinched: boolean, view: HandView): HandPoses {
  const world = canonicalHand(side, pinched ? 0.45 : 0.15)
  // handToCamera expects raw (mirrored) camera coordinates for the wrist
  const wrist = { x: 1 - nx, y: Math.min(ny + 0.1, 1.05), z: 0 }
  return { shooting: handToCamera([wrist], world, view), guide: null }
}
