// No DOM, so `npm run test:gamepad` checks it.

export interface NavRect {
  x: number
  y: number
  width: number
  height: number
}

export type NavDirection = 'up' | 'down' | 'left' | 'right'

/** -1 when nothing lies that way. The sideways offset weighs three times, so down in a column stays in it. */
export function nextInDirection(from: NavRect, items: readonly NavRect[], direction: NavDirection): number {
  const fx = from.x + from.width / 2
  const fy = from.y + from.height / 2
  let best = -1
  let bestScore = Infinity
  for (let i = 0; i < items.length; i++) {
    const r = items[i]!
    const dx = r.x + r.width / 2 - fx
    const dy = r.y + r.height / 2 - fy
    const along = direction === 'down' ? dy : direction === 'up' ? -dy : direction === 'right' ? dx : -dx
    const across = direction === 'up' || direction === 'down' ? Math.abs(dx) : Math.abs(dy)
    if (along <= 1) continue
    const score = along + 3 * across
    if (score < bestScore) {
      bestScore = score
      best = i
    }
  }
  return best
}
