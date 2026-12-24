import { FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision'
import type { VisionResult } from './frameBuilder'

const BASE = import.meta.env.BASE_URL
const MP_VERSION = '1.5.0'

export const ASSETS = {
  wasm: {
    local: `${BASE}mediapipe/wasm`,
    remote: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`,
    probe: 'vision_wasm_internal.js',
  },
  pose: {
    local: `${BASE}mediapipe/models/pose_landmarker_lite.task`,
    remote:
      'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  },
  hand: {
    local: `${BASE}mediapipe/models/hand_landmarker.task`,
    remote:
      'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
  },
}

export class ModelLoadError extends Error {}

/**
 * Prefer files served from public/ (copied by `npm run setup`). Vite answers unknown paths with
 * index.html, so an HTML content-type also means "not there".
 */
async function localOrRemote(localUrl: string, remoteUrl: string): Promise<string> {
  try {
    const res = await fetch(localUrl, { method: 'HEAD' })
    const type = res.headers.get('content-type') ?? ''
    if (res.ok && !type.includes('text/html')) return localUrl
  } catch {
    // fall through to the CDN
  }
  return remoteUrl
}

export interface LoadedModels {
  pose: PoseLandmarker
  hand: HandLandmarker
  delegate: 'GPU' | 'CPU'
  sources: string[]
}

export async function loadModels(onProgress?: (msg: string) => void): Promise<LoadedModels> {
  onProgress?.('인식 엔진(WASM) 준비 중…')
  const wasmProbe = await localOrRemote(`${ASSETS.wasm.local}/${ASSETS.wasm.probe}`, '')
  const wasmBase = wasmProbe ? ASSETS.wasm.local : ASSETS.wasm.remote
  const posePath = await localOrRemote(ASSETS.pose.local, ASSETS.pose.remote)
  const handPath = await localOrRemote(ASSETS.hand.local, ASSETS.hand.remote)

  let fileset
  try {
    fileset = await FilesetResolver.forVisionTasks(wasmBase)
  } catch (e) {
    throw new ModelLoadError(`WASM 로드 실패: ${(e as Error).message}`)
  }

  const create = async (delegate: 'GPU' | 'CPU') => {
    onProgress?.(`자세 인식 모델 불러오는 중… (${delegate})`)
    const pose = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: posePath, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
    try {
      onProgress?.(`손 인식 모델 불러오는 중… (${delegate})`)
      const hand = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: handPath, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      })
      return { pose, hand }
    } catch (e) {
      pose.close()
      throw e
    }
  }

  try {
    const m = await create('GPU')
    return { ...m, delegate: 'GPU', sources: [wasmBase, posePath, handPath] }
  } catch (gpuErr) {
    console.warn('GPU delegate failed, falling back to CPU', gpuErr)
    try {
      const m = await create('CPU')
      return { ...m, delegate: 'CPU', sources: [wasmBase, posePath, handPath] }
    } catch (e) {
      throw new ModelLoadError(`모델 로드 실패: ${(e as Error).message}`)
    }
  }
}

/** Runs both detectors on one video frame. `t` must strictly increase between calls. */
export function detect(models: LoadedModels, video: HTMLVideoElement, t: number): VisionResult {
  const p = models.pose.detectForVideo(video, t)
  const h = models.hand.detectForVideo(video, t)
  const result: VisionResult = {
    pose: p.landmarks[0],
    poseWorld: p.worldLandmarks[0],
    hands: h.landmarks,
    handsWorld: h.worldLandmarks,
  }
  p.close()
  return result
}
