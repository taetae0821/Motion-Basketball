import { armIndices, bodyMeasures, evaluateArm, ISSUE_MESSAGES, type ArmEvaluation, type LM, type ShootingHand } from './landmarks'
import { HAND, pickHandForWrist, pinchRatio } from './pinch'
import type { TrackingFrame } from './shotController'
import { wristFlex } from './wristSnap'

/** Raw detector output for one video frame (subset of MediaPipe results). */
export interface VisionResult {
  pose: LM[] | undefined
  poseWorld: LM[] | undefined
  hands: LM[][]
  /** 3D (metric) hand landmarks, same order as `hands` */
  handsWorld?: LM[][]
}

export interface FrameAnalysis {
  frame: TrackingFrame
  arm: ArmEvaluation
  /** index into result.hands of the shooting hand, -1 when not found */
  handIndex: number
  /** index into result.hands of the other (guide) hand, -1 when not found */
  offHandIndex: number
  pinch: number | null
  /** signed wrist bend of the shooting hand (deg), null when it can't be measured */
  flex: number | null
  /** the other (guide / aiming) arm */
  offArm: ArmEvaluation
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
  const flex = handIndex >= 0 ? measureFlex(result, hand, handIndex) : null
  const offArm = evaluateArm(result.pose, result.poseWorld, hand === 'right' ? 'left' : 'right', aspect, t)
  let offHandIndex = offArm.raw ? pickHandForWrist(result.hands, offArm.raw.wrist, aspect) : -1
  if (offHandIndex === handIndex) offHandIndex = -1
  const body = bodyMeasures(result.pose, hand, aspect)
  const problem = !arm.ok ? ISSUE_MESSAGES[arm.issues[0]] : pinch === null ? HAND_MISSING_MESSAGE : null
  return {
    frame: {
      t,
      arm: arm.ok ? arm.sample : null,
      pinch: arm.ok ? pinch : null,
      flex: arm.ok ? flex : null,
      offArm: offArm.ok ? offArm.sample : null,
      wristY: body.wristY,
      bodyX: body.bodyX,
      handGap: body.handGap,
    },
    arm,
    handIndex,
    offHandIndex,
    pinch,
    flex,
    offArm,
    problem,
  }
}

function measureFlex(result: VisionResult, hand: ShootingHand, handIndex: number): number | null {
  const pw = result.poseWorld
  const hw = result.handsWorld?.[handIndex]
  if (!pw || pw.length < 17 || !hw || hw.length < 21) return null
  const idx = armIndices(hand)
  return wristFlex(pw[idx.elbow], pw[idx.wrist], hw[HAND.WRIST], hw[HAND.MIDDLE_MCP])
}
