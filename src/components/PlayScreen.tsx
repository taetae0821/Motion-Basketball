import { useCallback, useEffect, useRef, useState } from 'react'
import { GameEngine, type ShotInput, type ShotResult } from '../game/GameEngine'
import { initialChallenge, pointsFor, recordShot, STAGES, successRate, type ChallengeState } from '../game/challenge'
import { ASSIST_LEVELS } from '../game/physics'
import { DevKeyboard, DevMouseInput } from '../input/devInput'
import { DEV_CALIBRATION, useSessionStatus, type Settings } from '../settings'
import { ShotController, type TrackingFrame } from '../tracking/shotController'
import type { WebcamSession } from '../tracking/webcamSession'
import { CameraPreview } from './CameraPreview'
import { CameraStatus } from './CameraStatus'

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
}

const MISS_TEXT: Record<NonNullable<ShotResult['missHint']>, string> = {
  short: '짧았어요 — 조금 더 빠르게 팔을 뻗으세요',
  long: '길었어요 — 조금 더 부드럽게',
  left: '왼쪽으로 빗나갔어요',
  right: '오른쪽으로 빗나갔어요',
}

export function PlayScreen({ session, settings, onChange, onExit }: Props) {
  const isDev = settings.inputMode === 'dev'
  const containerRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<GameEngine | null>(null)
  const controller = useRef(new ShotController(isDev ? DEV_CALIBRATION : settings.calibration))
  const [challenge, setChallenge] = useState<ChallengeState>(initialChallenge)
  const challengeRef = useRef(challenge)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [tracking, setTracking] = useState<{ problem: string | null; holding: boolean }>({ problem: null, holding: false })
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
    c.pinch.setOptions({ closeThreshold: settings.pinchClose, openThreshold: settings.pinchOpen })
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
          say(e.message, 'info')
        } else if (e.type === 'release') {
          const s = e.shot
          const ok = fire(
            { speed: s.speed, arcDeg: s.arcDeg, yawDeg: s.yawDeg },
            { power: s.power, arcDeg: s.arcDeg, yawDeg: s.yawDeg },
          )
          setTracking((t) => ({ ...t, holding: false }))
          if (!ok) controller.current.armNext()
          else if (s.hints.length) say(s.hints[0], 'info')
        }
      }
    },
    [fire, say],
  )

  // webcam input
  useEffect(() => {
    if (isDev) return
    if (session.status === 'idle') void session.start()
    let lastUi = 0
    return session.subscribe((u) => {
      handleFrame(u.analysis.frame)
      const now = performance.now()
      if (now - lastUi > 150) {
        lastUi = now
        setTracking((t) => (t.problem === u.analysis.problem ? t : { ...t, problem: u.analysis.problem }))
      }
    })
  }, [isDev, session, handleFrame])

  // dev mouse + keyboard input
  useEffect(() => {
    if (!isDev || !containerRef.current) return
    const mouse = new DevMouseInput(containerRef.current)
    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      handleFrame(mouse.frame(performance.now()))
      const k = kbRef.current
      if (k?.state.charging) setKb({ ...k.state, power: k.livePower() })
    }
    raf = requestAnimationFrame(loop)
    const keyboard = new DevKeyboard(
      (input) => {
        const c = controller.current
        if (c.state !== 'ready') return
        if (fire(input, { power: null, arcDeg: input.arcDeg, yawDeg: input.yawDeg })) c.suspend()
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
  }, [isDev, handleFrame, fire])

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
          {lastShot.power !== null && <span>파워 {Math.round(lastShot.power * 100)}%</span>}
          <span>
            아치 {lastShot.arcDeg >= 0 ? '+' : ''}
            {lastShot.arcDeg.toFixed(0)}° (발사각 {lastShot.pitchDeg.toFixed(0)}°)
          </span>
          <span>
            좌우 {lastShot.yawDeg >= 0 ? '+' : ''}
            {lastShot.yawDeg.toFixed(1)}°
          </span>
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
                ? '🏀 공을 잡았습니다 — 팔을 뻗으며 손가락을 떼세요'
                : '✋ 엄지와 검지를 붙여 공을 잡으세요'}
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
