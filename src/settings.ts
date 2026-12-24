import { useSyncExternalStore } from 'react'
import { ASSIST_LEVELS, type AssistName } from './game/physics'
import type { ShootingHand } from './tracking/landmarks'
import { DEFAULT_PINCH } from './tracking/pinch'
import { DEFAULT_CALIBRATION, type ShotCalibration, type ShotTrigger } from './tracking/shotMapping'
import { DEFAULT_AIM_NEUTRAL, DEFAULT_FLICK } from './tracking/wristSnap'
import type { ControllerOptions } from './tracking/shotController'
import type { Vec2 } from './lib/vec'
import type { WebcamSession } from './tracking/webcamSession'

export type InputMode = 'camera' | 'dev'

export interface Settings {
  hand: ShootingHand
  inputMode: InputMode
  assist: AssistName
  showPreview: boolean
  showSkeleton: boolean
  calibration: ShotCalibration
  pinchClose: number
  pinchOpen: number
  /** what fires the shot: wrist snap above the head, or opening the pinch */
  trigger: ShotTrigger
  /** degrees of forward wrist bend change that count as a snap */
  flickDelta: number
  flickInvert: boolean
  /** aim (sideways angle + arc) with the non-shooting hand */
  offHandAim: boolean
  aimNeutral: Vec2
}

export const DEFAULT_SETTINGS: Settings = {
  hand: 'right',
  inputMode: 'camera',
  assist: 'normal',
  showPreview: true,
  showSkeleton: true,
  calibration: { ...DEFAULT_CALIBRATION },
  pinchClose: DEFAULT_PINCH.closeThreshold,
  pinchOpen: DEFAULT_PINCH.openThreshold,
  trigger: 'snap',
  flickDelta: DEFAULT_FLICK.delta,
  flickInvert: false,
  offHandAim: true,
  aimNeutral: { ...DEFAULT_AIM_NEUTRAL },
}

/** Shot-controller options for the webcam input. */
export function controllerOptions(s: Settings): Partial<ControllerOptions> {
  return {
    trigger: s.trigger,
    pinch: { closeThreshold: s.pinchClose, openThreshold: s.pinchOpen },
    flick: { delta: s.flickDelta },
    flickInvert: s.flickInvert,
    offHandAim: s.offHandAim,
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
      hand: raw.hand === 'left' ? 'left' : 'right',
      inputMode: raw.inputMode === 'dev' ? 'dev' : 'camera',
      assist: raw.assist && raw.assist in ASSIST_LEVELS ? raw.assist : d.assist,
      showPreview: raw.showPreview ?? d.showPreview,
      showSkeleton: raw.showSkeleton ?? d.showSkeleton,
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
      flickInvert: raw.flickInvert === true,
      offHandAim: raw.offHandAim ?? d.offHandAim,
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
