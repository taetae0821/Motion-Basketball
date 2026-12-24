import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_SETTINGS, useSessionStatus, type Settings } from '../settings'
import { ShotController } from '../tracking/shotController'
import { rawYaw, type ReleaseFeatures } from '../tracking/shotMapping'
import type { WebcamSession } from '../tracking/webcamSession'
import { CameraPreview } from './CameraPreview'
import { CameraStatus } from './CameraStatus'

interface Props {
  session: WebcamSession
  settings: Settings
  onChange: (s: Settings) => void
  onDone: () => void
  onPlay: () => void
}

interface Live {
  problem: string | null
  armOk: boolean
  handOk: boolean
  elbowAngle: number | null
  elevation: number | null
  pinch: number | null
  pinched: boolean
  fps: number
}

const REF_SHOTS = 3

export function CalibrationScreen({ session, settings, onChange, onDone, onPlay }: Props) {
  const { status, delegate } = useSessionStatus(session)
  const [live, setLive] = useState<Live | null>(null)
  const [seen, setSeen] = useState({ arm: false, hand: false, close: false, open: false })
  const [recording, setRecording] = useState(false)
  const [samples, setSamples] = useState<ReleaseFeatures[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const controller = useRef(new ShotController({ ...settings.calibration, minPower: 0 }))
  const settingsRef = useRef(settings)
  const recordingRef = useRef(false)
  const samplesRef = useRef<ReleaseFeatures[]>([])

  useEffect(() => {
    settingsRef.current = settings
    controller.current.pinch.setOptions({ closeThreshold: settings.pinchClose, openThreshold: settings.pinchOpen })
    session.setHand(settings.hand)
  }, [settings, session])

  useEffect(() => {
    recordingRef.current = recording
  }, [recording])

  useEffect(() => {
    if (session.status === 'idle') void session.start()
  }, [session])

  useEffect(() => {
    let lastUi = 0
    let timer = 0
    const unsub = session.subscribe((u) => {
      const a = u.analysis
      const c = controller.current
      const wasClosed = c.pinch.closed
      const events = c.update(a.frame)
      const nowClosed = c.pinch.closed
      if (!wasClosed && nowClosed) setSeen((s) => (s.close ? s : { ...s, close: true }))
      if (wasClosed && !nowClosed) setSeen((s) => (s.open ? s : { ...s, open: true }))
      for (const e of events) {
        if (e.type === 'release') {
          const f = e.shot.features
          if (recordingRef.current && f) {
            const next = [...samplesRef.current, f]
            samplesRef.current = next
            setSamples(next)
            if (next.length >= REF_SHOTS) {
              recordingRef.current = false
              setRecording(false)
              const avgSpeed = next.reduce((sum, x) => sum + x.motionSpeed, 0) / next.length
              const avgYaw = next.reduce((sum, x) => sum + rawYaw(x), 0) / next.length
              const cur = settingsRef.current
              onChange({
                ...cur,
                calibration: { ...cur.calibration, referenceSpeed: Math.max(0.5, avgSpeed), yawBias: avgYaw },
              })
              setMessage(`기준 슛 기록 완료! 기준 속도 ${avgSpeed.toFixed(1)}, 좌우 보정 ${avgYaw.toFixed(1)}°`)
            } else setMessage(`${next.length}/${REF_SHOTS}회 기록됨 (속도 ${f.motionSpeed.toFixed(1)})`)
          } else if (f) {
            setMessage(`슛 감지: 손목 속도 ${f.motionSpeed.toFixed(1)} · 팔꿈치 ${Math.round(f.elbowAngle)}°`)
          }
          window.clearTimeout(timer)
          timer = window.setTimeout(() => c.armNext(), 500)
        } else if (e.type === 'cancel') setMessage(e.message)
      }
      const now = performance.now()
      if (now - lastUi < 100) return
      lastUi = now
      const s = a.arm.sample
      if (a.arm.ok) setSeen((p) => (p.arm ? p : { ...p, arm: true }))
      if (a.pinch !== null) setSeen((p) => (p.hand ? p : { ...p, hand: true }))
      setLive({
        problem: a.problem,
        armOk: a.arm.ok,
        handOk: a.pinch !== null,
        elbowAngle: s?.elbowAngle ?? null,
        elevation: s?.elevation ?? null,
        pinch: a.pinch,
        pinched: nowClosed,
        fps: u.fps,
      })
    })
    return () => {
      unsub()
      window.clearTimeout(timer)
    }
  }, [session, onChange])

  const isPinched = useCallback(() => controller.current.pinch.closed, [])
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v })
  const pinchMax = 1.2
  const pct = (v: number) => `${Math.min(100, (v / pinchMax) * 100)}%`

  return (
    <div className="screen calibration">
      <header className="row between">
        <h1>카메라 보정</h1>
        <div className="row gap">
          <button onClick={onDone}>← 메뉴</button>
          <button className="primary" onClick={onPlay}>
            게임 시작 →
          </button>
        </div>
      </header>
      <div className="calib-grid">
        <div className="calib-video">
          <CameraPreview session={session} hand={settings.hand} showSkeleton isPinched={isPinched} className="video-canvas" />
          <CameraStatus session={session} />
          {status === 'running' && live?.problem && <div className="video-warning">{live.problem}</div>}
        </div>
        <div className="calib-side">
          <section className="card">
            <h2>인식 상태 {delegate && <span className="muted small">({delegate} · {Math.round(live?.fps ?? 0)}fps)</span>}</h2>
            <ul className="checklist">
              <li className={seen.arm ? 'ok' : ''}>① 어깨·팔꿈치·손목 인식 ({settings.hand === 'right' ? '오른팔' : '왼팔'})</li>
              <li className={seen.hand ? 'ok' : ''}>② 슛하는 손 인식</li>
              <li className={seen.close ? 'ok' : ''}>③ 엄지·검지 붙이기 (공 잡기)</li>
              <li className={seen.open ? 'ok' : ''}>④ 엄지·검지 떼기 (공 놓기)</li>
              <li className={samples.length >= REF_SHOTS ? 'ok' : ''}>⑤ 기준 슛 기록 (선택)</li>
            </ul>
            <div className="meters">
              <div>
                팔꿈치 각도 <b>{live?.elbowAngle != null ? `${Math.round(live.elbowAngle)}°` : '—'}</b>
              </div>
              <div>
                팔 높이 <b>{live?.elevation != null ? `${Math.round(live.elevation)}°` : '—'}</b>
              </div>
              <div>
                손가락 상태{' '}
                <b className={live?.pinched ? 'tag hot' : 'tag'}>{live?.pinched ? '붙임 (잡기)' : '뗌'}</b>
              </div>
            </div>
            <div className="pinch-bar" title="엄지-검지 거리 / 손 크기">
              <div className="fill" style={{ width: live?.pinch != null ? pct(live.pinch) : '0%' }} />
              <div className="mark close" style={{ left: pct(settings.pinchClose) }} />
              <div className="mark open" style={{ left: pct(settings.pinchOpen) }} />
            </div>
            <p className="muted small">
              막대: 엄지-검지 거리(손 크기 기준). 주황 선 왼쪽이면 잡기, 파란 선 오른쪽이면 놓기. 그 사이에서는 상태가
              유지되어 손가락이 조금 흔들려도 공을 놓치지 않습니다.
            </p>
          </section>

          <section className="card">
            <h2>기준 슛 기록</h2>
            <p className="muted small">
              평소처럼 편하게 슛 동작을 {REF_SHOTS}번 해 주세요. 그 동작의 속도가 "중간 힘"이 되고, 자연스럽게 휘는 좌우
              방향은 보정됩니다.
            </p>
            <div className="row gap">
              <button
                className="primary"
                disabled={status !== 'running' || recording}
                onClick={() => {
                  samplesRef.current = []
                  setSamples([])
                  recordingRef.current = true
                  setRecording(true)
                  setMessage('기록 중… 공을 잡고 슛 동작을 해 주세요.')
                  controller.current.reset()
                }}
              >
                {recording ? `기록 중 (${samples.length}/${REF_SHOTS})` : '기준 슛 기록 시작'}
              </button>
              <button
                onClick={() => {
                  recordingRef.current = false
                  setRecording(false)
                  onChange({ ...DEFAULT_SETTINGS, hand: settings.hand, inputMode: settings.inputMode, assist: settings.assist })
                  setMessage('기본값으로 되돌렸습니다.')
                }}
              >
                기본값
              </button>
            </div>
            {message && <p className="message">{message}</p>}
            <p className="muted small">
              현재 기준 속도 {settings.calibration.referenceSpeed.toFixed(1)} · 좌우 보정 {settings.calibration.yawBias.toFixed(1)}°
            </p>
          </section>

          <section className="card">
            <h2>세부 조정</h2>
            <label className="slider">
              <span>슛 민감도 ×{settings.calibration.sensitivity.toFixed(2)}</span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={settings.calibration.sensitivity}
                onChange={(e) =>
                  set('calibration', { ...settings.calibration, sensitivity: Number(e.target.value) })
                }
              />
            </label>
            <label className="slider">
              <span>잡기 기준 {settings.pinchClose.toFixed(2)}</span>
              <input
                type="range"
                min={0.15}
                max={0.6}
                step={0.01}
                value={settings.pinchClose}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  onChange({ ...settings, pinchClose: v, pinchOpen: Math.max(settings.pinchOpen, v + 0.1) })
                }}
              />
            </label>
            <label className="slider">
              <span>놓기 기준 {settings.pinchOpen.toFixed(2)}</span>
              <input
                type="range"
                min={0.25}
                max={1.1}
                step={0.01}
                value={settings.pinchOpen}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  onChange({ ...settings, pinchOpen: v, pinchClose: Math.min(settings.pinchClose, v - 0.1) })
                }}
              />
            </label>
            <div className="field">
              <span>슛하는 손</span>
              <div className="seg">
                <button className={settings.hand === 'right' ? 'on' : ''} onClick={() => set('hand', 'right')}>
                  오른손
                </button>
                <button className={settings.hand === 'left' ? 'on' : ''} onClick={() => set('hand', 'left')}>
                  왼손
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
