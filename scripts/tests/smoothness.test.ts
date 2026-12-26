/**
 * The start smoothness probe's arithmetic in `scripts/lib/smoothness.ts`:
 * per-second rows, the targets, and the causes given to long frames.
 *
 *   npm run test:smoothness
 */
import { causeShares, causesOf, drawnFrames, emptyCounts, longFrames, perSecond, verdict, type EngineFrame, type PageFrame } from '../lib/smoothness'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

// 90 s at 60 fps, with one 80 ms frame at 10.5 s and three 40 ms frames in second 20.
const at: number[] = [0]
while (at.at(-1)! < 90_000) {
  const t = at.at(-1)!
  const long = t > 10_500 && t < 10_520 ? 80 : t > 20_000 && t < 20_130 ? 40 : 16.7
  at.push(t + long)
}
const rows = perSecond(at, 0, 90)
check('a frame of two refreshes at 60 Hz is not over 33 ms', perSecond([0, 16.7, 50.1, 66.8], 0, 1)[0]!.over33 === 0)
check('one row a second', rows.length === 90 && rows[0]!.frames >= 59 && rows[0]!.frames <= 61, `${rows.length} rows, ${rows[0]!.frames} frames in the first`)
check('the long frame counts in the second it ends in', rows[10]!.max === 80 && rows[10]!.over50 === 1 && rows[11]!.over50 === 0, JSON.stringify(rows[10]))
check('frames over 33 ms counted', rows[20]!.over33 >= 3 && rows[20]!.over50 === 0, JSON.stringify(rows[20]))
const v = verdict(rows, at, 0)
check('the verdict fails on a frame over 50 ms and on more than 2 over 33 ms', !v.ok.noFrameOver50 && !v.ok.atMost2Over33, JSON.stringify(v.ok))
check('a second with 4 long frames of 55 passes the settled p95 by more than 15 %', !v.ok.p95Within15 && v.worstSecond === 20 && v.settled.p95 > 16 && v.settled.p95 < 17.5, `settled ${v.settled.p95}, worst ${v.worstSecondP95} at ${v.worstSecond}`)
check('steady seconds keep within 15 %', rows.slice(0, 10).every((row) => row.p95 <= 16.7 * 1.15))

const engine = (now: number, slots: Record<string, number>, tier = 'high', builds = 0): EngineFrame => ({ now, wallMs: 16.7, tier, width: 1920, height: 1080, slots, builds, buildMs: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0, governorMs: -1 })
const gpu = { ...emptyCounts(), renderPipelines: 2 }
check('a pipeline made in the gap is its cause', causesOf(gpu, engine(0, {}), null, 0).join() === 'pipelines')
check('streaming slots over 8 ms are a cause', causesOf(emptyCounts(), engine(0, { 'buildings stream': 6, 'foliage stream': 4 }), null, 0).join() === 'streaming')
check('a tier change is a cause', causesOf(emptyCounts(), engine(0, {}, 'ultra'), engine(0, {}, 'high'), 0).includes('tier change'))
check('nothing counted is unknown', causesOf(emptyCounts(), null, null, 0).join() === 'unknown')

const pages: PageFrame[] = [{ at: 0, gpu: emptyCounts() }, { at: 16, gpu: emptyCounts() }, { at: 76, gpu }, { at: 92, gpu: emptyCounts() }, { at: 140, gpu: emptyCounts() }]
const long = longFrames(pages, [engine(0, {}), engine(16, { 'other tier warm': 30 }, 'high', 3), engine(76, {})], [{ at: 30, ms: 12, name: 'MinorGC' }], 0, 90)
check('a long frame soon after pipelines were made counts them', long[1]?.causes.includes('pipelines') === true, JSON.stringify(long[1]?.causes))
check('a long frame takes the engine frame before its gap', long.length === 2 && long[0]!.engine?.now === 16 && long[0]!.ms === 60, JSON.stringify(long.map((l) => [l.t, l.ms, l.engine?.now])))
check('and its causes', ['pipelines', 'node builds', 'other tier warm', 'gc'].every((c) => long[0]!.causes.includes(c as never)), long[0]!.causes.join())
const shares = causeShares(long.slice(0, 1))
check('shares count frames and the ms over 34', shares.find((s) => s.cause === 'gc')?.excessMs === 26 && shares[0]!.share === 1, JSON.stringify(shares))

{
  const page = (at: number, submits: number): PageFrame => ({ at, gpu: { ...emptyCounts(), submits } })
  const drawn = drawnFrames([page(0, 1), page(16, 1), page(33, 0), page(50, 1)], [engine(0, {}), engine(16, {}), engine(50, {})])
  check('a skipped animation frame joins the drawn frame after it', drawn.map((f) => `${f.at}:${f.gpu.submits}`).join() === '0:1,16:1,50:1', drawn.map((f) => `${f.at}:${f.gpu.submits}`).join())
}
console.log(failures === 0 ? 'smoothness: all ok' : `smoothness: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
