/**
 * The video's motion design, drawn as HTML over the game and captured with
 * each frame: place labels, the route drawing on the topographic map, and
 * the end card. Every value is set per frame by the recorder, nothing is
 * animated by the browser, so the capture is exact at any speed.
 *
 * `installOverlay` and `drawOverlay` run in the page and must not reference
 * anything outside themselves.
 */

// The scripts compile without the DOM library, so the page's globals are loosely typed here.
type Node = any
declare const document: any
declare const innerHeight: number
declare const window: any

export interface OverlayData {
  /** The map sheet's URL on the served site. */
  mapUrl: string
  /** Side of the square map sheet, in its pixels. */
  mapSize: number
  /** The route as sheet pixels, "x,y x,y ...". */
  route: string
  /** The sheet box the map card shows: left, top, width, height in sheet pixels. */
  mapView: [number, number, number, number]
  /** Ends of the route for their names, sheet pixels. */
  routeEnds: { name: string; x: number; y: number }[]
  /** The height profile as an SVG path in a 1000 by 160 box. */
  profile: string
  title: string
  url: string
}

export interface OverlayState {
  label: { title: string; detail: string; opacity: number; rise: number } | null
  /** The map card: its opacity, how much of the route is drawn (0 to 1), and a gentle zoom. */
  map: { opacity: number; drawn: number; zoom: number; names: number } | null
  /** The end card: the scrim, the title, the profile drawn (0 to 1) and the link, each 0 to 1. */
  end: { scrim: number; title: number; profile: number; url: number } | null
}

export function installOverlay(data: OverlayData): void {
  const u = innerHeight / 1080
  const root = document.createElement('div')
  root.id = 'video-overlay'
  root.innerHTML = `
<style>
#video-overlay { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; font-family: 'Source Sans 3', sans-serif; color: #f7f3ec; }
#video-overlay .label { position: absolute; left: ${76 * u}px; bottom: ${72 * u}px; display: flex; flex-direction: column; gap: ${10 * u}px; text-shadow: 0 ${1 * u}px ${3 * u}px rgba(10,14,20,.55), 0 0 ${18 * u}px rgba(10,14,20,.25); }
#video-overlay .rule { width: ${34 * u}px; height: ${3 * u}px; background: #c8102e; box-shadow: 0 ${1 * u}px ${3 * u}px rgba(10,14,20,.35); }
#video-overlay .line { display: flex; align-items: baseline; gap: ${14 * u}px; white-space: nowrap; }
#video-overlay .title { font-family: 'Fraunces', serif; font-weight: 500; font-size: ${46 * u}px; letter-spacing: ${0.2 * u}px; }
#video-overlay .detail { font-weight: 600; font-size: ${27 * u}px; letter-spacing: ${1.2 * u}px; color: #ece6da; }
#video-overlay .map { position: absolute; inset: 0; background: #efe9dd; overflow: hidden; }
#video-overlay .map svg { position: absolute; inset: 0; width: 100%; height: 100%; }
#video-overlay .end { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
#video-overlay .scrim { position: absolute; inset: 0; background: radial-gradient(ellipse at 50% 55%, rgba(8,14,24,.55), rgba(8,14,24,.25) 70%, rgba(8,14,24,.1)); }
#video-overlay .end-title { position: relative; font-family: 'Fraunces', serif; font-weight: 500; font-size: ${118 * u}px; letter-spacing: ${2 * u}px; text-shadow: 0 ${2 * u}px ${24 * u}px rgba(0,0,0,.35); }
#video-overlay .end svg { position: relative; width: ${760 * u}px; height: ${122 * u}px; margin-top: ${22 * u}px; overflow: visible; }
#video-overlay .end-url { position: relative; margin-top: ${34 * u}px; font-weight: 600; font-size: ${25 * u}px; letter-spacing: ${2.5 * u}px; color: #ece6da; }
</style>
<div class="label"><div class="rule"></div><div class="line"><span class="title"></span><span class="detail"></span></div></div>
<div class="map">
  <svg viewBox="${data.mapView.join(' ')}" preserveAspectRatio="xMidYMid slice">
    <defs>
      <radialGradient id="map-fade" cx="50%" cy="50%" r="60%">
        <stop offset="62%" stop-color="#fff" stop-opacity="1" />
        <stop offset="100%" stop-color="#fff" stop-opacity="0" />
      </radialGradient>
      <mask id="map-mask"><rect x="0" y="0" width="${data.mapSize}" height="${data.mapSize}" fill="url(#map-fade)" /></mask>
    </defs>
    <g class="map-zoom">
      <image href="${data.mapUrl}" x="0" y="0" width="${data.mapSize}" height="${data.mapSize}" mask="url(#map-mask)" opacity="0.92" />
      <polyline class="route-under" points="${data.route}" fill="none" stroke="#f7f3ec" stroke-width="${11}" stroke-linecap="round" stroke-linejoin="round" pathLength="1" />
      <polyline class="route" points="${data.route}" fill="none" stroke="#c8102e" stroke-width="${6}" stroke-linecap="round" stroke-linejoin="round" pathLength="1" />
      <circle class="dot-ring" r="15" fill="#f7f3ec" />
      <circle class="dot" r="9" fill="#c8102e" />
      ${data.routeEnds.map((e, i) => `<text class="end-name" x="${e.x + (i === 0 ? -26 : 26)}" y="${e.y + 12}" text-anchor="${i === 0 ? 'end' : 'start'}" font-family="Source Sans 3" font-weight="600" font-size="40" letter-spacing="2" fill="#1e2830">${e.name}</text>`).join('')}
    </g>
  </svg>
</div>
<div class="end">
  <div class="scrim"></div>
  <div class="end-title">${data.title}</div>
  <svg viewBox="0 0 1000 160" preserveAspectRatio="none"><path class="profile" d="${data.profile}" fill="none" stroke="#e8203f" stroke-width="2.4" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round" pathLength="1" /></svg>
  <div class="end-url">${data.url}</div>
</div>`
  document.body.appendChild(root)
  const route = root.querySelector('.route')
  // The dash pattern uses pathLength 1, but getPointAtLength takes real lengths.
  const length = route.getTotalLength()
  window.__overlayRoute = { length, at: (s: number) => route.getPointAtLength(s * length) }
}

export function drawOverlay(state: OverlayState): void {
  const root = document.getElementById('video-overlay')!
  const q = (selector: string): Node => root.querySelector(selector)
  const label = q('.label')
  if (state.label) {
    label.style.display = ''
    label.style.opacity = String(state.label.opacity)
    label.style.transform = `translateY(${state.label.rise * (innerHeight / 1080)}px)`
    q('.title').textContent = state.label.title
    q('.detail').textContent = state.label.detail
  } else label.style.display = 'none'

  const map = q('.map')
  if (state.map) {
    map.style.display = ''
    map.style.opacity = String(state.map.opacity)
    const drawn = state.map.drawn
    for (const selector of ['.route', '.route-under']) {
      const line = q(selector)
      line.style.strokeDasharray = '1 1'
      line.style.strokeDashoffset = String(1 - drawn)
    }
    const at = window.__overlayRoute.at(drawn)
    for (const selector of ['.dot', '.dot-ring']) {
      const dot = q(selector)
      dot.setAttribute('cx', String(at.x))
      dot.setAttribute('cy', String(at.y))
      dot.style.opacity = drawn > 0 ? '1' : '0'
    }
    for (const name of root.querySelectorAll('.end-name')) name.style.opacity = String(state.map.names)
    const zoom = q('.map-zoom')
    const box = (q('.map svg').getAttribute('viewBox') ?? '0 0 1 1').split(' ').map(Number)
    const cx = box[0]! + box[2]! / 2
    const cy = box[1]! + box[3]! / 2
    zoom.setAttribute('transform', `translate(${cx} ${cy}) scale(${state.map.zoom}) translate(${-cx} ${-cy})`)
  } else map.style.display = 'none'

  const end = q('.end')
  if (state.end) {
    end.style.display = ''
    q('.scrim').style.opacity = String(state.end.scrim)
    q('.end-title').style.opacity = String(state.end.title)
    q('.end-title').style.transform = `translateY(${(1 - state.end.title) * 10 * (innerHeight / 1080)}px)`
    const profile = q('.profile')
    profile.style.strokeDasharray = '1 1'
    profile.style.strokeDashoffset = String(1 - state.end.profile)
    profile.style.opacity = state.end.profile > 0 ? '1' : '0'
    q('.end-url').style.opacity = String(state.end.url)
  } else end.style.display = 'none'
}
