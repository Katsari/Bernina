/**
 * The start of the game split into its steps, from the `start*` fields of
 * `window.__sceneStats()`. The steps run one after another; downloads and
 * compiles also overlap them and are summed on their own lines.
 */
export type SceneStats = Record<string, string | number>

export interface StartSplit {
  /** ms of each step, in order; they add up to `readyMs`. */
  steps: [string, number][]
  readyMs: number
  downloadBusyMs: number
  downloadFiles: number
  downloadMB: number
  /** Main-thread ms of TSL node builds, shader modules and pipelines made while drawing. */
  compileMs: number
  builds: number
  /** ms the systems' precompile draws took, part of the systems step, and what each drew. */
  precompileMs: number
  precompiles: string
  systemInit: string
  /** ms after the first frame each system's opening view was first ready, as `name ms` pairs. */
  readyInView: string
  /** Main-thread ms per slot while the opening view streams in. */
  settleCpu: string
}

export function startSplit(stats: SceneStats): StartSplit {
  const n = (key: string) => Number(stats[key] ?? 0)
  const readyMs = n('startShownAtMs')
  const firstFrame = n('startFirstFrameMs')
  const settled = n('startSettledAtMs')
  const warmed = n('startWarmedAtMs')
  return {
    steps: [
      ['page and scripts', n('startEngineMs')],
      ['GPU device', n('startDeviceMs') - n('startEngineMs')],
      ['world data, downloaded and read', n('startWorldMs') - n('startDeviceMs')],
      ['systems: geometry, world building and precompiles', n('startSystemsMs') - n('startWorldMs')],
      ['to the first frame', firstFrame - n('startSystemsMs')],
      ['opening view streams in', settled - firstFrame],
      ['warm frame: every object drawn once, its pipelines built', warmed - settled],
      ['frames until the screen lifts, the GPU finishing its compiles', readyMs - warmed],
    ],
    readyMs,
    downloadBusyMs: n('startDownloadBusyMs'),
    downloadFiles: n('startDownloadFiles'),
    downloadMB: n('startDownloadBytes') / 1e6,
    compileMs: n('startBuildNodeMs') + n('startBuildProgramMs') + n('startBuildPipelineMs'),
    builds: n('startBuilds'),
    precompileMs: n('startPrecompileMs'),
    precompiles: String(stats.startPrecompiles ?? ''),
    systemInit: String(stats.startSystemInit ?? ''),
    readyInView: String(stats.startReadyAt ?? ''),
    settleCpu: String(stats.startSettleCpu ?? ''),
  }
}

/** The split as indented lines for a test or script log. */
export function formatStartSplit(split: StartSplit, indent = '  '): string {
  const share = (ms: number) => `${((ms / Math.max(split.readyMs, 1)) * 100).toFixed(0)} %`
  return [
    `${indent}start split, ${split.readyMs} ms to the game showing:`,
    ...split.steps.map(([name, ms]) => `${indent}  ${String(ms).padStart(6)} ms  ${name}`),
    `${indent}  downloads busy ${split.downloadBusyMs} ms (${share(split.downloadBusyMs)}), ${split.downloadFiles} files, ${split.downloadMB.toFixed(1)} MB as sent`,
    `${indent}  compiles on the main thread ${split.compileMs.toFixed(0)} ms (${share(split.compileMs)}) over ${split.builds} builds; precompile draws ${split.precompileMs.toFixed(0)} ms (${share(split.precompileMs)}), some of which are those builds`,
    `${indent}  precompiled: ${split.precompiles}`,
    `${indent}  system init ms: ${split.systemInit}`,
    `${indent}  opening view ready, ms after the first frame: ${split.readyInView}`,
    `${indent}  main thread while it streams in, ms: ${split.settleCpu}`,
  ].join('\n')
}
