/**
 * Joins the recorded shot clips into the finished videos with ffmpeg.
 *
 * `npx tsx scripts/video/assemble.ts --dir=<record output> [--cut=full|short] [--out=file.mp4]`
 *
 * Reads every `manifest-*.json` the recorder wrote in `--dir` (the latest
 * clip of each shot wins), then joins the shots of the cut in order with
 * 12-frame dissolves or hard cuts, fades in from and out to black, and lays
 * the game's own sound under it, cut at the same frames, with a camera
 * shutter click where the postcard is taken. H.264 High, 1080p60, AAC.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FPS = 60
const DISSOLVE = 12 / FPS
const SAMPLE_RATE = 48000

interface Clip {
  id: string
  frames: number
  audioStart: number
  file: string
  audio: string | null
}

/** One shot in a cut: which part of it, and how it joins the shot before. */
interface Piece {
  id: string
  /** Seconds into the clip. */
  from: number
  to: number
  join: 'dissolve' | 'cut'
}

/** Seconds into the postcard shot at which the shutter fires. */
const SHUTTER_AT = 5.0

const FULL: Piece[] = [
  { id: 's01-dawn', from: 0, to: 4.5, join: 'cut' },
  { id: 's01b-map', from: 0, to: 1.3, join: 'dissolve' },
  { id: 's02-loop', from: 0, to: 4.5, join: 'dissolve' },
  { id: 's03-ride', from: 0, to: 4.5, join: 'dissolve' },
  { id: 's04-brusio', from: 0, to: 4.5, join: 'dissolve' },
  { id: 's05-pilot', from: 0, to: 4.5, join: 'cut' },
  { id: 's06-diavolezza', from: 0, to: 4.0, join: 'cut' },
  { id: 's07-storm', from: 0, to: 4.5, join: 'dissolve' },
  { id: 's08-postcard', from: 0, to: 6.5, join: 'dissolve' },
  { id: 's09-golden', from: 0, to: 4.5, join: 'dissolve' },
  { id: 's10-night', from: 0, to: 7.5, join: 'dissolve' },
]

/** About 30 s: the strongest pictures, the postcard left out. */
const SHORT: Piece[] = [
  { id: 's01-dawn', from: 1.0, to: 4.5, join: 'cut' },
  { id: 's02-loop', from: 0.6, to: 4.5, join: 'dissolve' },
  { id: 's04-brusio', from: 0.8, to: 4.5, join: 'dissolve' },
  { id: 's05-pilot', from: 0.8, to: 4.5, join: 'cut' },
  { id: 's07-storm', from: 0.8, to: 4.5, join: 'cut' },
  { id: 's09-golden', from: 0.5, to: 4.5, join: 'dissolve' },
  { id: 's10-night', from: 0, to: 7.5, join: 'dissolve' },
]

function readClips(dir: string): Map<string, Clip> {
  const clips = new Map<string, Clip>()
  const manifests = readdirSync(dir).filter((f) => /^manifest-\d+\.json$/.test(f)).sort()
  for (const name of manifests) for (const clip of JSON.parse(readFileSync(join(dir, name), 'utf8')) as Clip[]) clips.set(clip.id, clip)
  return clips
}

/** A shutter: a sharp click, the curtain's short rattle, and a second click 70 ms later. */
function shutterWav(file: string): void {
  const length = Math.round(SAMPLE_RATE * 0.25)
  const pcm = new Int16Array(length * 2)
  let seed = 7
  const noise = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return (seed / 0x7fffffff) * 2 - 1
  }
  let low = 0
  for (let i = 0; i < length; i++) {
    const t = i / SAMPLE_RATE
    const click = (at: number, decay: number, gain: number) => (t >= at ? gain * Math.exp(-(t - at) / decay) : 0)
    const envelope = click(0, 0.004, 1) + click(0.006, 0.018, 0.25) + click(0.07, 0.005, 0.8) + click(0.074, 0.02, 0.2)
    const n = noise()
    // A one-pole high-pass leaves the snap and drops the thud.
    low += (n - low) * 0.25
    const sample = (n - low) * envelope * 0.55 + Math.sin(2 * Math.PI * 1800 * t) * click(0, 0.003, 0.2)
    const v = Math.max(-1, Math.min(1, sample)) * 32767
    pcm[i * 2] = v
    pcm[i * 2 + 1] = v
  }
  const data = Buffer.from(pcm.buffer)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  writeFileSync(file, Buffer.concat([header, data]))
}

function main(): void {
  const get = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
  const dir = get('dir')
  if (!dir) throw new Error('--dir= is required')
  const cut = get('cut') === 'short' ? SHORT : FULL
  const out = get('out') ?? join(dir, get('cut') === 'short' ? 'bernina-showcase-30s.mp4' : 'bernina-showcase.mp4')
  const clips = readClips(dir)
  const pieces = cut.filter((p) => clips.has(p.id))
  const missing = cut.filter((p) => !clips.has(p.id)).map((p) => p.id)
  if (missing.length > 0) console.log(`Left out, not recorded: ${missing.join(', ')}`)
  if (pieces.length === 0) throw new Error('no clips')
  const sound = pieces.every((p) => clips.get(p.id)!.audio && existsSync(join(dir, clips.get(p.id)!.audio!)))
  if (!sound) console.log('Some clips have no recorded sound: the video is silent.')
  const shutter = join(dir, 'shutter.wav')
  shutterWav(shutter)

  const inputs: string[] = []
  const filters: string[] = []
  const audioFiles = [...new Set(pieces.map((p) => clips.get(p.id)!.audio!))]
  pieces.forEach((p) => inputs.push('-i', clips.get(p.id)!.file))
  if (sound) audioFiles.forEach((f) => inputs.push('-i', join(dir, f)))
  inputs.push('-i', shutter)
  const shutterInput = pieces.length + (sound ? audioFiles.length : 0)

  // Video: each piece trimmed, then joined left to right.
  let total = 0
  let video = ''
  let audio = ''
  let shutterTime = -1
  pieces.forEach((p, k) => {
    const clip = clips.get(p.id)!
    const length = Math.min(p.to, clip.frames / FPS) - p.from
    filters.push(`[${k}:v]trim=start=${p.from}:duration=${length.toFixed(4)},setpts=PTS-STARTPTS,fps=${FPS},settb=1/${FPS},format=yuv444p[v${k}]`)
    if (sound) {
      const a = pieces.length + audioFiles.indexOf(clip.audio!)
      // Short fades at the ends keep a hard cut from clicking.
      filters.push(`[${a}:a]atrim=start=${(clip.audioStart + p.from).toFixed(4)}:duration=${length.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:d=0.01,afade=t=out:st=${(length - 0.01).toFixed(4)}:d=0.01[a${k}]`)
    }
    const overlap = k > 0 && p.join === 'dissolve' ? DISSOLVE : 0
    const start = k === 0 ? 0 : total - overlap
    if (p.id === 's08-postcard' && SHUTTER_AT >= p.from && SHUTTER_AT < p.to) shutterTime = start + SHUTTER_AT - p.from
    if (k === 0) {
      video = `[v0]`
      audio = sound ? `[a0]` : ''
    } else {
      const nextVideo = `[vj${k}]`
      if (p.join === 'dissolve') filters.push(`${video}[v${k}]xfade=transition=fade:duration=${DISSOLVE.toFixed(4)}:offset=${start.toFixed(4)}${nextVideo}`)
      else filters.push(`${video}[v${k}]concat=n=2:v=1:a=0,settb=1/${FPS}${nextVideo}`)
      video = nextVideo
      if (sound) {
        const nextAudio = `[aj${k}]`
        if (p.join === 'dissolve') filters.push(`${audio}[a${k}]acrossfade=d=${DISSOLVE.toFixed(4)}:c1=tri:c2=tri${nextAudio}`)
        else filters.push(`${audio}[a${k}]concat=n=2:v=0:a=1${nextAudio}`)
        audio = nextAudio
      }
    }
    total = start + length
  })
  // The end card holds on its last frame, so the link reads before the fade.
  const hold = 1.8
  total += hold
  const fadeOut = 1.4
  filters.push(`${video}tpad=stop_mode=clone:stop_duration=${hold},fade=t=in:st=0:d=0.6,fade=t=out:st=${(total - fadeOut).toFixed(4)}:d=${fadeOut},format=yuv420p[vout]`)
  if (sound) {
    if (shutterTime >= 0) {
      filters.push(`[${shutterInput}:a]adelay=${Math.round(shutterTime * 1000)}|${Math.round(shutterTime * 1000)},volume=0.9[click]`)
      filters.push(`${audio}[click]amix=inputs=2:duration=first:normalize=0[amix]`)
      audio = '[amix]'
    }
    filters.push(`${audio}apad=pad_dur=${hold},afade=t=in:st=0:d=0.8,afade=t=out:st=${(total - fadeOut).toFixed(4)}:d=${fadeOut},alimiter=limit=0.9[aout]`)
  }
  const command = [
    '-y', '-loglevel', 'error', ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', ...(sound ? ['-map', '[aout]'] : []),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p',
    '-r', String(FPS), '-g', String(FPS), '-bf', '2', '-movflags', '+faststart',
    ...(sound ? ['-c:a', 'aac', '-b:a', '192k', '-ar', String(SAMPLE_RATE)] : ['-an']),
    out,
  ]
  console.log(`Joining ${pieces.length} shots, ${total.toFixed(2)} s, into ${out}.`)
  const result = spawnSync('ffmpeg', command, { stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`ffmpeg failed with ${result.status}`)
  if (shutterTime >= 0) console.log(`Shutter at ${shutterTime.toFixed(2)} s.`)
}

main()
