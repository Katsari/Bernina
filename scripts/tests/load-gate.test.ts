/**
 * The benchmark load gate in `scripts/lib/load-gate.ts`: reading CPU and
 * GPU time from `/proc`, this script's own process tree, the gate and the
 * verdict, and one real half-second look at this machine.
 *
 *   npm run test:load-gate
 */
import { describeLoad, gpuNanos, measureQuietly, overGate, parseCpuLine, parseProcStat, treeOf, verdict } from '../lib/load-gate'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const cpu = parseCpuLine('cpu  100 5 50 800 20 3 2 0 7 0\ncpu0 1 2 3 4 5 6 7 8 9 10\n')
check('/proc/stat: busy is the total less idle and waiting for disk, guest time not counted twice', cpu.total === 980 && cpu.busy === 160, JSON.stringify(cpu))

const proc = parseProcStat('4242 (Web Content) (x)) S 17 4242 4242 0 -1 4194560 100 0 0 0 30 12 5 3 20 0 1 0 100 0 0')
check('/proc/<pid>/stat: pid, parent and ticks, whatever the name holds', proc.pid === 4242 && proc.ppid === 17 && proc.ticks === 50, JSON.stringify(proc))

const tree = treeOf(1, [
  { pid: 1, ppid: 0, ticks: 0 },
  { pid: 2, ppid: 1, ticks: 0 },
  { pid: 3, ppid: 2, ticks: 0 },
  { pid: 4, ppid: 9, ticks: 0 },
])
check('the tree holds the root and everything below it only', [...tree].sort().join(',') === '1,2,3', [...tree].join(','))

const shared = 'pos:\t0\ndrm-driver:\tamdgpu\ndrm-client-id:\t7\ndrm-engine-gfx:\t1000 ns\n'
check('GPU time counts a client shared by two descriptors once', gpuNanos([shared, shared, 'drm-client-id:\t8\ndrm-engine-gfx:\t500 ns\n']) === 1500)
check('a process with no GPU client reads null', gpuNanos(['pos:\t0\nflags:\t02\n']) === null)

const quiet = { cores: 0.4, gpuShare: 0.01, loadAverage: '' }
check('a quiet machine is under the gate', !overGate(quiet))
check('busy cores or GPU pass the gate', overGate({ ...quiet, cores: 3 }) && overGate({ ...quiet, gpuShare: 0.2 }))
check('an unread GPU counts as quiet', !overGate({ ...quiet, gpuShare: null }))
check('a pass stands under load, a fail under load is inconclusive, a quiet fail fails',
  verdict(true, false) === 'pass' && verdict(false, false) === 'inconclusive' && verdict(false, true) === 'fail')

const looked = await measureQuietly(async () => 42, { cores: Infinity, gpuShare: Infinity })
check('a look at this machine takes about half a second with an open gate and reads its load', looked.value === 42 && looked.waitedMs < 1500 && looked.quiet && Number.isFinite(looked.during.cores),
  `waited ${looked.waitedMs} ms, ${describeLoad(looked.during)}`)

if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all passed')
