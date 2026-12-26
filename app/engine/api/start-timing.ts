/**
 * What the page downloaded before the game showed, from the browser's
 * resource timing entries. No three.js, so it is tested in Node.
 */

/** The fields of a `PerformanceResourceTiming` read here; ms since the page opened. */
export interface ResourceSpan {
  startTime: number
  responseEnd: number
  /** Bytes of the body as sent, compressed when it was. */
  encodedBodySize: number
}

export interface Downloads {
  files: number
  bytes: number
  /** ms in which at least one download ran, overlaps counted once. */
  busyMs: number
  /** ms since the page opened at which the last one ended. */
  lastMs: number
}

/** The downloads that began before `untilMs`, clipped to it. */
export function downloadsBefore(entries: readonly ResourceSpan[], untilMs: number): Downloads {
  const spans = entries
    .filter((entry) => entry.startTime < untilMs)
    .map((entry) => [entry.startTime, Math.min(entry.responseEnd, untilMs)] as const)
    .sort((a, b) => a[0] - b[0])
  let busyMs = 0
  let from = -Infinity
  let to = -Infinity
  for (const [start, end] of spans) {
    if (start > to) {
      if (to > from) busyMs += to - from
      from = start
      to = end
    } else to = Math.max(to, end)
  }
  if (to > from) busyMs += to - from
  const kept = entries.filter((entry) => entry.startTime < untilMs)
  return {
    files: kept.length,
    bytes: kept.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
    busyMs: Math.round(busyMs),
    lastMs: Math.round(spans.reduce((last, [, end]) => Math.max(last, end), 0)),
  }
}
