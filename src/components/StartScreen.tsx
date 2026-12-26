import type { AssistName } from '../game/physics'
import { STAGES } from '../game/challenge'
import { WIN_SCORE, type CpuLevel } from '../game/oneOnOne'
import { offHandName, type Settings } from '../settings'

interface Props {
  settings: Settings
  onChange: (s: Settings) => void
  onStart: () => void
  onCalibrate: () => void
}

const CPU_LABEL: Record<CpuLevel, string> = { easy: '쉬움', normal: '보통', hard: '어려움' }

const ASSIST_LABEL: Record<AssistName, string> = {
  easy: '쉬움',
  normal: '보통',
  hard: '어려움',
  off: '없음(실제 물리)',
}

export function StartScreen({ settings, onChange, onStart, onCalibrate }: Props) {
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v })
  const isDev = settings.inputMode === 'dev'
  const snap = settings.trigger === 'snap'
  const offHand = offHandName(settings)
  const one = settings.mode === 'oneOnOne'
  return (
    <div className="screen start">
      <header className="hero">
        <div className="hero-kicker">LIVE · 웹캠 모션 농구</div>
        <h1>
          Motion
          <span>Basketball</span>
        </h1>
        <p>🏀 모션 농구 챌린지 — 웹캠으로 손목·팔 동작을 인식해 1인칭 3D 코트에서 슛을 던지세요.</p>
      </header>

      <div className="start-grid">
        <section className="card">
          <h2>게임 시작</h2>
          <div className="field">
            <span>게임 모드</span>
            <div className="seg">
              <button className={!one ? 'on' : ''} onClick={() => set('mode', 'challenge')}>
                챌린지
              </button>
              <button className={one ? 'on' : ''} onClick={() => set('mode', 'oneOnOne')}>
                1대1 (vs 컴퓨터)
              </button>
            </div>
          </div>
          {one ? (
            <>
              <div className="field">
                <span>상대 실력</span>
                <div className="seg">
                  {(Object.keys(CPU_LABEL) as CpuLevel[]).map((k) => (
                    <button key={k} className={settings.cpuLevel === k ? 'on' : ''} onClick={() => set('cpuLevel', k)}>
                      {CPU_LABEL[k]}
                    </button>
                  ))}
                </div>
              </div>
              <p className="muted">
                컴퓨터와 공격·수비를 번갈아 하며 먼저 {WIN_SCORE}점을 내면 승리. 3점 라인(6.75m) 밖은 2점, 안은 1점.
                공격은 드리블로 움직여 수비를 제치고 슛, 수비는 좌우로 막고 두 손으로 견제합니다.
              </p>
            </>
          ) : (
            <p className="muted">
              총 {STAGES.length}단계 · 단계마다 {STAGES[0].required}골을 넣으면 다음 단계로 넘어가고 골대가 멀어집니다 (
              {STAGES[0].distance}m → {STAGES[STAGES.length - 1].distance}m).
            </p>
          )}
          <div className="row gap">
            <button className="primary big" onClick={onStart}>
              {isDev ? '개발용 모드로 시작' : '게임 시작'}
            </button>
            {!isDev && (
              <button className="big" onClick={onCalibrate}>
                카메라 보정
              </button>
            )}
          </div>
        </section>

        <section className="card">
          <h2>카메라 · 게임 설정</h2>
          <div className="field">
            <span>입력 방식</span>
            <div className="seg">
              <button className={!isDev ? 'on' : ''} onClick={() => set('inputMode', 'camera')}>
                웹캠 모션
              </button>
              <button className={isDev ? 'on' : ''} onClick={() => set('inputMode', 'dev')}>
                개발용(마우스·키보드)
              </button>
            </div>
          </div>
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
            슛할 때 {offHand} 받치기 필수 (떨어져 있으면 옆으로 빠짐)
          </label>
          <div className="field">
            <span>슛 보정</span>
            <div className="seg">
              {(Object.keys(ASSIST_LABEL) as AssistName[]).map((k) => (
                <button key={k} className={settings.assist === k ? 'on' : ''} onClick={() => set('assist', k)}>
                  {ASSIST_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
          <p className="muted small">
            단일 웹캠으로는 실제 힘과 깊이를 정확히 잴 수 없어서, 이상적인 슛에 가까운 동작을 골대 쪽으로 끌어당겨
            줍니다. 너무 약하거나 강하거나 옆으로 벗어난 동작은 보정해도 빗나갑니다.
          </p>
          <label className="check">
            <input type="checkbox" checked={settings.showPreview} onChange={(e) => set('showPreview', e.target.checked)} />
            플레이 중 웹캠 미리보기 표시
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.showSkeleton}
              onChange={(e) => set('showSkeleton', e.target.checked)}
            />
            관절·손가락 표시
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.showHands} onChange={(e) => set('showHands', e.target.checked)} />
            게임 화면에 가상 손 표시 (내 손 동작을 그대로 따라 움직임)
          </label>
        </section>

        <section className="card wide">
          <h2>조작 방법</h2>
          {one && (
            <div className="howto one-howto">
              <div>
                <h3>1대1 공격</h3>
                <ol>
                  <li>
                    <b>드리블</b>: 슛하는 손을 허리 높이에서 위아래로 튕기듯 움직입니다. 한 번 튕길 때마다 골대 쪽으로 한 걸음
                    나아갑니다.
                  </li>
                  <li>
                    <b>좌우 이동</b>: 드리블하면서 카메라 앞에서 옆으로 걸으면 코트에서도 옆으로 움직입니다. 드리블을 멈추면
                    움직일 수 없어요.
                  </li>
                  <li>수비(빨간 선수)가 정면에 있으면 앞으로 못 나갑니다. 빠르게 옆으로 빠져 제치세요.</li>
                  <li>
                    <b>슛</b>: 공을 들어 올려(드리블 끝) 평소처럼 슛. 수비가 가까이 붙어 있으면 슛이 흔들리고 블락당할 수
                    있습니다. 공격 시간은 12초.
                  </li>
                </ol>
              </div>
              <div>
                <h3>1대1 수비</h3>
                <ol>
                  <li>화면이 상대 쪽으로 돌아갑니다. 좌우로 걸어 상대 정면을 지키면 돌파를 막습니다.</li>
                  <li>
                    상대가 공을 머리 위로 들면(“슛한다!”) <b>두 손을 머리 위로</b> 드세요. 정면에서 두 손을 들수록 상대 슛
                    성공률이 떨어지고 블락할 수 있습니다.
                  </li>
                  <li>
                    <b>C</b>: 지금 선 위치를 코트 가운데로 맞추기. 카메라에 허리까지 보이게 서면 드리블 인식이 잘 됩니다.
                  </li>
                </ol>
              </div>
            </div>
          )}
          <div className="howto">
            <div>
              <h3>웹캠 모션</h3>
              {snap ? (
                <ol>
                  <li>노트북에서 1.5~2m 떨어져 상체와 양팔 전체가 화면에 보이게 섭니다.</li>
                  <li>
                    <b>슛하는 손을 머리 위로 올리면</b> 공을 잡습니다. 손바닥이 카메라에 보이게 하고, 손목을 뒤로 살짝
                    젖혀 둡니다.
                  </li>
                  <li>
                    <b>머리 위에서 손목을 앞으로 탁 꺾으면</b> 슛! 팔 동작은 무시하고 손목만 봅니다. 손목을 꺾는
                    속도로 파워를 정해요: 평소 속도면 딱 맞고, 더 빠르면 길게, 느리면 짧게 갑니다. 머리 아래에서 꺾으면
                    슛이 되지 않습니다.
                  </li>
                  {settings.offHandAim ? (
                    <li>
                      <b>{offHand}을 들어</b> 좌우로 움직이면 슛 방향, 위아래로 움직이면 아치가 바뀝니다. 화면 왼쪽 아래
                      조준판에서 확인하세요. {offHand}을 내리면 정면·기본 아치로 던집니다.
                    </li>
                  ) : (
                    <li>방향과 아치는 정면·기본값으로 고정됩니다.</li>
                  )}
                  {settings.guideRequired && (
                    <li>
                      조준을 맞춘 뒤 <b>{offHand}을 공(오른손 옆)에 붙이면</b> 조준이 고정됩니다. 슛하는 순간 {offHand}이
                      떨어져 있으면 공이 옆으로 빠집니다.
                    </li>
                  )}
                  <li>
                    <b>카메라 보정 › 손목 학습</b>에서 내 스냅을 기록하면 내 동작에 맞게 판정 기준과 힘이 맞춰집니다.
                  </li>
                </ol>
              ) : (
                <ol>
                  <li>노트북에서 1.5~2m 떨어져 상체와 슛하는 팔 전체가 화면에 보이게 섭니다.</li>
                  <li>
                    <b>엄지와 검지를 붙이면</b> 공을 잡습니다. (미리보기의 손가락 선이 주황색으로 바뀜)
                  </li>
                  <li>
                    공을 잡은 채 팔꿈치를 굽혀 공을 머리 옆으로 가져온 뒤, <b>팔을 위·앞으로 쭉 펴면서</b>
                  </li>
                  <li>
                    <b>엄지와 검지를 떼면</b> 슛! 손목이 빠를수록 멀리, 팔을 높이 뻗을수록 높은 아치로, 옆으로 휘두르면
                    옆으로 날아갑니다.
                  </li>
                  <li>팔을 끝까지 펴지 않고 던지면 힘이 줄어듭니다.</li>
                  {settings.offHandAim && (
                    <li>
                      <b>{offHand}을 들어</b> 좌우·위아래로 움직이면 슛 방향과 아치를 조절할 수 있습니다.
                    </li>
                  )}
                </ol>
              )}
            </div>
            <div>
              <h3>개발용 입력 (웹캠 없이)</h3>
              <ul>
                <li>
                  <b>마우스</b>: 화면 아래쪽에서 누른 채(=잡기) 위로 드래그한 뒤 놓으면(=손가락 떼기) 슛. 빠르게 드래그할수록
                  강하고, 높이 올릴수록 아치가 높아집니다. 좌우로 드래그하면 옆으로 휩니다.
                </li>
                <li>
                  <b>키보드</b>: Space를 누르고 있으면 파워 게이지가 오르내리고, 떼면 슛. ←/→ 좌우, ↑/↓ 아치.
                </li>
                <li>
                  <b>P</b> 또는 <b>Esc</b>: 일시정지 · <b>R</b>: 재시작
                </li>
              </ul>
            </div>
          </div>
          <p className="muted small">🔒 카메라 영상은 이 브라우저 안에서만 처리되며 어디에도 저장되거나 전송되지 않습니다.</p>
        </section>
      </div>
    </div>
  )
}
