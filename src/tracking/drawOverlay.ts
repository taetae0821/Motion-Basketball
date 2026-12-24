import { ARM_CONNECTIONS, armIndices, type LM, type ShootingHand } from './landmarks'
import { HAND } from './pinch'
import type { VisionUpdate } from './webcamSession'

export interface OverlayOptions {
  hand: ShootingHand
  showVideo: boolean
  showSkeleton: boolean
  /** current pinch state, to color the finger link */
  pinched: boolean
}

const HAND_LINKS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
]

/** Draws the mirrored camera image (selfie view) plus arm / hand landmarks. */
export function drawOverlay(canvas: HTMLCanvasElement, u: VisionUpdate, opts: OverlayOptions) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const { video, result, analysis } = u
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (canvas.width !== vw || canvas.height !== vh) {
    canvas.width = vw
    canvas.height = vh
  }
  const w = canvas.width
  const h = canvas.height
  ctx.save()
  ctx.clearRect(0, 0, w, h)
  if (opts.showVideo) {
    ctx.translate(w, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(video, 0, 0, w, h)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  } else {
    ctx.fillStyle = '#111'
    ctx.fillRect(0, 0, w, h)
  }
  if (!opts.showSkeleton) {
    ctx.restore()
    return
  }
  // landmarks are in raw (unmirrored) image coordinates → mirror x
  const px = (p: LM) => (1 - p.x) * w
  const py = (p: LM) => p.y * h
  const lw = Math.max(2, w / 260)

  const pose = result.pose
  if (pose) {
    const sel = armIndices(opts.hand)
    const active = new Set<number>([sel.shoulder, sel.elbow, sel.wrist])
    for (const [a, b] of ARM_CONNECTIONS) {
      const on = active.has(a) && active.has(b)
      ctx.strokeStyle = on ? (analysis.arm.ok ? '#4ade80' : '#facc15') : 'rgba(255,255,255,0.45)'
      ctx.lineWidth = on ? lw * 2 : lw
      ctx.beginPath()
      ctx.moveTo(px(pose[a]), py(pose[a]))
      ctx.lineTo(px(pose[b]), py(pose[b]))
      ctx.stroke()
    }
    for (const i of [11, 12, 13, 14, 15, 16]) {
      const p = pose[i]
      const vis = p.visibility ?? 1
      ctx.fillStyle = vis < 0.5 ? '#ef4444' : active.has(i) ? '#22c55e' : '#e5e7eb'
      ctx.beginPath()
      ctx.arc(px(p), py(p), active.has(i) ? lw * 3 : lw * 2, 0, Math.PI * 2)
      ctx.fill()
    }
    if (analysis.arm.sample) {
      const e = pose[sel.elbow]
      ctx.font = `${Math.round(h / 22)}px system-ui, sans-serif`
      ctx.fillStyle = '#fff'
      ctx.strokeStyle = '#000'
      ctx.lineWidth = 4
      const label = `${Math.round(analysis.arm.sample.elbowAngle)}°`
      ctx.strokeText(label, px(e) + 10, py(e))
      ctx.fillText(label, px(e) + 10, py(e))
    }
  }

  result.hands.forEach((hand, idx) => {
    const mine = idx === analysis.handIndex
    ctx.strokeStyle = mine ? 'rgba(96,165,250,0.9)' : 'rgba(255,255,255,0.3)'
    ctx.lineWidth = lw
    for (const [a, b] of HAND_LINKS) {
      ctx.beginPath()
      ctx.moveTo(px(hand[a]), py(hand[a]))
      ctx.lineTo(px(hand[b]), py(hand[b]))
      ctx.stroke()
    }
    if (mine) {
      const t = hand[HAND.THUMB_TIP]
      const i = hand[HAND.INDEX_TIP]
      ctx.strokeStyle = opts.pinched ? '#f97316' : '#60a5fa'
      ctx.lineWidth = lw * 2.5
      ctx.beginPath()
      ctx.moveTo(px(t), py(t))
      ctx.lineTo(px(i), py(i))
      ctx.stroke()
      for (const p of [t, i]) {
        ctx.fillStyle = opts.pinched ? '#f97316' : '#60a5fa'
        ctx.beginPath()
        ctx.arc(px(p), py(p), lw * 3, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  })
  ctx.restore()
}
