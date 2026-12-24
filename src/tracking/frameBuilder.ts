import { evaluateArm, ISSUE_MESSAGES, type ArmEvaluation, type LM, type ShootingHand } from './landmarks'
import { pickHandForWrist, pinchRatio } from './pinch'
import type { TrackingFrame } from './shotController'

/** Raw detector output for one video frame (subset of MediaPipe results). */
export interface VisionResult {
  pose: LM[] | undefined
  poseWorld: LM[] | undefined
  hands: LM[][]
}

export interface FrameAnalysis {
  frame: TrackingFrame
  arm: ArmEvaluation
  /** index into result.hands of the shooting hand, -1 when not found */
  handIndex: number
  pinch: number | null
  /** short Korean status line for the UI, null when everything is fine */
  problem: string | null
}

export const HAND_MISSING_MESSAGE =
  '슛하는 손이 인식되지 않습니다. 손바닥을 카메라 쪽으로 펴고 손 전체가 보이게 해 주세요.'

/**
 * Combines pose + hand detections into one TrackingFrame for the selected shooting arm.
 * The hand is linked to the arm by distance between the hand wrist and the pose wrist.
 */
export function analyzeFrame(
  result: VisionResult,
  hand: ShootingHand,
  aspect: number,
  t: number,
): FrameAnalysis {
  const arm = evaluateArm(result.pose, result.poseWorld, hand, aspect, t)
  // match even if the arm itself is flagged (e.g. low confidence) so the overlay can show the hand
  const handIndex = arm.raw ? pickHandForWrist(result.hands, arm.raw.wrist, aspect) : -1
  const pinch = handIndex >= 0 ? pinchRatio(result.hands[handIndex], aspect) : null
  const problem = !arm.ok ? ISSUE_MESSAGES[arm.issues[0]] : pinch === null ? HAND_MISSING_MESSAGE : null
  return {
    frame: { t, arm: arm.ok ? arm.sample : null, pinch: arm.ok ? pinch : null },
    arm,
    handIndex,
    pinch,
    problem,
  }
}
