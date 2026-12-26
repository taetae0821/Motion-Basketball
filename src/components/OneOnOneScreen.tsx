import { useCallback, useEffect, useRef, useState } from 'react'
import { GameEngine, type ShotResult } from '../game/GameEngine'
import { ASSIST_LEVELS } from '../game/physics'
import {
  OneOnOneGame,
  START_Z,
  THREE_POINT_DIST,
  type FrameInput,
  type GameEvent,
  type OneOnOnePhase,
  type Possession,
} from '../game/oneOnOne'
import { DevCourtKeys, DevKeyboard, DevMouseInput } from '../input/devInput'
import { clamp } from '../lib/vec'
import { controllerOptions, DEV_CALIBRATION, offHandName, useSessionStatus, type Settings } from '../settings'
import { DribbleDetector, handsUp } from '../tracking/dribble'
import { GUIDE_MISS_MESSAGE, ShotController, type TrackingFrame } from '../tracking/shotController'
import type { WebcamSession } from '../tracking/webcamSession'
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

interface View {
  phase: OneOnOnePhase
  possession: Possession
  score: { player: number; cpu: number }
  shotClock: number
  distance: number
  dribbling: boolean
  pickedUp: boolean
  handsUp: number
  open: boolean
  winScore: number
}

/** court meters per shoulder width of sideways body movement */
const BODY_TO_COURT = 1.2
const DEV_OPTIONS = { trigger: 'pinch', offHandAim: false } as const
const LEVEL_LABEL = { easy: '쉬움', normal: '보통', hard: '어려움' } as const

export function OneOnOneScreen({ session, settings, onChange, onExit }: Props) {
  const isDev = settings.inputMode === 'dev'
  const containerRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<GameEngine | null>(null)
  const gameRef = useRef(new OneOnOneGame(settings.cpuLevel))
  const controller = useRef(
    new ShotController(isDev ? DEV_CALIBRATION : settings.calibration, isDev ? DEV_OPTIONS : controllerOptions(settings)),
  )
  const dribbler = useRef(new DribbleDetector())
  const settingsRef = useRef(settings)
  /** latest body measures from the input (webcam or dev keys) */
  const input = useRef({ bodyX: null as number | null, neutral: null as number | null, dribbles: 0, handsUp: 0 })
  const pausedRef = useRef(false)
  const [paused, setPaused] = useState(false)
  const [view, setView] = useState<View | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const fbId = useRef(0)
  const lastSay = useRef<Record<string, number>>({})
  const { status } = useSessionStatus(session)

  const say = useCallback((text: string, kind: Feedback['kind'] = 'info', key?: string, minGapMs = 0) => {
    if (key) {
      const now = performance.now()
      if (now - (lastSay.current[key] ?? -Infinity) < minGapMs) return
      lastSay.current[key] = now
    }
    setFeedback({ id: ++fbId.current, text, kind })
  }, [])

  useEffect(() => {
    if (!feedback) return
    const t = window.setTimeout(() => setFeedback((f) => (f?.id === feedback.id ? null : f)), feedback.kind === 'big' ? 2200 : 1600)
    return () => window.clearTimeout(t)
  }, [feedback])

  useEffect(() => {
    settingsRef.current = settings
    session.setHand(settings.hand)
    const c = controller.current
    c.calibration = { ...(settings.inputMode === 'dev' ? DEV_CALIBRATION : settings.calibration) }
    c.setOptions(settings.inputMode === 'dev' ? DEV_OPTIONS : controllerOptions(settings))
    engineRef.current?.setHandSide(settings.hand === 'right' ? 1 : -1)
  }, [settings, session])

  /** Game events → engine + messages. */
  const handleEvents = useCallback(
    (events: GameEvent[]) => {
      const engine = engineRef.current
      const c = controller.current
      for (const e of events) {
        switch (e.type) {
          case 'possession':
            engine?.resetBall()
            engine?.setBallVisible(true)
            dribbler.current.reset()
            if (e.who === 'player') {
              c.reset()
              engine?.setPhase('ready')
              say('🏀 공격! 드리블하며 움직이고, 공을 들어 올려 슛', 'big')
            } else {
              c.suspend()
              say('🛡️ 수비! 좌우로 움직여 막고, 슛할 때 두 손을 드세요', 'big')
            }
            break
          case 'dribble':
            engine?.dribble()
            break
          case 'cutOff':
            say('수비에 막혔어요 — 옆으로 움직여 제치세요', 'info', 'cutOff', 1500)
            break
          case 'pickedUp':
            say('드리블 끝 — 이제 슛!', 'info')
            break
          case 'shotClock':
            c.suspend()
            engine?.setBallVisible(false)
            say('⏱️ 공격 시간 초과! 공격권이 넘어갑니다', 'bad')
            break
          case 'cpuWindup':
            say('✋ 슛한다! 두 손 들어!', 'bad')
            break
          case 'cpuShoot':
            engine?.shootNpc(e.plan.from, e.plan.vel)
            break
          case 'score':
            say(e.who === 'player' ? `골인! +${e.points}` : `상대 득점 +${e.points}`, e.who === 'player' ? 'good' : 'bad')
            break
          case 'miss':
            if (e.blocked) say(e.who === 'player' ? '🚫 블락당했습니다!' : '🙌 블락! 막아냈습니다!', e.who === 'player' ? 'bad' : 'good')
            else say(e.who === 'player' ? '실패' : '수비 성공! 상대 슛 실패', e.who === 'player' ? 'bad' : 'good')
            break
          case 'gameOver':
            c.suspend()
            say(e.winner === 'player' ? '🏆 승리!' : '패배…', e.winner === 'player' ? 'big' : 'bad')
            break
        }
      }
    },
    [say],
  )

  const onShotResolved = useCallback(
    (r: ShotResult) => {
      engineRef.current?.setBallVisible(false)
      handleEvents(gameRef.current.resolveShot(r.made))
    },
    [handleEvents],
  )
  const onShotResolvedRef = useRef(onShotResolved)
  useEffect(() => {
    onShotResolvedRef.current = onShotResolved
  }, [onShotResolved])

  /** Shooting-hand frame → shot controller (pick-up / release). */
  const handleFrame = useCallback(
    (frame: TrackingFrame) => {
      const engine = engineRef.current
      const game = gameRef.current
      if (!engine) return
      engine.setHandSample(frame.arm)
      if (pausedRef.current) return
      for (const e of controller.current.update(frame)) {
        if (e.type === 'grab') engine.setPhase('held')
        else if (e.type === 'cancel') {
          engine.setPhase('ready')
          if (e.message && game.phase === 'offense') say(e.message, 'info')
        } else if (e.type === 'hint') say(e.message, 'info', 'hint', 1200)
        else if (e.type === 'release') {
          const plan = game.playerShoots()
          if (!plan) {
            controller.current.armNext()
            continue
          }
          const s = e.shot
          engine.shoot(
            {
              speed: s.speed * plan.speedMul,
              powerRatio: s.powerRatio !== undefined ? s.powerRatio * plan.speedMul : undefined,
              arcDeg: s.arcDeg,
              yawDeg: s.yawDeg + plan.yawNoise,
              extraYawDeg: s.extraYawDeg,
            },
            ASSIST_LEVELS[plan.contest > 0.3 ? 'hard' : settingsRef.current.assist],
          )
          if (s.guideMissed) say(GUIDE_MISS_MESSAGE, 'bad')
          else if (plan.contest > 0.5 && !plan.blocked) say('수비가 붙어 있어 슛이 흔들렸어요', 'info')
        }
      }
    },
    [say],
  )

  // engine + game loop
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const engine = new GameEngine(el, { onShotResolved: (r) => onShotResolvedRef.current(r) })
    engineRef.current = engine
    engine.setHandSide(settingsRef.current.hand === 'right' ? 1 : -1)
    engine.setCourtPos(0, START_Z)
    engine.setLook('hoop', true)
    handleEvents(gameRef.current.start())

    let raf = 0
    let last = performance.now()
    let lastUi = 0
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min((now - last) / 1000, 0.1)
      last = now
      if (pausedRef.current) return
      const game = gameRef.current
      const inp = input.current
      const offense = game.phase === 'offense' || game.phase === 'playerShot'
      const body = inp.bodyX === null ? null : inp.bodyX - (inp.neutral ?? 0)
      // on defense the camera faces the attacker, so the player's right is the court's left
      const targetX = body === null ? null : clamp(body * BODY_TO_COURT * (offense ? 1 : -1), -4, 4)
      const dribbling = dribbler.current.isActive(now)
      const frame: FrameInput = {
        targetX,
        dribbles: inp.dribbles,
        dribbling,
        handsUp: inp.handsUp,
        holding: controller.current.state === 'holding',
      }
      inp.dribbles = 0
      handleEvents(game.update(dt, frame))

      // sync the 3D view
      engine.setCourtPos(game.player.x, game.player.z)
      const cpu = game.cpu
      const t = now / 1000
      if (game.possession === 'player') {
        engine.setOpponent({ x: cpu.x, z: cpu.z, faceX: game.player.x, faceZ: game.player.z, armsUp: game.cpuArmsUp, ghost: true })
        engine.setNpcBall(null)
        engine.setLook('hoop')
      } else {
        const windup = game.phase === 'cpuWindup' ? game.windup : 0
        engine.setOpponent({ x: cpu.x, z: cpu.z, faceX: 0, faceZ: 0, armsUp: false, windup })
        if (game.phase === 'defense') {
          const k = (t % 0.5) / 0.5
          engine.setNpcBall({ x: cpu.x + 0.32, y: 0.12 + 0.85 * Math.abs(Math.cos(k * Math.PI)), z: cpu.z - 0.35 })
        } else if (game.phase === 'cpuWindup') {
          engine.setNpcBall({ x: cpu.x, y: 1.9 + 0.45 * windup, z: cpu.z - 0.15 })
        } else engine.setNpcBall(null)
        engine.setLook(game.phase === 'cpuShot' ? 'hoop' : { x: cpu.x, y: 1.3, z: cpu.z })
      }

      if (now - lastUi > 100) {
        lastUi = now
        setView({
          phase: game.phase,
          possession: game.possession,
          score: { ...game.score },
          shotClock: game.shotClock,
          distance: Math.hypot(game.player.x, game.player.z),
          dribbling,
          pickedUp: game.pickedUp,
          handsUp: inp.handsUp,
          open: Math.abs(game.player.x - cpu.x) > 0.65 || cpu.z > game.player.z,
          winScore: game.winScore,
        })
      }
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      engine.dispose()
      engineRef.current = null
    }
  }, [handleEvents])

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
      const f = u.analysis.frame
      const inp = input.current
      if (f.bodyX != null) {
        inp.bodyX = inp.bodyX === null ? f.bodyX : inp.bodyX + (f.bodyX - inp.bodyX) * 0.35
        if (inp.neutral === null) inp.neutral = f.bodyX
      }
      if (dribbler.current.update(f.wristY ?? null, f.t)) inp.dribbles++
      inp.handsUp = handsUp(f.arm, f.offArm ?? null)
      handleFrame(f)
      updateHands(trackedHandPoses(u, handView()))
      const now = performance.now()
      if (now - lastUi > 150) {
        lastUi = now
        setProblem((p) => (p === u.analysis.problem ? p : u.analysis.problem))
      }
    })
  }, [isDev, session, handleFrame, handView, updateHands])

  // dev input: mouse drag shoots, A/D move, W dribble, H hands up, Space charge shot
  useEffect(() => {
    if (!isDev || !containerRef.current) return
    const mouse = new DevMouseInput(containerRef.current)
    const keys = new DevCourtKeys()
    const keyboard = new DevKeyboard(
      (shot) => {
        const plan = gameRef.current.playerShoots()
        if (!plan) return
        controller.current.suspend()
        engineRef.current?.shoot(
          { speed: shot.speed * plan.speedMul, arcDeg: shot.arcDeg, yawDeg: shot.yawDeg + plan.yawNoise },
          ASSIST_LEVELS[plan.contest > 0.3 ? 'hard' : settingsRef.current.assist],
        )
      },
      () => {},
    )
    let raf = 0
    let last = performance.now()
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min((now - last) / 1000, 0.1)
      last = now
      const inp = input.current
      const n = keys.step(dt)
      for (let i = 0; i < n; i++) {
        dribbler.current.lastDribble = now
        inp.dribbles++
      }
      inp.bodyX = keys.bodyX
      inp.neutral = 0
      inp.handsUp = keys.hands ? 1 : 0
      handleFrame(mouse.frame(now))
      {
        const { nx, ny } = mouse.pointer
        updateHands(devHandPose(nx, ny, settingsRef.current.hand, mouse.isDown, handView()))
      }
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      mouse.dispose()
      keys.dispose()
      keyboard.dispose()
    }
  }, [isDev, handleFrame, handView, updateHands])

  const togglePause = useCallback(() => {
    const next = !pausedRef.current
    pausedRef.current = next
    setPaused(next)
    engineRef.current?.setPaused(next)
  }, [])

  const restart = useCallback(() => {
    pausedRef.current = false
    setPaused(false)
    const engine = engineRef.current
    engine?.setPaused(false)
    gameRef.current = new OneOnOneGame(settingsRef.current.cpuLevel)
    input.current.neutral = null
    handleEvents(gameRef.current.start())
  }, [handleEvents])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyP' || e.code === 'Escape') togglePause()
      else if (e.code === 'KeyR') restart()
      else if (e.code === 'KeyC') input.current.neutral = input.current.bodyX
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePause, restart])

  const isPinched = useCallback(() => controller.current.state === 'holding', [])
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v })
  const offense = view?.possession === 'player'
  const over = view?.phase === 'over'
  const winner = view && view.score.player >= view.winScore ? 'player' : 'cpu'

  let status1 = '준비 중…'
  if (!isDev && status !== 'running') status1 = '카메라 준비 중…'
  else if (!isDev && problem) status1 = `⚠️ ${problem}`
  else if (view) {
    if (view.phase === 'offense') {
      if (view.pickedUp) status1 = '🏀 공을 잡았습니다 — 슛하세요!'
      else if (!view.dribbling) status1 = '⛹️ 손을 허리 높이에서 위아래로 튕겨 드리블하세요 (드리블 중에만 움직일 수 있어요)'
      else status1 = view.open ? '✅ 노마크! 공을 들어 올려 슛하세요' : '드리블 중 — 좌우로 움직여 수비를 제치세요'
    } else if (view.phase === 'defense') status1 = '🛡️ 좌우로 움직여 상대 정면을 지키세요'
    else if (view.phase === 'cpuWindup') status1 = '✋ 두 손을 드세요!'
    else if (view.phase === 'between') status1 = '공격권 교대…'
    else if (view.phase === 'playerShot' || view.phase === 'cpuShot') status1 = '…'
  }

  return (
    <div className="screen play">
      <div className="game-view" ref={containerRef} />

      <div className="hud top">
        <div className="hud-box score-box">
          <div className="hud-label">나</div>
          <div className="hud-value">{view?.score.player ?? 0}</div>
        </div>
        <div className="hud-box score-box">
          <div className="hud-label">CPU ({LEVEL_LABEL[settings.cpuLevel]})</div>
          <div className="hud-value">{view?.score.cpu ?? 0}</div>
        </div>
        <div className="hud-box">
          <div className="hud-label">{offense ? '공격' : '수비'}</div>
          <div className="hud-value">{offense ? `${Math.max(0, Math.ceil(view?.shotClock ?? 0))}초` : '🛡️'}</div>
          <div className="hud-sub">{view?.winScore ?? 7}점 선승</div>
        </div>
        {offense && view && (
          <div className="hud-box">
            <div className="hud-label">거리</div>
            <div className="hud-value">{view.distance.toFixed(1)}m</div>
            <div className="hud-sub">{view.distance >= THREE_POINT_DIST ? '2점슛' : '1점슛'}</div>
          </div>
        )}
        <div className="hud-actions">
          <button onClick={togglePause}>{paused ? '▶ 계속' : '⏸ 일시정지'}</button>
          <button onClick={restart}>↻ 재시작</button>
          <button onClick={onExit}>메뉴</button>
        </div>
      </div>

      {isDev ? (
        <div className="hud dev-help">
          <b>개발용 1대1</b> A/D 이동 · W 드리블 · 마우스 아래→위 드래그 또는 Space 슛 · H(누르고 있기) 두 손 들기
        </div>
      ) : (
        <div className={`hud track-status ${problem ? 'warn' : view?.dribbling || view?.pickedUp ? 'hold' : 'ok'}`}>
          {status1}
        </div>
      )}
      {isDev && <div className="hud track-status ok one-status">{status1}</div>}

      {view && view.phase === 'cpuWindup' && (
        <div className={`hud hands-meter ${view.handsUp >= 1 ? 'on' : ''}`}>
          {view.handsUp >= 1 ? '🙌 견제 중!' : view.handsUp > 0 ? '✋ 한 손 더!' : '✋✋ 손을 드세요'}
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
            {over && view && (
              <>
                <h2>{winner === 'player' ? '🏆 승리!' : '패배'}</h2>
                <p>
                  최종 점수 나 <b>{view.score.player}</b> : <b>{view.score.cpu}</b> CPU
                </p>
                <button className="primary big" onClick={restart}>
                  다시 하기
                </button>
              </>
            )}
            <button onClick={onExit}>메뉴로</button>
          </div>
        </div>
      )}
      {!isDev && <div className="hud recenter-hint">C: 지금 선 위치를 가운데로 · {offHandName(settings)} 조준 {settings.offHandAim ? '켬' : '끔'}</div>}
    </div>
  )
}
