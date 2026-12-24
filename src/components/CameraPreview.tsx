import { useEffect, useRef } from 'react'
import { drawOverlay } from '../tracking/drawOverlay'
import type { ShootingHand } from '../tracking/landmarks'
import type { WebcamSession } from '../tracking/webcamSession'

interface Props {
  session: WebcamSession
  hand: ShootingHand
  showVideo?: boolean
  showSkeleton: boolean
  /** returns whether the ball is currently held (colors the finger link) */
  isPinched: () => boolean
  className?: string
}

/** Mirrored webcam preview with landmark overlay, redrawn on every processed frame. */
export function CameraPreview({ session, hand, showVideo = true, showSkeleton, isPinched, className }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const opts = useRef({ hand, showVideo, showSkeleton, isPinched })
  useEffect(() => {
    opts.current = { hand, showVideo, showSkeleton, isPinched }
  }, [hand, showVideo, showSkeleton, isPinched])

  useEffect(
    () =>
      session.subscribe((u) => {
        const c = canvasRef.current
        if (!c) return
        const o = opts.current
        drawOverlay(c, u, { hand: o.hand, showVideo: o.showVideo, showSkeleton: o.showSkeleton, pinched: o.isPinched() })
      }),
    [session],
  )

  return <canvas ref={canvasRef} className={className} aria-label="웹캠 미리보기" />
}
