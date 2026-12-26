import { useCallback, useEffect, useRef, useState } from 'react'
import { GameEngine, type ShotInput, type ShotResult } from '../game/GameEngine'
import { initialChallenge, pointsFor, recordShot, STAGES, successRate, type ChallengeState } from '../game/challenge'
import { ASSIST_LEVELS } from '../game/physics'
import { DevKeyboard, DevMouseInput } from '../input/devInput'
import { controllerOptions, DEV_CALIBRATION, offHandName, useSessionStatus, type Settings } from '../settings'
import { GUIDE_MISS_MESSAGE, ShotController, type TrackingFrame } from '../tracking/shotController'
import type { WebcamSession } from '../tracking/webcamSession'
import { AIM_ARC_LIMIT, AIM_YAW_LIMIT, type Aim } from '../tracking/wristSnap'
import { CameraPreview } from './CameraPreview'
import { CameraStatus } from './CameraStatus'
import { devHandPose, NO_HANDS, trackedHandPoses } from './handPoses'
import { DEFAULT_HAND_VIEW } from '../game/virtualHand'
import type { Vec3 } from '../lib/vec'

interface Props {
  session: WebcamSession
  settings: Settings
  onChange: (s: Settings) => void
  onExit: () => void
}

interface Feedback {
  id: number
  text: string
  kind: 'good' | 'bad' | 'info' | 'big'
}

interface LastShot {
  power: number | null
  arcDeg: number
  yawDeg: number
  pitchDeg: number
  speed: number
  aimed: boolean
  /** wrist snap speed (deg/s), snap mode */
  wristSpeed?: number
}

/** Dev mouse: pinch semantics (button = pinch), no off-hand. */
const DEV_OPTIONS = { trigger: 'pinch', offHandAim: false } as const

const fmtDeg = (v: number, digits = 0) => `${v >= 0 ? '+' : ''}${v.toFixed(digits)}°`

const MISS_TEXT: Record<NonNullable<ShotResult['missHint']>, string> = {
  short: '짧았어요 — 조금 더 빠르게 던지세요',
  long: '길었어요 — 조금 더 부드럽게',
  left: '왼쪽으로 빗나갔어요',
  right: '오른쪽으로 빗나갔어요',
}

const sameAim = (a: Aim | null, b: Aim | null) =>
  a === b ||
  (a !== null && b !== null && Math.abs(a.yawDeg - b.yawDeg) < 0.25 && Math.abs(a.arcDeg - b.arcDeg) < 0.25)

export function PlayScreen({ session, settings, onChange, onExit }: Props) {
  const isDev = settings.inputMode === 'dev'
  const containerRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<GameEngine | null>(null)
  const controller = useRef(
    new ShotController(isDev ? DEV_CALIBRATION : settings.calibration, isDev ? DEV_OPTIONS : controllerOptions(settings)),
  )
  const [challenge, setChallenge] = useState<ChallengeState>(initialChallenge)
  const challengeRef = useRef(challenge)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [tracking, setTracking] = useState<{ problem: string | null; holding: boolean; aim: Aim | null }>({
    problem: null,
    holding: false,
    aim: null,
  })
  const [lastShot, setLastShot] = useState<LastShot | null>(null)
  const pendingShot = useRef<Omit<LastShot, 'pitchDeg' | 'speed'> | null>(null)
  const [kb, setKb] = useState({ charging: false, power: 0, arcDeg: 0, yawDeg: 0 })
  const kbRef = useRef<DevKeyboard | null>(null)
  const settingsRef = useRef(settings)
  const fbId = useRef(0)
  const { status } = useSessionStatus(session)

  const say = useCallback((text: string, kind: Feedback['kind'] = 'info') => {
    setFeedback({ id: ++fbId.current, text, kind })
  }, [])

  useEffect(() => {
    if (!feedback) return
    const t = window.setTimeout(() => setFeedback((f) => (f?.id === feedback.id ? null : f)), feedback.kind === 'big' ? 2200 : 1600)
    return () => window.clearTimeout(t)
  }, [feedback])

  // keep settings-derived objects in sync
  useEffect(() => {
    settingsRef.current = settings
    session.setHand(settings.hand)
    const c = controller.current
    c.calibration = { ...(settings.inputMode === 'dev' ? DEV_CALIBRATION : settings.calibration) }
    c.setOptions(settings.inputMode === 'dev' ? DEV_OPTIONS : controllerOptions(settings))
    engineRef.current?.setHandSide(settings.hand === 'right' ? 1 : -1)
  }, [settings, session])

  /** Fire a shot in the engine (from either input path). */
  const fire = useCallback(
    (input: ShotInput, meta: Omit<LastShot, 'pitchDeg' | 'speed'>) => {
      const engine = engineRef.current
      if (!engine || pausedRef.current || challengeRef.current.status !== 'playing') return false
      const ok = engine.shoot(input, ASSIST_LEVELS[settingsRef.current.assist])
      if (ok) pendingShot.current = meta
      return ok
    },
    [],
  )

  const onShotResolved = useCallback(
    (r: ShotResult) => {
      const before = challengeRef.current
      const { state, event } = recordShot(before, r.made)
      challengeRef.current = state
      setChallenge(state)
      if (pendingShot.current) setLastShot({ ...pendingShot.current, pitchDeg: r.pitchDeg, speed: r.speed })
      const engine = engineRef.current
      if (event === 'stageUp') {
        engine?.setDistance(STAGES[state.stage].distance)
        engine?.clearTrail()
        say(`🎉 ${state.stage + 1}단계! 골대가 ${STAGES[state.stage].distance}m로 멀어졌습니다`, 'big')
      } else if (event === 'complete') {
        say('🏆 모든 단계 클리어!', 'big')
      } else if (event === 'gameOver') {
        say('기회를 모두 사용했습니다', 'bad')
      } else if (r.made) {
        say(`${r.swish ? '클린슛! ' : '골인! '}+${pointsFor(before.stage, before.streak)}`, 'good')
      } else {
        say(r.missHint ? MISS_TEXT[r.missHint] : '실패', 'bad')
      }
      controller.current.armNext()
      setTracking((t) => ({ ...t, holding: false }))
    },
    [say],
  )

  const onShotResolvedRef = useRef(onShotResolved)
  useEffect(() => {
    onShotResolvedRef.current = onShotResolved
  }, [onShotResolved])

  // engine lifecycle
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const engine = new GameEngine(el, {
      onShotResolved: (r) => onShotResolvedRef.current(r),
    })
    engine.setDistance(STAGES[0].distance, settingsRef.current.hand === 'right' ? 1 : -1)
    engineRef.current = engine
    return () => {
      engine.dispose()
      engineRef.current = null
    }
  }, [])

  /** One tracking frame → shot controller → engine. Shared by webcam and dev mouse. */
  const handleFrame = useCallback(
    (frame: TrackingFrame) => {
      const engine = engineRef.current
      if (!engine) return
      engine.setHandSample(frame.arm)
      if (pausedRef.current || challengeRef.current.status !== 'playing') return
      for (const e of controller.current.update(frame)) {
        if (e.type === 'grab') {
          engine.setPhase('held')
          setTracking((t) => ({ ...t, holding: true }))
        } else if (e.type === 'cancel') {
          engine.setPhase('ready')
          setTracking((t) => ({ ...t, holding: false }))
          if (e.message) say(e.message, 'info')
        } else if (e.type === 'hint') {
          say(e.message, 'info')
        } else if (e.type === 'release') {
          const s = e.shot
          const ok = fire(
            { speed: s.speed, arcDeg: s.arcDeg, yawDeg: s.yawDeg, powerRatio: s.powerRatio, extraYawDeg: s.extraYawDeg },
            {
              power: s.powerRatio ?? s.power,
              arcDeg: s.arcDeg,
              yawDeg: s.yawDeg,
              aimed: s.aimed,
              wristSpeed: s.snap?.speed,
            },
          )
          setTracking((t) => ({ ...t, holding: false }))
          if (!ok) controller.current.armNext()
          else if (s.guideMissed) say(GUIDE_MISS_MESSAGE, 'bad')
          else if (s.hints.length) say(s.hints[0], 'info')
        }
      }
    },
    [fire, say],
  )

  /** camera parameters for placing the virtual hands */
  const handView = useCallback(() => {
    const e = engineRef.current
    return e ? { ...DEFAULT_HAND_VIEW, fovDeg: e.cameraFov, aspect: e.cameraAspect } : DEFAULT_HAND_VIEW
  }, [])
  const updateHands = useCallback((h: { shooting: Vec3[] | null; guide: Vec3[] | null }) => {
    const show = settingsRef.current.showHands
    const p = show ? h : NO_HANDS
    engineRef.current?.setHandPoses(p.shooting, p.guide)
  }, [])

  // webcam input
  useEffect(() => {
    if (isDev) return
    if (session.status === 'idle') void session.start()
    let lastUi = 0
    return session.subscribe((u) => {
      handleFrame(u.analysis.frame)
      updateHands(trackedHandPoses(u, handView()))
      const now = performance.now()
      if (now - lastUi > 150) {
        lastUi = now
        const aim = controller.current.aim
        setTracking((t) =>
          t.problem === u.analysis.problem && sameAim(t.aim, aim) ? t : { ...t, problem: u.analysis.problem, aim: aim && { ...aim } },
        )
      }
    })
  }, [isDev, session, handleFrame, handView, updateHands])

  // dev mouse + keyboard input
  useEffect(() => {
    if (!isDev || !containerRef.current) return
    const mouse = new DevMouseInput(containerRef.current)
    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      handleFrame(mouse.frame(performance.now()))
      {
        const { nx, ny } = mouse.pointer
        updateHands(devHandPose(nx, ny, settingsRef.current.hand, mouse.isDown, handView()))
      }
      const k = kbRef.current
      if (k?.state.charging) setKb({ ...k.state, power: k.livePower() })
    }
    raf = requestAnimationFrame(loop)
    const keyboard = new DevKeyboard(
      (input) => {
        const c = controller.current
        if (c.state !== 'ready') return
        if (fire(input, { power: null, arcDeg: input.arcDeg, yawDeg: input.yawDeg, aimed: false })) c.suspend()
      },
      () => setKb({ ...keyboard.state, power: keyboard.livePower() }),
    )
    kbRef.current = keyboard
    return () => {
      cancelAnimationFrame(raf)
      mouse.dispose()
      keyboard.dispose()
      kbRef.current = null
    }
  }, [isDev, handleFrame, fire, handView, updateHands])

  const togglePause = useCallback(() => {
    const engine = engineRef.current
    const next = !pausedRef.current
    pausedRef.current = next
    setPaused(next)
    engine?.setPaused(next)
    const c = controller.current
    if (next) c.suspend()
    else if (engine && (engine.phase === 'ready' || engine.phase === 'held')) {
      c.reset()
      engine.setPhase('ready')
    }
  }, [])

  const restart = useCallback(() => {
    const s = initialChallenge()
    challengeRef.current = s
    setChallenge(s)
    setLastShot(null)
    pausedRef.current = false
    setPaused(false)
    const engine = engineRef.current
    engine?.setPaused(false)
    engine?.resetBall()
    engine?.setDistance(STAGES[0].distance)
    controller.current.reset()
    say('1단계 시작!', 'big')
  }, [say])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyP' || e.code === 'Escape') togglePause()
      else if (e.code === 'KeyR') restart()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePause, restart])

  const stage = STAGES[challenge.stage]
  const snap = settings.trigger === 'snap'
  const offHand = offHandName(settings)
  const isPinched = useCallback(() => controller.current.state === 'holding', [])
  const over = challenge.status !== 'playing'
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v })

  return (
    <div className="screen play">
      <div className="game-view" ref={containerRef} />

      <div className="hud top">
        <div className="hud-box">
          <div className="hud-label">단계</div>
          <div className="hud-value">
            {challenge.stage + 1}
            <small>/{STAGES.length}</small>
          </div>
          <div className="hud-sub">{stage.distance}m</div>
        </div>
        <div className="hud-box">
          <div className="hud-label">이번 단계</div>
          <div className="hud-value">
            {challenge.stageMakes}
            <small>/{stage.required}골</small>
          </div>
          <div className="hud-sub">
            기회 {stage.maxAttempts - challenge.stageAttempts}/{stage.maxAttempts}
          </div>
        </div>
        <div className="hud-box">
          <div className="hud-label">점수</div>
          <div className="hud-value">{challenge.score}</div>
          <div className="hud-sub">{challenge.streak > 1 ? `🔥 ${challenge.streak}연속` : ' '}</div>
        </div>
        <div className="hud-box">
          <div className="hud-label">성공률</div>
          <div className="hud-value">{Math.round(successRate(challenge) * 100)}%</div>
          <div className="hud-sub">
            {challenge.totalMakes}/{challenge.totalAttempts} 시도
          </div>
        </div>
        <div className="hud-actions">
          <button onClick={togglePause}>{paused ? '▶ 계속' : '⏸ 일시정지'}</button>
          <button onClick={restart}>↻ 재시작</button>
          <button onClick={onExit}>메뉴</button>
        </div>
      </div>

      {lastShot && (
        <div className="hud shot-info">
          {lastShot.power !== null && (
            <span>
              파워 {Math.round(lastShot.power * 100)}%
              {lastShot.wristSpeed !== undefined && ` (손목 ${Math.round(lastShot.wristSpeed)}°/s)`}
            </span>
          )}
          <span>
            아치 {fmtDeg(lastShot.arcDeg)} (발사각 {lastShot.pitchDeg.toFixed(0)}°)
          </span>
          <span>좌우 {fmtDeg(lastShot.yawDeg, 1)}</span>
          {lastShot.aimed && <span>{offHand} 조준</span>}
          <span>{lastShot.speed.toFixed(1)} m/s</span>
        </div>
      )}

      {isDev ? (
        <div className="hud dev-help">
          <b>개발용 모드</b> 마우스: 아래에서 누르고 위로 드래그 후 놓기 · 키보드: Space 길게→떼기, ←/→ 좌우({kb.yawDeg}°), ↑/↓
          아치({kb.arcDeg >= 0 ? '+' : ''}
          {kb.arcDeg}°)
          <div className="power-meter">
            <div className="fill" style={{ width: `${(kb.charging ? kb.power : 0) * 100}%` }} />
          </div>
        </div>
      ) : (
        <div className={`hud track-status ${tracking.problem ? 'warn' : tracking.holding ? 'hold' : 'ok'}`}>
          {status !== 'running'
            ? '카메라 준비 중…'
            : tracking.problem
              ? `⚠️ ${tracking.problem}`
              : tracking.holding
                ? snap
                  ? '🏀 준비 — 머리 위에서 손목을 앞으로 탁 꺾으세요'
                  : '🏀 공을 잡았습니다 — 팔을 뻗으며 손가락을 떼세요'
                : snap
                  ? '🙌 슛하는 손을 머리 위로 올려 공을 잡으세요'
                  : '✋ 엄지와 검지를 붙여 공을 잡으세요'}
        </div>
      )}

      {!isDev && settings.offHandAim && (
        <div className={`hud aim-pad ${tracking.aim ? 'on' : ''}`} title={`${offHand}으로 조준`}>
          <div className="aim-label">{offHand} 조준</div>
          <div className="aim-box">
            <div className="aim-cross" />
            {tracking.aim && (
              <div
                className="aim-dot"
                style={{
                  left: `${50 + (tracking.aim.yawDeg / AIM_YAW_LIMIT) * 45}%`,
                  top: `${50 - (tracking.aim.arcDeg / AIM_ARC_LIMIT) * 45}%`,
                }}
              />
            )}
          </div>
          <div className="aim-value">
            {tracking.aim
              ? `좌우 ${fmtDeg(tracking.aim.yawDeg)} · 아치 ${fmtDeg(tracking.aim.arcDeg)}`
              : `${offHand}을 들면 조준`}
          </div>
        </div>
      )}

      {!isDev && (
        <div className={`preview-wrap ${settings.showPreview ? '' : 'hidden'}`}>
          <CameraPreview
            session={session}
            hand={settings.hand}
            showVideo={settings.showPreview}
            showSkeleton={settings.showSkeleton}
            isPinched={isPinched}
            showAim={settings.offHandAim}
            flexSign={settings.flickInvert ? -1 : 1}
            className="preview-canvas"
          />
          <CameraStatus session={session} onDevMode={() => set('inputMode', 'dev')} />
          <div className="preview-toggles">
            <label>
              <input type="checkbox" checked={settings.showPreview} onChange={(e) => set('showPreview', e.target.checked)} />
              미리보기
            </label>
            <label>
              <input
                type="checkbox"
                checked={settings.showSkeleton}
                onChange={(e) => set('showSkeleton', e.target.checked)}
              />
              관절
            </label>
            <label>
              <input type="checkbox" checked={settings.showHands} onChange={(e) => set('showHands', e.target.checked)} />
              가상 손
            </label>
          </div>
        </div>
      )}

      {feedback && (
        <div key={feedback.id} className={`feedback ${feedback.kind}`}>
          {feedback.text}
        </div>
      )}

      {(paused || over) && (
        <div className="overlay">
          <div className="card center">
            {paused && !over && (
              <>
                <h2>일시정지</h2>
                <button className="primary big" onClick={togglePause}>
                  계속하기
                </button>
              </>
            )}
            {over && (
              <>
                <h2>{challenge.status === 'complete' ? '🏆 챌린지 완료!' : '게임 오버'}</h2>
                <p>
                  최종 점수 <b>{challenge.score}</b> · 도달 단계 {challenge.stage + 1}/{STAGES.length} · 성공률{' '}
                  {Math.round(successRate(challenge) * 100)}% ({challenge.totalMakes}/{challenge.totalAttempts})
                </p>
                <button className="primary big" onClick={restart}>
                  다시 도전
                </button>
              </>
            )}
            <button onClick={onExit}>메뉴로</button>
          </div>
        </div>
      )}
    </div>
  )
}
