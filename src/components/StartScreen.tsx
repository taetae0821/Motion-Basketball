import type { AssistName } from '../game/physics'
import { STAGES } from '../game/challenge'
import type { Settings } from '../settings'

interface Props {
  settings: Settings
  onChange: (s: Settings) => void
  onStart: () => void
  onCalibrate: () => void
}

const ASSIST_LABEL: Record<AssistName, string> = {
  easy: '쉬움',
  normal: '보통',
  hard: '어려움',
  off: '없음(실제 물리)',
}

export function StartScreen({ settings, onChange, onStart, onCalibrate }: Props) {
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v })
  const isDev = settings.inputMode === 'dev'
  return (
    <div className="screen start">
      <header className="hero">
        <h1>
          🏀 모션 농구 챌린지
        </h1>
        <p>웹캠으로 팔과 손가락 동작을 인식해 1인칭 3D 코트에서 슛을 던지세요.</p>
      </header>

      <div className="start-grid">
        <section className="card">
          <h2>게임 시작</h2>
          <p className="muted">
            총 {STAGES.length}단계 · 단계마다 {STAGES[0].required}골을 넣으면 다음 단계로 넘어가고 골대가 멀어집니다 (
            {STAGES[0].distance}m → {STAGES[STAGES.length - 1].distance}m).
          </p>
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
          <label className="field">
            <span>입력 방식</span>
            <div className="seg">
              <button className={!isDev ? 'on' : ''} onClick={() => set('inputMode', 'camera')}>
                웹캠 모션
              </button>
              <button className={isDev ? 'on' : ''} onClick={() => set('inputMode', 'dev')}>
                개발용(마우스·키보드)
              </button>
            </div>
          </label>
          <label className="field">
            <span>슛하는 손</span>
            <div className="seg">
              <button className={settings.hand === 'right' ? 'on' : ''} onClick={() => set('hand', 'right')}>
                오른손
              </button>
              <button className={settings.hand === 'left' ? 'on' : ''} onClick={() => set('hand', 'left')}>
                왼손
              </button>
            </div>
          </label>
          <label className="field">
            <span>슛 보정</span>
            <div className="seg">
              {(Object.keys(ASSIST_LABEL) as AssistName[]).map((k) => (
                <button key={k} className={settings.assist === k ? 'on' : ''} onClick={() => set('assist', k)}>
                  {ASSIST_LABEL[k]}
                </button>
              ))}
            </div>
          </label>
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
        </section>

        <section className="card wide">
          <h2>조작 방법</h2>
          <div className="howto">
            <div>
              <h3>웹캠 모션</h3>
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
              </ol>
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
