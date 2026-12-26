import { useSyncExternalStore } from 'react'
import { ASSIST_LEVELS, type AssistName } from './game/physics'
import type { ShootingHand } from './tracking/landmarks'
import { DEFAULT_PINCH } from './tracking/pinch'
import {
  DEFAULT_CALIBRATION,
  DEFAULT_SNAP_REF_SPEED,
  type ShotCalibration,
  type ShotTrigger,
} from './tracking/shotMapping'
import { DEFAULT_AIM_NEUTRAL, DEFAULT_FLICK } from './tracking/wristSnap'
import type { ControllerOptions } from './tracking/shotController'
import type { Vec2 } from './lib/vec'
import { CPU_LEVELS, type CpuLevel } from './game/oneOnOne'
import type { WebcamSession } from './tracking/webcamSession'

export type InputMode = 'camera' | 'dev'
export type GameMode = 'challenge' | 'oneOnOne'

export interface Settings {
  mode: GameMode
  cpuLevel: CpuLevel
  hand: ShootingHand
  inputMode: InputMode
  assist: AssistName
  showPreview: boolean
  showSkeleton: boolean
  /** draw the tracked hands as virtual 3D hands in the game view */
  showHands: boolean
  calibration: ShotCalibration
  pinchClose: number
  pinchOpen: number
  /** what fires the shot: wrist snap above the head, or opening the pinch */
  trigger: ShotTrigger
  /** degrees of forward wrist bend change that count as a snap */
  flickDelta: number
  /** minimum snap speed, deg/s (learned) */
  flickMinSpeed: number
  /** the snap must end at least this far forward, deg (learned) */
  flickMinEnd: number
  /** time window of one snap, ms (learned) */
  flickWindow: number
  flickInvert: boolean
  /** the user's typical snap speed (deg/s) → power 0.5 (learned) */
  snapRefSpeed: number
  /** result of the last personal snap learning, for display */
  snapLearned: { tpr: number; fpr: number; positives: number; negatives: number } | null
  /** aim (sideways angle + arc) with the non-shooting hand */
  offHandAim: boolean
  /** the off hand must be on the ball when shooting, otherwise the shot goes off line */
  guideRequired: boolean
  aimNeutral: Vec2
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'challenge',
  cpuLevel: 'normal',
  hand: 'right',
  inputMode: 'camera',
  assist: 'normal',
  showPreview: true,
  showSkeleton: true,
  showHands: true,
  calibration: { ...DEFAULT_CALIBRATION },
  pinchClose: DEFAULT_PINCH.closeThreshold,
  pinchOpen: DEFAULT_PINCH.openThreshold,
  trigger: 'snap',
  flickDelta: DEFAULT_FLICK.delta,
  flickMinSpeed: DEFAULT_FLICK.minSpeed,
  flickMinEnd: DEFAULT_FLICK.minEnd,
  flickWindow: DEFAULT_FLICK.windowMs,
  flickInvert: false,
  snapRefSpeed: DEFAULT_SNAP_REF_SPEED,
  snapLearned: null,
  offHandAim: true,
  guideRequired: true,
  aimNeutral: { ...DEFAULT_AIM_NEUTRAL },
}

/** Shot-controller options for the webcam input. */
export function controllerOptions(s: Settings): Partial<ControllerOptions> {
  return {
    trigger: s.trigger,
    pinch: { closeThreshold: s.pinchClose, openThreshold: s.pinchOpen },
    flick: { delta: s.flickDelta, minSpeed: s.flickMinSpeed, minEnd: s.flickMinEnd, windowMs: s.flickWindow },
    flickInvert: s.flickInvert,
    snapRefSpeed: s.snapRefSpeed,
    offHandAim: s.offHandAim,
    guideRequired: s.guideRequired,
    aimNeutral: s.aimNeutral,
  }
}

/** The name of the non-shooting hand, in Korean. */
export const offHandName = (s: Settings) => (s.hand === 'right' ? '왼손' : '오른손')

/** Dev mouse input uses its own reference speed (mouse drags are faster than arms). */
export const DEV_CALIBRATION: ShotCalibration = { ...DEFAULT_CALIBRATION, referenceSpeed: 5 }

const KEY = 'motion-basketball:settings:v1'

const num = (v: unknown, d: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS }
    const c = (raw.calibration ?? {}) as Partial<ShotCalibration>
    const d = DEFAULT_SETTINGS
    return {
      mode: raw.mode === 'oneOnOne' ? 'oneOnOne' : 'challenge',
      cpuLevel: raw.cpuLevel && raw.cpuLevel in CPU_LEVELS ? raw.cpuLevel : d.cpuLevel,
      hand: raw.hand === 'left' ? 'left' : 'right',
      inputMode: raw.inputMode === 'dev' ? 'dev' : 'camera',
      assist: raw.assist && raw.assist in ASSIST_LEVELS ? raw.assist : d.assist,
      showPreview: raw.showPreview ?? d.showPreview,
      showSkeleton: raw.showSkeleton ?? d.showSkeleton,
      showHands: raw.showHands ?? d.showHands,
      calibration: {
        referenceSpeed: num(c.referenceSpeed, DEFAULT_CALIBRATION.referenceSpeed, 0.5, 30),
        sensitivity: num(c.sensitivity, DEFAULT_CALIBRATION.sensitivity, 0.3, 3),
        yawBias: num(c.yawBias, DEFAULT_CALIBRATION.yawBias, -15, 15),
        minPower: num(c.minPower, DEFAULT_CALIBRATION.minPower, 0, 0.5),
      },
      pinchClose: num(raw.pinchClose, d.pinchClose, 0.1, 0.8),
      pinchOpen: num(raw.pinchOpen, d.pinchOpen, 0.15, 1.2),
      trigger: raw.trigger === 'pinch' ? 'pinch' : 'snap',
      flickDelta: num(raw.flickDelta, d.flickDelta, 15, 90),
      flickMinSpeed: num(raw.flickMinSpeed, d.flickMinSpeed, 0, 3000),
      flickMinEnd: num(raw.flickMinEnd, d.flickMinEnd, -90, 0),
      flickWindow: num(raw.flickWindow, d.flickWindow, 100, 800),
      flickInvert: raw.flickInvert === true,
      // only a learned reference is kept (older versions stored the old default of 400)
      snapRefSpeed: raw.snapLearned ? num(raw.snapRefSpeed, d.snapRefSpeed, 50, 5000) : d.snapRefSpeed,
      snapLearned:
        raw.snapLearned && typeof raw.snapLearned.tpr === 'number' && typeof raw.snapLearned.fpr === 'number'
          ? raw.snapLearned
          : null,
      offHandAim: raw.offHandAim ?? d.offHandAim,
      guideRequired: raw.guideRequired ?? d.guideRequired,
      aimNeutral: {
        x: num(raw.aimNeutral?.x, d.aimNeutral.x, -3, 3),
        y: num(raw.aimNeutral?.y, d.aimNeutral.y, -3, 3),
      },
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    // storage unavailable (private mode) – settings just won't persist
  }
}

/** Re-render when the webcam session status changes. */
export function useSessionStatus(session: WebcamSession) {
  useSyncExternalStore(
    (cb) => session.onStatus(cb),
    () => `${session.status}|${session.progress}|${session.error?.kind ?? ''}`,
  )
  return { status: session.status, progress: session.progress, error: session.error, delegate: session.delegate }
}
