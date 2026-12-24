import { useSessionStatus } from '../settings'
import type { WebcamSession } from '../tracking/webcamSession'

/** Loading / error panel for the webcam session (Korean guidance + retry). */
export function CameraStatus({ session, onDevMode }: { session: WebcamSession; onDevMode?: () => void }) {
  const { status, progress, error } = useSessionStatus(session)
  if (status === 'running') return null
  return (
    <div className="camera-status" role="status">
      {status === 'idle' && (
        <>
          <p>카메라를 시작하면 브라우저가 카메라 권한을 요청합니다.</p>
          <button className="primary" onClick={() => session.start()}>
            카메라 시작
          </button>
        </>
      )}
      {status === 'loading' && (
        <>
          <div className="spinner" />
          <p>{progress || '준비 중…'}</p>
          <p className="muted small">처음 실행 시 인식 모델(약 13MB)을 불러오는 데 시간이 걸릴 수 있습니다.</p>
        </>
      )}
      {status === 'error' && error && (
        <>
          <p className="error">⚠️ {error.message}</p>
          {error.detail && <p className="muted small">상세: {error.detail}</p>}
          <div className="row gap center">
            <button className="primary" onClick={() => session.start()}>
              다시 시도
            </button>
            {onDevMode && <button onClick={onDevMode}>개발용 입력으로 플레이</button>}
          </div>
        </>
      )}
    </div>
  )
}
