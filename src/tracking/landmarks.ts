import { angleAt, dist2, type Vec2, type Vec3 } from '../lib/vec'

/** Minimal landmark shape shared by MediaPipe NormalizedLandmark / Landmark. */
export interface LM {
  x: number
  y: number
  z: number
  visibility?: number
}

export type ShootingHand = 'right' | 'left'

/** MediaPipe Pose indices. "left/right" are the subject's own sides (unmirrored input). */
export const POSE = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
} as const

export const ARM_CONNECTIONS: [number, number][] = [
  [POSE.LEFT_SHOULDER, POSE.RIGHT_SHOULDER],
  [POSE.LEFT_SHOULDER, POSE.LEFT_ELBOW],
  [POSE.LEFT_ELBOW, POSE.LEFT_WRIST],
  [POSE.RIGHT_SHOULDER, POSE.RIGHT_ELBOW],
  [POSE.RIGHT_ELBOW, POSE.RIGHT_WRIST],
]

export function armIndices(hand: ShootingHand) {
  return hand === 'right'
    ? { shoulder: POSE.RIGHT_SHOULDER, elbow: POSE.RIGHT_ELBOW, wrist: POSE.RIGHT_WRIST, otherShoulder: POSE.LEFT_SHOULDER }
    : { shoulder: POSE.LEFT_SHOULDER, elbow: POSE.LEFT_ELBOW, wrist: POSE.LEFT_WRIST, otherShoulder: POSE.RIGHT_SHOULDER }
}

/**
 * Converts a normalized image landmark (raw, unmirrored camera frame: x right in image,
 * y down) into "player space": x = player's right, y = up, both in units of image height
 * (x is multiplied by aspect so distances are isotropic).
 * A raw camera image is a mirror of what the player sees, so player-right == image-left.
 */
export function toPlayerSpace(p: { x: number; y: number }, aspect: number): Vec2 {
  return { x: (1 - p.x) * aspect, y: 1 - p.y }
}

export type ArmIssue = 'noPose' | 'lowConfidence' | 'outOfFrame'

/** One frame of the shooting arm, normalized by shoulder width and relative to the shoulder. */
export interface ArmSample {
  t: number
  /** wrist relative to shooting shoulder, in shoulder widths (x = player's right, y = up) */
  wrist: Vec2
  /** elbow relative to shooting shoulder, in shoulder widths */
  elbow: Vec2
  /** shoulder–elbow–wrist angle, degrees (180 = fully extended) */
  elbowAngle: number
  /** shoulder→wrist elevation above horizontal, degrees (90 = straight up) */
  elevation: number
  /** nose height relative to the shooting shoulder, shoulder widths (undefined = face not visible) */
  headY?: number
}

export interface ArmEvaluation {
  ok: boolean
  issues: ArmIssue[]
  sample: ArmSample | null
  /** shooting-arm landmarks in raw normalized image coordinates (for drawing / hand matching) */
  raw: { shoulder: LM; elbow: LM; wrist: LM } | null
  /** shoulder width in image-height units */
  shoulderWidth: number
}

export const MIN_VISIBILITY = 0.5
const FRAME_MARGIN = 0.01

const inFrame = (p: LM) =>
  p.x >= FRAME_MARGIN && p.x <= 1 - FRAME_MARGIN && p.y >= FRAME_MARGIN && p.y <= 1 - FRAME_MARGIN

/** Elevation of a 3D world vector (MediaPipe world: y down, z toward camera is negative). */
function elevationWorld(from: Vec3, to: Vec3): number {
  const up = -(to.y - from.y)
  const horiz = Math.hypot(to.x - from.x, to.z - from.z)
  return (Math.atan2(up, horiz) * 180) / Math.PI
}

export function evaluateArm(
  landmarks: LM[] | undefined,
  worldLandmarks: LM[] | undefined,
  hand: ShootingHand,
  aspect: number,
  t: number,
  minVisibility = MIN_VISIBILITY,
): ArmEvaluation {
  const fail = (issues: ArmIssue[], raw: ArmEvaluation['raw'] = null): ArmEvaluation => ({
    ok: false,
    issues,
    sample: null,
    raw,
    shoulderWidth: 0,
  })
  if (!landmarks || landmarks.length < 17) return fail(['noPose'])
  const idx = armIndices(hand)
  const s = landmarks[idx.shoulder]
  const e = landmarks[idx.elbow]
  const w = landmarks[idx.wrist]
  const os = landmarks[idx.otherShoulder]
  const raw = { shoulder: s, elbow: e, wrist: w }
  const issues: ArmIssue[] = []
  if ([s, e, w, os].some((p) => (p.visibility ?? 1) < minVisibility)) issues.push('lowConfidence')
  if (![s, e, w].every(inFrame)) issues.push('outOfFrame')
  if (issues.length) return fail(issues, raw)

  const ps = toPlayerSpace(s, aspect)
  const pe = toPlayerSpace(e, aspect)
  const pw = toPlayerSpace(w, aspect)
  const shoulderWidth = Math.max(dist2(ps, toPlayerSpace(os, aspect)), 0.05)

  let elbowAngle: number
  let elevation: number
  const world = worldLandmarks && worldLandmarks.length >= 17 ? worldLandmarks : null
  if (world) {
    // 3D world landmarks are robust to foreshortening when the arm points at the camera.
    elbowAngle = angleAt(world[idx.shoulder], world[idx.elbow], world[idx.wrist])
    elevation = elevationWorld(world[idx.shoulder], world[idx.wrist])
  } else {
    elbowAngle = angleAt(ps, pe, pw)
    elevation = (Math.atan2(pw.y - ps.y, Math.abs(pw.x - ps.x)) * 180) / Math.PI
  }

  const nose = landmarks[POSE.NOSE]
  const headY =
    nose && (nose.visibility ?? 1) >= minVisibility ? (toPlayerSpace(nose, aspect).y - ps.y) / shoulderWidth : undefined

  return {
    ok: true,
    issues: [],
    raw,
    shoulderWidth,
    sample: {
      t,
      wrist: { x: (pw.x - ps.x) / shoulderWidth, y: (pw.y - ps.y) / shoulderWidth },
      elbow: { x: (pe.x - ps.x) / shoulderWidth, y: (pe.y - ps.y) / shoulderWidth },
      elbowAngle,
      elevation,
      headY,
    },
  }
}

/**
 * Looser body measurements for dribbling / moving: only needs both shoulders.
 *  - wristY: shooting wrist height above the shoulder (shoulder widths); allowed slightly out of
 *    frame and at lower confidence, because a dribbling hand at the waist is often cut off
 *  - bodyX: shoulder midpoint relative to the image center (shoulder widths, + = player's right)
 */
export function bodyMeasures(
  landmarks: LM[] | undefined,
  hand: ShootingHand,
  aspect: number,
): { wristY: number | null; bodyX: number | null; handGap: number | null } {
  const none = { wristY: null, bodyX: null, handGap: null }
  if (!landmarks || landmarks.length < 17) return none
  const idx = armIndices(hand)
  const s = landmarks[idx.shoulder]
  const os = landmarks[idx.otherShoulder]
  const w = landmarks[idx.wrist]
  if ((s.visibility ?? 1) < MIN_VISIBILITY || (os.visibility ?? 1) < MIN_VISIBILITY) return none
  const ps = toPlayerSpace(s, aspect)
  const po = toPlayerSpace(os, aspect)
  const sw = Math.max(dist2(ps, po), 0.05)
  const bodyX = ((ps.x + po.x) / 2 - aspect / 2) / sw
  const wristY = (w.visibility ?? 1) >= 0.3 && w.y < 1.25 ? (toPlayerSpace(w, aspect).y - ps.y) / sw : null
  // distance between the two wrists (guide hand on the ball?)
  const ow = landmarks[armIndices(hand === 'right' ? 'left' : 'right').wrist]
  const handGap =
    (w.visibility ?? 1) >= 0.3 && (ow.visibility ?? 1) >= 0.3
      ? dist2(toPlayerSpace(w, aspect), toPlayerSpace(ow, aspect)) / sw
      : null
  return { wristY, bodyX, handGap }
}

export const ISSUE_MESSAGES: Record<ArmIssue, string> = {
  noPose: '몸이 인식되지 않습니다. 상체가 화면에 들어오도록 카메라에서 조금 떨어져 주세요.',
  lowConfidence: '관절 인식 신뢰도가 낮습니다. 조명을 밝게 하고 팔이 가려지지 않게 해 주세요.',
  outOfFrame: '어깨·팔꿈치·손목이 화면 밖으로 나갔습니다. 뒤로 물러나 팔 전체가 보이게 해 주세요.',
}
