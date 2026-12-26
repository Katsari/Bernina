/**
 * Other load on the machine while a benchmark measures: the CPU cores kept
 * busy and the share of GPU time used by processes outside this script's
 * own process tree, whose browser and web server are part of the
 * measurement. An fps number measured under other load says little about
 * the game, so a failed fps check under it is reported as inconclusive.
 *
 * Linux only: CPU from `/proc/stat` and `/proc/<pid>/stat`, GPU from the
 * `drm-engine-gfx` time the kernel lists per GPU client in
 * `/proc/<pid>/fdinfo`. Other users' processes, and GPU drivers that list
 * no engine time, cannot be read and count as quiet. Elsewhere every gate
 * is open.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'

export interface Gate {
  /** CPU cores other processes may keep busy. */
  cores: number
  /** Share, 0 to 1, of the GPU's time other processes may use. */
  gpuShare: number
}

/** Loose enough for a desktop at rest with a browser open, tight enough to catch a build, a video or another game. */
export const GATE: Gate = { cores: 1.5, gpuShare: 0.05 }
/** ms a benchmark waits at most for other load to drop before it measures anyway. */
export const QUIET_WAIT_MS = 30_000
/** ms of the first look, which is all a quiet machine costs, and of each look after it. */
const FIRST_LOOK_MS = 500
const LOOK_MS = 1000

export interface OtherLoad {
  cores: number
  /** null where no GPU client lists its engine time. */
  gpuShare: number | null
  /** The kernel's 1, 5 and 15 minute load averages, all processes, this script's too. */
  loadAverage: string
}

export interface ProcStat {
  pid: number
  ppid: number
  /** CPU clock ticks of the process and of its children it has reaped. */
  ticks: number
}

/** Busy and total clock ticks over all cores, from the first line of `/proc/stat`. */
export function parseCpuLine(text: string): { busy: number; total: number } {
  const fields = text.split('\n')[0]!.trim().split(/\s+/).slice(1, 9).map(Number)
  const total = fields.reduce((a, b) => a + b, 0)
  const idle = fields[3]! + fields[4]!
  return { busy: total - idle, total }
}

/** One `/proc/<pid>/stat` line; the command name may hold spaces and brackets. */
export function parseProcStat(text: string): ProcStat {
  const close = text.lastIndexOf(')')
  const pid = Number(text.slice(0, text.indexOf(' ')))
  const rest = text.slice(close + 2).split(' ')
  const ticks = Number(rest[11]) + Number(rest[12]) + Number(rest[13]) + Number(rest[14])
  return { pid, ppid: Number(rest[1]), ticks }
}

/** `root` and every process below it. */
export function treeOf(root: number, procs: readonly ProcStat[]): Set<number> {
  const children = new Map<number, number[]>()
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid])
  const tree = new Set<number>([root])
  const queue = [root]
  while (queue.length > 0) {
    for (const child of children.get(queue.pop()!) ?? []) {
      if (tree.has(child)) continue
      tree.add(child)
      queue.push(child)
    }
  }
  return tree
}

/** Nanoseconds of GPU graphics time over one process's GPU clients, from its fdinfo texts, or null without any. */
export function gpuNanos(fdinfos: readonly string[]): number | null {
  const clients = new Map<string, number>()
  for (const text of fdinfos) {
    const id = /drm-client-id:\s+(\d+)/.exec(text)?.[1]
    const gfx = /drm-engine-gfx:\s+(\d+)/.exec(text)?.[1]
    // One client is listed on every descriptor that shares it.
    if (id !== undefined && gfx !== undefined) clients.set(id, Number(gfx))
  }
  return clients.size === 0 ? null : [...clients.values()].reduce((a, b) => a + b, 0)
}

interface Snapshot {
  /** ms, `performance.now()`. */
  at: number
  cpu: { busy: number; total: number }
  /** CPU ticks of this script's tree. */
  ours: number
  /** GPU ns per process outside the tree; empty where none is readable. */
  gpu: Map<number, number>
}

function read(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function snapshot(): Snapshot {
  const at = performance.now()
  const cpuText = read('/proc/stat')
  const procs: ProcStat[] = []
  let pids: string[] = []
  try {
    pids = readdirSync('/proc').filter((name) => /^\d+$/.test(name))
  } catch {
    // Not Linux: no other load can be read.
  }
  for (const pid of pids) {
    const text = read(`/proc/${pid}/stat`)
    if (text) procs.push(parseProcStat(text))
  }
  const tree = treeOf(process.pid, procs)
  const gpu = new Map<number, number>()
  for (const pid of pids) {
    if (tree.has(Number(pid))) continue
    let fds: string[]
    try {
      fds = readdirSync(`/proc/${pid}/fdinfo`)
    } catch {
      continue
    }
    const texts: string[] = []
    for (const fd of fds) {
      const text = read(`/proc/${pid}/fdinfo/${fd}`)
      if (text?.includes('drm-engine-gfx')) texts.push(text)
    }
    const ns = gpuNanos(texts)
    if (ns !== null) gpu.set(Number(pid), ns)
  }
  return {
    at,
    cpu: cpuText ? parseCpuLine(cpuText) : { busy: 0, total: 0 },
    ours: procs.filter((p) => tree.has(p.pid)).reduce((sum, p) => sum + p.ticks, 0),
    gpu,
  }
}

/** Other load between two snapshots. */
function between(a: Snapshot, b: Snapshot): OtherLoad {
  const total = b.cpu.total - a.cpu.total
  const others = b.cpu.busy - a.cpu.busy - (b.ours - a.ours)
  const cores = total > 0 ? Math.max(others, 0) * (cpus().length / total) : 0
  let gpuNs = 0
  // A GPU client that closed takes its time with it, so each process adds only what it gained.
  for (const [pid, ns] of b.gpu) gpuNs += Math.max(ns - (a.gpu.get(pid) ?? ns), 0)
  const wallNs = (b.at - a.at) * 1e6
  return {
    cores: Math.round(cores * 100) / 100,
    gpuShare: b.gpu.size === 0 || wallNs <= 0 ? null : Math.round((gpuNs / wallNs) * 1000) / 1000,
    loadAverage: loadavg().map((v) => v.toFixed(2)).join(' '),
  }
}

export function overGate(load: OtherLoad, gate: Gate = GATE): boolean {
  return load.cores > gate.cores || (load.gpuShare ?? 0) > gate.gpuShare
}

export function describeLoad(load: OtherLoad): string {
  const gpu = load.gpuShare === null ? 'GPU unread' : `GPU ${(load.gpuShare * 100).toFixed(1)} %`
  return `other load ${load.cores.toFixed(2)} cores, ${gpu}, load average ${load.loadAverage}`
}

export type Verdict = 'pass' | 'fail' | 'inconclusive'

/** A check that passed stands whatever the load; one that failed under other load says nothing. */
export function verdict(ok: boolean, quiet: boolean): Verdict {
  return ok ? 'pass' : quiet ? 'fail' : 'inconclusive'
}

export interface Measured<T> {
  value: T
  /** Other load over the measurement itself. */
  during: OtherLoad
  /** ms waited for other load to drop first. */
  waitedMs: number
  /** False when other load passed the gate before or during the measurement. */
  quiet: boolean
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Waits up to `waitMs` for other load to drop under `gate`, then runs
 * `measure` and reads the other load over it. On a quiet machine the wait is
 * one look of half a second.
 */
export async function measureQuietly<T>(measure: () => Promise<T>, gate: Gate = GATE, waitMs = QUIET_WAIT_MS): Promise<Measured<T>> {
  const began = performance.now()
  let last = snapshot()
  await sleep(FIRST_LOOK_MS)
  let now = snapshot()
  let quietBefore = !overGate(between(last, now), gate)
  while (!quietBefore && now.at - began < waitMs) {
    last = now
    await sleep(LOOK_MS)
    now = snapshot()
    quietBefore = !overGate(between(last, now), gate)
  }
  const waitedMs = Math.round(now.at - began)
  const value = await measure()
  const during = between(now, snapshot())
  return { value, during, waitedMs, quiet: quietBefore && !overGate(during, gate) }
}
