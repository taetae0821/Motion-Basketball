import { analyzeFrame, type FrameAnalysis, type VisionResult } from './frameBuilder'
import type { ShootingHand } from './landmarks'
import { detect, loadModels, ModelLoadError, type LoadedModels } from './visionTracker'

export type SessionStatus = 'idle' | 'loading' | 'running' | 'error'

export type SessionErrorKind = 'camera-denied' | 'camera-missing' | 'camera-busy' | 'camera-other' | 'model' | 'unsupported'

export const SESSION_ERRORS: Record<SessionErrorKind, string> = {
  'camera-denied':
    '카메라 권한이 거부되었습니다. 주소창 왼쪽의 카메라 아이콘(또는 시스템 설정 › 개인정보 보호 및 보안 › 카메라)에서 브라우저의 카메라 접근을 허용한 뒤 다시 시도해 주세요.',
  'camera-missing': '사용 가능한 카메라를 찾지 못했습니다. 웹캠 연결을 확인해 주세요.',
  'camera-busy': '카메라를 다른 앱(Zoom, FaceTime 등)이 사용 중입니다. 다른 앱을 종료한 뒤 다시 시도해 주세요.',
  'camera-other': '카메라를 시작하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.',
  model:
    '인식 모델을 불러오지 못했습니다. 인터넷 연결을 확인하거나 터미널에서 `npm run setup`으로 모델을 내려받은 뒤 새로고침해 주세요.',
  unsupported: '이 브라우저는 카메라 기능을 지원하지 않습니다. 최신 Chrome 또는 Safari에서 localhost로 접속해 주세요.',
}

export interface SessionError {
  kind: SessionErrorKind
  message: string
  detail?: string
}

export interface VisionUpdate {
  analysis: FrameAnalysis
  result: VisionResult
  video: HTMLVideoElement
  fps: number
}

type Listener = (u: VisionUpdate) => void
type StatusListener = () => void

/**
 * Owns the webcam stream, the MediaPipe models and the detection loop.
 * Video frames are processed locally in the browser and never uploaded or stored.
 */
export class WebcamSession {
  status: SessionStatus = 'idle'
  error: SessionError | null = null
  progress = ''
  hand: ShootingHand = 'right'
  delegate: 'GPU' | 'CPU' | null = null

  private models: LoadedModels | null = null
  private modelsPromise: Promise<LoadedModels> | null = null
  private stream: MediaStream | null = null
  private video: HTMLVideoElement | null = null
  private raf = 0
  private lastVideoTime = -1
  private lastTs = 0
  private fps = 0
  private listeners = new Set<Listener>()
  private statusListeners = new Set<StatusListener>()
  private startToken = 0

  setHand(hand: ShootingHand) {
    this.hand = hand
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  onStatus(l: StatusListener): () => void {
    this.statusListeners.add(l)
    return () => this.statusListeners.delete(l)
  }

  private setStatus(s: SessionStatus, error: SessionError | null = null) {
    this.status = s
    this.error = error
    this.statusListeners.forEach((l) => l())
  }

  private setProgress(msg: string) {
    this.progress = msg
    this.statusListeners.forEach((l) => l())
  }

  async start(): Promise<void> {
    if (this.status === 'running' || this.status === 'loading') return
    const token = ++this.startToken
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setStatus('error', { kind: 'unsupported', message: SESSION_ERRORS.unsupported })
      return
    }
    this.setStatus('loading')
    try {
      this.setProgress('카메라 권한 요청 중…')
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user', frameRate: { ideal: 30 } },
        audio: false,
      })
      if (token !== this.startToken) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      this.stream = stream
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      await video.play()
      this.video = video

      if (!this.modelsPromise) this.modelsPromise = loadModels((m) => this.setProgress(m))
      this.models = await this.modelsPromise
      this.delegate = this.models.delegate
      if (token !== this.startToken) return
      this.setStatus('running')
      this.loop()
    } catch (e) {
      if (token !== this.startToken) return
      this.stopCamera()
      if (e instanceof ModelLoadError) {
        this.modelsPromise = null
        this.setStatus('error', { kind: 'model', message: SESSION_ERRORS.model, detail: e.message })
        return
      }
      const name = (e as DOMException)?.name
      const kind: SessionErrorKind =
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'camera-denied'
          : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'camera-missing'
            : name === 'NotReadableError' || name === 'AbortError'
              ? 'camera-busy'
              : 'camera-other'
      this.setStatus('error', { kind, message: SESSION_ERRORS[kind], detail: (e as Error)?.message })
    }
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop)
    const video = this.video
    const models = this.models
    if (!video || !models || video.readyState < 2 || video.videoWidth === 0) return
    if (video.currentTime === this.lastVideoTime) return // no new camera frame yet
    this.lastVideoTime = video.currentTime
    // MediaPipe VIDEO mode needs strictly increasing timestamps (ms)
    let t = performance.now()
    if (t <= this.lastTs) t = this.lastTs + 1
    const dt = t - this.lastTs
    this.fps = this.lastTs ? this.fps * 0.9 + (1000 / dt) * 0.1 : 0
    this.lastTs = t
    let result: VisionResult
    try {
      result = detect(models, video, t)
    } catch (e) {
      console.error('detection failed', e)
      return
    }
    const aspect = video.videoWidth / video.videoHeight
    const analysis = analyzeFrame(result, this.hand, aspect, t)
    const update: VisionUpdate = { analysis, result, video, fps: this.fps }
    this.listeners.forEach((l) => l(update))
  }

  private stopCamera() {
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.stream?.getTracks().forEach((tr) => tr.stop())
    this.stream = null
    if (this.video) {
      this.video.pause()
      this.video.srcObject = null
    }
    this.video = null
    this.lastVideoTime = -1
  }

  /** Stops the camera (models stay loaded for a fast restart). */
  stop() {
    this.startToken++
    this.stopCamera()
    if (this.status !== 'error') this.setStatus('idle')
  }

  /** Releases everything: camera, loop and models. */
  dispose() {
    this.stop()
    this.models?.pose.close()
    this.models?.hand.close()
    this.models = null
    this.modelsPromise = null
    this.listeners.clear()
    this.statusListeners.clear()
  }
}
