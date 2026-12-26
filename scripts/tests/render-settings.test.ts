/**
 * The WebGPU render settings: tier tables, the URL contract, the canvas
 * size in device pixels, and the governor that moves between tiers.
 * Run with `npm run test:render`.
 */
import { gpuClass, TierGovernor, ultraCostFactor, ULTRA_GPU_BUDGET_MS, type GovernorSample } from '../../app/engine/render/governor'
import { alignedDrawingSize, aoBufferSize, canvasSize, readRenderOverrides, readRenderSettings, settingsForTier, tierForQuality, TIER_LIMITS, TIERS } from '../../app/engine/render/settings'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

check('no query is the High tier on the automatic backend', JSON.stringify(readRenderSettings('')) === JSON.stringify({ ...TIERS.high, backend: 'auto' }))
check('High upscales with TAAU', TIERS.high.antiAliasing === 'taau' && TIERS.high.sceneScale < 1)
check('Ultra draws at full size with TRAA', TIERS.ultra.antiAliasing === 'traa' && TIERS.ultra.sceneScale === 1)
check('Ultra never has less shadow than High', TIERS.ultra.shadowCascades >= TIERS.high.shadowCascades && TIERS.ultra.shadowDistance >= TIERS.high.shadowDistance)
check(
  'the caps per tier match the High and Ultra limits',
  JSON.stringify(TIER_LIMITS.high) === JSON.stringify({ sceneTriangles: 3_000_000, drawCalls: 300, shadowTriangles: 1_500_000 }) &&
    JSON.stringify(TIER_LIMITS.ultra) === JSON.stringify({ sceneTriangles: 12_000_000, drawCalls: 1000, shadowTriangles: 5_000_000 }),
)
check('High staggers its far cascades, Ultra redraws every cascade every frame', TIERS.high.shadowStaggered && !TIERS.ultra.shadowStaggered)

const full = readRenderSettings('?tier=ultra&aa=traa&scale=1&shadows=2&ao=0&backend=webgl')
check('overrides apply', full.tier === 'ultra' && full.shadowCascades === 2 && !full.ambientOcclusion && full.backend === 'webgl2', JSON.stringify(full))
check('TRAA on a scaled scene becomes TAAU', readRenderSettings('?aa=traa&scale=0.67').antiAliasing === 'taau')
check('a scale outside 0.5 to 1 is ignored', readRenderSettings('?scale=0.2').sceneScale === TIERS.high.sceneScale)
check('an unknown AA keeps the tier', readRenderSettings('?aa=msaa').antiAliasing === TIERS.high.antiAliasing)
check('the backend is not in the tier rows', !('backend' in TIERS.high) && !('backend' in TIERS.ultra))
check('the tables are not shared objects', readRenderSettings('?ao=0') !== TIERS.high && TIERS.high.ambientOcclusion)
check('only the ultra choice draws Ultra', tierForQuality('ultra') === 'ultra' && (['low', 'medium', 'high', 'auto'] as const).every((level) => tierForQuality(level) === 'high'))
check('a tier change keeps the backend', settingsForTier('ultra', 'webgl2').backend === 'webgl2' && settingsForTier('high', 'auto').tier === 'high')
check('settingsForTier copies the table', settingsForTier('high', 'auto') !== TIERS.high && JSON.stringify({ ...TIERS.high, backend: 'auto' }) === JSON.stringify(settingsForTier('high', 'auto')))
const overrides = readRenderOverrides('?tier=ultra&shadows=0&ao=0&backend=webgl')
check('overrides hold single values only', JSON.stringify(overrides) === JSON.stringify({ shadowCascades: 0, ambientOcclusion: false }), JSON.stringify(overrides))
check('paint takes 1 to 6 steps only', readRenderOverrides('?paint=2').paintSteps === 2 && readRenderOverrides('?paint=0').paintSteps === undefined && readRenderOverrides('?paint=9').paintSteps === undefined)
check('paintHalf takes 0 or 1 only', readRenderOverrides('?paintHalf=1').paintHalfSize === true && readRenderOverrides('?paintHalf=0').paintHalfSize === false && readRenderOverrides('?paintHalf=yes').paintHalfSize === undefined)
check('paintOff takes known stages only', JSON.stringify(readRenderOverrides('?paintOff=glow,nope,tensor').paintOff) === '["glow","tensor"]' && readRenderOverrides('?paintOff=nope').paintOff === undefined)
check('no tier leaves a paint stage out', TIERS.high.paintOff === undefined && TIERS.ultra.paintOff === undefined)
check('sceneOff takes known stages only', JSON.stringify(readRenderOverrides('?sceneOff=clouds,nope').sceneOff) === '["clouds"]' && readRenderOverrides('?sceneOff=nope').sceneOff === undefined)
check('no tier leaves a scene pass out', TIERS.high.sceneOff === undefined && TIERS.ultra.sceneOff === undefined)
const changed = settingsForTier('ultra', 'auto', overrides)
check('a tier change keeps the URL overrides', changed.tier === 'ultra' && changed.shadowCascades === 0 && !changed.ambientOcclusion && changed.sceneScale === TIERS.ultra.sceneScale, JSON.stringify(changed))
check('TRAA on a scaled tier becomes TAAU after a tier change too', settingsForTier('high', 'auto', { antiAliasing: 'traa' }).antiAliasing === 'taau')

function aoMisaligned(sceneScale: number, aoScale: number): string[] {
  const bad: string[] = []
  for (let width = 320; width <= 3840; width++) {
    const drawn = alignedDrawingSize(width, width, sceneScale, aoScale)
    const scene = Math.floor(drawn.width * sceneScale)
    const ao = aoBufferSize(drawn, sceneScale, aoScale).width
    if (drawn.width < width || drawn.width > width + 3 || ao * Math.round(1 / aoScale) !== scene) bad.push(`${width}: drawn ${drawn.width}, scene ${scene}, AO ${ao}`)
  }
  return bad
}
for (const tier of Object.values(TIERS)) {
  const bad = aoMisaligned(tier.sceneScale, tier.aoScale)
  check(`${tier.tier}: every canvas size gets an AO buffer of exactly half the scene, at most 3 px larger`, bad.length === 0, bad.slice(0, 3).join('; '))
}
const odd = alignedDrawingSize(1651, 973, TIERS.ultra.sceneScale, TIERS.ultra.aoScale)
check('an odd canvas draws one pixel wider and taller on Ultra', odd.width === 1652 && odd.height === 974, JSON.stringify(odd))
check('the half scale of the URL range aligns too', aoMisaligned(0.5, 0.5).length === 0 && aoMisaligned(0.8, 0.5).length === 0)

check('both tiers paint, Ultra with at least as many steps as High', TIERS.high.paintSteps >= 2 && TIERS.ultra.paintSteps >= TIERS.high.paintSteps && TIERS.ultra.paintSteps <= 6)
check('Ultra paints at output size', !TIERS.ultra.paintHalfSize)
{
  // 8 sectors x 5 samples + centre. At 1080p on integrated GPUs, 121 reads/px cost 21 ms vs 3.6 ms for ~20 reads/px.
  const reads = (tier: typeof TIERS.high): number => (8 * 5 * tier.paintSteps + 1) * (tier.paintHalfSize ? 0.25 : 1)
  check('High paints with at most 21 reads an output pixel', reads(TIERS.high) <= 21, `${reads(TIERS.high)}`)
}
check('Ultra draws at the device pixel ratio, High at one pixel per CSS pixel', TIERS.ultra.maxPixelRatio >= 2 && TIERS.high.maxPixelRatio === 1)

{
  // High cloud budget fits within 2.5 ms on integrated GPUs; Ultra marches more steps.
  const { high, ultra } = TIERS
  const highRays = (1920 * high.cloudScale * 1080 * high.cloudScale) / 4
  check('High marches at most 35,000 cloud rays a frame at 1080p', highRays <= 35_000, `${Math.round(highRays)}`)
  check('High marches the clouds with at most 28 steps and 3 toward the sun', high.cloudSteps <= 28 && high.cloudLightSteps <= 3)
  check('Ultra marches the clouds finer than High in every setting', ultra.cloudScale > high.cloudScale && ultra.cloudSteps > high.cloudSteps && ultra.cloudLightSteps > high.cloudLightSteps
    && ultra.cloudShadowSize > high.cloudShadowSize && ultra.cloudShadowSteps > high.cloudShadowSteps && ultra.godRayTaps > high.godRayTaps)
  check('both tiers draw god rays', high.godRayTaps > 0 && ultra.godRayTaps > 0)
}

{
  // A 1440p box on a 1.25 display: Ultra takes the device pixels the browser reports, High the CSS pixels.
  const box = { width: 2048, height: 1152, pixelRatio: 1.25, deviceWidth: 2560, deviceHeight: 1440 }
  const ultra = canvasSize(box, TIERS.ultra.maxPixelRatio, TIERS.ultra.sceneScale, TIERS.ultra.aoScale)
  check('Ultra fills the box with exact device pixels', ultra.width === 2560 && ultra.height === 1440 && ultra.cssWidth === 2048 && ultra.cssHeight === 1152 && ultra.ratio === 1.25, JSON.stringify(ultra))
  const high = canvasSize(box, TIERS.high.maxPixelRatio, TIERS.high.sceneScale, TIERS.high.aoScale)
  check('High draws the CSS pixels and the browser scales them', high.ratio === 1 && high.cssWidth === high.width && high.width >= 2048 && high.width <= 2051, JSON.stringify(high))
  const odd = canvasSize({ width: 1651, height: 973, pixelRatio: 1, deviceWidth: 1651, deviceHeight: 973 }, TIERS.ultra.maxPixelRatio, TIERS.ultra.sceneScale, TIERS.ultra.aoScale)
  check('an aligned canvas keeps one CSS pixel per drawn pixel at ratio 1', odd.width === 1652 && odd.cssWidth === 1652, JSON.stringify(odd))
  const wrong = canvasSize({ width: 1536, height: 864, pixelRatio: 1.25, deviceWidth: 1536, deviceHeight: 864 }, TIERS.ultra.maxPixelRatio, 1, 0.5)
  check('device pixels that disagree with the ratio are not trusted, so the canvas still fills its box', wrong.width === 1920 && wrong.height === 1080 && wrong.cssWidth === 1536, JSON.stringify(wrong))
  const unknown = canvasSize({ width: 1000, height: 600, pixelRatio: 2, deviceWidth: 0, deviceHeight: 0 }, TIERS.ultra.maxPixelRatio, 1, 0.5)
  check('without device pixels from the browser the CSS size times the ratio is used', unknown.width === 2000 && unknown.height === 1200 && unknown.cssWidth === 1000, JSON.stringify(unknown))
}

check('an NVIDIA or discrete Radeon adapter is dedicated', gpuClass('nvidia ampere NVIDIA GeForce RTX 3060') === 'dedicated' && gpuClass('amd rdna-2 AMD Radeon RX 6700 XT') === 'dedicated')
check('APU and Intel integrated graphics are integrated', gpuClass('amd gcn-5 AMD Radeon(TM) Graphics (RADV RENOIR)') === 'integrated' && gpuClass('intel gen-12lp Intel(R) UHD Graphics 620') === 'integrated')
check('an adapter that names only vendor and architecture is unknown', gpuClass('amd rdna-2') === 'unknown' && gpuClass('') === 'unknown')

{
  const cost = ultraCostFactor(TIERS.high.sceneScale, 1, TIERS.ultra.sceneScale, 1)
  check('Ultra costs nearly twice High or more at the same pixel ratio (High draws 0.8 of the pixels each way)', cost > 1.8 && cost < 3.5, cost.toFixed(2))
  const run = (governor: TierGovernor, sample: GovernorSample, seconds: number): string[] => {
    const changes: string[] = []
    for (let t = 0; t < seconds * 60; t++) {
      const change = governor.update(sample)
      if (change) changes.push(change)
    }
    return changes
  }
  const fast: GovernorSample = { frameMs: 16.7, gpuMs: 3.5, renderMs: 4 }
  const integratedGpu: GovernorSample = { frameMs: 22, gpuMs: 19, renderMs: 11 }
  const nvidia = new TierGovernor('dedicated', cost)
  check('a dedicated GPU with room steps up to Ultra once, after its hold', JSON.stringify(run(nvidia, fast, 20)) === '["ultra"]' && nvidia.tier === 'ultra')
  check('Ultra at 60 fps stays', run(nvidia, fast, 30).length === 0)
  check('Ultra under 48 fps for a few seconds steps down', JSON.stringify(run(nvidia, { frameMs: 25, gpuMs: 20, renderMs: 6 }, 8)) === '["high"]')
  check('after a step down it does not climb straight back', run(nvidia, fast, 60).length === 0)
  check('an integrated GPU profile stays on High', run(new TierGovernor('unknown', cost), integratedGpu, 60).length === 0)
  check('an integrated GPU never tries Ultra, however fast', run(new TierGovernor('integrated', cost), fast, 60).length === 0)
  const pinned = new TierGovernor('dedicated', cost)
  pinned.auto = false
  check('a pinned level never moves', run(pinned, fast, 60).length === 0)
  check('stalls say nothing of the tier', run(new TierGovernor('dedicated', cost, 'ultra'), { frameMs: 400, gpuMs: 20, renderMs: 6 }, 30).length === 0)
  const waiting = new TierGovernor('dedicated', cost)
  const before = (() => {
    for (let t = 0; t < 11 * 60; t++) waiting.update(fast, false)
    return waiting.wantsOther
  })()
  check('room for Ultra asks for its pipelines and the step up waits for them', before && run(waiting, fast, 0).length === 0 && (() => {
    const changes: string[] = []
    for (let t = 0; t < 15 * 60; t++) {
      const change = waiting.update(fast, false)
      if (change) changes.push(change)
    }
    return changes.length === 0 && waiting.update(fast, true) === 'ultra'
  })())
  const steady = new TierGovernor('dedicated', cost, 'ultra')
  run(steady, fast, 10)
  check('Ultra with room asks for nothing', !steady.wantsOther)
  const slow = new TierGovernor('dedicated', cost, 'ultra')
  const slowSample = { frameMs: 25, gpuMs: 20, renderMs: 6 }
  const slowChanges: string[] = []
  let askedBeforeDown = false
  for (let t = 0; t < 30 * 60 && slowChanges.length === 0; t++) {
    const change = slow.update(slowSample, false)
    if (change) slowChanges.push(change)
    else askedBeforeDown ||= slow.wantsOther
  }
  check('slow Ultra asks for High first and steps down without it after the wait', askedBeforeDown && JSON.stringify(slowChanges) === '["high"]')
  const warming = new TierGovernor('dedicated', cost, 'ultra')
  // 300 frames of 30 ms: 9 s.
  const warmUp = run(warming, { frameMs: 30, gpuMs: 20, renderMs: 6 }, 5)
  check('the first 10 s after the start, while the world streams in, never step Ultra down', warmUp.length === 0 && warming.readout().settling, JSON.stringify(warming.readout()))
  check('and Ultra at 60 fps after them stays', run(warming, fast, 30).length === 0 && warming.tier === 'ultra')
  const room = new TierGovernor('unknown', cost)
  check('room for Ultra is High GPU time times the cost within the Ultra budget', room.roomForUltra(ULTRA_GPU_BUDGET_MS / cost - 0.1, 4) && !room.roomForUltra(ULTRA_GPU_BUDGET_MS / cost + 0.5, 4) && !room.roomForUltra(3, 12))
  check('without timestamps only a dedicated GPU tries Ultra', new TierGovernor('dedicated', cost).roomForUltra(null, 4) && !room.roomForUltra(null, 4))
}

if (failures > 0) {
  console.log(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('render settings ok')
