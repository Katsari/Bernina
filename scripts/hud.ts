/**
 * HUD layout and behaviour checks across screen sizes.
 *
 * `npm run hud -- [--built] [--theme=dark|light|both] [--size=name,name]` writes `hud.json` and
 * PNGs to `renders/step11/hud/`. One group only: `--intro-only`, `--weather-only`, `--captions`,
 * `--photo` (with `--renders` and `--photo-time=golden`), `--peaks`, `--controls`, `--pause-map`,
 * `--polish`, `--throttle`, `--ride-touch`, `--loading`, `--eagle-hud`, `--controls-modes` (captures to
 * `renders/hud-h1/`), `--eagle-touch` (a phone and a tablet, captures to
 * `renders/hud-h2/`), `--races` (medals and the journal's Races page on a desktop
 * and a tablet, captures to `renders/eagle-h3/`).
 */
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright'
import { CAPTIONS } from '../app/data/captions'
import { touchZones } from '../app/engine/flight/zones'
import { frameOpening, stampBox, PHOTO_FRAMES } from '../app/engine/photo/look'
import { coverCrop } from '../app/engine/photo/encode-crop'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const OUT = join(ROOT, 'renders/step11/hud')
/** Where the eagle HUD check puts its crop. */
const EAGLE_HUD_OUT = join(ROOT, 'renders/eagle-e4')
const CONTROLS_OUT = join(ROOT, 'renders/hud-h1')
const EAGLE_TOUCH_OUT = join(ROOT, 'renders/hud-h2')
/** The eagle's touch flow runs on these only; the first one saves the captures. */
const EAGLE_TOUCH_SIZES: Size[] = [
  { name: 'phone-390-portrait', width: 390, height: 844, touch: true },
  { name: 'tablet-landscape', width: 1180, height: 820, touch: true },
]
const RACES_OUT = join(ROOT, 'renders/eagle-h3')
/** The races check runs on these: the keyboard one also races a leg to the results. */
const RACES_SIZES: Size[] = [
  { name: 'desktop-1080p', width: 1920, height: 1080, touch: false },
  { name: 'tablet-landscape', width: 1180, height: 820, touch: true },
]
const PHOTO_OUT = join(ROOT, 'renders/photomode19')
const PHOTO_SIZES = new Set(['desktop-1080p', 'pixel7-landscape', 'pixel7-portrait', 'phone-640-portrait', 'iphone-se-landscape'])

interface Size {
  name: string
  width: number
  height: number
  touch: boolean
}

const SIZES: Size[] = [
  { name: 'pixel7-landscape', width: 839, height: 412, touch: true },
  { name: 'pixel7-portrait', width: 412, height: 839, touch: true },
  { name: 'iphone-se-landscape', width: 667, height: 375, touch: true },
  { name: 'iphone-se-portrait', width: 375, height: 667, touch: true },
  { name: 'ipad-landscape', width: 1024, height: 768, touch: true },
  { name: 'ipad-portrait', width: 768, height: 1024, touch: true },
  { name: 'phone-640-landscape', width: 640, height: 360, touch: true },
  { name: 'phone-640-portrait', width: 360, height: 640, touch: true },
  { name: 'desktop-720p', width: 1280, height: 720, touch: false },
  { name: 'desktop-1080p', width: 1920, height: 1080, touch: false },
  { name: 'desktop-1440p', width: 2560, height: 1440, touch: false },
]

/** Chips pinned for the layout check: label, spot title, aligned, missing condition. */
const CHIP_CASES: [string, string, boolean, string][] = [
  ['longest title', 'The dog at Bernina Diavolezza', true, ''],
  ['longest need', 'Lago di Poschiavo', true, 'time:golden'],
]

/** The HUD pieces compared with each other. Dock buttons count one by one. */
const PIECES = ['.place', '.altimeter', '.postcard', '.edge-hint', '.notice', '.tip', '.caption', '.hint', '.dock > button', '.throttle', '.gauge', '.pilot__tape', '#hud-sheet', '#hud-menu', '#hud-journal .journal__card', '.photo__card']

interface Box {
  name: string
  x: number
  y: number
  width: number
  height: number
  dock: boolean
}

async function boxes(page: Page): Promise<Box[]> {
  return page.evaluate(`(() => {
    const out = []
    for (const selector of ${JSON.stringify(PIECES)}) {
      for (const el of document.querySelectorAll(selector)) {
        if (el.closest('[data-hud-decor]')) continue
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        const name = el.getAttribute('aria-label') || selector
        out.push({ name, x: r.x, y: r.y, width: r.width, height: r.height, dock: selector === '.dock > button' })
      }
    }
    return out
  })()`)
}

const PANELS = ['.place', '.postcard', '.altimeter', '.hint', '.notice', '.tip', '.caption', '.edge-hint', '#hud-menu', '#hud-sheet', '#hud-journal .journal__card', '.photo__card', '.photobar', '.photo-mode__status', '.photo-mode__done']

interface Clash {
  panel: string
  what: string
  detail: string
}

/** Buttons drawn over text not their own, and text cut short by an ellipsis or its panel's right edge. */
async function textClashes(page: Page): Promise<Clash[]> {
  return page.evaluate(`(() => {
    const out = []
    const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
    for (const selector of ${JSON.stringify(PANELS)}) {
      for (const panel of document.querySelectorAll(selector)) {
        if (panel.closest('[data-hud-decor]')) continue
        if (!panel.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        const frame = panel.getBoundingClientRect()
        const buttons = [...panel.querySelectorAll('button, a')].filter((b) => b.checkVisibility({ checkVisibilityCSS: true }))
        const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent.trim()
          if (!text || !node.parentElement.checkVisibility({ checkVisibilityCSS: true })) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const r of range.getClientRects()) {
            if (r.width < 1 || r.height < 1 || !hit(r, frame)) continue
            for (const button of buttons) {
              if (button.contains(node)) continue
              if (hit(r, button.getBoundingClientRect())) {
                out.push({ panel: selector, what: 'button over text', detail: (button.getAttribute('aria-label') || button.textContent.trim()) + ' over "' + text.slice(0, 40) + '"' })
              }
            }
            if (r.right > frame.right + 1) out.push({ panel: selector, what: 'text past the edge', detail: '"' + text.slice(0, 40) + '" ends ' + (r.right - frame.right).toFixed(0) + ' px out' })
          }
          const el = node.parentElement
          const style = getComputedStyle(el)
          if (style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) {
            out.push({ panel: selector, what: 'text cut short', detail: '"' + text.slice(0, 40) + '"' })
          }
        }
      }
    }
    return out
  })()`)
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0.5 && h > 0.5 ? w * h : 0
}

function gap(a: Box, b: Box): number {
  const dx = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width), 0)
  const dy = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height), 0)
  return Math.max(dx, dy)
}

interface Row {
  size: string
  what: string
  ok: boolean
  got: string
}

type Theme = 'dark' | 'light'

/** The brightest and darkest things the panel sits over: noon snow and the night zenith. */
const BACKDROPS: [string, [number, number, number]][] = [
  ['snow', [0xf2, 0xf4, 0xf7]],
  ['night sky', [0x0b, 0x2c, 0x53]],
]

function parseColour(css: string): [number, number, number, number] {
  const n = css.match(/[\d.]+/g)!.map(Number)
  return [n[0]!, n[1]!, n[2]!, n[3] ?? 1]
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast of a text colour over a translucent plate over a backdrop. The blur is ignored, which only helps. */
function contrastOver(text: string, plate: string, backdrop: [number, number, number]): number {
  const [pr, pg, pb, pa] = parseColour(plate)
  const mix = (p: number, b: number) => p * pa + b * (1 - pa)
  const under: [number, number, number] = [mix(pr, backdrop[0]), mix(pg, backdrop[1]), mix(pb, backdrop[2])]
  const [tr, tg, tb] = parseColour(text)
  const a = luminance([tr, tg, tb])
  const b = luminance(under)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** DOM clicks, since a software renderer can keep a button from ever counting as stable for Playwright. */
async function openSettings(page: Page, touch: boolean): Promise<void> {
  await page.evaluate("document.querySelector('.dock__menu').click()")
  if (touch) {
    await page.waitForSelector('.sheet__settings', { timeout: 3000 })
    await page.evaluate("document.querySelector('.sheet__settings').click()")
  }
  // Past the sheet's rise, which settles with a small overshoot.
  await page.waitForTimeout(500)
}

async function menuTab(page: Page, tab: 'world' | 'view' | 'settings' | 'about'): Promise<void> {
  await page.evaluate(`document.getElementById('menu-tab-${tab}').click()`)
  await page.waitForTimeout(400)
}

async function closeSettings(page: Page, touch: boolean): Promise<void> {
  await page.evaluate(touch ? "document.querySelector('#hud-menu [aria-label=\"Close the settings\"]').click()" : "document.querySelector('.dock__menu').click()")
  await page.waitForTimeout(200)
}

async function checkSize(browser: Browser, origin: string, size: Size, rows: Row[], theme: Theme): Promise<void> {
  const context = await browser.newContext({
    colorScheme: theme,
    viewport: { width: size.width, height: size.height },
    screen: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
  })
  const page = await context.newPage()
  const name = theme === 'dark' ? size.name : `${size.name}-light`
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: name, what, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true', null, { timeout: 120_000 })
  await page.waitForTimeout(500)

  const colours = (await page.evaluate(`(() => {
    const panel = document.querySelector('.dock__button')
    const dim = document.querySelector('.dock__label')
    return { plate: getComputedStyle(panel).backgroundColor, text: getComputedStyle(panel).color, dim: getComputedStyle(dim).color }
  })()`)) as { plate: string; text: string; dim: string }
  for (const [label, colour] of [['text', colours.text], ['labels', colours.dim]] as const) {
    const worst = Math.min(...BACKDROPS.map(([, backdrop]) => contrastOver(colour, colours.plate, backdrop)))
    const detail = BACKDROPS.map(([where, backdrop]) => `${where} ${contrastOver(colour, colours.plate, backdrop).toFixed(1)}`).join(', ')
    add(`button ${label} 4.5:1 over snow and night`, worst >= 4.5, detail)
  }

  const inside = (b: Box) => b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= size.width + 0.5 && b.y + b.height <= size.height + 0.5
  const list = await boxes(page)
  const zones = touchZones(size.width, size.height)
  const zoneBoxes: Box[] = [
    { name: 'joystick zone', ...zones.stick, dock: false },
    { name: 'drag zone', ...zones.drag, dock: false },
  ]

  const layout = (label: string, pieces: Box[]) => {
    for (const b of pieces) if (!inside(b)) add(`${label}: ${b.name} inside the viewport`, false, `${b.x.toFixed(0)},${b.y.toFixed(0)} ${b.width.toFixed(0)} by ${b.height.toFixed(0)}`)
    let overlaps = 0
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j < pieces.length; j++) {
        const area = overlap(pieces[i]!, pieces[j]!)
        if (area > 0) {
          overlaps++
          add(`${label}: ${pieces[i]!.name} clear of ${pieces[j]!.name}`, false, `${area.toFixed(0)} px2 overlap`)
        }
      }
    }
    add(`${label}: ${pieces.length} pieces, none overlapping, all inside`, overlaps === 0 && pieces.every(inside), pieces.map((b) => b.name).join(', '))
    if (!size.touch) return
    let inZone = 0
    for (const b of pieces) {
      for (const z of zoneBoxes) {
        const area = overlap(b, z)
        if (area > 0) {
          inZone++
          add(`${label}: ${b.name} clear of the ${z.name}`, false, `${area.toFixed(0)} px2 overlap`)
        }
      }
    }
    add(`${label}: touch zones clear`, inZone === 0, zoneBoxes.map((z) => `${z.name} ${z.x.toFixed(0)},${z.y.toFixed(0)} ${z.width.toFixed(0)} by ${z.height.toFixed(0)}`).join('; '))
  }
  layout('on load', list)
  const readable = async (label: string) => {
    const clashes = await textClashes(page)
    add(`${label}: no button over text, no text cut short`, clashes.length === 0, clashes.map((c) => `${c.panel} ${c.what}: ${c.detail}`).join('; '))
  }
  await readable('on load')
  // The viewfinder is drawn over the scene on purpose, but not over the
  // place caption or the buttons.
  const corners = (await page.evaluate(`[...document.querySelectorAll('.frame__corner')].filter((el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).map((el) => { const r = el.getBoundingClientRect(); return { name: 'viewfinder corner', x: r.x, y: r.y, width: r.width, height: r.height, dock: false } })`)) as Box[]
  if (corners.length > 0) {
    const hits = corners.flatMap((c) => list.filter((b) => b.name === '.place' || b.dock).filter((b) => overlap(c, b) > 0).map((b) => b.name))
    add('viewfinder clear of the place caption and the dock', hits.length === 0, hits.join(', ') || `${corners.length} corners`)
  }

  const dock = list.filter((b) => b.dock)
  const least = size.touch ? 44 : 48
  add(`dock buttons ${least} px or more`, dock.every((b) => b.width >= least - 0.5 && b.height >= least - 0.5), dock.map((b) => `${b.width.toFixed(0)}x${b.height.toFixed(0)}`).join(' '))
  let closest = Infinity
  for (let i = 0; i < dock.length; i++) for (let j = i + 1; j < dock.length; j++) closest = Math.min(closest, gap(dock[i]!, dock[j]!))
  add('dock buttons 8 px apart', closest >= 7.5, `closest ${closest.toFixed(1)} px`)
  // A touch screen keeps Menu and Photo; the rest is in the sheet behind Menu.
  const dockCount = size.touch ? 2 : 5
  add(`dock has ${dockCount} buttons`, dock.length === dockCount, `${dock.length}`)
  if (size.touch) {
    add('dock clear of the joystick half', dock.every((b) => b.x >= size.width / 2), `leftmost ${Math.min(...dock.map((b) => b.x)).toFixed(0)} of ${size.width}`)
    const slider = list.find((b) => b.name === '.throttle')
    add('desktop throttle lever hidden', !list.some((b) => b.name === 'Throttle'), '')
    add('throttle slider shown, 48 px wide and at least 100 px tall', !!slider && slider.width >= 48 && slider.height >= 100, slider ? `${slider.width.toFixed(0)} by ${slider.height.toFixed(0)}` : 'not visible')
  }
  if (!size.touch) {
    const lever = list.find((b) => b.name === 'Throttle')
    add('desktop throttle lever shown at the lower right', !!lever && lever.x > size.width * 0.8 && lever.y > size.height / 2, lever ? `${lever.x.toFixed(0)},${lever.y.toFixed(0)} ${lever.width.toFixed(0)} by ${lever.height.toFixed(0)}` : 'not visible')
    const tape = (await page.evaluate(`(() => { const r = document.querySelector('.gauge__tape').getBoundingClientRect(); return [r.width, r.height] })()`)) as [number, number]
    add('lever tape 8 to 12 px wide, 120 to 160 px tall', tape[0] >= 8 && tape[0] <= 12 && tape[1] >= 120 && tape[1] <= 160, `${tape[0]} by ${tape[1]}`)
  }
  await page.screenshot({ path: join(OUT, `${name}.png`) })

  await page.evaluate("document.querySelector('.hint__close')?.click()")
  await page.waitForTimeout(1200)
  const closed = await boxes(page)
  layout('hint closed', closed)
  // The preset stands on the Lago Bianco spot, lined up and with nothing to
  // wait for, so the chip names it.
  const chipText = async () => (await page.evaluate("[...(document.querySelector('.postcard')?.children ?? [])].map((el) => el.textContent.trim()).join(' ')")) as string
  const ready = await chipText()
  add('postcard chip shows near a spot', closed.some((b) => b.name === '.postcard'), ready)
  add(`postcard chip: "Postcard: Lago Bianco" and ${size.touch ? 'Tap Photo' : 'Press P'}`, ready === `Postcard: Lago Bianco ${size.touch ? 'Tap Photo' : 'Press P'}`, ready)
  const label = (await page.evaluate(`[...document.querySelectorAll('[data-hud-decor]')].map((el) => el.textContent.trim()).join('') + (document.querySelector('.frame__label') ? ' .frame__label' : '')`)) as string
  add('no centred label in the viewfinder', label === '', label)
  for (const [what, near, aligned, need] of CHIP_CASES) {
    await page.evaluate(`window.__postcardChip(${JSON.stringify(near)}, ${aligned}, ${JSON.stringify(need)})`)
    await page.waitForTimeout(450)
    const pieces = await boxes(page)
    add(`chip ${what}: shown`, pieces.some((b) => b.name === '.postcard'), await chipText())
    layout(`chip ${what}`, pieces)
    await readable(`chip ${what}`)
    if (size.name === 'desktop-1080p' || size.name === 'phone-640-portrait' || size.name === 'phone-640-landscape') await page.screenshot({ path: join(OUT, `${name}-chip-${what.split(' ').at(-1)}.png`) })
  }
  await page.evaluate("window.__postcardChip('', false, '')")
  // The longest tip, so the widest card is the one checked.
  await page.evaluate("window.__showTip('cinematic')")
  await page.waitForTimeout(600)
  const withTip = await boxes(page)
  add('tip shows', withTip.some((b) => b.name === '.tip'), withTip.find((b) => b.name === '.tip') ? 'visible' : 'not visible')
  layout('tip shown', withTip)
  await readable('tip shown')
  if (size.name === 'desktop-1080p' || size.name === 'phone-640-portrait') await page.screenshot({ path: join(OUT, `${name}-tip.png`) })
  await page.keyboard.press('KeyH')
  await page.waitForTimeout(600)
  const pilot = await boxes(page)
  add('pilot view: tip still shown', pilot.some((b) => b.name === '.tip'), '')
  layout('pilot view', pilot)
  await readable('pilot view')
  // On a touch screen the chip steps aside for the tip; once the tip is
  // closed it comes back and is laid out with the heading tape.
  await page.evaluate("document.querySelector('.tip__close')?.click()")
  // Past the tip's fade-out, which the chip's fade-in crosses on purpose.
  await page.waitForTimeout(1200)
  const pilotChip = await boxes(page)
  add('pilot view: chip shown once the tip closes', pilotChip.some((b) => b.name === '.postcard'), '')
  layout('pilot view with the chip', pilotChip)
  if (size.touch) add('touch: chip hidden while the tip shows', !pilot.some((b) => b.name === '.postcard'), '')
  const upright = size.touch && size.height > size.width && size.height <= 1000
  const tape = pilot.find((b) => b.name === 'Heading')
  add(`pilot view: heading tape ${upright ? 'left out' : 'shown'}`, upright ? !tape : !!tape, tape ? `${tape.x.toFixed(0)},${tape.y.toFixed(0)} ${tape.width.toFixed(0)} by ${tape.height.toFixed(0)}` : 'none')
  const agl = (await page.evaluate("document.querySelector('.altimeter--on')?.getAttribute('aria-label') ?? ''")) as string
  add('pilot view: the altimeter shows', /metres above the (ground|sea)/.test(agl), agl)
  await page.screenshot({ path: join(OUT, `${name}-pilot.png`) })
  await page.keyboard.press('KeyH')
  await page.waitForTimeout(200)
  const hidden = await boxes(page)
  add('H again: hidden, nothing on screen', hidden.length === 0, hidden.map((b) => b.name).join(', '))
  await page.keyboard.press('KeyH')
  await page.waitForTimeout(200)
  const minimal = await boxes(page)
  add('H again: minimal, no heading tape', minimal.some((b) => b.name === '.place') && !minimal.some((b) => b.name === 'Heading'), minimal.map((b) => b.name).join(', '))
  await openSettings(page, size.touch)
  const withMenu = await boxes(page)
  const menu = withMenu.find((b) => b.name === 'Menu' && !b.dock)
  add('menu opens inside the viewport', !!menu && inside(menu), menu ? `${menu.x.toFixed(0)},${menu.y.toFixed(0)} ${menu.width.toFixed(0)} by ${menu.height.toFixed(0)}` : 'not visible')
  // On a touch screen the settings are a sheet over the buttons, closed by its own button.
  if (!size.touch) add('menu clear of the dock', !!menu && withMenu.filter((b) => b.dock).every((b) => overlap(b, menu) === 0), '')
  if (size.touch && size.height <= 520) {
    const panel = withMenu.find((b) => b.name === '.place')
    add('menu clear of the place caption', !!menu && !!panel && overlap(menu, panel) === 0, panel && menu ? `panel right ${(panel.x + panel.width).toFixed(0)}, menu left ${menu.x.toFixed(0)}` : '')
  }
  await readable('menu open')
  for (const tab of ['world', 'view', 'settings', 'about'] as const) {
    await menuTab(page, tab)
    const fit = (await page.evaluate(`(() => {
      const panel = document.querySelector('#hud-menu').getBoundingClientRect()
      const body = document.querySelector('#hud-menu .menu__body')
      return { scroll: body.scrollHeight - body.clientHeight, inside: panel.top >= -0.5 && panel.left >= -0.5 && panel.bottom <= innerHeight + 0.5 && panel.right <= innerWidth + 0.5, height: panel.height }
    })()`)) as { scroll: number; inside: boolean; height: number }
    const noScroll = size.touch || size.height < 1080 || fit.scroll <= 1
    add(`menu page ${tab}: inside the viewport${size.touch || size.height < 1080 ? '' : ', no scrolling'}`, fit.inside && noScroll, `${fit.height.toFixed(0)} px tall, ${fit.scroll.toFixed(0)} px to scroll`)
    await readable(`menu page ${tab}`)
  }
  await menuTab(page, 'view')
  const view = (await page.evaluate(`(() => {
    const menu = document.querySelector('#hud-menu').getBoundingClientRect()
    const out = []
    for (const b of document.querySelectorAll('#hud-menu .view button')) {
      const r = b.getBoundingClientRect()
      if (r.left < menu.left - 0.5 || r.right > menu.right + 0.5) out.push((b.textContent.trim() || '?') + ' outside the menu')
      const label = b.querySelector('.view__name')
      if (label) {
        const l = label.getBoundingClientRect()
        if (l.left < r.left - 0.5 || l.right > r.right + 0.5 || l.bottom > r.bottom + 0.5 || label.scrollWidth > label.clientWidth + 1) out.push(label.textContent.trim() + ' spills out of its button')
      }
    }
    const count = (sel) => document.querySelectorAll('#hud-menu .view ' + sel).length
    const parts = [count('.view__tile'), count('.view__cameras button'), document.querySelectorAll('#hud-menu [aria-label="Season"] button').length, count('button.view__captions'), count('button.view__peaks'), count('button.view__wind')]
    return { count: count('button'), parts, out }
  })()`)) as { count: number; parts: number[]; out: string[] }
  add(
    'menu: View page, 3 styles, 4 cameras, captions, peak names and wind switches, all fit; 3 seasons in World',
    view.count === 10 && view.parts.join() === '3,4,3,1,1,1' && view.out.length === 0,
    view.out.join('; ') || `${view.count} buttons (${view.parts.join(', ')})`,
  )
  await menuTab(page, 'about')
  await page.evaluate("document.querySelector('#hud-menu .credits__more')?.click()")
  await page.waitForTimeout(400)
  await readable('menu About page, a licence open')
  await page.screenshot({ path: join(OUT, `${name}-credits.png`) })
  await page.evaluate("document.querySelector('#hud-menu .credits__more')?.click()")
  await menuTab(page, 'world')
  await page.screenshot({ path: join(OUT, `${name}-menu.png`) })
  await closeSettings(page, size.touch)
  await page.keyboard.press('KeyJ')
  await page.waitForTimeout(200)
  const card = (await boxes(page)).find((b) => b.name === '#hud-journal .journal__card')
  add('journal opens inside the viewport', !!card && inside(card), card ? `${card.width.toFixed(0)} by ${card.height.toFixed(0)}` : 'not visible')
  await readable('journal open')
  const missions = (await page.evaluate(`(() => {
    const card = document.querySelector('#hud-journal .journal__card').getBoundingClientRect()
    const items = [...document.querySelectorAll('.journal__mission')]
    const complete = items.filter((li) => li.querySelector('.journal__name')?.textContent.trim() && li.querySelector('.journal__need') && li.querySelector('.journal__hint')?.textContent.trim())
    const outside = items.filter((li) => { const r = li.getBoundingClientRect(); return r.left < card.left - 0.5 || r.right > card.right + 0.5 })
    const heads = [...document.querySelectorAll('#hud-journal .journal__section')].map((h) => h.firstChild.textContent.trim())
    const taken = document.querySelectorAll('.journal__taken > li').length
    return { items: items.length, complete: complete.length, outside: outside.length, heads, taken }
  })()`)) as { items: number; complete: number; outside: number; heads: string[]; taken: number }
  add(
    'journal: postcards as a mission list, open then taken',
    missions.items + missions.taken === 10 && missions.complete === missions.items && missions.outside === 0 && missions.heads.join() === 'To take,Taken,Animals',
    `${missions.items} open, ${missions.complete} complete, ${missions.outside} outside, ${missions.taken} taken, sections ${missions.heads.join(', ')}`,
  )
  await page.screenshot({ path: join(OUT, `${name}-journal.png`) })
  await page.click('.journal__tab >> text=Discoveries')
  await page.waitForTimeout(200)
  const found = (await page.evaluate(`(() => {
    const card = document.querySelector('#hud-journal .journal__card').getBoundingClientRect()
    const items = [...document.querySelectorAll('.journal__discoveries > li')]
    const outside = items.filter((li) => { const r = li.getBoundingClientRect(); return r.left < card.left - 0.5 || r.right > card.right + 0.5 })
    return { items: items.length, outside: outside.length, inside: card.left >= -0.5 && card.top >= -0.5 && card.right <= innerWidth + 0.5 && card.bottom <= innerHeight + 0.5 }
  })()`)) as { items: number; outside: number; inside: boolean }
  add('journal: Discoveries page, 7 cards inside the viewport', found.items === 7 && found.outside === 0 && found.inside, `${found.items} cards, ${found.outside} outside`)
  await readable('discoveries open')
  if (size.name === 'phone-640-portrait' || size.name === 'desktop-1080p') await page.screenshot({ path: join(OUT, `${name}-discoveries.png`) })
  await page.keyboard.press('KeyJ')
  await page.waitForTimeout(200)

  await page.keyboard.press('KeyP')
  const opened = await page.waitForSelector('.photo__card', { timeout: 10_000 }).then(() => true, () => false)
  await page.waitForTimeout(300)
  const photo = (await boxes(page)).find((b) => b.name === '.photo__card')
  add('photo modal opens inside the viewport', opened && !!photo && inside(photo), photo ? `${photo.width.toFixed(0)} by ${photo.height.toFixed(0)}` : 'not visible')
  if (opened) {
    const buttons = (await page.evaluate(`[...document.querySelectorAll('.photo__button')].filter((b) => b.checkVisibility()).map((b) => { const r = b.getBoundingClientRect(); return r.width >= 48 && r.height >= 48 && r.bottom <= innerHeight })`)) as boolean[]
    add('photo modal buttons 48 px and on screen', buttons.length === 3 && buttons.every(Boolean), `${buttons.join(', ')}`)
    await readable('photo modal open')
  }
  await page.screenshot({ path: join(OUT, `${name}-photo.png`) })
  await context.close()
}

/** CDP touch, since Playwright's own touchscreen only taps. */
async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number): Promise<void> {
  const points = type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 8, radiusY: 8, force: 1 }]
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
}

/**
 * Every eagle and race action on a touch screen, by its buttons: fly, flap, brake and dive,
 * land on a race start mast with Land, hop and run, get ready, race, retry and leave from
 * the pause card, the results card, the Controls panel's touch tables, and the drone and back.
 */
async function eagleTouchCheck(browser: Browser, origin: string, size: Size, rows: Row[], capture: boolean): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `eagle touch: ${what}`, ok, got })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  if (capture) mkdirSync(EAGLE_TOUCH_OUT, { recursive: true })
  type Eagle = { flying: boolean; view: string; mode: string; offered: string; flap: number; dive: number; airspeed: number; held: string; x: number; y: number; z: number }
  const eagle = () => page.evaluate('window.__bird.eagle()') as Promise<Eagle>
  const phase = () => page.evaluate('window.__race.state().phase') as Promise<string>
  const visible = (selector: string) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))`) as Promise<boolean>
  const centre = async (selector: string) => {
    const box = await page.locator(selector).first().boundingBox()
    if (!box) throw new Error(`${selector} is not on screen`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const tap = async (selector: string) => {
    const at = await centre(selector)
    await page.touchscreen.tap(at.x, at.y)
    await page.waitForTimeout(400)
  }
  /** Holds a button with a real touch for `ms`, and reads the eagle just before the thumb lifts. */
  const hold = async (selector: string, ms: number) => {
    const at = await centre(selector)
    await touch(cdp, 'touchStart', at.x, at.y)
    await page.waitForTimeout(ms)
    const during = await eagle()
    await touch(cdp, 'touchEnd', at.x, at.y)
    await page.waitForTimeout(200)
    return during
  }
  const waitFor = (expression: string, ms: number) => page.waitForFunction(expression, null, { timeout: ms }).then(() => true, () => false)
  const openSheetTile = async (selector: string) => {
    await tap('.dock__menu')
    await page.waitForSelector('.sheet', { state: 'visible', timeout: 5000 })
    await page.waitForTimeout(500)
    await tap(selector)
  }

  await page.goto(`${origin}/?time=noon&weather=clear&eagle=free`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && window.__bird?.eagle().flying === true && !!window.__race', null, { timeout: 180_000 })
  await page.waitForTimeout(1500)
  add('no controls list at the start', !(await visible('.hint--on')), '')
  add('flying, the eagle buttons show: Flap, Brake, Dive, View, Call', (await visible('.eagle-touch__flap')) && (await visible('.eagle-touch__brake')) && (await visible('.eagle-touch__dive')) && (await visible('.eagle-touch button[aria-label="Call"]')), '')
  const offeredNow = (await eagle()).offered !== ''
  const landNow = await visible('.eagle-touch__land')
  add('free flight: no Tailwind or Hop, and Land only while a spot is outlined', !(await visible('.eagle-touch__tailwind')) && !(await visible('.eagle-touch__hop')) && landNow === offeredNow, `Land ${landNow}, spot ${offeredNow}`)

  const flap = await hold('.eagle-touch__flap', 900)
  add('holding Flap flaps', flap.held === 'flap', `held "${flap.held}"`)
  const brake = await hold('.eagle-touch__brake', 600)
  add('holding Brake brakes', brake.held === 'brake', `held "${brake.held}"`)
  const dive = await hold('.eagle-touch__dive', 900)
  add('holding Dive dives', dive.held === 'dive' && dive.dive > 0.05, `held "${dive.held}", dive ${dive.dive.toFixed(2)}`)
  add('every hold is let go', (await eagle()).held === '', (await eagle()).held)
  const viewBefore = (await eagle()).view
  await tap('.eagle-touch button[aria-label="Change the camera view"]')
  const viewAfter = (await eagle()).view
  add('View changes the camera view', viewAfter !== viewBefore, `${viewBefore} to ${viewAfter}`)
  await tap('.eagle-touch button[aria-label="Change the camera view"]')
  await tap('.eagle-touch button[aria-label="Call"]')
  if (capture) await page.screenshot({ path: join(EAGLE_TOUCH_OUT, 'touch-flight.png') })

  // In front of the first leg's start mast and facing it, inside the 150 m reach.
  const perch = (await page.evaluate('window.__race.courses()[0].perch')) as { x: number; y: number; z: number; heading: number }
  let offered = false
  for (const back of [60, 90]) {
    for (const turn of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const h = perch.heading + turn
      const x = perch.x - Math.sin(h) * back
      const z = perch.z - Math.cos(h) * back
      await page.evaluate(`window.__bird.place(${x}, ${perch.y + 15}, ${z}, ${h})`)
      offered = await waitFor("window.__bird.eagle().offered === 'pylon' || document.querySelector('.eagle-touch__land')?.checkVisibility() === true", 4000)
      if (offered) break
    }
    if (offered) break
  }
  add('near the start mast, Land shows', offered && (await visible('.eagle-touch__land')), `offered "${(await eagle()).offered}"`)
  if (offered) await tap('.eagle-touch__land')
  const landedAt = Date.now()
  const perched = await waitFor("window.__race.state().phase === 'perch' && window.__bird.eagle().mode === 'ground'", 60_000)
  add('Land puts it on the start mast', perched, `${await phase()}, ${(await eagle()).mode} after ${((Date.now() - landedAt) / 1000).toFixed(0)} s`)
  // The card comes once the eagle has settled on the mast.
  await waitFor("document.querySelector('.race__ready button')?.checkVisibility() === true", 15_000)
  add('on the start mast the race card shows', await visible('.race__card'), '')
  if (!perched) {
    // The rest of the flow still runs from the mast.
    await page.evaluate('window.__bird.land()')
    await waitFor("window.__race.state().phase === 'perch'", 20_000)
  }
  add('standing, Hop and Run show and Flap goes', (await visible('.eagle-touch__hop')) && (await visible('.eagle-touch__run')) && !(await visible('.eagle-touch__flap')), '')
  add('on the start perch, the card has Get ready', await visible('.race__ready button'), '')
  const run = await hold('.eagle-touch__run', 300)
  add('holding Run runs', run.held === 'run', `held "${run.held}"`)
  if (capture) await page.screenshot({ path: join(EAGLE_TOUCH_OUT, 'touch-perch.png') })

  await tap('.race__ready button')
  const started = await waitFor("['ready', 'racing'].includes(window.__race.state().phase)", 10_000)
  add('Get ready starts the leg', started, await phase())
  await waitFor("window.__race.state().phase === 'racing' && window.__bird.eagle().mode === 'flight'", 30_000)
  const racingFlap = await hold('.eagle-touch__flap', 1500)
  add('racing, Flap still flaps', racingFlap.held === 'flap' && (await phase()) === 'racing', `${await phase()}, held "${racingFlap.held}"`)
  await page.waitForTimeout(1500)
  if (capture) await page.screenshot({ path: join(EAGLE_TOUCH_OUT, 'touch-race.png') })

  await openSheetTile('.sheet__pause')
  const paused = await waitFor("document.querySelector('.pause__retry')?.checkVisibility() === true", 5000)
  add('Menu, then Pause, shows Retry and Leave race', paused && (await visible('.pause__leave')), '')
  if (paused) await tap('.pause__retry')
  const retried = await waitFor("['perch', 'ready'].includes(window.__race.state().phase) || (window.__race.state().phase === 'racing' && window.__race.state().time < 3)", 15_000)
  add('Retry goes back to the start mast', retried, await phase())
  await waitFor("window.__race.state().phase === 'racing' && window.__bird.eagle().mode === 'flight'", 40_000)

  // Landing short ends the leg, which brings up the results card.
  await page.evaluate("(() => { const b = window.__bird; const spot = b.spots(400).find((s) => s.kind !== 'train'); return spot ? b.land(spot) : false })()")
  const failed = await waitFor("['failed', 'finished'].includes(window.__race.state().phase)", 60_000)
  await waitFor("document.querySelector('.race__results .race__button--main')?.checkVisibility() === true", 10_000)
  add('the results card shows its buttons, and the eagle buttons step aside', failed && (await visible('.race__results .race__button--main')) && !(await visible('.eagle-touch')), await phase())
  if (failed) await tap('.race__results .race__button--main')
  add('the results card Retry goes back to the start', await waitFor("['perch', 'ready'].includes(window.__race.state().phase) || (window.__race.state().phase === 'racing' && window.__race.state().time < 3)", 15_000), await phase())
  // Off the mast, since leaving while still on it only goes back to the start card.
  await waitFor("window.__race.state().phase === 'racing' && window.__bird.eagle().mode === 'flight'", 60_000)
  await openSheetTile('.sheet__pause')
  if (await waitFor("document.querySelector('.pause__leave')?.checkVisibility() === true", 5000)) await tap('.pause__leave')
  add('Leave race goes back to free flight', await waitFor("window.__race.state().phase === 'off'", 15_000), await phase())

  if ((await eagle()).mode !== 'ground') {
    await page.evaluate("(() => { const b = window.__bird; const spot = b.spots(400).find((s) => s.kind !== 'train'); return spot ? b.land(spot) : false })()")
    await waitFor("window.__bird.eagle().mode === 'ground'", 60_000)
  }
  if (await waitFor("document.querySelector('.eagle-touch__hop')?.checkVisibility() === true", 5000)) {
    await hold('.eagle-touch__hop', 1600)
    add('holding Hop takes off', await waitFor("['takeoff', 'flight'].includes(window.__bird.eagle().mode)", 5000), (await eagle()).mode)
  } else add('holding Hop takes off', false, `no Hop button, ${(await eagle()).mode}`)

  await openSheetTile('.sheet__tile >> text=Help')
  await page.waitForTimeout(500)
  const rows1 = (await page.evaluate(`[...document.querySelectorAll('.hint .hint__row dt')].map((el) => el.textContent.trim())`)) as string[]
  const device = ((await page.textContent('.hint .hint__device').catch(() => '')) ?? '').trim()
  add('Help opens the Controls panel with the eagle touch controls', device === 'Touch' && ['Flap', 'Brake', 'Dive', 'Land', 'Hop', 'Run', 'View', 'Call'].every((k) => rows1.includes(k)), `${device}: ${rows1.join(', ')}`)
  await tap('#hint-tab-race')
  const rows2 = (await page.evaluate(`[...document.querySelectorAll('.hint .hint__row dt')].map((el) => el.textContent.trim())`)) as string[]
  add('the Race tab lists Land, Get ready and Tailwind', ['Land', 'Get ready', 'Tailwind'].every((k) => rows2.includes(k)), rows2.join(', '))
  await tap('.hint__close')

  await openSheetTile('.sheet__flyer')
  const drone = await waitFor('window.__bird.eagle().flying === false', 10_000)
  add('Menu, then Fly the drone, switches to the drone, and the eagle buttons go', drone && !(await visible('.eagle-touch')), '')
  await openSheetTile('.sheet__flyer')
  add('Menu, then Fly the eagle, switches back', await waitFor('window.__bird.eagle().flying === true', 10_000), '')
  add('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
  await context.close()
}

/** In eagle mode there is no throttle lever or gauge; the eagle's speed shows in km/h where the gauge stands. A crop of that corner goes to `EAGLE_HUD_OUT`. */
/**
 * Medals and the journal's Races page from a seeded save: leg 1 silver with
 * its date, leg 2 a time with no medal saved before dates were kept, leg 3
 * locked. On the keyboard size it also checks the map's race starts, the
 * race card on the start mast, and a raced leg's results card, then that the
 * new best reaches the journal.
 */
async function racesCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.touch, hasTouch: size.touch, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `races: ${what}`, ok, got })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  mkdirSync(RACES_OUT, { recursive: true })
  const flown = Date.UTC(2026, 9, 9, 15)
  const seed = { version: 2, best: { 'lagalb-ospizio/base': 300, 'ospizio-alpgruem/base': 330 }, at: { 'lagalb-ospizio/base': flown } }
  await page.addInitScript((record) => {
    if (!sessionStorage.getItem('races-seeded')) {
      localStorage.setItem('bernina.eagle.v1', record)
      sessionStorage.setItem('races-seeded', '1')
    }
  }, JSON.stringify(seed))
  const waitFor = (expression: string, ms: number) => page.waitForFunction(expression, null, { timeout: ms }).then(() => true, () => false)
  const press = async (selector: string) => {
    if (size.touch) {
      const box = await page.locator(selector).first().boundingBox()
      if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    } else {
      await page.locator(selector).first().focus()
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(400)
  }
  type RaceRow = { title: string; shut: boolean; medal: string; time: string; sub: string; pars: number }
  const readRows = () =>
    page.evaluate(`[...document.querySelectorAll('.journal__race')].map((li) => ({
      title: li.querySelector('.journal__race-name')?.textContent.trim() ?? '',
      shut: li.classList.contains('journal__race--shut'),
      medal: li.querySelector('.journal__race-best .medal')?.getAttribute('class') ?? '',
      time: li.querySelector('.journal__race-time')?.textContent.trim() ?? '',
      sub: li.querySelector('.journal__race-sub')?.textContent.trim() ?? '',
      pars: li.querySelectorAll('.journal__race-par .medal').length,
    }))`) as Promise<RaceRow[]>

  await page.goto(`${origin}/?time=noon&weather=clear&eagle=free`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && window.__bird?.eagle().flying === true && window.__race?.courses().length === 3', null, { timeout: 180_000 })
  await page.waitForTimeout(1000)
  await page.keyboard.press('KeyJ')
  await page.waitForSelector('#hud-journal .journal__card', { state: 'visible', timeout: 5000 })
  await press('.journal__tab >> text=Races')
  const shown = await waitFor("document.querySelector('.journal__tab--on')?.textContent.trim() === 'Races' && document.querySelectorAll('.journal__race').length === 3", 3000)
  add(`the Races tab opens by ${size.touch ? 'touch' : 'keyboard'}`, shown, '')
  await page.waitForTimeout(400)
  const list = await readRows()
  const [one, two, three] = list
  add('one row per leg in line order, named by its stations', list.map((r) => r.title).join(' | ') === 'Bernina Lagalb to Ospizio Bernina | Ospizio Bernina to Alp Grüm | Alp Grüm to Cavaglia', list.map((r) => r.title).join(' | '))
  add('leg 1: silver, its best time and the day it was flown', !!one && one.medal.includes('medal--silver') && one.time === '5:00.0' && one.sub === 'Flown 9 Oct 2026' && one.pars === 3, JSON.stringify(one))
  add('leg 2: no medal for a slow time, and no date for an old save', !!two && two.medal.includes('medal--none') && two.time === '5:30.0' && two.sub === '' && two.pars === 3, JSON.stringify(two))
  add('leg 3: locked, with how it opens', !!three && three.shut && three.sub.includes('Opens with a bronze') && three.pars === 0, JSON.stringify(three))
  const count = ((await page.textContent('.journal__count')) ?? '').replace(/\s+/g, ' ').trim()
  add('the header counts the medals won', count === '1 of 3 medals won', count)
  const fit = (await page.evaluate(`(() => {
    const card = document.querySelector('#hud-journal .journal__card')
    const box = card.getBoundingClientRect()
    const out = [...card.querySelectorAll('.journal__race, .journal__tab')].filter((el) => { const r = el.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5 }).length
    return { out, wide: card.scrollWidth > card.clientWidth + 1, inView: box.bottom <= innerHeight + 0.5 && box.top >= -0.5 }
  })()`)) as { out: number; wide: boolean; inView: boolean }
  add('rows and tabs inside the journal, no sideways scroll', fit.out === 0 && !fit.wide && fit.inView, JSON.stringify(fit))
  if (!size.touch) await page.locator('#hud-journal .journal__card').screenshot({ path: join(RACES_OUT, 'journal-races.png') })
  await page.keyboard.press('KeyJ')
  await page.waitForSelector('#hud-journal', { state: 'hidden', timeout: 5000 }).catch(() => {})

  if (!size.touch) {
    await page.keyboard.press('KeyM')
    await page.waitForTimeout(800)
    const badges = (await page.evaluate("[...document.querySelectorAll('.map__race .medal')].map((m) => m.getAttribute('class'))")) as string[]
    add('the map hangs the best medal on leg 1\'s race start only', badges.length === 1 && badges[0]!.includes('medal--silver'), badges.join(', '))
    await page.keyboard.press('KeyM')
    await page.waitForTimeout(500)

    const perch = (await page.evaluate('window.__race.courses()[0].perch')) as { x: number; y: number; z: number; heading: number }
    let offered = false
    for (const back of [40, 60, 90]) {
      for (const turn of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        const h = perch.heading + turn
        await page.evaluate(`window.__bird.place(${perch.x - Math.sin(h) * back}, ${perch.y + 12}, ${perch.z - Math.cos(h) * back}, ${h})`)
        offered = await waitFor("window.__bird.eagle().offered === 'pylon'", 4000)
        if (offered) break
      }
      if (offered) break
    }
    if (offered) await page.keyboard.press('KeyE')
    const perched = await waitFor("window.__race.state().phase === 'perch' && document.querySelector('.race__card')?.checkVisibility() === true", 60_000)
    await page.waitForTimeout(600)
    const card = (await page.evaluate(`({ best: document.querySelector('.race__best .medal')?.getAttribute('class') ?? '', label: document.querySelector('.race__best .medal')?.getAttribute('aria-label') ?? '', pars: document.querySelectorAll('.race__par .medal').length })`)) as { best: string; label: string; pars: number }
    add('the race card on the start mast shows the best medal and the three medal times as icons', perched && card.best.includes('medal--silver') && card.label === 'Silver medal' && card.pars === 3, JSON.stringify(card))

    await page.keyboard.press('Enter')
    const racing = await waitFor("window.__race.state().phase === 'racing'", 20_000)
    // The full leg takes five minutes: the bot flies on from the safe line's last stretch, still racing.
    const line = (await page.evaluate('window.__race.line()')) as { x: number; z: number; above: number }[]
    const from = line.length - 3
    const a = line[from]!
    const b = line[from + 1]!
    const heading = Math.atan2(b.x - a.x, b.z - a.z)
    const high = ((await page.evaluate('window.__bird.eagle().y')) as number) + 400
    await page.evaluate(`window.__bird.place(${a.x}, ${high}, ${a.z}, ${heading})`)
    const over = (await page.evaluate('window.__bird.eagle().aboveGround')) as number
    await page.evaluate(`window.__bird.place(${a.x}, ${high - over + 20}, ${a.z}, ${heading})`)
    await page.evaluate(`window.__race.autopilot(true, ${from})`)
    const ended = await waitFor("['finished', 'failed', 'off'].includes(window.__race.state().phase)", 120_000)
    await page.evaluate('window.__race.autopilot(false)')
    await waitFor("document.querySelector('.race__results')?.checkVisibility() === true", 5000)
    await page.waitForTimeout(800)
    const result = (await page.evaluate(`({ phase: window.__race.state().phase, medal: window.__race.state().medal, icon: document.querySelector('.race__results .medal')?.getAttribute('class') ?? '', name: document.querySelector('.race__results .race__medal')?.textContent.trim() ?? '' })`)) as { phase: string; medal: string; icon: string; name: string }
    add('a raced leg ends on the results card with its medal icon above the name', racing && ended && result.phase === 'finished' && result.medal !== '' && result.icon.includes(`medal--${result.medal}`), JSON.stringify(result))
    await page.locator('.race__results').screenshot({ path: join(RACES_OUT, 'results-medal.png') })

    await page.keyboard.press('KeyJ')
    await page.waitForSelector('#hud-journal .journal__card', { state: 'visible', timeout: 5000 })
    await page.waitForTimeout(400)
    const after = (await readRows())[0]
    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    add('the new best reaches the journal with today\'s date and its medal', !!after && after.medal.includes(`medal--${result.medal}`) && after.sub === `Flown ${today}`, JSON.stringify(after))
  }
  add('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
  await context.close()
}

async function eagleHudCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what, ok, got })
  await page.goto(`${origin}/?time=noon&weather=clear&pose=46.4372,9.9905,40,46.4357,9.9921&eagle=free`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true', null, { timeout: 180_000 })
  await page.waitForSelector('.speed', { timeout: 60_000 })
  await page.waitForTimeout(1500)
  const seen = (await page.evaluate(`(() => ({
    throttle: !!document.querySelector('.throttle'),
    gauge: !!document.querySelector('.gauge'),
    speed: document.querySelector('.speed')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
    box: (() => { const r = document.querySelector('.speed').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })(),
  }))()`)) as { throttle: boolean; gauge: boolean; speed: string; box: { x: number; y: number; width: number; height: number } }
  add('eagle mode has no throttle lever or gauge', !seen.throttle && !seen.gauge, `lever ${seen.throttle}, gauge ${seen.gauge}`)
  add('the eagle\'s speed shows in km/h', /Speed\s*\d+\s*km\/h/.test(seen.speed) && Number(seen.speed.match(/\d+/)?.[0]) > 10, seen.speed)
  const inside = seen.box.x >= 0 && seen.box.y >= 0 && seen.box.x + seen.box.width <= size.width && seen.box.y + seen.box.height <= size.height
  add('the speed readout sits inside the view, bottom right', inside && seen.box.x > size.width / 2 && seen.box.y > size.height / 2, JSON.stringify(seen.box))
  mkdirSync(EAGLE_HUD_OUT, { recursive: true })
  await page.screenshot({ path: join(EAGLE_HUD_OUT, 'hud-eagle-speed.png'), clip: { x: size.width - 420, y: size.height - 300, width: 420, height: 300 } })
  await context.close()
}

/** The controls panel by mode, reached from the pause card, and one first-run hint, with a capture of each. */
async function controlsModesCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `controls by mode: ${what}`, ok, got })
  // Away from the race start, whose own hint would hold the tip card back.
  await page.goto(`${origin}/?time=noon&weather=clear&pose=46.393899,10.033195,40,46.392621,10.033031&eagle=free`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && window.__bird?.eagle().flying === true', null, { timeout: 180_000 })
  await page.waitForTimeout(1500)
  mkdirSync(CONTROLS_OUT, { recursive: true })
  const visible = (selector: string) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))`) as Promise<boolean>
  const text = async (selector: string) => ((await page.textContent(selector).catch(() => null)) ?? '').replace(/\s+/g, ' ').trim()
  const keys = () => page.evaluate(`[...document.querySelectorAll('.hint .hint__row dt')].map((el) => el.textContent.trim())`) as Promise<string[]>
  const selected = () => page.evaluate(`document.querySelector('.hint [role="tab"][aria-selected="true"]')?.textContent.trim() ?? ''`) as Promise<string>

  // The list shown by itself at the start may still be up on a fast load.
  if (await visible('.hint--on')) await page.click('.hint__close')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.pause__controls', { timeout: 10_000 })
  await page.click('.pause__controls')
  await page.waitForTimeout(500)
  add('the pause card opens the controls and steps aside', (await visible('.hint--on')) && !(await visible('.pause')), `${await visible('.hint--on')}, pause ${await visible('.pause')}`)
  const eagle = await keys()
  add('the eagle tab opens first, with eagle keys only', (await selected()) === 'Eagle' && ['E', 'Shift', 'V', 'C', 'B'].every((k) => eagle.includes(k)) && !eagle.includes('W / S') && !eagle.includes('1 to 5') && !eagle.includes('Q'), `${await selected()}: ${eagle.join(', ')}`)
  await page.locator('.hint').screenshot({ path: join(CONTROLS_OUT, 'controls-eagle.png') })
  await page.click('#hint-tab-race')
  await page.waitForTimeout(300)
  const race = await keys()
  add('the race tab names Enter, Q and Backspace', ['Enter', 'Q', 'Backspace'].every((k) => race.includes(k)), race.join(', '))
  await page.locator('.hint').screenshot({ path: join(CONTROLS_OUT, 'controls-race.png') })
  await page.click('#hint-tab-drone')
  await page.waitForTimeout(300)
  const drone = await keys()
  add('the drone tab keeps the throttle and places', ['W / S', '1 to 5', 'B'].every((k) => drone.includes(k)), drone.join(', '))
  await page.locator('.hint').screenshot({ path: join(CONTROLS_OUT, 'controls-drone.png') })
  await page.waitForTimeout(10_500)
  add('asked for, the list stays past ten seconds', await visible('.hint--on'), '')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  add('Escape closes the list alone and the pause card comes back', !(await visible('.hint--on')) && (await visible('.pause')), `pause ${await visible('.pause')}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await page.keyboard.press('Slash')
  await page.waitForTimeout(400)
  add('? opens on the eagle again after another tab was picked', (await selected()) === 'Eagle', await selected())
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  add('Escape with the list open does not pause', !(await visible('.pause')) && !(await visible('.hint--on')), '')

  await page.evaluate("window.__showGuide('fly')")
  await page.waitForTimeout(900)
  const hint = await text('.tip__text')
  add('a first-run hint shows one line for the eagle', hint === 'Steer with the mouse or A and D. W or Space flaps, S brakes, Shift dives.', hint)
  await page.screenshot({ path: join(CONTROLS_OUT, 'first-run-hint.png') })

  await page.keyboard.press('KeyB')
  await page.waitForFunction('window.__bird?.eagle().flying === false', null, { timeout: 10_000 }).catch(() => undefined)
  await page.waitForTimeout(400)
  await page.keyboard.press('Slash')
  await page.waitForTimeout(400)
  add('on the drone the list opens on the drone tab', (await selected()) === 'Drone', await selected())
  await context.close()
}

async function throttleCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__flyer', null, { timeout: 120_000 })
  const box = (await page.evaluate(`(() => { const r = document.querySelector('.throttle__track').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)) as { x: number; y: number; width: number; height: number }
  const cx = box.x + box.width / 2
  const throttle = () => page.evaluate('window.__flyer.state().throttle') as Promise<number>
  const slide = async (fromY: number, toY: number) => {
    await touch(cdp, 'touchStart', cx, fromY)
    for (let k = 1; k <= 8; k++) await touch(cdp, 'touchMove', cx, fromY + ((toY - fromY) * k) / 8)
    await touch(cdp, 'touchEnd', cx, toY)
    // Past the double-tap window, so the next slide is not read as one.
    await page.waitForTimeout(400)
  }
  const start = await throttle()
  await slide(box.y + box.height / 2, box.y + 1)
  const high = await throttle()
  await slide(box.y + box.height / 2, box.y + box.height - 1)
  const low = await throttle()
  add('slide to the top: throttle 2', high > start && high > 1.95, `${start.toFixed(2)} -> ${high.toFixed(2)}`)
  add('slide to the bottom: throttle 0, a hover', low === 0, `${low.toFixed(2)}`)
  await page.waitForTimeout(4000)
  const hover = (await page.evaluate('window.__flyer.state().speed')) as number
  const label = await page.textContent('.throttle__label')
  const speed = (await page.textContent('.throttle__speed'))?.trim() ?? ''
  add('label says Hover, the speed eases to 0 on the lever', label?.trim() === 'Hover' && /^[01] km\/h$/.test(speed) && hover < 0.5, `slider ${label}, lever ${speed}, ${hover.toFixed(2)} m/s`)
  for (let k = 0; k < 2; k++) {
    await touch(cdp, 'touchStart', cx, box.y + box.height - 4)
    await touch(cdp, 'touchEnd', cx, box.y + box.height - 4)
    await page.waitForTimeout(80)
  }
  const reset = await throttle()
  add('double tap: throttle 1', Math.abs(reset - 1) < 0.01, `${reset.toFixed(2)}`)
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(600)
  await page.keyboard.up('KeyW')
  await page.waitForTimeout(300)
  const keyed = await throttle()
  const shown = Number((await page.textContent('.throttle__label'))!.replace('×', ''))
  add('W moves the same throttle the slider shows', keyed > 1.2 && Math.abs(shown - keyed) < 0.11, `W: ${keyed.toFixed(2)}, slider ${shown}`)
  await context.close()
}

/** A one-finger drag by (dx, dy) held for `holdMs`; returns what `read` gives before and after, the finger still down. */
async function thumbDrag<T>(page: Page, cdp: CDPSession, x: number, y: number, dx: number, dy: number, holdMs: number, read: () => Promise<T>): Promise<[T, T]> {
  const before = await read()
  await touch(cdp, 'touchStart', x, y)
  for (let k = 1; k <= 8; k++) {
    await touch(cdp, 'touchMove', x + (dx * k) / 8, y + (dy * k) / 8)
    await page.waitForTimeout(30)
  }
  await page.waitForTimeout(holdMs)
  const after = await read()
  await touch(cdp, 'touchEnd', x + dx, y + dy)
  await page.waitForTimeout(300)
  return [before, after]
}

/**
 * Touch layout for flight and rides: the left half moves or walks, the right half looks,
 * the lever takes touches on its track only, and the Stand up / Sit down button is
 * on top and works. Saves one screenshot per size, with the first-time hint showing.
 */
async function rideTouchCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what, ok, got })
  const { width: w, height: h } = size

  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__flyer', null, { timeout: 120_000 })
  await page.waitForTimeout(500)
  type Flyer = { heading: number; pitch: number; x: number; y: number; z: number }
  const flyer = () => page.evaluate('window.__flyer.state()') as Promise<Flyer>
  const [a, b] = await thumbDrag(page, cdp, w * 0.8, h * 0.3, 60, 0, 500, flyer)
  add('flight: a drag high on the right half turns the view', Math.abs(b.heading - a.heading) > 0.05, `heading ${(b.heading - a.heading).toFixed(3)}`)
  const [c, d] = await thumbDrag(page, cdp, w * 0.62, h * 0.85, 0, -60, 500, flyer)
  add('flight: a drag low on the right half, beside the lever, pitches the view', d.pitch - c.pitch > 0.03, `pitch ${(d.pitch - c.pitch).toFixed(3)}`)
  const [e, f] = await thumbDrag(page, cdp, w * 0.2, h * 0.5, 0, -60, 500, flyer)
  add('flight: a left-thumb drag up climbs, the view keeps its heading', f.y - e.y > 1 && Math.abs(f.heading - e.heading) < 0.02, `y ${(f.y - e.y).toFixed(2)} m, heading ${(f.heading - e.heading).toFixed(3)}`)
  const lever = (await page.evaluate(`(() => {
    const r = document.querySelector('.throttle__track').getBoundingClientRect()
    const beside = document.elementFromPoint(r.left - 6, r.top + r.height / 2)
    return { width: r.width, beside: beside?.tagName ?? '' }
  })()`)) as { width: number; beside: string }
  add('the lever takes touches on its narrow track only', lever.width <= 48 && lever.beside === 'CANVAS', `track ${lever.width} px, beside it ${lever.beside}`)

  await page.goto(`${origin}/?preset=brusio&cam=ride&shot=1&zones=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__cameras', null, { timeout: 120_000 })
  const seated = await page.waitForSelector('.dock__stance', { state: 'visible', timeout: 20_000 }).then(() => true, () => false)
  // Past the idle fade, so the shot and the check below see what a resting rider sees.
  await page.waitForTimeout(5000)
  await page.screenshot({ path: join(OUT, `${size.name}-ride-touch.png`), timeout: 60_000 }).catch(() => console.log('ride screenshot timed out; the checks go on'))
  type Probe = { standing?: boolean; local?: [number, number, number]; localForward?: [number, number, number] }
  const probe = () => page.evaluate('window.__cameras.probe()') as Promise<Probe>
  const label = () => page.evaluate("document.querySelector('.dock__stance .dock__label')?.textContent.trim() ?? ''") as Promise<string>
  const hint = (await page.evaluate("document.querySelector('.zones')?.className ?? 'none'")) as string
  add('first-time hint of the move and look halves shows', hint.includes('zones--on'), hint)
  const top = (await page.evaluate(`(() => {
    const el = document.querySelector('.dock__stance')
    if (!el || !el.checkVisibility()) return { ok: false, got: 'not visible' }
    const r = el.getBoundingClientRect()
    const points = [[0.5, 0.5], [0.15, 0.3], [0.85, 0.3], [0.15, 0.7], [0.85, 0.7]]
    const covered = points.filter(([u, v]) => !el.contains(document.elementFromPoint(r.left + u * r.width, r.top + v * r.height)))
    const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
    const opacity = Number(getComputedStyle(el).opacity)
    const idle = !!document.querySelector('.stage__hud--idle')
    return { ok: covered.length === 0 && inside && r.height >= 44 && opacity > 0.95, got: Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + ' by ' + Math.round(r.height) + ', opacity ' + opacity + (idle ? ' while the HUD idles' : '') + (covered.length ? ', covered at ' + covered.length + ' points' : '') }
  })()`)) as { ok: boolean; got: string }
  add('seated on a train: the ride button shows, inside the view, 44 px, nothing over it, not faded', seated && top.ok, top.got)
  const first = await label()
  add('seated: the button says Stand up', first === 'Stand up', first)

  const before = await probe()
  const [l0, l1] = await thumbDrag(page, cdp, w * 0.75, h * 0.35, 70, 0, 500, probe)
  const turned = l0.localForward && l1.localForward ? Math.acos(Math.min(1, l0.localForward.reduce((s, v, k) => s + v * l1.localForward![k]!, 0))) : 0
  add('ride: a right-half drag turns the view', turned > 0.05, `${turned.toFixed(3)} rad, standing ${l1.standing}`)

  await page.tap('.dock__stance')
  await page.waitForTimeout(400)
  const stood = await probe()
  const second = await label()
  add('tapping Stand up stands, the button then says Sit down', stood.standing === true && before.standing === false && second === 'Sit down', `standing ${before.standing} -> ${stood.standing}, label ${second}`)
  await page.tap('.dock__stance')
  await page.waitForTimeout(400)
  const sat = await probe()
  const third = await label()
  add('tapping Sit down sits, the button says Stand up again', sat.standing === false && third === 'Stand up', `standing ${sat.standing}, label ${third}`)

  const [s0, s1] = await thumbDrag(page, cdp, w * 0.25, h * 0.6, 0, -60, 1200, probe)
  const walked = s0.local && s1.local ? Math.hypot(s1.local[0] - s0.local[0], s1.local[2] - s0.local[2]) : 0
  add('ride: a left-thumb drag stands up and walks', s1.standing === true && walked > 0.2, `walked ${walked.toFixed(2)} m, standing ${s1.standing}`)
  const gone = (await page.evaluate("document.querySelector('.zones')?.className ?? 'none'")) as string
  add('the hint goes once both halves were used', !gone.includes('zones--on'), gone)
  await context.close()
}

async function gaugeCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height } })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__flyer', null, { timeout: 120_000 })
  const throttle = () => page.evaluate('window.__flyer.state().throttle') as Promise<number>
  const label = async () => Number((await page.textContent('.gauge__value'))!.replace('×', ''))
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(600)
  await page.keyboard.up('KeyW')
  await page.waitForTimeout(300)
  const keyed = await throttle()
  const shownKeyed = await label()
  add('W moves the lever', keyed > 1.2 && Math.abs(shownKeyed - keyed) < 0.11, `W: ${keyed.toFixed(2)}, lever ${shownKeyed}`)
  const tape = (await page.evaluate(`(() => { const r = document.querySelector('.gauge__tape').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)) as { x: number; y: number; width: number; height: number }
  const cx = tape.x + tape.width / 2
  await page.mouse.click(cx, tape.y + 1)
  const high = await throttle()
  await page.mouse.move(cx, tape.y + tape.height / 2)
  await page.mouse.down()
  await page.mouse.move(cx, tape.y + tape.height + 20, { steps: 6 })
  await page.mouse.up()
  const low = await throttle()
  add('click at the top: 2; drag to the bottom: 0, a hover', high > 1.95 && low === 0 && (await page.textContent('.gauge__value'))?.trim() === 'Hover', `${high.toFixed(2)}, ${low.toFixed(2)}`)
  await page.mouse.dblclick(cx, tape.y + tape.height / 2 + 10)
  await page.waitForTimeout(100)
  const reset = await throttle()
  add('double click: 1', Math.abs(reset - 1) < 0.01, `${reset.toFixed(2)}`)
  // Past the four second fade, with no input at all.
  await page.waitForTimeout(5500)
  const faded = (await page.evaluate(`['.gauge', '.dock__button', '.place'].map((s) => Number(getComputedStyle(document.querySelector(s)).opacity))`)) as number[]
  add('calm: lever, buttons and caption fade back, not out', faded.every((o) => o > 0.3 && o < 0.5), faded.map((o) => o.toFixed(2)).join(' '))
  await page.mouse.move(size.width / 2, size.height / 2)
  await page.waitForTimeout(600)
  const woken = (await page.evaluate(`['.gauge', '.dock__button', '.place'].map((s) => Number(getComputedStyle(document.querySelector(s)).opacity))`)) as number[]
  add('a mouse move brings them back', woken.every((o) => o > 0.95), woken.map((o) => o.toFixed(2)).join(' '))
  await context.close()
}

async function weatherCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.touch, hasTouch: size.touch, deviceScaleFactor: size.touch ? 2 : 1 })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&weather=clear`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true', null, { timeout: 120_000 })
  await openSettings(page, size.touch)
  const slider = page.locator('#hud-menu input[aria-label="Weather"]')
  await slider.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  const box = (await slider.boundingBox())!
  const watch = (value: string, label: string) =>
    page.evaluate(`(() => {
      const input = document.querySelector('#hud-menu input[aria-label="Weather"]')
      const head = input.closest('label').querySelector('.menu__value')
      const w = (window.__weatherWatch = { down: 0, shown: 0, events: [] })
      const down = (event) => { w.events.push(event.type); if (!w.down) w.down = performance.now() }
      addEventListener('pointerdown', down, { capture: true, once: true })
      addEventListener('touchstart', down, { capture: true, once: true })
      // Capture phase, so it runs before the page's own handler updates the DOM.
      addEventListener('input', () => {
        w.events.push('input ' + input.value)
        // A drag's own pace is the driver's; time from the step that reaches the pick.
        if (input.value === ${JSON.stringify(value)} && w.down && !w.shown) w.down = performance.now()
      }, { capture: true })
      const look = () => {
        if (w.down && !w.shown && input.value === ${JSON.stringify(value)} && head.textContent.trim() === ${JSON.stringify(label)}) w.shown = performance.now()
      }
      new MutationObserver(look).observe(head, { childList: true, characterData: true, subtree: true })
      input.addEventListener('input', () => queueMicrotask(look))
    })()`)
  const result = async (value: string, label: string) => {
    await page.waitForTimeout(400)
    const w = (await page.evaluate('window.__weatherWatch')) as { down: number; shown: number; events: string[] }
    const kept = (await page.evaluate(`(() => { const input = document.querySelector('#hud-menu input[aria-label="Weather"]'); return input.value === ${JSON.stringify(value)} && input.closest('label').querySelector('.menu__value').textContent.trim() === ${JSON.stringify(label)} })()`)) as boolean
    const ms = w.shown && w.down ? w.shown - w.down : Infinity
    return { ok: ms <= 100 && kept, got: `${Number.isFinite(ms) ? ms.toFixed(0) : 'never'} ms, still there after 400 ms: ${kept}, events ${w.events.join(' ')}` }
  }
  const y = box.y + box.height / 2
  const at = (share: number) => box.x + 8 + share * (box.width - 16)

  await watch('5', 'storm')
  if (size.touch) await page.touchscreen.tap(at(1), y)
  else await page.mouse.click(at(1), y)
  const click = await result('5', 'storm')
  add(`weather slider: a ${size.touch ? 'tap' : 'click'} moves the thumb within 100 ms`, click.ok, click.got)

  if (!size.touch) {
    await watch('2', 'overcast')
    await page.mouse.move(at(1), y)
    await page.mouse.down()
    await page.mouse.move(at(0.4), y, { steps: 4 })
    const drag = await result('2', 'overcast')
    await page.mouse.up()
    add('weather slider: a drag moves the thumb within 100 ms', drag.ok, drag.got)
  }
  // The name changes half way through the four second blend.
  const follows = await page.waitForFunction(`window.__sceneStats().weather === ${JSON.stringify(size.touch ? 'storm' : 'overcast')}`, null, { timeout: 30_000 }).then(() => true, () => false)
  add('weather slider: the weather follows the pick', follows, `${await page.evaluate('window.__sceneStats().weather')}, ${await page.evaluate('window.__sceneStats().fps')} fps`)
  await context.close()
}

async function saveBlob(page: Page, url: string, path: string): Promise<{ type: string; bytes: number }> {
  const got = (await page.evaluate(`(async () => {
    const blob = await (await fetch(${JSON.stringify(url)})).blob()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
    return { type: blob.type, base64: btoa(text) }
  })()`)) as { type: string; base64: string }
  const buffer = Buffer.from(got.base64, 'base64')
  if (path) writeFileSync(path, buffer)
  return { type: got.type, bytes: buffer.length }
}

/** A box as fractions of an image's width and height. */
interface Part {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Above the middle of a picture, clear of the frame, the status line and the photo mode toolbar. */
const MIDDLE: Part = { x0: 0.25, y0: 0.15, x1: 0.75, y1: 0.55 }
const GRID = 8

/** Mean colour of each cell of a GRID by GRID grid over `part` of an image URL, decoded in the page. */
async function colourGrid(page: Page, url: string, part: Part): Promise<number[]> {
  return (await page.evaluate(`(async () => {
    const bitmap = await createImageBitmap(await (await fetch(${JSON.stringify(url)})).blob())
    const p = ${JSON.stringify(part)}
    const n = ${GRID}
    const canvas = document.createElement('canvas')
    canvas.width = n * 8
    canvas.height = n * 8
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, p.x0 * bitmap.width, p.y0 * bitmap.height, (p.x1 - p.x0) * bitmap.width, (p.y1 - p.y0) * bitmap.height, 0, 0, canvas.width, canvas.height)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const out = new Array(n * n * 3).fill(0)
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const cell = (Math.floor(y / 8) * n + Math.floor(x / 8)) * 3
        for (let c = 0; c < 3; c++) out[cell + c] += data[(y * canvas.width + x) * 4 + c] / 64
      }
    }
    return out
  })()`)) as number[]
}

/** Mean difference of two colour grids, 0 to 255. */
function gridApart(a: number[], b: number[]): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - (b[i] ?? 0))
  return sum / a.length
}

async function shotUrl(page: Page, selector: string): Promise<string> {
  const png = await (await page.$(selector))!.screenshot()
  return `data:image/png;base64,${png.toString('base64')}`
}

/** @param renders True to write the photo mode PNGs. */
async function photoCheck(browser: Browser, origin: string, size: Size, rows: Row[], renders: boolean): Promise<void> {
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: size.width, height: size.height },
    screen: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
  })
  const page = await context.newPage()
  const cdp = size.touch ? await context.newCDPSession(page) : null
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `photo mode: ${what}`, ok, got })
  const render = (name: string) => (renders && (size.name === 'desktop-1080p' || size.name === 'pixel7-landscape') ? join(PHOTO_OUT, name) : '')
  const time = process.argv.find((a) => a.startsWith('--photo-time='))?.slice(13)
  await page.goto(`${origin}/?preset=lagobianco&shot=1${time ? `&time=${time}` : ''}`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__photo && !!window.__trains', null, { timeout: 120_000 })
  await page.evaluate("document.querySelector('.hint__close')?.click()")
  await page.waitForTimeout(1200)

  // A screenshot URL holds the trains; let them run so a standing clock means something.
  await page.evaluate('window.__trains.hold(false)')
  const flyerBefore = (await page.evaluate('window.__flyer.state()')) as Record<string, number>
  const clock = () => page.evaluate('window.__trains.time()') as Promise<number>
  const t0 = await clock()
  await page.waitForTimeout(500)
  const t1 = await clock()

  let lockedBefore = false
  if (cdp) {
    const box = (await page.evaluate(`(() => { const r = document.querySelector('[aria-label="Take a photo"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)) as [number, number]
    await touch(cdp, 'touchStart', box[0], box[1])
    // Held until photo mode opens, as a player would; a busy page can take
    // longer than the hold time to answer the press.
    await page.waitForTimeout(700)
    await page.waitForFunction('window.__photo.active()', null, { timeout: 3000 }).catch(() => undefined)
    await touch(cdp, 'touchEnd', box[0], box[1])
  } else {
    // A click on the view asks for the pointer lock; O follows before the lock is granted.
    await page.mouse.click(size.width * 0.5, size.height * 0.45)
    await page.keyboard.press('KeyO')
    lockedBefore = (await page.evaluate('document.pointerLockElement !== null')) as boolean
  }
  await page.waitForTimeout(400)
  const entered = (await page.evaluate('window.__photo.active()')) as boolean
  add(`${size.touch ? 'holding Photo' : 'O'} enters photo mode`, entered, `${entered}`)
  if (!size.touch) {
    const lockedIn = (await page.evaluate('document.pointerLockElement !== null')) as boolean
    add('the pointer is free in photo mode, no Escape needed', !lockedIn, `locked right after O ${lockedBefore}, after 0.4 s ${lockedIn}`)
  }
  const rollControl = (await page.evaluate(`!!document.querySelector('.photobar__roll') || [...document.querySelectorAll('.photobar .sr-only')].some((el) => /roll/i.test(el.textContent))`)) as boolean
  add('no roll control', !rollControl && !('roll' in ((await page.evaluate('window.__photo.pose()')) as object)), '')
  const visible = (selector: string) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))`) as Promise<boolean>
  const hudShown = (await visible('.place')) || (await visible('.dock > button'))
  add('HUD hidden, toolbar shown', !hudShown && (await visible('.photobar')) && (await visible('.photo-mode__done')), `HUD ${hudShown}`)
  add('no photo taken by the long press', !(await visible('.photo__card')), '')
  const t2 = await clock()
  await page.waitForTimeout(1000)
  const t3 = await clock()
  add('time stands still', t1 > t0 && t3 === t2, `before ${(t1 - t0).toFixed(2)} s in 0.5 s, in photo mode ${(t3 - t2).toFixed(2)} s in 1 s`)
  const hushIn = (await page.evaluate('window.__audio?.state()')) as { context: string; master: { hush: number } } | undefined
  add('sound fades out', hushIn?.context === 'running' && hushIn.master.hush < 0.02, hushIn ? `${hushIn.context}, photo gain ${hushIn.master.hush.toFixed(3)}` : 'no audio hook')

  const inside = (b: Box) => b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= size.width + 0.5 && b.y + b.height <= size.height + 0.5
  const layout = async (label: string) => {
    const pieces = (await page.evaluate(`(() => {
      const out = []
      for (const selector of ['.photobar', '.photo-mode__done', '.photo-mode__status']) {
        for (const el of document.querySelectorAll(selector)) {
          if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
          const r = el.getBoundingClientRect()
          out.push({ name: selector, x: r.x, y: r.y, width: r.width, height: r.height, dock: false })
        }
      }
      return out
    })()`)) as Box[]
    const clashes: string[] = []
    for (let i = 0; i < pieces.length; i++) {
      if (!inside(pieces[i]!)) clashes.push(`${pieces[i]!.name} outside`)
      for (let j = i + 1; j < pieces.length; j++) if (overlap(pieces[i]!, pieces[j]!) > 0) clashes.push(`${pieces[i]!.name} over ${pieces[j]!.name}`)
    }
    add(`${label}: pieces inside, none overlapping`, clashes.length === 0, clashes.join('; ') || pieces.map((b) => `${b.name} ${b.width.toFixed(0)}x${b.height.toFixed(0)}`).join(', '))
    const controls = (await page.evaluate(`(() => {
      const bar = document.querySelector('.photobar').getBoundingClientRect()
      const out = []
      const items = [...document.querySelectorAll('.photobar__chip, .photobar__slider, .photobar__shutter')]
      for (const el of items) {
        const r = el.getBoundingClientRect()
        if (r.left < bar.left - 0.5 || r.right > bar.right + 0.5 || r.top < bar.top - 0.5 || r.bottom > bar.bottom + 0.5) out.push((el.textContent.trim() || el.className) + ' outside the bar')
        if (r.height < ${size.touch ? 44 : 40}) out.push((el.textContent.trim() || el.className) + ' ' + r.height.toFixed(0) + ' px high')
      }
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const a = items[i].getBoundingClientRect(), b = items[j].getBoundingClientRect()
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) out.push(items[i].textContent.trim() + ' over ' + items[j].textContent.trim())
      }
      return { count: items.length, out }
    })()`)) as { count: number; out: string[] }
    add(`${label}: 15 controls inside the bar, ${size.touch ? 44 : 40} px high, apart`, controls.count === 15 && controls.out.length === 0, controls.out.join('; ') || `${controls.count} controls`)
    const text = await textClashes(page)
    add(`${label}: no button over text, no text cut short`, text.length === 0, text.map((c) => `${c.panel} ${c.what}: ${c.detail}`).join('; '))
  }
  await layout('on entry')

  const tap = (selector: string) => (size.touch ? page.tap(selector) : page.click(selector))
  const frames: string[] = []
  const barOver: string[] = []
  const frameKeys: Record<string, (typeof PHOTO_FRAMES)[number]> = { None: 'none', Border: 'white', Postcard: 'postcard', Poster: 'poster' }
  for (const frame of ['None', 'Border', 'Postcard', 'Poster']) {
    await tap(`.photobar__frames .photobar__chip >> text=${frame}`)
    await page.waitForTimeout(frame === 'Poster' ? 1300 : 100)
    const got = (await page.evaluate(`(() => {
      const c = document.querySelector('.photo-mode__frame')
      const ctx = c.getContext('2d')
      const a = ctx.getImageData(2, 2, 1, 1).data[3]
      const on = document.querySelector('.photobar__frames [aria-checked="true"]')?.textContent.trim()
      // The poster's band: the share of its pixels inked darker than the paper.
      const tall = Math.round(Math.min(c.width, c.height) * 0.2)
      const band = ctx.getImageData(0, c.height - tall, c.width, tall).data
      let ink = 0
      for (let i = 0; i < band.length; i += 4) if (band[i + 3] > 200 && band[i] + band[i + 1] + band[i + 2] < 450) ink++
      return { edge: a, on, ink: ink / (band.length / 4) }
    })()`)) as { edge: number; on: string; ink: number }
    const ok = got.on === frame && (frame === 'None' ? got.edge === 0 : got.edge > 200) && (frame !== 'Poster' || got.ink > 0.03)
    if (!ok) frames.push(`${frame}: checked ${got.on}, edge alpha ${got.edge}, band ink ${(got.ink * 100).toFixed(1)} %`)
    const barBottom = (await page.evaluate(`document.querySelector('.photobar').getBoundingClientRect().bottom`)) as number
    const opening = frameOpening(frameKeys[frame]!, size.width, size.height)
    if (barBottom > opening.y + opening.height + 1) barOver.push(`${frame}: bar to ${barBottom.toFixed(0)}, band from ${opening.y + opening.height}`)
  }
  add('each frame draws its preview, the poster its lettering', frames.length === 0, frames.join('; ') || '4 frames')
  add('the bar stays above each frame\'s caption band', barOver.length === 0, barOver.join('; ') || '4 frames')

  // The frames follow the view's size, so the numbers come from look.ts.
  const doneClear = async (w: number, h: number) => {
    const done = (await page.evaluate(`(() => { const r = document.querySelector('.photo-mode__done').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, name: 'Done', dock: false } })()`)) as Box
    const bad: string[] = []
    const stamp = { ...stampBox(w, h), name: 'stamp', dock: false }
    const area = overlap(done, stamp)
    if (area > 0) bad.push(`${area.toFixed(0)} px2 over the stamp`)
    for (const frame of PHOTO_FRAMES) {
      const o = frameOpening(frame, w, h)
      if (done.x < o.x || done.y < o.y || done.x + done.width > o.x + o.width || done.y + done.height > o.y + o.height) bad.push(`over the ${frame} frame`)
    }
    add(`${w}x${h}: Done clear of the stamp and every frame`, bad.length === 0, bad.join('; ') || `Done at ${done.x.toFixed(0)},${done.y.toFixed(0)}, stamp from ${stamp.x.toFixed(0)},${stamp.y.toFixed(0)}`)
  }
  await doneClear(size.width, size.height)
  if (size.name === 'pixel7-landscape') {
    // A larger phone on its side, where Done can cover the stamp.
    await page.setViewportSize({ width: 915, height: 412 })
    await page.waitForTimeout(300)
    await doneClear(915, 412)
    await page.setViewportSize({ width: size.width, height: size.height })
    await page.waitForTimeout(300)
  }
  const filters: string[] = []
  const swatches = new Set<string>()
  for (const [label, id] of [['None', 'none'], ['Warm', 'warm'], ['Alpine', 'cool'], ['B&W', 'mono'], ['Faded', 'faded'], ['1920s', 'poster']] as const) {
    await tap(`.photobar__filters .photobar__chip >> text=${label}`)
    await page.waitForTimeout(100)
    const got = (await page.evaluate(`(() => ({
      filter: getComputedStyle(document.querySelector('.stage__canvas')).filter,
      vignette: getComputedStyle(document.querySelector('.photo-mode__vignette')).backgroundImage,
      swatch: getComputedStyle(document.querySelector('.photobar__filters [aria-checked="true"] .photobar__swatch')).backgroundImage,
    }))()`)) as { filter: string; vignette: string; swatch: string }
    swatches.add(got.swatch)
    const vignetted = id !== 'none' && id !== 'poster'
    const ok = got.filter === 'none' && (vignetted ? got.vignette.startsWith('radial-gradient') : got.vignette === 'none')
    if (!ok) filters.push(`${label}: CSS filter "${got.filter}", vignette ${got.vignette.slice(0, 20)}`)
  }
  add('each filter is drawn by the renderer, not a CSS filter, with its vignette and swatch', filters.length === 0 && swatches.size === 6, filters.join('; ') || `${swatches.size} swatches`)

  await tap('.photobar__filters .photobar__chip >> text=Warm')
  await tap('.photobar__frames .photobar__chip >> text=None')
  const strength = async (percent: number) => {
    await page.evaluate(`(() => { const r = document.querySelector('.photobar__intensity input'); r.value = '${percent}'; r.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await page.waitForTimeout(300)
    const got = (await page.evaluate(`(() => ({
      shown: document.querySelector('.photobar__intensity output').textContent.trim(),
      stored: localStorage.getItem('bernina.photoIntensity.v1'),
      vignette: getComputedStyle(document.querySelector('.photo-mode__vignette')).backgroundImage,
    }))()`)) as { shown: string; stored: string; vignette: string }
    // What the player sees: the page as composited, not the canvas's own pixels.
    return { ...got, screen: await colourGrid(page, await shotUrl(page, '.stage__canvas'), MIDDLE) }
  }
  const full = await strength(100)
  const zero = await strength(0)
  const part = await strength(40)
  const fullToZero = gridApart(full.screen, zero.screen)
  const partBetween = gridApart(part.screen, zero.screen) > 0.5 && gridApart(part.screen, full.screen) > 0.5 && gridApart(part.screen, zero.screen) < fullToZero
  add('the strength slider changes the view on screen and is stored', zero.vignette === 'none' && fullToZero > 3 && partBetween && part.shown === '40%' && part.stored === '0.4',
    `screen ${fullToZero.toFixed(1)} apart from 0 to 100 %, 40 % in between ${partBetween}; shows ${part.shown}; stored ${part.stored}`)

  // The screen, the photo modal, the saved file and its thumbnail must hold the same colours.
  const matches: string[] = []
  let matched = true
  const files: number[][] = []
  for (const percent of [0, 100]) {
    const view = await strength(percent)
    if (size.touch) await page.tap('.photobar__shutter')
    else await page.keyboard.press('KeyP')
    await page.waitForSelector('.photo__image', { timeout: 20_000 })
    await page.waitForFunction("document.querySelector('.photo__image').complete", null, { timeout: 5000 })
    // The card's entry animation scales the image.
    await page.waitForTimeout(600)
    const url = (await page.evaluate("document.querySelector('.photo__image').src")) as string
    const file = await colourGrid(page, url, MIDDLE)
    const modal = await colourGrid(page, await shotUrl(page, '.photo__image'), MIDDLE)
    const stored = (await page.evaluate(`(async () => {
      await window.__missions.stored()
      const db = await new Promise((ok, no) => { const r = indexedDB.open('bernina.photos'); r.onsuccess = () => ok(r.result); r.onerror = no })
      const all = await new Promise((ok) => { const r = db.transaction('meta').objectStore('meta').getAll(); r.onsuccess = () => ok(r.result) })
      db.close()
      const shots = all.filter((p) => p.id.startsWith('album:')).sort((a, b) => b.time - a.time)
      const bitmap = await createImageBitmap(await (await fetch(${JSON.stringify(url)})).blob())
      return { thumb: shots[0]?.thumb ?? '', width: bitmap.width, height: bitmap.height }
    })()`)) as { thumb: string; width: number; height: number }
    const crop = coverCrop(stored.width, stored.height, 480, 270)
    const inFile: Part = {
      x0: (crop.x + MIDDLE.x0 * crop.w) / stored.width,
      y0: (crop.y + MIDDLE.y0 * crop.h) / stored.height,
      x1: (crop.x + MIDDLE.x1 * crop.w) / stored.width,
      y1: (crop.y + MIDDLE.y1 * crop.h) / stored.height,
    }
    const thumb = stored.thumb ? gridApart(await colourGrid(page, stored.thumb, MIDDLE), await colourGrid(page, url, inFile)) : 255
    const screen = gridApart(view.screen, file)
    const shown = gridApart(modal, file)
    files.push(file)
    matched &&= screen < 4 && shown < 4 && thumb < 4
    matches.push(`${percent} %: screen ${screen.toFixed(1)}, modal ${shown.toFixed(1)}, thumbnail ${thumb.toFixed(1)}`)
    await tap('.photo__card button >> text=Back')
    await page.waitForTimeout(300)
  }
  add('the screen, the photo modal, the file and its thumbnail hold the same colours', matched, `apart ${matches.join('; ')}`)
  const filesApart = gridApart(files[0]!, files[1]!)
  add('photos at 0 and 100 % strength differ', filesApart > 3, `${filesApart.toFixed(1)} apart`)
  // The shots above must not count toward the album and postcard checks that follow.
  await page.evaluate('window.__missions.reset()')
  await strength(100)

  const shoot = async (frame: string, filter: string, name: string) => {
    await tap(`.photobar__frames .photobar__chip >> text=${frame}`)
    await tap(`.photobar__filters .photobar__chip >> text=${filter}`)
    await page.waitForTimeout(300)
    if (name === 'toolbar' && render('toolbar-desktop.png') && !size.touch) await page.screenshot({ path: render('toolbar-desktop.png') })
    if (name === 'toolbar' && size.name === 'pixel7-landscape' && renders) await page.screenshot({ path: join(PHOTO_OUT, 'toolbar-pixel7.png') })
    if (size.touch) await page.tap('.photobar__shutter')
    else await page.keyboard.press('KeyP')
    const opened = await page.waitForSelector('.photo__card', { timeout: 20_000 }).then(() => true, () => false)
    await page.waitForTimeout(300)
    const info = (await page.evaluate(`(() => {
      const a = document.querySelector('.photo__card a.photo__button')
      const img = document.querySelector('.photo__image')
      return { href: a?.href ?? '', download: a?.getAttribute('download') ?? '', caption: document.querySelector('.photo__caption')?.textContent.trim() ?? '', width: img?.naturalWidth ?? 0 }
    })()`)) as { href: string; download: string; caption: string; width: number }
    return { opened, ...info }
  }
  const first = await shoot('Postcard', 'Warm', 'toolbar')
  add('shutter opens the photo', first.opened, '')
  const timing = (await page.evaluate('window.__missions.timing()')) as { blocked: number; encoded: number; shown: number; worker: boolean }
  add('the photo is encoded in a worker, not in the frame that took it', timing.worker && timing.blocked < timing.encoded,
    `${timing.blocked.toFixed(0)} ms in the frame, encoded by ${timing.encoded.toFixed(0)} ms, shown by ${timing.shown.toFixed(0)} ms`)
  const flashes = (await page.evaluate("document.querySelectorAll('.stage__flash').length")) as number
  add(size.touch ? 'a phone flashes at the shutter' : 'a desktop shutter does not flash', flashes === (size.touch ? 1 : 0), `${flashes} flash`)
  add('the shot at the spot earns the postcard', first.caption.startsWith('New in the journal: Lago Bianco'), first.caption)
  const file = first.href ? await saveBlob(page, first.href, render('capture-postcard-warm.png')) : { type: '', bytes: 0 }
  const today = (await page.evaluate(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)) as string
  add('download is a PNG named for the postcard and the day', first.download === `Bernina - Lago Bianco - ${today}.png` && file.type === 'image/png' && file.bytes > 20_000, `${first.download}, ${file.type}, ${(file.bytes / 1024).toFixed(0)} KB`)
  await layout('photo open')
  await tap('.photo__card button >> text=Back')
  await page.waitForTimeout(200)
  add('Back closes the photo and stays in photo mode', !(await visible('.photo__card')) && ((await page.evaluate('window.__photo.active()')) as boolean), '')

  const pose0 = (await page.evaluate('window.__photo.pose()')) as Record<string, number>
  if (cdp) {
    const cx = size.width * 0.5
    const cy = size.height * 0.3
    await touch(cdp, 'touchStart', cx, cy)
    for (let k = 1; k <= 6; k++) await touch(cdp, 'touchMove', cx + k * 15, cy)
    await touch(cdp, 'touchEnd', cx + 90, cy)
    await page.evaluate('window.__photo.move(3, 0, 0)')
    await page.evaluate(`(() => { const r = document.querySelector('.photobar__zoom input'); r.value = '50'; r.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  } else {
    await page.mouse.move(size.width * 0.5, size.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(size.width * 0.5 + 90, size.height * 0.3, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.down('KeyW')
    await page.waitForTimeout(600)
    await page.keyboard.up('KeyW')
    await page.mouse.move(size.width * 0.5, size.height * 0.4)
    await page.mouse.wheel(0, -400)
  }
  await page.waitForTimeout(200)
  const pose1 = (await page.evaluate('window.__photo.pose()')) as Record<string, number>
  const flyerIn = (await page.evaluate('window.__flyer.state()')) as Record<string, number>
  const moved = pose1.fromOrigin! > 1
  const turned = Math.abs(pose1.yaw! - pose0.yaw!) > 0.05
  const zoomed = pose1.fov! < pose0.fov! - 3
  const flyerStill = Math.hypot(flyerIn.x! - flyerBefore.x!, flyerIn.y! - flyerBefore.y!, flyerIn.z! - flyerBefore.z!) < 0.01
  add('camera moves, turns and zooms; the flyer stays', moved && turned && zoomed && flyerStill, `moved ${pose1.fromOrigin!.toFixed(1)} m, yaw ${(pose1.yaw! - pose0.yaw!).toFixed(2)}, fov ${pose0.fov!.toFixed(1)} to ${pose1.fov!.toFixed(1)}, flyer still ${flyerStill}`)
  const shown = (await page.evaluate(`document.querySelector('.photobar__zoom output').textContent.trim()`)) as string
  add('toolbar shows the lens', /^\d+ mm$/.test(shown), shown)

  const second = await shoot('Poster', '1920s', 'second')
  const file2 = second.href ? await saveBlob(page, second.href, render('capture-poster-1920s.png')) : { type: '', bytes: 0 }
  add('second shot saved, off the spot now', second.opened && file2.type === 'image/png' && second.caption.includes('Photos'), second.caption)
  const finish = (await page.evaluate('window.__photo.lastFinish()')) as { filter: string; frame: string; painted: boolean; colours: number; ms: number; water: number; scene: boolean }
  add('the 1920s filter is painted by the poster pass at capture', finish.filter === 'poster' && finish.frame === 'poster' && finish.painted && finish.colours >= 5 && finish.colours <= 16,
    `${finish.colours} colours, ${finish.ms.toFixed(0)} ms`)
  add('the 1920s filter knows the water from the scene, and the lake in view prints in water inks', finish.scene && finish.water > 0.01,
    `scene mask ${finish.scene}, water ${(finish.water * 100).toFixed(1)} % of the picture`)
  const inView = (await page.evaluate('window.__photo.place()')) as string
  add('a shot off the spot is named for the place in view', second.download === `Bernina - ${inView || 'Bernina'} - ${today}.png`, second.download)
  await tap('.photo__card button >> text=Back')
  await page.waitForTimeout(200)

  if (size.touch) await page.tap('.photo-mode__done')
  else await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  const left = !((await page.evaluate('window.__photo.active()')) as boolean)
  add(`${size.touch ? 'Done' : 'Escape'} leaves photo mode`, left && !(await visible('.photobar')), '')
  add('HUD back', (await visible('.place')) || (await visible('.dock > button')), '')
  const t4 = await clock()
  await page.waitForTimeout(500)
  const t5 = await clock()
  add('time runs again', t5 > t4, `${(t5 - t4).toFixed(2)} s in 0.5 s`)
  // The fade moves with the frame loop, which a loaded machine slows.
  await page.waitForFunction('(window.__audio?.state().master.hush ?? 0) > 0.95', null, { timeout: 3000 }).catch(() => undefined)
  const hushOut = (await page.evaluate('window.__audio?.state()')) as { master: { hush: number } } | undefined
  add('sound comes back', !!hushOut && hushOut.master.hush > 0.95, hushOut ? `photo gain ${hushOut.master.hush.toFixed(3)}` : 'no audio hook')
  const flyerAfter = (await page.evaluate('window.__flyer.state()')) as Record<string, number>
  const back = Math.hypot(flyerAfter.x! - flyerBefore.x!, flyerAfter.z! - flyerBefore.z!)
  add('the flyer is where photo mode found it', back < 1, `${back.toFixed(2)} m away`)

  if (size.touch) {
    await page.tap('.dock__menu')
    await page.tap('.sheet__tile >> text=Journal')
  } else await page.keyboard.press('KeyJ')
  await page.waitForTimeout(200)
  await page.waitForTimeout(300)
  const tabs = (await page.evaluate(`(() => {
    const card = document.querySelector('#hud-journal .journal__card').getBoundingClientRect()
    const els = [...document.querySelectorAll('.journal__tab')]
    const rects = els.map((el) => el.getBoundingClientRect())
    const out = []
    for (let i = 0; i < els.length; i++) {
      const r = rects[i]
      if (r.left < card.left - 0.5 || r.right > card.right + 0.5) out.push(els[i].textContent.trim() + ' outside the journal')
      if (els[i].scrollWidth > els[i].clientWidth + 1) out.push(els[i].textContent.trim() + ' cut short')
      if (Math.abs(r.width - rects[0].width) > 1 || Math.abs(r.top - rects[0].top) > 1) out.push(els[i].textContent.trim() + ' not in the one row of equal tabs')
    }
    const pill = document.querySelector('.journal__pill').getBoundingClientRect()
    const on = document.querySelector('.journal__tab--on').getBoundingClientRect()
    if (Math.abs(pill.left - on.left) > 1.5 || Math.abs(pill.width - on.width) > 1.5) out.push('the plate is not under the page shown')
    return { count: els.length, out, widths: rects.map((r) => r.width.toFixed(0)).join(', ') }
  })()`)) as { count: number; out: string[]; widths: string }
  add('journal tabs: one segmented control of four equal tabs inside the journal, the plate under the page shown', tabs.count === 4 && tabs.out.length === 0, tabs.out.join('; ') || `widths ${tabs.widths} px`)
  await tap('.journal__tab >> text=Photos')
  await page.waitForTimeout(300)
  const kept = (await page.evaluate("document.querySelectorAll('.journal__photos img').length")) as number
  add('journal Photos page holds both shots', kept === 2, `${kept}`)
  const storedPhotos = (await page.evaluate('window.__missions.stored()')) as { id: string; full: boolean; bytes: number; type: string }[]
  const albumStored = storedPhotos.filter((p) => p.id.startsWith('album:'))
  add('the album stores both shots full size, as the photo modal gave them', albumStored.length === 2 && albumStored[0]!.bytes === file2.bytes && albumStored[1]!.bytes === file.bytes && albumStored.every((p) => p.full && p.type === 'image/png'),
    albumStored.map((p) => `${(p.bytes / 1024).toFixed(0)} KB ${p.type}`).join(', ') + ` vs ${(file2.bytes / 1024).toFixed(0)} and ${(file.bytes / 1024).toFixed(0)} KB`)
  const note = ((await page.textContent('.journal__album-note').catch(() => '')) ?? '').trim()
  add('the Photos page tells the cap and the stars', /0 of 10 starred/.test(note) && !/oldest will be replaced/.test(note), note)
  if (render('journal-photos.png') && !size.touch) await page.screenshot({ path: render('journal-photos.png') })

  await tap('.journal__photos .journal__open')
  await page.waitForTimeout(400)
  const viewed = (await page.evaluate(`(() => {
    const img = document.querySelector('.viewer__image')
    if (!img || !img.checkVisibility()) return null
    const r = img.getBoundingClientRect()
    return { width: r.width, height: r.height, count: document.querySelector('.viewer__count')?.textContent.trim() ?? '' }
  })()`)) as { width: number; height: number; count: string } | null
  const large = !!viewed && (viewed.width >= size.width * 0.6 || viewed.height >= size.height * 0.5)
  add('a journal photo opens large in the viewer', large, viewed ? `${viewed.width.toFixed(0)} by ${viewed.height.toFixed(0)}, ${viewed.count}` : 'no viewer')
  await page.waitForFunction("document.querySelector('.viewer__download')?.href.startsWith('blob:')", null, { timeout: 3000 }).catch(() => undefined)
  const pngHref = (await page.evaluate("document.querySelector('.viewer__download')?.href ?? ''")) as string
  const png = pngHref.startsWith('blob:') ? await saveBlob(page, pngHref, '') : { type: '', bytes: 0 }
  const viewerFile = (await page.evaluate(`(() => ({ name: document.querySelector('.viewer__download')?.getAttribute('download') ?? '', width: document.querySelector('.viewer__image')?.naturalWidth ?? 0 }))()`)) as { name: string; width: number }
  add('the journal downloads the same full-size PNG as photo mode, with its name', png.type === 'image/png' && png.bytes === file2.bytes && viewerFile.width === second.width && viewerFile.name === second.download,
    `${png.type} ${(png.bytes / 1024).toFixed(0)} KB vs ${(file2.bytes / 1024).toFixed(0)} KB, ${viewerFile.width} vs ${second.width} px wide, "${viewerFile.name}"`)
  if (size.touch) {
    const cdp = await context.newCDPSession(page)
    const y = size.height / 2
    await touch(cdp, 'touchStart', size.width * 0.7, y)
    for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', size.width * (0.7 - 0.1 * k), y)
    await touch(cdp, 'touchEnd', 0, 0)
  } else await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(200)
  const next = ((await page.textContent('.viewer__count').catch(() => '')) ?? '').trim()
  add(size.touch ? 'a swipe moves to the next photo' : 'an arrow key moves to the next photo', next === '2 of 2', next)
  const hit = (await page.evaluate(`document.elementFromPoint(${size.width / 2}, 4)?.className ?? 'nothing'`)) as string
  if (size.touch) await page.touchscreen.tap(size.width / 2, 4)
  else await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const viewerOpen = await visible('.viewer')
  const journalOpen = await visible('#hud-journal .journal__card')
  add(size.touch ? 'a tap outside closes the viewer, the journal stays' : 'Escape closes the viewer, the journal stays', !viewerOpen && journalOpen, `tapped ${hit}; viewer ${viewerOpen}, journal ${journalOpen}`)

  // The postcard keeps its latest photo that counted: the second shot when it still stood in the spot.
  const cardFrom = second.caption.includes('postcard is now this photo') ? file2 : file
  await tap('.journal__tab >> text=Postcards')
  await page.waitForTimeout(300)
  const takenState = (await page.evaluate(`(() => ({ items: document.querySelectorAll('.journal__taken li').length, open: document.querySelectorAll('.journal__taken .journal__open').length, tab: document.querySelector('.journal__tab--on')?.textContent.trim(), journal: document.querySelector('#hud-journal')?.checkVisibility() }))()`)) as { items: number; open: number; tab: string; journal: boolean }
  if (takenState.open === 0) {
    add('a postcard downloads full size, named for it and the day, and cannot be deleted', false, JSON.stringify(takenState))
    await context.close()
    return
  }
  await tap('.journal__taken .journal__open')
  await page.waitForFunction("document.querySelector('.viewer__download')?.href.startsWith('blob:')", null, { timeout: 3000 }).catch(() => undefined)
  const cardHref = (await page.evaluate("document.querySelector('.viewer__download')?.href ?? ''")) as string
  const cardPng = cardHref.startsWith('blob:') ? await saveBlob(page, cardHref, '') : { type: '', bytes: 0 }
  const cardName = (await page.evaluate("document.querySelector('.viewer__download')?.getAttribute('download') ?? ''")) as string
  const cardTools = (await page.evaluate("!!document.querySelector('.viewer__star, .viewer__delete')")) as boolean
  add('a postcard downloads full size, named for it and the day, and cannot be deleted', cardPng.bytes === cardFrom.bytes && cardName === `Bernina - Lago Bianco - ${today}.png` && !cardTools,
    `${(cardPng.bytes / 1024).toFixed(0)} KB vs ${(cardFrom.bytes / 1024).toFixed(0)} KB, "${cardName}", star or delete ${cardTools}`)
  await tap('.viewer__actions button >> text=Close')
  await page.waitForTimeout(200)

  if (size.name === 'desktop-1080p') await albumCheck(page, add)
  await context.close()
  if (size.name === 'desktop-1080p') await migrationCheck(browser, origin, size, rows)
}

async function albumCheck(page: Page, add: (what: string, ok: boolean, got: string) => void): Promise<void> {
  await page.click('.journal__tab >> text=Photos')
  await page.click('.journal__photos .journal__open')
  await page.waitForTimeout(300)
  await page.click('.viewer__star')
  await page.waitForTimeout(300)
  const star = (await page.evaluate("[document.querySelector('.viewer__star')?.getAttribute('aria-pressed'), document.querySelectorAll('.journal__photos .journal__star').length]")) as [string, number]
  add('a star shows in the viewer and on the grid', star[0] === 'true' && star[1] === 1, `${star}`)
  await page.click('.viewer__delete')
  await page.click('.viewer__actions button >> text=Keep')
  await page.waitForTimeout(200)
  const keptAfterKeep = (await page.evaluate("document.querySelectorAll('.journal__photos img').length")) as number
  await page.click('.viewer__delete')
  const asked = (await page.evaluate("!!document.querySelector('[role=alertdialog]')")) as boolean
  await page.click('.viewer__confirm')
  await page.waitForTimeout(300)
  const afterOne = (await page.evaluate("[document.querySelectorAll('.journal__photos img').length, document.querySelector('.viewer__count')?.textContent.trim() ?? 'no count', !!document.querySelector('.viewer__image')]")) as [number, string, boolean]
  add('Delete asks first; Keep keeps, Delete removes and the viewer shows the next', keptAfterKeep === 2 && asked && afterOne[0] === 1 && afterOne[2], `after Keep ${keptAfterKeep}, asked ${asked}, after Delete ${afterOne}`)
  await page.click('.viewer__delete')
  await page.click('.viewer__confirm')
  await page.waitForTimeout(300)
  const empty = (await page.evaluate("[!!document.querySelector('.viewer__image'), !!document.querySelector('.journal__photos-empty'), document.querySelectorAll('.journal__photos img').length]")) as [boolean, boolean, number]
  const left = ((await page.evaluate('window.__missions.stored()')) as { id: string }[]).filter((p) => p.id.startsWith('album:')).length
  add('deleting the last photo closes the viewer and shows the empty page; the store is empty', !empty[0] && empty[1] && empty[2] === 0 && left === 0, `${empty}, ${left} stored`)
  await page.keyboard.press('KeyJ')
  await page.waitForTimeout(200)

  const cdp = await page.context().newCDPSession(page)
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    return ((await cdp.send('Runtime.getHeapUsage')) as { usedSize: number }).usedSize
  }
  await page.keyboard.press('KeyO')
  await page.waitForTimeout(300)
  const shots = async (n: number) => {
    for (let k = 0; k < n; k++) {
      await page.keyboard.press('KeyP')
      await page.waitForSelector('.photo__card', { timeout: 20_000 })
      await page.keyboard.press('KeyP')
      await page.waitForSelector('.photo__card', { state: 'detached', timeout: 5000 })
    }
  }
  await shots(2)
  await page.waitForTimeout(500)
  const before = await heap()
  await shots(12)
  await page.waitForTimeout(500)
  const after = await heap()
  const count = ((await page.evaluate('window.__missions.stored()')) as { id: string }[]).filter((p) => p.id.startsWith('album:')).length
  add('twelve more shots: the heap grows under 20 MB, all kept', after - before < 20e6 && count === 14, `${(before / 1e6).toFixed(1)} to ${(after / 1e6).toFixed(1)} MB, ${count} kept`)
  await page.keyboard.press('Escape')
}

async function migrationCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: size.width, height: size.height } })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `photo mode: ${what}`, ok, got })
  const ready = () => page.waitForFunction('window.__sceneReady === true && !!window.__missions', null, { timeout: 120_000 })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await ready()
  await page.evaluate(`(() => {
    const c = document.createElement('canvas')
    c.width = 640
    c.height = 360
    const ctx = c.getContext('2d')
    ctx.fillStyle = '#4f8fd8'
    ctx.fillRect(0, 0, 640, 360)
    const url = c.toDataURL('image/jpeg', 0.8)
    localStorage.setItem('bernina.album.v2', JSON.stringify([{ url, place: 'Lago Bianco', date: '2026-09-20' }]))
    localStorage.setItem('bernina.progress.v1', JSON.stringify(['lago-bianco']))
    localStorage.setItem('bernina.thumb.lago-bianco', url)
  })()`)
  await page.reload({ waitUntil: 'load', timeout: 120_000 })
  await ready()
  await page.waitForTimeout(500)
  const got = (await page.evaluate(`(async () => ({
    stored: (await window.__missions.stored()).map((p) => p.id).sort().join(' '),
    legacy: ['bernina.album.v2', 'bernina.thumb.lago-bianco'].filter((k) => localStorage.getItem(k) !== null).join(' '),
  }))()`)) as { stored: string; legacy: string }
  await page.evaluate("document.querySelector('.hint__close')?.click()")
  await page.keyboard.press('KeyJ')
  await page.waitForTimeout(200)
  const card = (await page.evaluate("document.querySelectorAll('.journal__taken img').length")) as number
  await page.click('.journal__tab >> text=Photos')
  await page.waitForTimeout(200)
  const shots = (await page.evaluate("document.querySelectorAll('.journal__photos img').length")) as number
  await page.click('.journal__photos .journal__open')
  await page.waitForFunction("document.querySelector('.viewer__download')?.href.startsWith('blob:')", null, { timeout: 3000 }).catch(() => undefined)
  const name = (await page.evaluate("document.querySelector('.viewer__download')?.getAttribute('download') ?? ''")) as string
  add('old localStorage photos move to the store and still show and download', got.stored === 'album:legacy-0 card:lago-bianco' && got.legacy === '' && card === 1 && shots === 1 && name === 'Bernina - Lago Bianco - 2026-09-20.png',
    `stored "${got.stored}", left in localStorage "${got.legacy}", postcard ${card}, photos ${shots}, "${name}"`)
  await context.close()
}

async function tipShown(page: Page): Promise<{ label: string; text: string } | null> {
  return page.evaluate(`(() => {
    const tip = document.querySelector('.tip')
    if (!tip || !tip.classList.contains('tip--on')) return null
    return { label: tip.querySelector('.tip__label').textContent.trim(), text: tip.querySelector('.tip__text').textContent.trim() }
  })()`)
}

async function waitForLabel(page: Page, label: string, ms: number): Promise<boolean> {
  return page
    .waitForFunction(`document.querySelector('.tip.tip--on .tip__label')?.textContent.trim() === ${JSON.stringify(label)}`, null, { timeout: ms })
    .then(() => true, () => false)
}

/** The first flight and its prompts, forced with `?intro=1`: a script-driven browser never gets it otherwise. */
async function introCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    screen: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
  })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: `${size.name} intro`, what, ok, got })
  const inside = (b: Box) => b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= size.width + 0.5 && b.y + b.height <= size.height + 0.5
  const loadStart = Date.now()
  await page.goto(`${origin}/?intro=1`, { waitUntil: 'load', timeout: 120_000 })
  // Up to the intro's own 40 s wait for the ground, on a slow software renderer.
  await page.waitForFunction('window.__sceneReady === true && !!window.__intro && window.__intro.phase() === "ready"', null, { timeout: 180_000 })
  // Past the loading cover's fade, which a slow page stretches, and long
  // enough to see the flight does not start alone.
  await page.waitForFunction("!document.querySelector('.loading')", null, { timeout: 8000 }).catch(() => undefined)
  await page.waitForTimeout(1500)
  const visible = (selector: string) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null; const r = el.getBoundingClientRect(); return { name: el.className, x: r.x, y: r.y, width: r.width, height: r.height, dock: false } })()`
  const piece = (selector: string) => page.evaluate(visible(selector)) as Promise<Box | null>
  const wanted = size.touch ? 'Tap to start' : 'Click to start'
  const prompt = await piece('.intro__prompt')
  const promptText = ((await page.textContent('.intro__prompt').catch(() => null)) ?? '').trim()
  add('the loading cover is gone on the start prompt', !(await piece('.loading')), '')
  add(`the first frame waits under "${wanted}"`, !!prompt && inside(prompt) && promptText === wanted, `phase ${await page.evaluate('window.__intro.phase()')}, "${promptText}", ${((Date.now() - loadStart) / 1000).toFixed(0)} s after load, world settled ${await page.evaluate('window.__sceneSettled === true')}`)
  const title = await piece('.intro__title')
  const skip = await piece('.intro__skip')
  add('on the prompt: title and Skip show', !!title && !!skip, '')
  add('on the prompt: no dock and no place caption', !(await piece('.dock')) && !(await piece('.place')), '')
  add('on the prompt: no tap-for-sound chip beside it', !(await piece('.chip')), '')
  add('Skip inside the viewport, 44 px tall or more', !!skip && inside(skip) && skip.height >= 43.5, skip ? `${skip.width.toFixed(0)} by ${skip.height.toFixed(0)}` : 'none')
  add('Skip clear of the start prompt', !prompt || !skip || overlap(prompt, skip) === 0, '')
  const silent = (await page.evaluate('window.__audio.state()')) as { started: boolean; context: string }
  add('no sound before the start gesture', silent.context !== 'running', silent.context)
  if (size.name === 'desktop-1080p' || size.name.startsWith('pixel7')) await page.screenshot({ path: join(OUT, `${size.name}-intro.png`) }).catch(() => console.log('intro screenshot timed out; the checks go on'))

  // The gesture: a real click or tap, which is what unlocks the audio.
  const camera = () => page.evaluate('(() => { const p = window.__flyer.state(); return [p.x, p.y, p.z] })()') as Promise<number[]>
  const still = await camera()
  if (size.touch) await page.tap('.intro__start')
  else await page.mouse.click(size.width / 2, size.height / 2)
  const tapped = Date.now()
  const started = await page.waitForFunction('window.__intro.phase() === "playing"', null, { timeout: 1000 }).then(() => true, () => false)
  const travels: number[] = []
  for (let k = 0; k < 6; k++) {
    await page.waitForTimeout(500)
    const moved = await camera()
    travels.push(Math.hypot(moved[0]! - still[0]!, moved[1]! - still[1]!, moved[2]! - still[2]!))
  }
  const firstMove = travels.findIndex((d) => d > 0.2)
  add('the start gesture starts the flight and the camera moves', started && firstMove >= 0, `phase ${await page.evaluate('window.__intro.phase()')}, travel ${travels.map((d) => d.toFixed(1)).join(', ')} m at 0.5 s steps, ${Date.now() - tapped} ms`)
  const heard = (await page.evaluate('window.__audio.state()')) as { started: boolean; context: string }
  add('the start gesture starts the sound', heard.context === 'running', heard.context)
  const during = (await page.evaluate(`({ skip: ${visible('.intro__skip')}, chip: ${visible('.chip')} })`)) as Record<'skip' | 'chip', Box | null>
  add('while it plays: Skip shows, clear of the sound chip', !!during.skip && (!during.chip || overlap(during.chip, during.skip) === 0), during.chip ? 'chip shown' : 'no chip')

  if (size.touch) await page.click('.intro__skip')
  else await page.keyboard.press('KeyW')
  const ended = await page.waitForFunction('window.__intro.phase() === "off"', null, { timeout: 3000 }).then(() => true, () => false)
  add(size.touch ? 'Skip ends it' : 'any key ends it', ended, '')
  // The HUD hears the phase at its own rate, a little after the engine's hook says off.
  await page.waitForFunction("localStorage.getItem('bernina.intro.seen') === '1'", null, { timeout: 1000 }).catch(() => {})
  const seen = await page.evaluate("localStorage.getItem('bernina.intro.seen')")
  add('the seen flag is stored', seen === '1', `${seen}`)
  await page.waitForTimeout(600)
  const throttle = (await page.evaluate('window.__flyer.state().throttle')) as number
  add('the skipping key does nothing else: the throttle stays as handed over', Math.abs(throttle - 0.5) < 0.01, throttle.toFixed(2))

  const first = await waitForLabel(page, '1 of 4', 10_000)
  await page.waitForFunction("getComputedStyle(document.querySelector('.tip')).opacity === '1'", null, { timeout: 4000 }).catch(() => undefined)
  const tip = await tipShown(page)
  add('the first prompt shows after the flight', first && !!tip, tip ? `${tip.label}: ${tip.text}` : 'none')
  const pieces = await boxes(page)
  const card = pieces.find((b) => b.name === '.tip')
  const clashes = card ? pieces.filter((b) => b !== card && overlap(b, card) > 0).map((b) => b.name) : ['no card']
  add('the prompt is clear of every other piece', clashes.length === 0 && !!card && inside(card), clashes.join(', '))
  if (size.touch && card) {
    const zones = touchZones(size.width, size.height)
    const inZone = [zones.stick, zones.drag].some((z) => overlap(card, { name: 'zone', ...z, dock: false }) > 0)
    add('the prompt is clear of the touch zones', !inZone, '')
  }
  if (size.name === 'desktop-1080p' || size.name.startsWith('pixel7')) await page.screenshot({ path: join(OUT, `${size.name}-prompt.png`) }).catch(() => console.log('prompt screenshot timed out; the checks go on'))

  if (!size.touch) {
    // Keys are held until the prompt moves on, since a software renderer's long frames are capped
    // and lose part of the hold.
    const heading = () => page.evaluate('window.__flyer.state().heading') as Promise<number>
    const h0 = await heading()
    add('the steer prompt names the drag and the arrows', tip?.text === 'Drag on the view or use the arrow keys to steer.', tip?.text ?? 'none')
    const x0 = size.width * 0.5
    const y0 = size.height * 0.35
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    for (let k = 1; k <= 6; k++) await page.mouse.move(x0 - k * 20, y0)
    const marks = (await page.evaluate("document.querySelector('.drag-stick')?.style.opacity === '1'")) as boolean
    const steered = await waitForLabel(page, '2 of 4', 8000)
    await page.mouse.up()
    const h1 = await heading()
    add('a drag on the view shows the stick marks and steers to the throttle prompt', steered && marks, `${(await tipShown(page))?.text ?? 'none'}; marks ${marks}; heading ${h0.toFixed(2)} to ${h1.toFixed(2)} rad`)
    await page.keyboard.down('KeyW')
    const throttled = await waitForLabel(page, '3 of 4', 8000)
    await page.keyboard.up('KeyW')
    add('W advances to the postcard prompt', throttled, (await tipShown(page))?.text ?? 'none')
    await page.keyboard.press('KeyP')
    // A 1080p capture in software WebGL on a busy machine has taken 17 s.
    await page.waitForSelector('.photo__card', { timeout: 30_000 }).catch(() => {})
    await page.waitForTimeout(800)
    await page.keyboard.press('Escape')
    add('a photo advances to the journal prompt', await waitForLabel(page, '4 of 4', 4000), (await tipShown(page))?.text ?? 'none')
    await page.keyboard.press('KeyJ')
    await page.waitForTimeout(800)
    await page.keyboard.press('KeyJ')
    add('the journal ends the prompts', await waitForLabel(page, 'Done', 4000), (await tipShown(page))?.text ?? 'none')
    add('the progress is stored', (await page.evaluate("localStorage.getItem('bernina.onboarding')")) === '4', '')
  }

  await openSettings(page, size.touch)
  await menuTab(page, 'about')
  await page.click('#hud-menu >> text=Replay intro')
  const replayed = await page.waitForFunction('window.__intro.phase() !== "off"', null, { timeout: 3000 }).then(() => true, () => false)
  add('Replay intro plays it again', replayed, '')
  if (size.touch) await page.click('.intro__skip')
  else await page.keyboard.press('Escape')
  add(size.touch ? 'Skip ends the replay' : 'Escape ends the replay', await page.waitForFunction('window.__intro.phase() === "off"', null, { timeout: 3000 }).then(() => true, () => false), '')

  if (!size.touch) {
    await openSettings(page, size.touch)
    await menuTab(page, 'world')
    await page.click('#hud-menu [aria-label="Season"] >> text=Winter')
    await page.waitForTimeout(300)
    const now = (await page.evaluate('window.__sceneStats().season')) as string
    add('the menu sets the season', now === 'winter', now)
    add('the season is stored', (await page.evaluate("localStorage.getItem('bernina.season')")) === 'winter', '')
    await page.goto(`${origin}/?intro=0`, { waitUntil: 'load', timeout: 120_000 })
    await page.waitForFunction('window.__sceneReady === true', null, { timeout: 120_000 })
    const kept = (await page.evaluate('window.__sceneStats().season')) as string
    add('the season comes back after a reload', kept === 'winter', kept)
    add('a reload after the flight was seen does not play it', (await page.evaluate('window.__intro.phase()')) === 'off', '')
  }
  await context.close()
}

async function captionCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    screen: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
  })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `caption: ${what}`, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true', null, { timeout: 120_000 })
  await page.evaluate("document.querySelector('.hint__close')?.click()")
  // The fades are not under test, and a software renderer at 1080p can
  // stretch one past the caption's whole time on screen.
  await page.addStyleTag({ content: '.caption, .tip { transition: none !important; }' })
  await page.waitForFunction("!document.querySelector('.hint')?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })", null, { timeout: 10_000 }).catch(() => undefined)
  await page.waitForTimeout(300)
  const inside = (b: Box) => b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= size.width + 0.5 && b.y + b.height <= size.height + 0.5
  const zones = touchZones(size.width, size.height)
  const longest = [...CAPTIONS].sort((a, b) => b.title.length + b.text.length - a.title.length - a.text.length)[0]!

  const laidOut = async (label: string) => {
    await page.waitForFunction("document.querySelector('.caption').classList.contains('caption--on')", null, { timeout: 3000 }).catch(() => undefined)
    await page.waitForTimeout(300)
    const pieces = await boxes(page)
    // Read with the boxes: a slow renderer can outlast the caption, and the tip then comes back.
    const tipOn = (await page.evaluate("document.querySelector('.tip').classList.contains('tip--on')")) as boolean
    const caption = pieces.find((b) => b.name === '.caption')
    add(`${label}: shown`, !!caption, caption ? `${caption.x.toFixed(0)},${caption.y.toFixed(0)} ${caption.width.toFixed(0)} by ${caption.height.toFixed(0)}` : 'not visible')
    if (!caption) return
    add(`${label}: the tip gives way`, !tipOn, '')
    add(`${label}: inside the viewport`, inside(caption), '')
    const clashes = pieces.filter((b) => b !== caption && overlap(b, caption) > 0).map((b) => b.name)
    add(`${label}: clear of every other piece`, clashes.length === 0, clashes.join(', ') || pieces.map((b) => b.name).join(', '))
    if (size.touch) {
      const inZone = [zones.stick, zones.drag].some((z) => overlap(caption, { name: 'zone', ...z, dock: false }) > 0)
      add(`${label}: clear of the touch zones`, !inZone, `bottom ${(caption.y + caption.height).toFixed(0)}, zones from ${zones.stick.y.toFixed(0)}`)
    }
    const cut = (await textClashes(page)).filter((c) => c.panel === '.caption')
    add(`${label}: no text cut short`, cut.length === 0, cut.map((c) => c.detail).join('; '))
  }

  await page.evaluate("window.__showTip('cinematic')")
  await page.waitForTimeout(600)
  const shown = (await page.evaluate(`window.__showCaption(${JSON.stringify(longest.id)})`)) as boolean
  add('the hook takes the longest caption', shown, longest.id)
  await laidOut('over a tip')
  await page.keyboard.press('KeyH')
  await page.evaluate(`window.__showCaption(${JSON.stringify(longest.id)})`)
  await laidOut('pilot view')
  await page.keyboard.press('KeyH')
  await page.keyboard.press('KeyH')
  await page.waitForTimeout(300)

  // DOM clicks: a software renderer at 1080p can keep a button from ever
  // counting as stable for Playwright's own click.
  await openSettings(page, size.touch)
  await page.evaluate("document.querySelector('.view__captions').click()")
  await page.waitForTimeout(200)
  const label = (await page.evaluate("document.querySelector('.view__captions')?.getAttribute('aria-checked') ?? ''")) as string
  add('the View switch turns captions off', label === 'false', `aria-checked ${label}`)
  add('captions off is stored', (await page.evaluate("localStorage.getItem('bernina.captions.off')")) === '1', '')
  await closeSettings(page, size.touch)
  await page.waitForTimeout(100)
  const refused = (await page.evaluate(`window.__showCaption(${JSON.stringify(longest.id)})`)) as boolean
  await page.waitForTimeout(1000)
  add('captions off: none shows', !refused && !(await boxes(page)).some((b) => b.name === '.caption'), '')
  await context.close()
}

const PEAKS_POSE = '46.418,10.035,250,46.385,9.93'

async function peakCheck(browser: Browser, origin: string, size: Size, rows: Row[]) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `peaks: ${what}`, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1&peaks=1&pose=${PEAKS_POSE}`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true', null, { timeout: 120_000 })
  await page.evaluate("document.querySelector('.hint__close')?.click()")
  const shownBoards = `[...document.querySelectorAll('.peak-label')].filter((el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).map((el) => { const r = el.firstElementChild.getBoundingClientRect(); return { name: el.textContent.trim(), x: r.x, y: r.y, width: r.width, height: r.height } })`
  await page.waitForFunction(`${shownBoards}.length > 0`, null, { timeout: 20_000 }).catch(() => undefined)
  await page.waitForTimeout(1500)
  const boards = (await page.evaluate(shownBoards)) as { name: string; x: number; y: number; width: number; height: number }[]
  add('boards show', boards.length > 0, boards.map((b) => b.name).join('; '))
  add('at most 8', boards.length <= 8, `${boards.length}`)
  const clash = boards.some((a, i) => boards.some((b, j) => i < j && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height))
  add('no two overlap', !clash, '')
  add('heights printed', boards.every((b) => / \d{4} m$/.test(b.name)), '')

  await page.keyboard.press('KeyO')
  await page.waitForTimeout(700)
  add('hidden in photo mode', (await page.evaluate(`${shownBoards}.length`)) === 0, '')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(700)

  const menuToggle = "document.querySelector('.menu__toggle').click()"
  await page.evaluate(menuToggle)
  await page.waitForTimeout(300)
  await menuTab(page, 'view')
  const checked = () => page.evaluate("document.querySelector('.view__peaks')?.getAttribute('aria-checked') ?? ''") as Promise<string>
  const before = await checked()
  add('the View switch starts on', before === 'true', `aria-checked ${before}`)
  await page.evaluate("document.querySelector('.view__peaks').click()")
  await page.waitForTimeout(200)
  const label = await checked()
  add('the View switch turns peak names off', label === 'false', `aria-checked ${label}`)
  add('peak names off is stored', (await page.evaluate("localStorage.getItem('bernina.peaks.off')")) === '1', '')
  const inside = (await page.evaluate("(() => { const m = document.querySelector('#hud-menu').getBoundingClientRect(); const b = document.querySelector('.view__peaks').getBoundingClientRect(); return b.left >= m.left - 0.5 && b.right <= m.right + 0.5 })()")) as boolean
  add('the switch fits the menu', inside, '')
  await page.evaluate(menuToggle)
  await page.waitForTimeout(1500)
  add('peak names off: none shows', (await page.evaluate(`${shownBoards}.length`)) === 0, '')
  await context.close()
}

async function pauseMapCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: size.width, height: size.height },
    screen: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
  })
  const page = await context.newPage()
  const cdp = size.touch ? await context.newCDPSession(page) : null
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `pause and map: ${what}`, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__trains && !!window.__flyer', null, { timeout: 120_000 })
  await page.evaluate("document.querySelector('.hint__close')?.click()")
  await page.evaluate('window.__trains.hold(false)')
  await page.waitForTimeout(600)

  // Not opacity: under a busy software renderer one frame can take two seconds, and a fade in waits for frames.
  const visible = (selector: string) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))`) as Promise<boolean>
  const clock = () => page.evaluate('window.__trains.time()') as Promise<number>
  const tap = async (selector: string) => {
    const box = (await page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)) as [number, number]
    if (cdp) {
      await touch(cdp, 'touchStart', box[0], box[1])
      await touch(cdp, 'touchEnd', box[0], box[1])
    } else await page.mouse.click(box[0], box[1])
    await page.waitForTimeout(350)
  }
  const stands = async () => {
    const t0 = await clock()
    await page.waitForTimeout(800)
    return (await clock()) === t0
  }
  // Up to ten seconds for the clock to move: one slow frame can take several.
  const runs = async () => {
    const t0 = await clock()
    return page.waitForFunction(`window.__trains.time() !== ${t0}`, null, { timeout: 10_000 }).then(() => true, () => false)
  }

  const viaSheet = async (tile: string) => {
    if (cdp) await tap('.dock__menu')
    await tap(cdp ? tile : tile === '.sheet__pause' ? '.dock__pause' : '.dock__map')
  }
  if (cdp) {
    await tap('.dock__menu')
    add('Pause and Map tiles in the sheet', (await visible('.sheet__pause')) && (await visible('.sheet__map')), '')
    await tap('.sheet__close')
  } else add('Pause and Map buttons in the dock', (await visible('.dock__pause')) && (await visible('.dock__map')), '')

  await viaSheet('.sheet__pause')
  add('the Pause button pauses', await visible('.pause'), '')
  const pauseCard = await page.locator('.pause__card').boundingBox()
  if (pauseCard) await page.screenshot({ path: join(OUT, `${size.name}-pause.png`), clip: { x: pauseCard.x - 48, y: pauseCard.y - 48, width: pauseCard.width + 96, height: pauseCard.height + 96 } })
  const flyer0 = (await page.evaluate('window.__flyer.state()')) as { x: number; z: number }
  add('time stands still while paused', await stands(), '')
  const flyer1 = (await page.evaluate('window.__flyer.state()')) as { x: number; z: number }
  add('the flyer stands still while paused', flyer0.x === flyer1.x && flyer0.z === flyer1.z, `${(flyer1.x - flyer0.x).toFixed(2)}, ${(flyer1.z - flyer0.z).toFixed(2)}`)
  const hush = (await page.evaluate('window.__audio?.state()')) as { context: string; master: { hush: number } } | undefined
  add('sound fades out while paused', !hush || hush.context !== 'running' || hush.master.hush < 0.05, hush ? `${hush.context}, gain ${hush.master.hush.toFixed(3)}` : 'no audio hook')
  await tap('.pause__resume')
  add('Resume closes the overlay and time runs', !(await visible('.pause')) && (await runs()), '')

  if (!cdp) {
    await page.mouse.click(size.width * 0.5, size.height * 0.5)
    await page.waitForTimeout(300)
    const lockedBefore = (await page.evaluate('document.pointerLockElement !== null')) as boolean
    add('a click on the view leaves the cursor free', !lockedBefore, `locked ${lockedBefore}`)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    add('Escape pauses', await visible('.pause'), '')
    add('without mouse steering the overlay does not ask for a click', !(await visible('.pause__again')), '')
    await page.keyboard.press('KeyJ')
    await page.waitForTimeout(200)
    add('keys other than Escape and M do nothing while paused', !(await visible('#hud-journal')), '')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    add('Escape resumes', !(await visible('.pause')) && (await runs()), '')
    await page.keyboard.press('KeyJ')
    await page.waitForTimeout(200)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    add('Escape with the journal open only closes it', !(await visible('#hud-journal')) && !(await visible('.pause')), '')

    const locked = () => page.evaluate('document.pointerLockElement !== null') as Promise<boolean>
    await openSettings(page, false)
    await menuTab(page, 'settings')
    await page.click('#hud-menu .menu__capture')
    add('the mouse steering switch is stored', (await page.evaluate("localStorage.getItem('bernina.mouse.capture')")) === '1', '')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await page.mouse.click(size.width * 0.5, size.height * 0.5)
    await page.waitForTimeout(300)
    const captured = await locked()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const again = ((await page.textContent('.pause__again').catch(() => null)) ?? '').trim()
    add('with mouse steering, Escape frees the cursor and pauses', (await visible('.pause')) && !(await locked()), `captured by the click ${captured}`)
    add('the overlay says "Click anywhere to keep flying"', again === 'Click anywhere to keep flying', again)
    await page.mouse.click(40, size.height * 0.5)
    await page.waitForTimeout(300)
    const recaptured = await locked()
    add('a click on the overlay resumes and captures the cursor again', !(await visible('.pause')) && (!captured || recaptured), `captured ${captured}, again ${recaptured}`)
    await page.evaluate('document.exitPointerLock()')
    // Past the moment an Escape counts as the one that ended the lock.
    await page.waitForTimeout(700)
    if (await visible('.pause')) await page.keyboard.press('Escape')
    await openSettings(page, false)
    await menuTab(page, 'settings')
    await page.click('#hud-menu .menu__capture')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    add('the switch turns off again', (await page.evaluate("localStorage.getItem('bernina.mouse.capture')")) === '0' && !(await visible('.pause')), '')
  }

  await viaSheet('.sheet__pause')
  await tap('.pause__map')
  await page.waitForFunction('!!window.__map', null, { timeout: 10_000 })
  await page.waitForTimeout(500)
  add('Map from the overlay opens the map, the overlay gives way', (await visible('.map')) && !(await visible('.pause')), '')
  add('time stands still on the map from the overlay', await stands(), '')
  if (cdp) await tap('.map__close')
  else await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  add('closing the map returns to the overlay', !(await visible('.map')) && (await visible('.pause')), '')
  await tap('.pause__resume')

  if (cdp) await viaSheet('.sheet__map')
  else await page.keyboard.press('KeyM')
  await page.waitForFunction('!!window.__map', null, { timeout: 10_000 })
  await page.waitForFunction("document.querySelector('.map__sheet')?.complete === true", null, { timeout: 20_000 })
  await page.waitForTimeout(500)
  const card = (await page.evaluate("(() => { const r = document.querySelector('.map__card').getBoundingClientRect(); return [r.width, r.height] })()")) as [number, number]
  add(`${cdp ? 'the button' : 'M'} opens the map, about 85 % of the screen or more on a phone`, card[0] >= size.width * 0.8 && card[1] >= size.height * 0.8 && card[0] <= size.width && card[1] <= size.height, `${card[0].toFixed(0)} by ${card[1].toFixed(0)}`)
  add('time runs with the map open on its own', (await runs()), '')
  add('the legend shows', await visible('.map__legend'), '')

  await page.evaluate('window.__trains.hold(true)')
  await page.waitForTimeout(300)
  const marks = (await page.evaluate(`(() => {
    const centre = (el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }
    const sheet = document.querySelector('.map__sheet').getBoundingClientRect()
    const player = centre(document.querySelector('.map__player path'))
    const trains = [...document.querySelectorAll('.map__train')].map((el) => centre(el))
    const cabins = [...document.querySelectorAll('.map__cabin')].filter((el) => el.closest('.map__live')).map((el) => centre(el))
    return { sheet: [sheet.x, sheet.y, sheet.width, sheet.height], player, trains, cabins, flyer: window.__flyer.state(), engineTrains: window.__trains.state().trains }
  })()`)) as { sheet: number[]; player: number[]; trains: number[][]; cabins: number[][]; flyer: { x: number; z: number; heading: number }; engineTrains: { x: number; z: number; active: boolean }[] }
  const half = (JSON.parse(await page.evaluate("fetch('/data/heightmap.json').then((r) => r.text())")) as { world: { sizeMetres: number } }).world.sizeMetres / 2
  const onSheet = (x: number, z: number) => [marks.sheet[0]! + ((x + half) / (2 * half)) * marks.sheet[2]!, marks.sheet[1]! + ((z + half) / (2 * half)) * marks.sheet[3]!]
  const off = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)
  // The arrow's box centre sits a little behind its tip, so allow its size.
  const playerOff = off(marks.player, onSheet(marks.flyer.x, marks.flyer.z))
  add('the player marker is where the flyer is', playerOff < 5, `${playerOff.toFixed(1)} px`)
  const running = marks.engineTrains.filter((t) => t.active)
  const trainOffs = running.map((t, i) => off(marks.trains[i] ?? [NaN, NaN], onSheet(t.x, t.z)))
  add('every running train is where the engine puts it', marks.trains.length === running.length && running.length > 0 && trainOffs.every((d) => d < 2), trainOffs.map((d) => `${d.toFixed(1)} px`).join(', '))
  add('the cable car cabins show', marks.cabins.length >= 2, `${marks.cabins.length}`)
  await page.evaluate('window.__trains.hold(false)')

  const labels = () =>
    page.evaluate(`(() => {
      const view = document.querySelector('.map__view').getBoundingClientRect()
      return [...document.querySelectorAll('.map__place')].map((el) => { const r = el.getBoundingClientRect(); return { kind: [...el.classList].find((c) => c.startsWith('map__place--')).slice(12), text: el.textContent.trim(), x: r.x, y: r.y, width: r.width, height: r.height, inside: r.x >= view.x && r.y >= view.y && r.right <= view.right && r.bottom <= view.bottom } })
    })()`) as Promise<{ kind: string; text: string; x: number; y: number; width: number; height: number; inside: boolean }[]>
  const readable = (list: Awaited<ReturnType<typeof labels>>) => {
    const pairs: string[] = []
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (overlap({ ...list[i]!, name: '', dock: false }, { ...list[j]!, name: '', dock: false }) > 0) pairs.push(`${list[i]!.text} over ${list[j]!.text}`)
      }
    }
    return { clashes: pairs.length, pairs: pairs.join('; '), outside: list.filter((l) => !l.inside).length }
  }
  for (let k = 0; k < 8; k++) {
    if (cdp) await tap('.map__zoom[aria-label="Zoom out"]')
    else {
      await page.mouse.move(size.width / 2, size.height / 2)
      await page.mouse.wheel(0, 400)
      await page.waitForTimeout(60)
    }
  }
  await page.waitForTimeout(300)
  const wide = await labels()
  const wideScale = ((await page.evaluate('window.__map.view()')) as { scale: number }).scale
  const w = readable(wide)
  add('widest view: names shown, none overlapping, all inside', wide.length >= 8 && w.clashes === 0 && w.outside === 0, `${wide.length} names, ${w.clashes} overlaps ${w.pairs}, ${w.outside} outside`)
  add('widest view: no hamlet named', !wide.some((l) => l.kind === 'hamlet'), '')
  add('widest view: stations named', wide.some((l) => l.kind === 'station'), wide.filter((l) => l.kind === 'station').map((l) => l.text).join(', '))

  const target = (await page.evaluate("window.__map.screenOf(4500, 2500)")) as { x: number; y: number }
  if (cdp) {
    const pts = (d: number) => [
      { x: target.x - d, y: target.y, id: 1, radiusX: 8, radiusY: 8, force: 1 },
      { x: target.x + d, y: target.y, id: 2, radiusX: 8, radiusY: 8, force: 1 },
    ]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(20) })
    for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(20 + k * 12) })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(200)
    await tap('.map__zoom[aria-label="Zoom in"]')
  } else {
    await page.mouse.move(target.x, target.y)
    for (let k = 0; k < 6; k++) {
      await page.mouse.wheel(0, -300)
      await page.waitForTimeout(60)
    }
  }
  await page.waitForTimeout(300)
  const closeScale = ((await page.evaluate('window.__map.view()')) as { scale: number }).scale
  add(`${cdp ? 'a pinch' : 'the wheel'} zooms in`, closeScale > wideScale * 3, `${wideScale.toFixed(2)} -> ${closeScale.toFixed(2)}`)
  const close = await labels()
  const c = readable(close)
  add('zoomed in: names readable, none overlapping, all inside', close.length >= 8 && c.clashes === 0 && c.outside === 0, `${close.length} names, ${c.clashes} overlaps ${c.pairs}, ${c.outside} outside`)
  add('zoomed in: smaller places named', close.some((l) => l.kind === 'village' || l.kind === 'hamlet'), close.slice(0, 12).map((l) => l.text).join(', '))

  const before = (await page.evaluate('window.__map.view()')) as { ox: number; oy: number }
  const from = { x: size.width * 0.45, y: size.height * 0.55 }
  if (cdp) {
    await touch(cdp, 'touchStart', from.x, from.y)
    for (let k = 1; k <= 8; k++) await touch(cdp, 'touchMove', from.x + k * 10, from.y + k * 6)
    await touch(cdp, 'touchEnd', from.x + 80, from.y + 48)
  } else {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    for (let k = 1; k <= 8; k++) await page.mouse.move(from.x + k * 10, from.y + k * 6)
    await page.mouse.up()
  }
  await page.waitForTimeout(200)
  const after = (await page.evaluate('window.__map.view()')) as { ox: number; oy: number }
  add('a drag pans the map', Math.hypot(after.ox - before.ox, after.oy - before.oy) > 40, `${(after.ox - before.ox).toFixed(0)}, ${(after.oy - before.oy).toFixed(0)}`)
  add('a drag drops no pin', !(await visible('.map__pin')), '')

  const station = (await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('.map__place--station')].find((e) => e.checkVisibility())
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Number(el.dataset.x), z: Number(el.dataset.z), name: el.textContent.trim(), at: [r.x + 6, r.y + r.height / 2] }
  })()`)) as { x: number; z: number; name: string; at: [number, number] } | null
  if (!station) add('a station name to click', false, 'none shown')
  else {
    if (cdp) {
      await touch(cdp, 'touchStart', station.at[0], station.at[1])
      await touch(cdp, 'touchEnd', station.at[0], station.at[1])
    } else await page.mouse.click(station.at[0], station.at[1])
    await page.waitForTimeout(600)
    const landed = (await page.evaluate('window.__flyer.state()')) as { x: number; y: number; z: number; ground: number }
    const reach = Math.hypot(landed.x - station.x, landed.z - station.z)
    add(`clicking ${station.name} flies there`, !(await visible('.map')) && reach < 600, `${reach.toFixed(0)} m away`)
    add('the landing is above the ground', landed.y - landed.ground > 30, `${(landed.y - landed.ground).toFixed(0)} m above`)
    add('not paused after the flight', !(await visible('.pause')) && (await runs()), '')
  }

  if (!cdp) {
    await page.keyboard.press('KeyM')
    await page.waitForTimeout(300)
    await page.keyboard.press('KeyM')
    await page.waitForTimeout(300)
    add('M again closes the map', !(await visible('.map')), '')
  }
  if (!cdp) {
    await page.evaluate('window.__flyer.preset(0)')
    await page.keyboard.press('KeyM')
    await page.waitForFunction("document.querySelector('.map__sheet')?.complete === true", null, { timeout: 20_000 })
    await page.waitForTimeout(800)
    await page.screenshot({ path: join(OUT, `${size.name}-map.png`) }).catch(() => console.log('map screenshot timed out; the checks go on'))
  }
  await context.close()
}

/** The spacing scale every gap between HUD pieces keeps to, in CSS pixels. */
const SPACING = [4, 8, 12, 16, 24, 32]
const TYPE_SCALE = [11, 13, 15, 20, 28, 40]
const RADII = [0, 1, 2, 4, 8, 12, 16]
const EDGE = 12
const TARGET = 44

const onScale = (value: number) => SPACING.some((s) => Math.abs(value - s) <= 0.5)
const near = (a: number, b: number) => Math.abs(a - b) <= 0.5

async function polishCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: size.width, height: size.height },
    screen: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
  })
  const page = await context.newPage()
  const cdp = size.touch ? await context.newCDPSession(page) : null
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: `${size.name} polish`, what, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true', null, { timeout: 120_000 })
  await page.evaluate("document.querySelector('.hint__close')?.click()")
  // Fades and slides are not under test, and a software renderer stretches
  // them past any wait; the end states are.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' })
  await page.waitForTimeout(600)
  const rect = (selector: string) =>
    page.evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { name: ${JSON.stringify(selector)}, x: r.x, y: r.y, width: r.width, height: r.height, dock: false }
    })()`) as Promise<Box | null>
  const show = (b: Box | null) => (b ? `${b.x.toFixed(1)},${b.y.toFixed(1)} ${b.width.toFixed(1)} by ${b.height.toFixed(1)}` : 'not visible')
  const right = (b: Box) => size.width - b.x - b.width
  const bottom = (b: Box) => size.height - b.y - b.height

  const laidOut = async (label: string) => {
    const pieces = await boxes(page)
    const pairs: string[] = []
    for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) if (overlap(pieces[i]!, pieces[j]!) > 0) pairs.push(`${pieces[i]!.name} over ${pieces[j]!.name}`)
    add(`${label}: nothing overlaps`, pairs.length === 0, pairs.join('; ') || pieces.map((b) => b.name).join(', '))
    const out = pieces.filter((b) => b.x < EDGE - 0.5 || b.y < EDGE - 0.5 || right(b) < EDGE - 0.5 || bottom(b) < EDGE - 0.5)
    add(`${label}: every piece ${EDGE} px or more inside the screen`, out.length === 0, out.map((b) => `${b.name} ${show(b)}`).join('; '))
  }

  const tokens = async (label: string, root: string) => {
    const found = (await page.evaluate(`(() => {
      const sizes = ${JSON.stringify(TYPE_SCALE)}
      const radii = ${JSON.stringify(RADII)}
      const bad = []
      for (const el of document.querySelectorAll(${JSON.stringify(root)} + ' *')) {
        if (el.closest('svg, [data-hud-decor], .map__view, .sr-only') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        const style = getComputedStyle(el)
        const r = el.getBoundingClientRect()
        const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
        const size = parseFloat(style.fontSize)
        if (text && !sizes.some((s) => Math.abs(s - size) < 0.1)) bad.push('text ' + size + ' px in .' + [...el.classList].join('.'))
        const radius = style.borderTopLeftRadius
        if (radius.endsWith('%')) continue
        const px = parseFloat(radius)
        const pill = px >= Math.min(r.width, r.height) / 2 - 0.5
        if (!pill && !radii.some((v) => Math.abs(v - px) < 0.1)) bad.push('radius ' + radius + ' on .' + [...el.classList].join('.'))
      }
      return [...new Set(bad)]
    })()`)) as string[]
    add(`${label}: text sizes on the type scale, corners in the radius set`, found.length === 0, found.join('; '))
  }

  const targets = async (label: string, root: string) => {
    const small = (await page.evaluate(`[...document.querySelectorAll(${JSON.stringify(root)} + ' :is(button, [role=button], [role=slider], input, a)')]
      .filter((el) => !el.closest('.credits') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      .map((el) => { const r = el.getBoundingClientRect(); return { name: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 24) || el.className, w: r.width, h: r.height } })
      .filter((t) => (t.w < ${TARGET - 0.5} || t.h < ${TARGET - 0.5}) && !(t.name === 'Throttle'))
      .map((t) => t.name + ' ' + t.w.toFixed(0) + 'x' + t.h.toFixed(0))`)) as string[]
    add(`${label}: every control ${TARGET} px or more`, small.length === 0, small.join('; '))
  }

  // Any pointer move wakes the HUD, which fades after 4 s without input.
  await page.evaluate("dispatchEvent(new PointerEvent('pointermove'))")
  await laidOut('on load')
  await tokens('on load', '.stage__hud')

  if (!size.touch) {
    const place = await rect('.place')
    const dock = (await page.evaluate(`[...document.querySelectorAll('.dock > button')].filter((b) => b.checkVisibility()).map((b) => { const r = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label'), x: r.x, y: r.y, width: r.width, height: r.height, dock: true } })`)) as Box[]
    const gauge = await rect('.gauge')
    add('place caption 16 px from the top and left, no plate', !!place && near(place.x, EDGE + 4) && near(place.y, EDGE + 4) && (await page.evaluate("getComputedStyle(document.querySelector('.place')).backgroundColor")) === 'rgba(0, 0, 0, 0)', show(place))
    add('dock 12 px from the top and right', dock.length > 0 && near(dock[0]!.y, EDGE) && near(right(dock[0]!), EDGE), show(dock[0] ?? null))
    add('dock buttons 56 px squares', dock.every((b) => near(b.width, 56) && near(b.height, 56)), dock.map((b) => `${b.width}x${b.height}`).join(' '))
    const gaps = dock.slice(1).map((b, i) => b.y - (dock[i]!.y + dock[i]!.height))
    add('dock buttons in three groups, 8 px apart and 16 px between, one column', gaps.map((g) => Math.round(g)).join() === '16,8,16,8' && dock.every((b) => near(b.x, dock[0]!.x)), gaps.map((g) => g.toFixed(1)).join(' '))
    add('throttle lever 12 px from the bottom and right', !!gauge && near(right(gauge), EDGE) && near(bottom(gauge), EDGE), show(gauge))
    await page.evaluate("window.__showTip('cinematic')")
    await page.waitForTimeout(700)
    const tip = await rect('.tip')
    add('tip 24 px above the bottom edge, centred', !!tip && near(bottom(tip), 24) && Math.abs(tip.x + tip.width / 2 - size.width / 2) <= 1, show(tip))
    await laidOut('tip shown')
    await page.screenshot({ path: join(OUT, `polish-${size.name}.png`), timeout: 120_000 })
  } else {
    const place = await rect('.place')
    const menu = await rect('.dock__menu')
    const photo = await rect('.dock__photo')
    const throttle = await rect('.throttle')
    const plate = await rect('.throttle__plate')
    add('place caption 16 px from the top and left, Menu 12 px from the top and right', !!place && !!menu && near(place.y, EDGE + 4) && near(place.x, EDGE + 4) && near(menu.y, EDGE) && near(right(menu), EDGE), `${show(place)}; ${show(menu)}`)
    add('Menu a 44 px circle', !!menu && near(menu.width, TARGET) && near(menu.height, TARGET), show(menu))
    add('place caption clear of Menu by 12 px or more', !!place && !!menu && menu.x - (place.x + place.width) >= EDGE - 0.5, place && menu ? `${(menu.x - place.x - place.width).toFixed(1)} px` : '')
    add('Photo a 64 px circle 12 px from the bottom and right', !!photo && near(photo.width, 64) && near(photo.height, 64) && near(right(photo), EDGE) && near(bottom(photo), EDGE), show(photo))
    add('throttle over Photo, one centre line, 16 px between', !!throttle && !!photo && near(throttle.x + throttle.width / 2, photo.x + photo.width / 2) && near(photo.y - throttle.y - throttle.height, 16), show(throttle))
    add('throttle slim: a 32 px plate, 176 px tall', !!plate && near(plate.width, 32) && near(plate.height, 176), show(plate))
    await targets('on load', '.stage__hud')

    const speed = (await page.textContent('.throttle__speed'))?.trim() ?? ''
    const speeds = (await page.evaluate(`[...document.querySelectorAll('.stage__hud *')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.includes('km/h')) && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).length`)) as number
    add('speed shows on the lever alone', /^\d+ km\/h$/.test(speed) && speeds === 1, `${speed}, ${speeds} shown`)
    await page.evaluate("window.__showTip('cinematic')")
    await page.waitForTimeout(700)
    const tip = await rect('.tip')
    if (size.height > size.width) {
      const why = tip ? '' : ((await page.evaluate("(async () => { const t = document.querySelector('.tip'); const a = t.className + ' ' + getComputedStyle(t).opacity + ' ' + getComputedStyle(t).visibility + ' anims ' + t.getAnimations().length + ' hud ' + document.querySelector('.stage__hud').className; await new Promise((r) => setTimeout(r, 1500)); return a + ' later ' + getComputedStyle(t).opacity + ' ' + t.className })()")) as string)
      add('tip under the caption band, 12 px from both sides', !!tip && near(tip.y, EDGE + 64 + EDGE) && near(tip.x, EDGE) && near(right(tip), EDGE), show(tip) + why)
    } else {
      add('tip level with the caption, 12 px or more beside it and Menu', !!tip && !!place && !!menu && near(tip.y, EDGE) && tip.x - place.x - place.width >= EDGE - 0.5 && menu.x - tip.x - tip.width >= EDGE - 0.5, show(tip))
    }
    await laidOut('tip shown')
    await page.screenshot({ path: join(OUT, `polish-${size.name}.png`), timeout: 120_000 })
    await page.evaluate("document.querySelector('.tip__close')?.click()")
    await page.waitForTimeout(700)

    await page.tap('.dock__menu')
    await page.waitForTimeout(400)
    const sheet = await rect('#hud-sheet')
    add('the sheet opens inside the viewport', !!sheet && sheet.x >= -0.5 && sheet.y >= -0.5 && right(sheet) >= -0.5 && bottom(sheet) >= -0.5, show(sheet))
    const tiles = (await page.evaluate(`[...document.querySelectorAll('.sheet__tile')].map((b) => { const r = b.getBoundingClientRect(); return { name: b.textContent.trim().replace(/\\s+/g, ' '), x: r.x, y: r.y, width: r.width, height: r.height, dock: false } })`)) as Box[]
    add('eight tiles', tiles.length === 8, tiles.map((t) => t.name).join(', '))
    const tileGaps: number[] = []
    for (let i = 1; i < tiles.length; i++) {
      const a = tiles[i - 1]!
      const b = tiles[i]!
      tileGaps.push(near(a.y, b.y) ? b.x - a.x - a.width : b.y - a.y - a.height)
    }
    add('tiles 8 px apart', tileGaps.every((g) => g < 0 || near(g, 8)), tileGaps.map((g) => g.toFixed(1)).join(' '))
    await targets('sheet', '#hud-sheet')
    await tokens('sheet', '#hud-sheet')
    if (size.width > size.height) {
      const close = await rect('.sheet__close')
      add('the sheet closes from where Menu is', !!close && !!menu && near(close.x, menu.x) && near(close.y, menu.y), `${show(close)}; Menu ${show(menu)}`)
    } else add('the sheet sits on the bottom edge', !!sheet && near(bottom(sheet), 0), show(sheet))
    const stepBefore = (await page.evaluate("document.querySelector('.sheet__camera .sheet__name').textContent.trim()")) as string
    await page.tap('.sheet__camera')
    await page.waitForTimeout(400)
    const stepAfter = (await page.evaluate("document.querySelector('.sheet__camera .sheet__name').textContent.trim()")) as string
    add('the Camera tile steps Flight to Follow', stepBefore === 'Flight' && stepAfter === 'Follow', `${stepBefore} to ${stepAfter}`)
    await page.tap('.sheet__camera')
    await page.waitForTimeout(400)
    const stepThird = (await page.evaluate("document.querySelector('.sheet__camera .sheet__name').textContent.trim()")) as string
    add('then Follow to Ride, or a notice says why not', stepThird === 'Ride' || ((await page.evaluate("document.querySelector('.notice')?.classList.contains('notice--on')")) as boolean), stepThird)
    await page.tap('.sheet__tile >> text=Places')
    await page.waitForTimeout(200)
    const places = (await page.evaluate(`[...document.querySelectorAll('.sheet__place')].map((b) => { const r = b.getBoundingClientRect(); return [r.y, r.height, r.bottom <= innerHeight + 0.5] })`)) as [number, number, boolean][]
    const placeGaps = places.slice(1).map((p, i) => p[0] - places[i]![0] - places[i]![1])
    add('Places: five 48 px rows, 8 px apart, on screen', places.length === 5 && places.every((p) => near(p[1], 48) && p[2]) && placeGaps.every((g) => near(g, 8)), placeGaps.map((g) => g.toFixed(1)).join(' '))
    await page.tap("#hud-sheet [aria-label=\"Back to the menu\"]")
    await page.waitForTimeout(200)
    await page.tap('.sheet__settings')
    await page.waitForTimeout(400)
    const settings = await rect('#hud-menu')
    add('Settings opens as a sheet inside the viewport', !!settings && settings.x >= -0.5 && settings.y >= -0.5 && right(settings) >= -0.5 && bottom(settings) >= -0.5 && !(await rect('#hud-sheet')), show(settings))
    await targets('settings', '#hud-menu')
    await tokens('settings', '#hud-menu')
    await page.tap('#hud-menu [aria-label="Back to the menu"]')
    await page.waitForTimeout(400)
    await page.tap('.sheet__tile >> text=Help')
    await page.waitForTimeout(600)
    const hint = await rect('.hint')
    const zones = touchZones(size.width, size.height)
    add('Help shows the gestures inside the band, clear of the touch zones', !!hint && hint.x >= EDGE - 0.5 && right(hint) >= EDGE - 0.5 && [zones.stick, zones.drag].every((z) => overlap(hint, { name: 'zone', ...z, dock: false }) === 0), show(hint))
    await laidOut('help open')
    await page.evaluate("document.querySelector('.hint__close').click()")
    await page.waitForTimeout(1200)

    await page.waitForTimeout(5500)
    const opacity = () => page.evaluate(`['.dock__menu', '.dock__photo', '.throttle', '.place'].map((s) => Number(getComputedStyle(document.querySelector(s)).opacity))`) as Promise<number[]>
    const idle = await opacity()
    add('idle: Menu and Photo fade, the throttle and the caption stay', idle[0]! < 0.05 && idle[1]! < 0.05 && idle[2]! > 0.95 && idle[3]! > 0.95, idle.map((o) => o.toFixed(2)).join(' '))
    await touch(cdp!, 'touchStart', size.width / 2, size.height * 0.2)
    await touch(cdp!, 'touchEnd', size.width / 2, size.height * 0.2)
    await page.waitForTimeout(600)
    const back = await opacity()
    add('a tap brings them back', back.every((o) => o > 0.95), back.map((o) => o.toFixed(2)).join(' '))
  }

  await page.keyboard.press('KeyJ')
  await page.waitForTimeout(300)
  const gapUnder = (await page.evaluate(`(() => {
    const tabs = document.querySelector('.journal__tabs').getBoundingClientRect()
    const next = document.querySelector('.journal__tabs').nextElementSibling.getBoundingClientRect()
    return next.top - tabs.bottom
  })()`)) as number
  add('journal: 24 px between the tabs and the page', near(gapUnder, 24), `${gapUnder.toFixed(1)} px`)
  await tokens('journal', '#hud-journal')
  if (size.touch) {
    await targets('journal head', '#hud-journal .journal__head')
    await targets('journal tabs', '#hud-journal .journal__tabs')
  }
  const spacing = (await page.evaluate(`(() => {
    const card = document.querySelector('#hud-journal .journal__card').getBoundingClientRect()
    const head = document.querySelector('.journal__head').getBoundingClientRect()
    return [head.left - card.left, card.right - head.right, head.top - card.top]
  })()`)) as number[]
  add('journal: head inset on the spacing scale', spacing.every((v) => onScale(v - 1)), spacing.map((v) => v.toFixed(1)).join(' '))
  await page.keyboard.press('KeyJ')
  await context.close()
}

/** Chrome's "Fast 3G": 562.5 ms round trip, 1.44 Mbit/s down, 675 kbit/s up. */
const FAST_3G = { offline: false, latency: 562.5, downloadThroughput: (1.44 * 1024 * 1024) / 8, uploadThroughput: (675 * 1024) / 8 }

async function loadingCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: `${size.name} loading`, what, ok, got })
  const contextFor = () =>
    browser.newContext({
      viewport: { width: size.width, height: size.height },
      screen: { width: size.width, height: size.height },
      isMobile: size.touch,
      hasTouch: size.touch,
      deviceScaleFactor: size.touch ? 2 : 1,
    })

  const slow = await contextFor()
  await slow.addInitScript(`new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.name === 'first-contentful-paint' && !window.__fcp)
      window.__fcp = { at: e.startTime, poster: !!document.getElementById('bernina-loading'), app: !!document.querySelector('.stage') }
  }).observe({ type: 'paint', buffered: true })`)
  const slowPage = await slow.newPage()
  const cdp = await slow.newCDPSession(slowPage)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  await cdp.send('Network.emulateNetworkConditions', FAST_3G)
  await slowPage.goto(`${origin}/?loading=hold`, { waitUntil: 'commit', timeout: 60_000 })
  const fcp = (await slowPage.waitForFunction('window.__fcp', null, { timeout: 60_000 }).then((h) => h.jsonValue())) as { at: number; poster: boolean; app: boolean }
  add('Fast 3G: the first paint is the poster, before the app mounts', fcp.poster && !fcp.app, `first contentful paint ${fcp.at.toFixed(0)} ms`)
  await slow.close()

  const context = await contextFor()
  const page = await context.newPage()
  await page.goto(`${origin}/?loading=0.55`, { waitUntil: 'load', timeout: 120_000 })
  // The app writes the first tip when it mounts, which under `nuxt dev` on a phone takes a few seconds.
  await page.waitForSelector('.bl-tip.on', { timeout: 30_000 }).catch(() => undefined)
  await page.waitForTimeout(1000)
  const held = (await page.evaluate(`(() => {
    const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { name: s, x: r.x, y: r.y, width: r.width, height: r.height, dock: false } : null }
    return {
      station: document.querySelector('.bl-station')?.textContent ?? '',
      percent: document.querySelector('.bl-pct')?.textContent ?? '',
      percentPx: parseFloat(getComputedStyle(document.querySelector('.bl-pct')).fontSize),
      tip: document.querySelector('.bl-tip')?.textContent ?? '',
      tipShown: document.querySelector('.bl-tip')?.checkVisibility({ checkVisibilityCSS: true }) ?? false,
      tipLabel: getComputedStyle(document.querySelector('.bl-tip b')).color,
      clock: !!document.querySelector('.bl-clock'),
      value: document.querySelector('.bl-profile')?.getAttribute('aria-valuenow'),
      train: box('.bl-train'), plot: box('.bl-plot'),
      pieces: ['.bl-title', '.bl-profile', '.bl-tip', '.bl-count'].map(box),
    }
  })()`)) as { station: string; percent: string; percentPx: number; tip: string; tipShown: boolean; tipLabel: string; clock: boolean; value: string; train: Box | null; plot: Box | null; pieces: (Box | null)[] }
  const trainAt = held.train && held.plot ? (held.train.x + held.train.width / 2 - held.plot.x) / held.plot.width : NaN
  add('held at 55 percent: the train stands there and the band names Cavaglia', held.value === '55' && Math.abs(trainAt - 0.55) < 0.01 && held.station.startsWith('Cavaglia'), `${held.value}, train at ${trainAt.toFixed(3)}, "${held.station}"`)
  add('the percentage shows in large type', held.percent === '55%' && held.percentPx >= 30, `"${held.percent}" at ${held.percentPx} px`)
  add('a loading tip shows, marked "Tip:" in red', held.tipShown && held.tip.startsWith('Tip:') && held.tip.length > 15 && held.tipLabel === 'rgb(200, 16, 46)', held.tip)
  add('no clock', !held.clock, '')
  const pieces = held.pieces.filter((b): b is Box => b !== null)
  const inside = pieces.every((b) => b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= size.width + 0.5 && b.y + b.height <= size.height + 0.5)
  const clashes = pieces.flatMap((a, i) => pieces.slice(i + 1).filter((b) => overlap(a, b) > 0).map((b) => `${a.name} on ${b.name}`))
  add('band pieces inside the viewport and clear of each other', pieces.length === 4 && inside && clashes.length === 0, clashes.join(', '))
  const pageWide = (await page.evaluate('document.documentElement.scrollWidth')) as number
  add('no sideways scroll', pageWide <= size.width, `${pageWide} px wide`)
  await page.screenshot({ path: join(OUT, `${size.name}-loading.png`) })
  await context.close()

  const plain = await contextFor()
  const run = await plain.newPage()
  await run.goto(`${origin}/`, { waitUntil: 'commit', timeout: 120_000 })
  const values: number[] = []
  const began = Date.now()
  while (Date.now() - began < 180_000) {
    const now = (await run.evaluate(`(() => { const el = document.getElementById('bernina-loading'); return el ? Number(el.querySelector('.bl-profile').getAttribute('aria-valuenow')) : -1 })()`).catch(() => -2)) as number
    if (now === -1) break
    if (now >= 0 && now !== values[values.length - 1]) values.push(now)
    await run.waitForTimeout(100)
  }
  const ready = (await run.evaluate('window.__sceneReady === true')) as boolean
  const files = (await run.evaluate(`(window.__readyResources ?? []).filter((url) => /\\/(data|models|draco)\\//.test(url)).length`)) as number
  const rising = values.every((v, i) => i === 0 || v >= values[i - 1]!)
  add('plain load: progress only rises, to 100, and the poster goes with the first frame', ready && rising && values[0]! < 15 && values[values.length - 1] === 100, `${values.join(' ')}; ${files} world files fetched by the first frame`)
  await plain.close()
}

const POLISH_SIZES = new Set(['pixel7-portrait', 'phone-640-landscape', 'desktop-1080p'])

async function controlsCheck(browser: Browser, origin: string, size: Size, rows: Row[]): Promise<void> {
  // Frames at 1080p in software WebGL take seconds; the controls do not depend on the size.
  size = { ...size, width: 1280, height: 720 }
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: size.width, height: size.height } })
  await context.addInitScript(`(() => {
    const buttons = Array.from({ length: 18 }, () => ({ pressed: false, touched: false, value: 0 }))
    window.__rumbles = 0
    window.__pad = {
      id: 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)', index: 0, connected: true, mapping: 'standard',
      axes: [0, 0, 0, 0], buttons, timestamp: 0,
      vibrationActuator: { playEffect: () => { window.__rumbles++; return Promise.resolve('complete') } },
    }
    window.__pads = [window.__pad, null, null, null]
    Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => window.__pads })
  })()`)
  const page = await context.newPage()
  const add = (what: string, ok: boolean, got: string) => rows.push({ size: size.name, what: `controls: ${what}`, ok, got })
  await page.goto(`${origin}/?preset=lagobianco&shot=1`, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction('window.__sceneReady === true && !!window.__flyer && !!window.__cameras', null, { timeout: 120_000 })
  await page.evaluate('window.__flyer.go()')
  // Not opacity: an overlay's fade in can stall for seconds under a busy software renderer.
  const visible = (selector: string) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))`) as Promise<boolean>
  const text = async (selector: string) => ((await page.textContent(selector).catch(() => null)) ?? '').replace(/\s+/g, ' ').trim()
  const spoken = async (selector: string) =>
    ((await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return ''
      const copy = el.cloneNode(true)
      for (const g of copy.querySelectorAll('svg[role="img"]')) g.replaceWith(g.getAttribute('aria-label') ?? '')
      return copy.textContent
    })()`)) as string).replace(/\s+/g, ' ').trim()
  const glyphs = (selector: string) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector + ' svg.pad-glyph')}).length`) as Promise<number>
  const flyer = () => page.evaluate('window.__flyer.state()') as Promise<{ heading: number; throttle: number; speed: number }>
  const button = (i: number, on: boolean) => page.evaluate(`(() => { const b = window.__pad.buttons[${i}]; b.pressed = ${on}; b.value = ${on ? 1 : 0} })()`)
  // Held until the page reports the action: the pad is read once a frame, and a
  // busy software renderer's frames can outlast a fixed hold, losing the press.
  await page.evaluate("window.__padActions = 0; addEventListener('bernina:pad', (e) => { if (e.detail !== 'active') window.__padActions++ })")
  const press = async (i: number) => {
    const before = (await page.evaluate('window.__padActions')) as number
    await button(i, true)
    await page.waitForTimeout(300)
    await page.waitForFunction(`window.__padActions > ${before}`, null, { timeout: 10_000 }).catch(() => undefined)
    await button(i, false)
    await page.waitForTimeout(500)
  }
  const axis = (i: number, v: number) => page.evaluate(`window.__pad.axes[${i}] = ${v}`)
  const hintTitle = () => text('.hint .hint__device')
  // The page's own `?` handler, sent as the pad does, so the device in use stays the pad.
  const showList = () => page.evaluate("dispatchEvent(new KeyboardEvent('keydown', { code: 'Slash', key: '?' }))")

  await page.keyboard.press('Slash')
  await page.waitForTimeout(300)
  const list = await text('.hint')
  add('the keyboard list shows one table, with the drag and the wheel', (await hintTitle()) === 'Keyboard and mouse' && list.includes('Drag') && list.includes('Wheel') && !list.includes('Left half'), await hintTitle())
  await page.keyboard.press('Slash')
  const t0 = (await flyer()).throttle
  await page.mouse.move(size.width * 0.5, size.height * 0.4)
  await page.evaluate('window.__wheels = 0; document.querySelector("canvas").addEventListener("wheel", () => window.__wheels++)')
  // Sent to the canvas directly: a busy software renderer drops wheel events Playwright sends through the browser.
  await page.evaluate("for (let k = 0; k < 3; k++) document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }))")
  // The flyer reads the wheel on its next frame, which a busy software renderer can hold back for seconds.
  await page.waitForFunction(`window.__flyer.state().throttle !== ${t0}`, null, { timeout: 15_000 }).catch(() => undefined)
  const t1 = (await flyer()).throttle
  const wheels = (await page.evaluate('window.__wheels')) as number
  add('three wheel notches up raise the throttle by half an octave', wheels === 3 && Math.abs(Math.log2(t1 / t0) - 0.5) < 0.02, `${t0.toFixed(2)} to ${t1.toFixed(2)}, ${await page.evaluate('window.__wheels')} wheel events on the canvas`)
  const dock = (await page.evaluate("(() => { const r = document.querySelector('.dock__map').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()")) as [number, number]
  await page.mouse.move(dock[0], dock[1])
  await page.mouse.down()
  await page.mouse.move(dock[0] - 100, dock[1], { steps: 4 })
  const stickOnHud = (await page.evaluate("document.querySelector('.drag-stick')?.style.opacity === '1'")) as boolean
  await page.mouse.up()
  add('a press on a HUD button starts no drag', !stickOnHud, '')
  await page.waitForTimeout(200)
  if (await visible('.map')) await page.keyboard.press('Escape')
  add('nothing covers the view before the pad checks', !(await visible('.pause')) && !(await visible('.map')), '')

  const h0 = (await flyer()).heading
  await axis(0, 1)
  // Held until it turns, since a software renderer's long frames are capped and lose part of the hold.
  // Heading falls turning right; the change is read wrapped to within half a turn.
  const turned = `((window.__flyer.state().heading - ${h0} + 3 * Math.PI) % (2 * Math.PI)) - Math.PI`
  await page.waitForFunction(`${turned} < -0.3`, null, { timeout: 40_000 }).catch(() => undefined)
  await axis(0, 0)
  const dh = (await page.evaluate(turned)) as number
  // The rate itself is checked in `test:gamepad`; here only that the stick reaches the flyer.
  add('the left stick steers right', dh < -0.05 && dh > -2, `${dh.toFixed(2)} rad`)
  await page.evaluate("window.__showTip('postcard')")
  await page.waitForTimeout(200)
  const padTip = await spoken('.tip__text')
  add('with the pad in use the tip shows the Cross glyph', padTip === 'Press Cross when the postcard chip turns red' && (await glyphs('.tip__text')) === 1, padTip)
  await showList()
  await page.waitForTimeout(300)
  const padList = await spoken('.hint')
  const listGlyphs = await glyphs('.hint')
  add('the controls list shows the PlayStation table only, as glyphs', (await hintTitle()) === 'PlayStation controller' && padList.includes('Options') && padList.includes('touchpad') && !padList.includes('W / S') && listGlyphs >= 13, `${await hintTitle()}, ${listGlyphs} glyphs`)
  if (process.argv.includes('--glyph-shot')) {
    await page.waitForTimeout(400)
    await page.locator('.hint').screenshot({ path: join(OUT, 'controls-playstation-glyphs.png') })
  }
  await page.keyboard.down('ShiftLeft')
  await page.keyboard.up('ShiftLeft')
  await page.waitForTimeout(200)
  add('a key brings the keyboard texts back at once', (await text('.tip__text')) === 'Press P when the postcard chip turns red' && (await hintTitle()) === 'Keyboard and mouse', await text('.tip__text'))
  await page.keyboard.press('Slash')

  const r0 = (await flyer()).throttle
  await page.evaluate('window.__pad.buttons[7].value = 1; window.__pad.buttons[7].pressed = true')
  await page.waitForFunction(`window.__flyer.state().throttle > ${r0 * 1.4}`, null, { timeout: 15_000 }).catch(() => undefined)
  await page.evaluate('window.__pad.buttons[7].value = 0; window.__pad.buttons[7].pressed = false')
  const r1 = (await flyer()).throttle
  add('R2 speeds up', r1 > r0 * 1.3, `${r0.toFixed(2)} to ${r1.toFixed(2)}`)
  await page.evaluate('window.__pad.buttons[6].value = 1; window.__pad.buttons[6].pressed = true')
  // Long: a software renderer's frames are capped at a quarter second of flight each.
  await page.waitForFunction('window.__flyer.state().throttle === 0', null, { timeout: 120_000 }).catch(() => undefined)
  await page.evaluate('window.__pad.buttons[6].value = 0; window.__pad.buttons[6].pressed = false')
  await page.waitForFunction('window.__flyer.state().speed < 1', null, { timeout: 30_000 }).catch(() => undefined)
  const hover = await flyer()
  add('L2 slows to a hover and the lever says so', hover.throttle === 0 && hover.speed < 1 && (await text('.gauge__value')) === 'Hover', `${hover.throttle}, ${hover.speed.toFixed(2)} m/s, ${await text('.gauge__value')}`)
  await page.evaluate('window.__pad.buttons[7].value = 1; window.__pad.buttons[7].pressed = true')
  await page.waitForFunction('window.__flyer.state().throttle > 0.5', null, { timeout: 30_000 }).catch(() => undefined)
  await page.evaluate('window.__pad.buttons[7].value = 0; window.__pad.buttons[7].pressed = false')

  await press(0)
  // A capture in software WebGL on a busy machine has taken 17 s.
  await page.waitForFunction("document.querySelector('.photo')?.checkVisibility({ checkOpacity: true })", null, { timeout: 60_000 }).catch(() => undefined)
  add('Cross takes a photo, with a rumble', (await visible('.photo')) && ((await page.evaluate('window.__rumbles')) as number) > 0, `rumbles ${await page.evaluate('window.__rumbles')}`)
  await press(1)
  add('Circle closes the photo', !(await visible('.photo')), '')
  await press(9)
  await page.waitForFunction("document.querySelector('.pause')?.checkVisibility({ checkVisibilityCSS: true })", null, { timeout: 5000 }).catch(() => undefined)
  const keys = await spoken('.pause__keys')
  add('Options pauses; the overlay shows Options and the touchpad', (await visible('.pause')) && keys === 'Options resume touchpad map', keys)
  await press(13)
  const focused = (await page.evaluate("document.querySelector('[data-pad-focus]')?.className ?? ''")) as string
  add('the D-pad moves the focus from Resume to Map', focused.includes('pause__map'), focused)
  await press(0)
  await page.waitForTimeout(400)
  add('Cross on Map opens the map', await visible('.map'), '')
  await press(1)
  await page.waitForFunction("!document.querySelector('.map') && document.querySelector('.pause')?.checkVisibility({ checkVisibilityCSS: true })", null, { timeout: 5000 }).catch(() => undefined)
  add('Circle closes the map, back to the overlay', !(await visible('.map')) && (await visible('.pause')), `map ${await visible('.map')}, overlay ${await visible('.pause')}, overlay in the page ${await page.evaluate("!!document.querySelector('.pause')")}`)
  await press(9)
  // The overlay leaves with a fade, which a busy software renderer can stretch past the press's own wait.
  await page.waitForFunction("![...document.querySelectorAll('.pause')].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))", null, { timeout: 5000 }).catch(() => undefined)
  add('Options resumes', !(await visible('.pause')), '')
  await page.evaluate("document.querySelector('.dock__menu').click()")
  await page.waitForTimeout(500)
  // The first press puts the focus on the open page's tab, the next moves it.
  await press(15)
  await press(15)
  await press(0)
  const tab = (await page.evaluate("document.querySelector('#hud-menu [role=tab][aria-selected=true]')?.textContent.trim() ?? ''")) as string
  add('in the menu, D-pad right and Cross open the View page', tab === 'View', tab)
  for (let k = 0; k < 3; k++) await press(13)
  const row = (await page.evaluate("document.querySelector('[data-pad-focus]')?.textContent.trim() ?? ''")) as string
  await press(0)
  const captions = (await page.evaluate("document.querySelector('.view__captions').getAttribute('aria-checked')")) as string
  add('D-pad down reaches the Ride captions switch and Cross turns it off', row === 'Ride captions' && captions === 'false', `${row}, aria-checked ${captions}`)
  await press(0)
  await press(1)
  await page.waitForFunction("![...document.querySelectorAll('#hud-menu')].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))", null, { timeout: 5000 }).catch(() => undefined)
  add('Circle closes the menu', !(await visible('#hud-menu')), '')
  await press(3)
  add('Triangle opens the journal', await visible('#hud-journal'), '')
  await press(1)
  await page.waitForFunction("![...document.querySelectorAll('#hud-journal')].some((el) => el.checkVisibility({ checkVisibilityCSS: true }))", null, { timeout: 5000 }).catch(() => undefined)
  add('Circle closes the journal', !(await visible('#hud-journal')), '')
  await press(4)
  const cam = await page.evaluate('window.__cameras.mode()')
  add('L1 cycles to the train camera', cam === 'train', `${cam}`)
  for (let k = 0; k < 4 && (await page.evaluate('window.__cameras.mode()')) !== 'fly'; k++) await press(4)
  add('more L1 presses come back to flight', (await page.evaluate('window.__cameras.mode()')) === 'fly', `${await page.evaluate('window.__cameras.mode()')}`)

  // The same pad with no mapping, in the Linux driver order: Triangle is button 2.
  await page.evaluate(`(() => {
    const p = window.__pad
    p.mapping = ''
    p.id = '054c-09cc-Wireless Controller'
    p.axes = [0, 0, -1, 0, 0, -1, 0, 0]
    p.buttons = p.buttons.slice(0, 13)
  })()`)
  await page.waitForTimeout(300)
  await press(2)
  add('no mapping: Triangle in the driver order opens the journal', await visible('#hud-journal'), '')
  await press(1)

  await page.evaluate(`(() => {
    window.__pad.connected = false
    window.__pads = [null, null, null, null]
    const event = new Event('gamepaddisconnected')
    Object.defineProperty(event, 'gamepad', { value: window.__pad })
    dispatchEvent(event)
  })()`)
  await page.waitForTimeout(300)
  await page.evaluate("window.__showTip('postcard')")
  await page.waitForTimeout(200)
  add('unplugged: the keyboard texts come back', (await text('.tip__text')) === 'Press P when the postcard chip turns red', await text('.tip__text'))
  await context.close()
}

async function main() {
  const built = process.argv.includes('--built')
  const introOnly = process.argv.includes('--intro-only')
  const weatherOnly = process.argv.includes('--weather-only')
  const captionsOnly = process.argv.includes('--captions')
  const peaksOnly = process.argv.includes('--peaks')
  const pauseMapOnly = process.argv.includes('--pause-map')
  const polishOnly = process.argv.includes('--polish')
  const controlsOnly = process.argv.includes('--controls')
  const loadingOnly = process.argv.includes('--loading')
  const throttleOnly = process.argv.includes('--throttle')
  const eagleHudOnly = process.argv.includes('--eagle-hud')
  const controlsModesOnly = process.argv.includes('--controls-modes')
  const rideTouchOnly = process.argv.includes('--ride-touch')
  const eagleTouchOnly = process.argv.includes('--eagle-touch')
  const racesOnly = process.argv.includes('--races')
  mkdirSync(OUT, { recursive: true })
  const explicitPort = Number(process.env.SHOTS_PORT ?? 0)
  const port = explicitPort || (await findFreePort())
  const origin = `http://127.0.0.1:${port}`
  let server: ChildProcess | null = null
  if (await isServingBernina(origin)) console.log(`Reusing the server already on ${origin}.`)
  else {
    server = await startServer(port, origin, built)
    process.once('exit', () => stopServer(server))
  }
  const photoOnly = process.argv.includes('--photo')
  const renders = process.argv.includes('--renders')
  if (renders) mkdirSync(PHOTO_OUT, { recursive: true })
  const themeFlag = process.argv.find((a) => a.startsWith('--theme='))?.slice(8) ?? 'both'
  const themes: Theme[] = themeFlag === 'both' ? ['dark', 'light'] : [themeFlag === 'light' ? 'light' : 'dark']
  const rows: Row[] = []
  const browser = await chromium.launch({ args: webgpuArgs() })
  try {
    const only = process.argv.find((a) => a.startsWith('--size='))?.slice(7).split(',')
    if (eagleTouchOnly) {
      for (const size of EAGLE_TOUCH_SIZES) if (!only || only.includes(size.name)) await eagleTouchCheck(browser, origin, size, rows, size === EAGLE_TOUCH_SIZES[0])
    }
    if (racesOnly) {
      for (const size of RACES_SIZES) if (!only || only.includes(size.name)) await racesCheck(browser, origin, size, rows)
    }
    for (const size of eagleTouchOnly || racesOnly ? [] : SIZES) {
      if (only && !only.includes(size.name)) continue
      if (controlsOnly) {
        if (size.name === 'desktop-1080p') await controlsCheck(browser, origin, size, rows)
        continue
      }
      if (eagleHudOnly) {
        if (size.name === 'desktop-1080p') await eagleHudCheck(browser, origin, size, rows)
        continue
      }
      if (controlsModesOnly) {
        if (size.name === 'desktop-1080p') await controlsModesCheck(browser, origin, size, rows)
        continue
      }
      if (throttleOnly) {
        if (size.name.startsWith('pixel7')) await throttleCheck(browser, origin, size, rows)
        continue
      }
      if (rideTouchOnly) {
        if (size.name.startsWith('pixel7')) await rideTouchCheck(browser, origin, size, rows)
        continue
      }
      if (loadingOnly) {
        if (size.name === 'desktop-1080p' || size.name === 'pixel7-portrait') await loadingCheck(browser, origin, size, rows)
        continue
      }
      if (polishOnly) {
        if (POLISH_SIZES.has(size.name)) await polishCheck(browser, origin, size, rows)
        continue
      }
      if (photoOnly && !PHOTO_SIZES.has(size.name)) continue
      if (pauseMapOnly) {
        if (size.name === 'desktop-1080p' || size.name === 'pixel7-landscape') await pauseMapCheck(browser, origin, size, rows)
        continue
      }
      if (peaksOnly) {
        if (size.name === 'desktop-1080p') await peakCheck(browser, origin, size, rows)
        continue
      }
      if (captionsOnly) {
        if (size.name !== 'desktop-1440p') await captionCheck(browser, origin, size, rows)
        continue
      }
      if (weatherOnly) {
        if (size.name === 'desktop-720p' || size.name === 'pixel7-portrait') await weatherCheck(browser, origin, size, rows)
        continue
      }
      if (!photoOnly && !introOnly && size.name === 'pixel7-portrait') await captionCheck(browser, origin, size, rows)
      if (!photoOnly && !introOnly) {
        for (const theme of themes) await checkSize(browser, origin, size, rows, theme)
        if (size.name.startsWith('pixel7')) await throttleCheck(browser, origin, size, rows)
        if (size.name.startsWith('pixel7')) await rideTouchCheck(browser, origin, size, rows)
        if (size.name === 'desktop-1080p') await gaugeCheck(browser, origin, size, rows)
        if (size.name === 'desktop-720p' || size.name === 'pixel7-portrait') await weatherCheck(browser, origin, size, rows)
      }
      if (!introOnly && PHOTO_SIZES.has(size.name)) await photoCheck(browser, origin, size, rows, renders)
      if (!photoOnly && (size.name === 'desktop-1080p' || size.name.startsWith('pixel7') || size.name === 'phone-640-portrait')) await introCheck(browser, origin, size, rows)
      console.log(`${rows.filter((r) => r.size.startsWith(size.name) && !r.ok).length === 0 ? 'ok  ' : 'FAIL'} ${size.name}`)
    }
  } finally {
    await browser.close()
    stopServer(server)
    // Also when a step throws, so the rows before it still say what failed.
    writeFileSync(join(OUT, 'hud.json'), `${JSON.stringify(rows, null, 2)}\n`)
    const failed = rows.filter((r) => !r.ok)
    for (const row of failed) console.log(`FAIL ${row.size}: ${row.what}  ${row.got}`)
    console.log(`\n${failed.length === 0 ? 'all passed' : `${failed.length} failed`} of ${rows.length}`)
  }
  if (rows.some((r) => !r.ok)) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
