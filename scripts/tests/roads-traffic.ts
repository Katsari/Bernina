/**
 * Traffic checks for `roads.test.ts`: ten minutes of cars on every route, at
 * the page's own step, checked every half second.
 *
 * - No two shown cars overlap, seen from above, where they are within 2.5 m
 *   of each other in height.
 * - Every corner of every shown car stays on the asphalt and verge.
 * - A car keeps at least `MIN_GAP` to the one ahead.
 * - No single-lane zone holds cars of both directions.
 * - Nobody is stuck: every car moves on.
 * - Cars slow for the hairpins: none is faster than a driver's sideways comfort allows.
 */
import { Traffic, VEHICLES, MIN_GAP } from '../../app/engine/roads/traffic'
import type { WorldData } from '../../app/engine/world-data'

export async function trafficChecks(data: WorldData): Promise<number> {
  let failures = 0
  const check = (label: string, ok: boolean, detail = '') => {
    if (!ok) failures++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
  }
  const started = performance.now()
  const traffic = new Traffic(data.roads)
  console.log(`traffic: ${traffic.count} cars on ${traffic.loops.length} loops (${traffic.loops.reduce((s, l) => s + l.length, 0) / 1000 | 0} km of lane), ready in ${((performance.now() - started) / 1000).toFixed(2)} s`)
  const types = new Map<string, number>()
  for (let i = 0; i < traffic.count; i++) types.set(VEHICLES[traffic.type[i]!]!.name, (types.get(VEHICLES[traffic.type[i]!]!.name) ?? 0) + 1)
  console.log(`     ${[...types].map(([k, v]) => `${k} ${v}`).join(', ')}`)

  const pose = new Float64Array(6)
  const n = traffic.count
  const px = new Float64Array(n)
  const py = new Float64Array(n)
  const pz = new Float64Array(n)
  const hx = new Float64Array(n)
  const hz = new Float64Array(n)
  const moved = new Float64Array(n)
  const lastU = Float64Array.from(traffic.u)
  let overlaps = 0
  let overlapWhere = ''
  let offRoad = 0
  let offWorst = 0
  let offWhere = ''
  let closeGap = Infinity
  let bothWays = 0
  let fastest = 0
  let turnsChecked = 0
  const dt = 1 / 60
  const seconds = 600
  const every = 30
  const cell = 20
  for (let frame = 0; frame < seconds * 60; frame++) {
    traffic.step(dt)
    for (let i = 0; i < n; i++) {
      const L = traffic.loops[traffic.loop[i]!]!.length
      moved[i] += (((traffic.u[i]! - lastU[i]!) % L) + L) % L
      lastU[i] = traffic.u[i]!
    }
    if (frame % every !== 0) continue
    const grid = new Map<number, number[]>()
    for (let i = 0; i < n; i++) {
      if (traffic.hiddenAt(i)) {
        px[i] = NaN
        continue
      }
      traffic.pose(i, pose)
      px[i] = pose[0]!
      py[i] = pose[1]!
      pz[i] = pose[2]!
      hx[i] = pose[3]!
      hz[i] = pose[4]!
      const k = Math.floor(px[i]! / cell) * 100003 + Math.floor(pz[i]! / cell)
      const list = grid.get(k)
      if (list) list.push(i)
      else grid.set(k, [i])
    }
    // Overlaps, by separating axes on the two rectangles.
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(px[i]!)) continue
      const cx = Math.floor(px[i]! / cell)
      const cz = Math.floor(pz[i]! / cell)
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          for (const j of grid.get((cx + a) * 100003 + cz + b) ?? []) {
            if (j <= i || Math.abs(py[i]! - py[j]!) > 2.5) continue
            if (overlapping(i, j)) {
              overlaps++
              overlapWhere = `${px[i]!.toFixed(0)},${pz[i]!.toFixed(0)} ${VEHICLES[traffic.type[i]!]!.name}/${VEHICLES[traffic.type[j]!]!.name}`
            }
          }
        }
      }
    }
    // On the road: each corner within the half-width and verge of the centre line near the car.
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(px[i]!)) continue
      const loop = traffic.loops[traffic.loop[i]!]!
      const t = VEHICLES[traffic.type[i]!]!
      const k0 = traffic.cursor[i]!
      for (const [along, across] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const x = px[i]! + (hx[i]! * along * t.length) / 2 - (hz[i]! * across * t.width) / 2
        const z = pz[i]! + (hz[i]! * along * t.length) / 2 + (hx[i]! * across * t.width) / 2
        let best = Infinity
        let room = 0
        for (let q = Math.max(0, k0 - 12); q < Math.min(loop.n - 1, k0 + 12); q++) {
          // Distance to the centre line segment between samples q and q + 1.
          const ax = loop.cx[q]!
          const az = loop.cz[q]!
          const bx = loop.cx[q + 1]!
          const bz = loop.cz[q + 1]!
          const sx = bx - ax
          const sz = bz - az
          const f = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
          const d = Math.hypot(x - ax - f * sx, z - az - f * sz)
          if (d < best) {
            best = d
            room = loop.half[q]! + 0.25
          }
        }
        if (best > room + 0.05) {
          offRoad++
          if (best - room > offWorst) {
            offWorst = best - room
            offWhere = `${x.toFixed(0)},${z.toFixed(0)} ${t.name}`
          }
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const lead = traffic.leader[i]!
      if (lead === i) continue
      const L = traffic.loops[traffic.loop[i]!]!.length
      const gap = (((traffic.u[lead]! - traffic.u[i]!) % L) + L) % L - (VEHICLES[traffic.type[i]!]!.length + VEHICLES[traffic.type[lead]!]!.length) / 2
      closeGap = Math.min(closeGap, gap)
    }
    for (let l = 0; l < traffic.loops.length; l++) {
      const zones = new Set(traffic.loops[l]!.gates.map((g) => g.zone))
      for (const z of zones) {
        // Cars inside the zone, by the gate they are between.
        let fwd = 0
        let back = 0
        for (let i = 0; i < n; i++) {
          if (traffic.loop[i] !== l) continue
          const loop = traffic.loops[l]!
          const t = VEHICLES[traffic.type[i]!]!
          for (const g of loop.gates) {
            if (g.zone !== z) continue
            const front = traffic.u[i]! + t.length / 2
            const rear = traffic.u[i]! - t.length / 2
            if (front >= g.enter && rear <= g.exit) {
              if (g.dir === 1) fwd++
              else back++
            }
          }
        }
        if (fwd > 0 && back > 0) bothWays++
      }
    }
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(px[i]!)) continue
      const loop = traffic.loops[traffic.loop[i]!]!
      const k = traffic.cursor[i]!
      const a = (k - 2 + loop.n) % loop.n
      const b = (k + 2) % loop.n
      const h0 = Math.atan2(loop.z[k]! - loop.z[a]!, loop.x[k]! - loop.x[a]!)
      const h1 = Math.atan2(loop.z[b]! - loop.z[k]!, loop.x[b]! - loop.x[k]!)
      let dh = Math.abs(h1 - h0)
      if (dh > Math.PI) dh = 2 * Math.PI - dh
      const arc = Math.hypot(loop.x[b]! - loop.x[a]!, loop.z[b]! - loop.z[a]!) / 2
      if (dh < 0.2 || arc < 1) continue
      turnsChecked++
      fastest = Math.max(fastest, traffic.v[i]! / Math.sqrt((2.2 * arc) / dh))
    }
  }
  let stuck = 0
  let slowest = Infinity
  for (let i = 0; i < n; i++) {
    const speed = moved[i]! / seconds
    slowest = Math.min(slowest, speed)
    if (speed < 1) stuck++
  }
  check('cars never overlap', overlaps === 0, `${overlaps} overlapping pairs${overlapWhere ? ', last at ' + overlapWhere : ''}`)
  check('cars stay on the road', offRoad === 0, `${offRoad} corners off the road${offWhere ? `, worst ${offWorst.toFixed(2)} m at ${offWhere}` : ''}`)
  check('cars keep their gap', closeGap >= MIN_GAP - 0.05, `closest ${closeGap.toFixed(2)} m to the car or gate ahead`)
  check('single-lane stretches hold one direction at a time', bothWays === 0, `${bothWays} times both ways`)
  check('no car is stuck', stuck === 0, `slowest average ${slowest.toFixed(1)} m/s over ${seconds} s, ${stuck} under 1 m/s`)
  check('cars slow for the curves', fastest <= 1.15, `fastest at ${(fastest * 100).toFixed(0)} % of the cornering limit over ${turnsChecked} curve samples`)
  return failures

  function overlapping(i: number, j: number): boolean {
    const a = VEHICLES[traffic.type[i]!]!
    const b = VEHICLES[traffic.type[j]!]!
    const axes = [
      [hx[i]!, hz[i]!],
      [-hz[i]!, hx[i]!],
      [hx[j]!, hz[j]!],
      [-hz[j]!, hx[j]!],
    ]
    const dx = px[j]! - px[i]!
    const dz = pz[j]! - pz[i]!
    for (const [ax, az] of axes) {
      const ra = (a.length / 2) * Math.abs(hx[i]! * ax! + hz[i]! * az!) + (a.width / 2) * Math.abs(-hz[i]! * ax! + hx[i]! * az!)
      const rb = (b.length / 2) * Math.abs(hx[j]! * ax! + hz[j]! * az!) + (b.width / 2) * Math.abs(-hz[j]! * ax! + hx[j]! * az!)
      if (Math.abs(dx * ax! + dz * az!) > ra + rb) return false
    }
    return true
  }
}
