export interface Vec2 {
  x: number
  y: number
}

export interface Vec3 {
  x: number
  y: number
  z: number
}

export const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v))

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

export const DEG = Math.PI / 180

export const dist2 = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y)

export const dist3 = (a: Vec3, b: Vec3): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

/** Angle (degrees, 0..180) at vertex b formed by points a-b-c. 2D or 3D (z defaults to 0). */
export function angleAt(
  a: Vec2 & { z?: number },
  b: Vec2 & { z?: number },
  c: Vec2 & { z?: number },
): number {
  const ux = a.x - b.x
  const uy = a.y - b.y
  const uz = (a.z ?? 0) - (b.z ?? 0)
  const vx = c.x - b.x
  const vy = c.y - b.y
  const vz = (c.z ?? 0) - (b.z ?? 0)
  const lu = Math.hypot(ux, uy, uz)
  const lv = Math.hypot(vx, vy, vz)
  if (lu < 1e-9 || lv < 1e-9) return 0
  const cos = clamp((ux * vx + uy * vy + uz * vz) / (lu * lv), -1, 1)
  return Math.acos(cos) / DEG
}

/** Least-squares slope of y over x. Returns 0 when fewer than 2 points or degenerate. */
export function regressionSlope(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return 0
  let mx = 0
  let my = 0
  for (let i = 0; i < n; i++) {
    mx += xs[i]
    my += ys[i]
  }
  mx /= n
  my /= n
  let num = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx
    num += dx * (ys[i] - my)
    den += dx * dx
  }
  return den < 1e-12 ? 0 : num / den
}
