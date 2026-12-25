import { useCallback, useEffect, useRef, useState } from 'react'
import { controllerOptions, DEFAULT_SETTINGS, offHandName, useSessionStatus, type Settings } from '../settings'
import type { ArmSample } from '../tracking/landmarks'
import { isAboveHead, type Aim } from '../tracking/wristSnap'
import {
  CANDIDATE_MIN_AMOUNT,
  learnSnapModel,
  SnapCandidateFinder,
  type SnapCandidate,
} from '../tracking/snapLearning'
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
  flex: number | null
  aboveHead: boolean
  aim: Aim | null
  offArmOk: boolean
  handGap: number | null
  touching: boolean
  fps: number
}

const fmtDeg = (v: number) => `${v >= 0 ? '+' : ''}${Math.round(v)}°`

const REF_SHOTS = 3
/** wrist snaps to record for learning */
const LEARN_SNAPS = 6
/** seconds of ordinary movement to record */
const LEARN_OTHER_SEC = 10

type LearnPhase = 'idle' | 'snaps' | 'others'

/** snaps recorded so far = the larger of the two directions (the other one is the wind-up) */
const snapProgress = (cs: SnapCandidate[]) => {
  const big = cs.filter((c) => c.amount >= CANDIDATE_MIN_AMOUNT + 3)
  return Math.max(big.filter((c) => c.dir === 1).length, big.filter((c) => c.dir === -1).length)
}

export function CalibrationScreen({ session, settings, onChange, onDone, onPlay }: Props) {
  const { status, delegate } = useSessionStatus(session)
  const [live, setLive] = useState<Live | null>(null)
  const [seen, setSeen] = useState({ arm: false, hand: false, close: false, open: false, aim: false })
  const [recording, setRecording] = useState(false)
  const [samples, setSamples] = useState<ReleaseFeatures[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const controller = useRef(new ShotController({ ...settings.calibration, minPower: 0 }, controllerOptions(settings)))
  const offArmRef = useRef<ArmSample | null>(null)
  const settingsRef = useRef(settings)
  const recordingRef = useRef(false)
  const samplesRef = useRef<ReleaseFeatures[]>([])
  const [learn, setLearn] = useState<{ phase: LearnPhase; snaps: number; others: number; secondsLeft: number }>({
    phase: 'idle',
    snaps: 0,
    others: 0,
    secondsLeft: 0,
  })
  const learnRef = useRef({
    phase: 'idle' as LearnPhase,
    finder: new SnapCandidateFinder(),
    snaps: [] as SnapCandidate[],
    others: [] as SnapCandidate[],
    othersStart: 0,
  })

  useEffect(() => {
    settingsRef.current = settings
    controller.current.setOptions(controllerOptions(settings))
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
      const snapMode = c.trigger === 'snap'
      const wasClosed = c.pinch.closed
      const events = c.update(a.frame)
      const nowClosed = snapMode ? c.state === 'holding' : c.pinch.closed
      offArmRef.current = a.frame.offArm ?? null

      // personal snap learning: cut the raw wrist-bend stream into candidate movements
      const L = learnRef.current
      if (L.phase !== 'idle') {
        const arm = a.arm.sample
        const cand = L.finder.update(a.arm.ok ? a.flex : null, a.frame.t, arm ? isAboveHead(arm) : false)
        if (cand) (L.phase === 'snaps' ? L.snaps : L.others).push(cand)
        if (L.phase === 'snaps') {
          const n = snapProgress(L.snaps)
          if (n >= LEARN_SNAPS) {
            L.phase = 'idle'
            setLearn({ phase: 'idle', snaps: n, others: 0, secondsLeft: 0 })
            setMessage(
              `손목 스냅 ${n}회 기록 완료. 이제 「② 일반 동작 기록」을 눌러 슛이 아닌 손 움직임을 ${LEARN_OTHER_SEC}초 동안 보여 주세요.`,
            )
          } else if (cand) setLearn((p) => ({ ...p, snaps: n }))
        } else if (L.phase === 'others') {
          const left = LEARN_OTHER_SEC - (a.frame.t - L.othersStart) / 1000
          if (left <= 0) {
            L.phase = 'idle'
            const model = learnSnapModel(L.snaps, L.others)
            setLearn({ phase: 'idle', snaps: snapProgress(L.snaps), others: L.others.length, secondsLeft: 0 })
            if (!model) {
              setMessage('손목 스냅이 충분히 기록되지 않았습니다. ①부터 다시 해 주세요.')
            } else {
              const cur = settingsRef.current
              onChange({
                ...cur,
                flickInvert: model.invert,
                flickDelta: model.flick.delta,
                flickMinSpeed: model.flick.minSpeed,
                flickMinEnd: model.flick.minEnd,
                flickWindow: model.flick.windowMs,
                snapRefSpeed: model.refSpeed,
                snapLearned: { tpr: model.tpr, fpr: model.fpr, positives: model.positives, negatives: model.negatives },
              })
              setMessage(
                `학습 완료! 내 스냅 ${Math.round(model.tpr * model.positives)}/${model.positives}회 인식, ` +
                  `일반 동작 오인식 ${Math.round(model.fpr * model.negatives)}/${model.negatives}회. ` +
                  `기준: ${model.flick.delta}° 이상, ${model.flick.minSpeed}°/s 이상` +
                  (model.invert ? ' (방향 반전 적용)' : ''),
              )
            }
          } else {
            const sec = Math.ceil(left)
            setLearn((p) => (p.secondsLeft === sec && p.others === L.others.length ? p : { ...p, secondsLeft: sec, others: L.others.length }))
          }
        }
      }
      if (!snapMode && !wasClosed && nowClosed) setSeen((s) => (s.close ? s : { ...s, close: true }))
      if (!snapMode && wasClosed && !nowClosed) setSeen((s) => (s.open ? s : { ...s, open: true }))
      for (const e of events) {
        if (snapMode && e.type === 'grab') setSeen((s) => (s.close ? s : { ...s, close: true }))
        if (snapMode && e.type === 'release') setSeen((s) => (s.open ? s : { ...s, open: true }))
        if (e.type === 'hint' && learnRef.current.phase === 'idle') setMessage(e.message)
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
          } else if (e.shot.snap && learnRef.current.phase === 'idle') {
            const sn = e.shot.snap
            const ratio = e.shot.powerRatio ?? 1
            setMessage(
              `손목 스냅 슛: 손목 속도 ${Math.round(sn.speed)}°/s (기준 ${Math.round(settingsRef.current.snapRefSpeed)}°/s) → 파워 ${Math.round(ratio * 100)}%` +
                (ratio > 1.04 ? ' · 길게' : ratio < 0.96 ? ' · 짧게' : ' · 딱 맞음') +
                (e.shot.guideMissed ? ` · ${offHandName(settingsRef.current)}이 떨어져 옆으로 빠짐` : ''),
            )
          }
          window.clearTimeout(timer)
          timer = window.setTimeout(() => c.armNext(), 500)
        } else if (e.type === 'cancel' && e.message) setMessage(e.message)
      }
      const now = performance.now()
      if (now - lastUi < 100) return
      lastUi = now
      const s = a.arm.sample
      if (a.arm.ok) setSeen((p) => (p.arm ? p : { ...p, arm: true }))
      if (a.pinch !== null) setSeen((p) => (p.hand ? p : { ...p, hand: true }))
      if (c.aim) setSeen((p) => (p.aim ? p : { ...p, aim: true }))
      setLive({
        problem: a.problem,
        armOk: a.arm.ok,
        handOk: a.pinch !== null,
        elbowAngle: s?.elbowAngle ?? null,
        elevation: s?.elevation ?? null,
        pinch: a.pinch,
        pinched: nowClosed,
        flex: c.flex,
        aboveHead: s ? isAboveHead(s) : false,
        aim: c.aim && { ...c.aim },
        offArmOk: a.offArm.ok,
        handGap: c.handGap,
        touching: c.touching,
        fps: u.fps,
      })
    })
    return () => {
      unsub()
      window.clearTimeout(timer)
    }
  }, [session, onChange])

  const isPinched = useCallback(
    () => (controller.current.trigger === 'snap' ? controller.current.state === 'holding' : controller.current.pinch.closed),
    [],
  )
  const snap = settings.trigger === 'snap'
  const offHand = offHandName(settings)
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
          <CameraPreview
            session={session}
            hand={settings.hand}
            showSkeleton
            isPinched={isPinched}
            showAim={settings.offHandAim}
            flexSign={settings.flickInvert ? -1 : 1}
            className="video-canvas"
          />
          <CameraStatus session={session} />
          {status === 'running' && live?.problem && <div className="video-warning">{live.problem}</div>}
        </div>
        <div className="calib-side">
          <section className="card">
            <h2>인식 상태 {delegate && <span className="muted small">({delegate} · {Math.round(live?.fps ?? 0)}fps)</span>}</h2>
            <ul className="checklist">
              <li className={seen.arm ? 'ok' : ''}>① 어깨·팔꿈치·손목 인식 ({settings.hand === 'right' ? '오른팔' : '왼팔'})</li>
              <li className={seen.hand ? 'ok' : ''}>② 슛하는 손 인식</li>
              {snap ? (
                <>
                  <li className={seen.close ? 'ok' : ''}>③ 슛하는 손을 머리 위로 올리기 (공 잡기)</li>
                  <li className={seen.open ? 'ok' : ''}>④ 머리 위에서 손목을 앞으로 꺾기 (슛)</li>
                </>
              ) : (
                <>
                  <li className={seen.close ? 'ok' : ''}>③ 엄지·검지 붙이기 (공 잡기)</li>
                  <li className={seen.open ? 'ok' : ''}>④ 엄지·검지 떼기 (공 놓기)</li>
                </>
              )}
              {settings.offHandAim && <li className={seen.aim ? 'ok' : ''}>⑤ {offHand} 들어서 조준</li>}
              <li className={samples.length >= REF_SHOTS ? 'ok' : ''}>
                {settings.offHandAim ? '⑥' : '⑤'} 기준 슛 기록 (선택)
              </li>
            </ul>
            <div className="meters">
              <div>
                팔꿈치 각도 <b>{live?.elbowAngle != null ? `${Math.round(live.elbowAngle)}°` : '—'}</b>
              </div>
              <div>
                팔 높이 <b>{live?.elevation != null ? `${Math.round(live.elevation)}°` : '—'}</b>
              </div>
              {snap ? (
                <>
                  <div>
                    손목 각도 <b>{live?.flex != null ? fmtDeg(live.flex) : '—'}</b>
                  </div>
                  <div>
                    손 위치 <b className={live?.aboveHead ? 'tag hot' : 'tag'}>{live?.aboveHead ? '머리 위' : '머리 아래'}</b>
                  </div>
                  <div>
                    공 <b className={live?.pinched ? 'tag hot' : 'tag'}>{live?.pinched ? '잡음' : '없음'}</b>
                  </div>
                </>
              ) : (
                <div>
                  손가락 상태{' '}
                  <b className={live?.pinched ? 'tag hot' : 'tag'}>{live?.pinched ? '붙임 (잡기)' : '뗌'}</b>
                </div>
              )}
            </div>
            {snap ? (
              <>
                <div className="flex-bar" title="손목 각도 (−: 뒤로 젖힘, +: 앞으로 꺾음)">
                  <div className="mark zero" />
                  {live?.flex != null && (
                    <div className="needle" style={{ left: `${50 + Math.max(-90, Math.min(90, live.flex)) / 1.8}%` }} />
                  )}
                </div>
                <p className="muted small">
                  손목 각도: 손을 뒤로 젖히면 −, 앞(카메라 쪽)으로 꺾으면 +가 되어야 합니다. 반대로 나오면 아래 「손목 방향
                  반전」을 켜 주세요. 머리 위에서 손목을 짧고 빠르게 −에서 +로 꺾으면 슛입니다.
                </p>
              </>
            ) : (
              <>
                <div className="pinch-bar" title="엄지-검지 거리 / 손 크기">
                  <div className="fill" style={{ width: live?.pinch != null ? pct(live.pinch) : '0%' }} />
                  <div className="mark close" style={{ left: pct(settings.pinchClose) }} />
                  <div className="mark open" style={{ left: pct(settings.pinchOpen) }} />
                </div>
                <p className="muted small">
                  막대: 엄지-검지 거리(손 크기 기준). 주황 선 왼쪽이면 잡기, 파란 선 오른쪽이면 놓기. 그 사이에서는 상태가
                  유지되어 손가락이 조금 흔들려도 공을 놓치지 않습니다.
                </p>
              </>
            )}
          </section>

          {settings.offHandAim && (
            <section className="card">
              <h2>{offHand} 조준</h2>
              <p className="muted small">
                {offHand}을 들어 팔꿈치보다 손목을 높이면 조준이 켜집니다. 좌우로 움직이면 슛 방향, 위아래로 움직이면 아치가
                바뀝니다. 편한 위치에 손을 두고 아래 버튼을 누르면 그 위치가 정면·기본 아치가 됩니다.
              </p>
              <div className="meters">
                <div>
                  좌우 <b>{live?.aim ? fmtDeg(live.aim.yawDeg) : '—'}</b>
                </div>
                <div>
                  아치 <b>{live?.aim ? fmtDeg(live.aim.arcDeg) : '—'}</b>
                </div>
                <div>
                  상태{' '}
                  <b className={live?.aim ? 'tag hot' : 'tag'}>
                    {live?.touching ? '고정됨' : live?.aim ? '조준 중' : live?.offArmOk ? '손을 드세요' : '인식 안 됨'}
                  </b>
                </div>
              </div>
              {settings.guideRequired && (
                <p className="small">
                  {offHand} 받치기{' '}
                  <b className={live?.touching ? 'tag hot' : 'tag'}>
                    {live?.touching ? '공에 붙음 ✔' : live?.handGap != null ? '떨어짐' : '인식 안 됨'}
                  </b>{' '}
                  <span className="muted">
                    두 손목 거리 {live?.handGap != null ? live.handGap.toFixed(2) : '—'} (0.80 이하면 붙음)
                  </span>
                </p>
              )}
              <div className="row gap">
                <button
                  disabled={!live?.aim}
                  onClick={() => {
                    const arm = offArmRef.current
                    if (!arm) return
                    onChange({ ...settingsRef.current, aimNeutral: { x: arm.wrist.x, y: arm.wrist.y } })
                    setMessage(`${offHand} 기준 위치를 저장했습니다.`)
                  }}
                >
                  지금 위치를 정면으로
                </button>
              </div>
            </section>
          )}

          {snap ? (
            <section className="card">
              <h2>손목 학습</h2>
              <p className="muted small">
                내 손목 스냅과 평소 손 움직임을 기록해, 그 둘을 가장 잘 구분하는 기준(꺾는 각도·속도·방향)을 자동으로
                찾습니다. 학습 후에는 손목 스냅만 슛으로 인식하고, 스냅 속도로 힘을 정합니다.
              </p>
              <ol className="small learn-steps">
                <li className={learn.snaps >= LEARN_SNAPS ? 'ok' : ''}>
                  손을 머리 위로 올리고 실제 슛처럼 손목을 뒤로 젖혔다가 앞으로 꺾기를 {LEARN_SNAPS}번 ({learn.snaps}/
                  {LEARN_SNAPS})
                </li>
                <li>
                  {LEARN_OTHER_SEC}초 동안 슛이 <b>아닌</b> 동작: 손 흔들기, 손 올렸다 내리기, 손목 돌리기, 머리 만지기 등
                  {learn.phase === 'others' && ` (남은 시간 ${learn.secondsLeft}초 · 동작 ${learn.others}개)`}
                </li>
              </ol>
              <div className="row gap">
                <button
                  className="primary"
                  disabled={status !== 'running' || learn.phase !== 'idle'}
                  onClick={() => {
                    const L = learnRef.current
                    L.phase = 'snaps'
                    L.snaps = []
                    L.others = []
                    L.finder.reset()
                    setLearn({ phase: 'snaps', snaps: 0, others: 0, secondsLeft: 0 })
                    setMessage(`손목 스냅을 ${LEARN_SNAPS}번 해 주세요. 한 번 꺾을 때마다 잠깐 멈췄다가 다시 하세요.`)
                  }}
                >
                  {learn.phase === 'snaps' ? `스냅 기록 중 (${learn.snaps}/${LEARN_SNAPS})` : '① 손목 스냅 기록'}
                </button>
                <button
                  disabled={status !== 'running' || learn.phase !== 'idle' || learn.snaps < LEARN_SNAPS}
                  onClick={() => {
                    const L = learnRef.current
                    L.phase = 'others'
                    L.others = []
                    L.finder.reset()
                    L.othersStart = performance.now()
                    setLearn((p) => ({ ...p, phase: 'others', others: 0, secondsLeft: LEARN_OTHER_SEC }))
                    setMessage('슛하지 말고 평소처럼 손을 움직여 주세요.')
                  }}
                >
                  {learn.phase === 'others' ? `기록 중… ${learn.secondsLeft}초` : '② 일반 동작 기록'}
                </button>
                {learn.phase !== 'idle' && (
                  <button
                    onClick={() => {
                      learnRef.current.phase = 'idle'
                      setLearn((p) => ({ ...p, phase: 'idle' }))
                      setMessage('학습을 취소했습니다.')
                    }}
                  >
                    취소
                  </button>
                )}
              </div>
              {message && <p className="message">{message}</p>}
              <p className="muted small">
                {settings.snapLearned
                  ? `학습됨 · 내 스냅 인식률 ${Math.round(settings.snapLearned.tpr * 100)}% · 일반 동작 오인식 ${Math.round(settings.snapLearned.fpr * 100)}%`
                  : '아직 학습하지 않음 (기본 기준 사용)'}{' '}
                · 기준 {settings.flickDelta}°, {settings.flickMinSpeed}°/s 이상 · 기준 스냅 속도 {Math.round(settings.snapRefSpeed)}°/s
              </p>
            </section>
          ) : (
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
                    onChange({
                      ...DEFAULT_SETTINGS,
                      hand: settings.hand,
                      inputMode: settings.inputMode,
                      assist: settings.assist,
                      trigger: settings.trigger,
                      offHandAim: settings.offHandAim,
                    })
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
          )}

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
            <div className="field">
              <span>슛 판정</span>
              <div className="seg">
                <button className={snap ? 'on' : ''} onClick={() => set('trigger', 'snap')}>
                  손목 스냅
                </button>
                <button className={!snap ? 'on' : ''} onClick={() => set('trigger', 'pinch')}>
                  손가락 떼기
                </button>
              </div>
            </div>
            {snap && (
              <>
                <label className="slider">
                  <span>
                    손목 스냅 기준 {settings.flickDelta}° <small className="muted">(작을수록 살짝 꺾어도 슛)</small>
                  </span>
                  <input
                    type="range"
                    min={20}
                    max={70}
                    step={1}
                    value={settings.flickDelta}
                    onChange={(e) => set('flickDelta', Number(e.target.value))}
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.flickInvert}
                    onChange={(e) => set('flickInvert', e.target.checked)}
                  />
                  손목 방향 반전
                </label>
              </>
            )}
            <label className="check">
              <input type="checkbox" checked={settings.offHandAim} onChange={(e) => set('offHandAim', e.target.checked)} />
              {offHand}으로 조준(좌우·아치) 조절
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.guideRequired}
                onChange={(e) => set('guideRequired', e.target.checked)}
              />
              슛할 때 {offHand} 받치기 필수
            </label>
            {!snap && (
              <>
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
              </>
            )}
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
