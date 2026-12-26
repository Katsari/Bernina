/**
 * The fast check every change runs: the WebGPU engine at `/` on the
 * machine's GPU starts without a load error, draws the High render graph
 * with every system, shows a whole opening view and raises no WebGPU
 * validation error or page error; a browser without WebGPU gets the notice
 * with the classic version's link. It times nothing: the start and frame
 * rates are measured by `test:world` (line and weather groups),
 * `test:performance` and `test:smoothness`.
 *
 *   npm run build
 *   npm run test:start -- [--dev]
 *
 * `--dev` uses the dev server instead of the built site.
 */
import { ENGINE_LIMITS } from '../../app/engine/render/gpu-device'
import { BRAND } from '../../app/data/brand'
import { formatStartSplit, startSplit } from '../lib/start-split'
import { Checks, checkClean, openAndShow, openGame, parseFlags, sceneStats, waitFrames, watchedPage } from '../lib/game-page'

/** Frames drawn after the loading screen is gone before the errors are read; validation errors arrive a few frames late. */
const PLAY_FRAMES = 60

const began = Date.now()
const flags = parseFlags()
const checks = new Checks()
const game = await openGame(flags)
try {
  const watched = await watchedPage(game.browser)
  const { page } = watched
  await openAndShow(page, game.origin + '/')
  const stats = await sceneStats(page)
  checks.check('the engine starts without a load error', stats.loadError === '', String(stats.loadError))
  checks.check('it draws on WebGPU', stats.backend === 'webgpu', `${stats.backend} ${stats.adapter}`)
  checks.check('the device has the storage buffers foliage needs in the vertex stage', Number(stats.vertexStorageBuffers) >= ENGINE_LIMITS.maxStorageBuffersInVertexStage!, String(stats.vertexStorageBuffers))
  checks.check('the High graph runs AO, the atmosphere, the clouds, TAAU, the lake reflection, the motes, the depth of field, the tone map, the glow, the gouache grade, the wind curls and the photo filter', stats.tier === 'high' && stats.passes === 'ambient-occlusion, atmosphere, clouds, temporal-resolve, lake-reflection, motes, depth-of-field, tone-map, glow, gouache-grade, wind-curls, photo-filter', String(stats.passes))
  console.log(`  start: first frame at ${stats.startFirstFrameMs} ms, streamed ${stats.startSettleMs} ms, warm frame ${stats.startWarmMs} ms (${stats.startWarmShown} objects shown), shown at ${stats.startReadyMs} ms, GPU ${stats.startGpuClass}`)
  console.log(formatStartSplit(startSplit(stats)))
  checks.check('the start was built with its pipelines', Number(stats.startWarmShown) > 0, `${stats.startWarmShown} objects in the warm frame`)
  checks.check('the opening view is whole when the game shows: houses, foliage and the train', Number(stats.buildingsDrawn) > 0 && Number(stats.foliageSlotsDrawn) > 0 && Number(stats.trainsDrawn) > 0 && String(stats.startUnready) === '' && Number(stats.startTimedOut) === 0,
    `${stats.buildingsDrawn} houses, ${stats.foliageSlotsDrawn} foliage slots, ${stats.trainsDrawn} trains, unready: ${stats.startUnready || 'none'}, timed out ${stats.startTimedOut}`)
  checks.check('the systems are flight, trains, cable cars, cameras, drive, photo, weather, terrain, water, underwater, waterfalls, mountain shadows, track, buildings, roads, foliage, life, missions, peaks, the eagle, the race and audio',
    stats.systems === 'flight, trains, cablecars, cameras, drive, photo, weather, terrain, water, underwater, waterfalls, mountain-shadow, track, buildings, roads, foliage, life, missions, peaks, bird, race, audio', String(stats.systems))
  if (stats.loadError === '') {
    // The HUD mounts as the poster fades, so its errors come after the game shows.
    await page.waitForSelector('#bernina-loading', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
    await waitFrames(page, PLAY_FRAMES)
  }
  await checkClean(checks, watched)
  await watched.context.close()

  const bare = await watchedPage(game.browser, { width: 1280, height: 800 })
  await bare.page.goto(game.origin + '/?device=none')
  const noticed = await bare.page.waitForSelector('.unsupported__go', { timeout: 30_000 }).then(() => true, () => false)
  const href = noticed ? await bare.page.getAttribute('.unsupported__go', 'href') : ''
  // On top, not only in the page: the loading poster must not cover it.
  const onTop = noticed && (await bare.page.evaluate(`(() => { const r = document.querySelector('.unsupported__go').getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.unsupported__go') !== null })()`)) === true
  const seen = (await bare.page.evaluate('window.__sceneStats?.() ?? {}')) as Record<string, string | number>
  checks.check('without WebGPU: the notice with the classic link, on top, and nothing starts', noticed && onTop && href === BRAND.classicUrl && seen.backend === '' && String(seen.gpuUnsupported) !== '', `${href}, on top ${onTop}, ${seen.backend} ${seen.gpuUnsupported}`)
  checks.check('without WebGPU: no console errors', bare.errors.length === 0, bare.errors.slice(0, 5).join(' | '))
  await bare.context.close()
} finally {
  await game.close()
}
checks.finish(began)
