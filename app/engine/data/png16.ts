// Parsed by hand: image elements and createImageBitmap decode to 8 bits per
// channel, which would turn the 0.5 m elevation step into 2 m terraces.

export interface Png16 {
  width: number
  height: number
  data: Uint16Array
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  // PNG IDAT data is a zlib stream, which DecompressionStream calls 'deflate'.
  const source = new Response(bytes.slice().buffer).body
  if (!source) throw new Error('no stream for the PNG data')
  const stream = source.pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export interface PngRgba8 {
  width: number
  height: number
  data: Uint8Array
}

export async function decodePng16(buffer: ArrayBuffer): Promise<Png16> {
  const { width, height, rows } = await unfilter(buffer, 16, 0, 2)
  const out = new Uint16Array(width * height)
  for (let k = 0; k < out.length; k++) out[k] = (rows[k * 2]! << 8) | rows[k * 2 + 1]!
  return { width, height, data: out }
}

export async function decodePngRgba8(buffer: ArrayBuffer): Promise<PngRgba8> {
  const { width, height, rows } = await unfilter(buffer, 8, 6, 4)
  return { width, height, data: rows }
}

async function unfilter(
  buffer: ArrayBuffer, wantDepth: number, wantColour: number, bpp: number,
): Promise<{ width: number; height: number; rows: Uint8Array }> {
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG')
  }
  const view = new DataView(buffer)
  let offset = 8
  let width = 0
  let height = 0
  const parts: Uint8Array[] = []
  let total = 0
  while (offset < bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    )
    const start = offset + 8
    if (type === 'IHDR') {
      width = view.getUint32(start)
      height = view.getUint32(start + 4)
      const depth = bytes[start + 8]
      const colour = bytes[start + 9]
      const interlace = bytes[start + 12]
      if (depth !== wantDepth || colour !== wantColour || interlace !== 0) {
        throw new Error(`unsupported PNG: depth ${depth}, colour ${colour}, interlace ${interlace}`)
      }
    } else if (type === 'IDAT') {
      parts.push(bytes.subarray(start, start + length))
      total += length
    } else if (type === 'IEND') {
      break
    }
    offset = start + length + 4
  }

  const joined = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.length
  }
  const raw = await inflate(joined)

  const stride = width * bpp
  const rows = new Uint8Array(stride * height)
  const previous = new Uint8Array(stride)
  const line = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    const filter = raw[rowStart]
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i]!
      const a = i >= bpp ? line[i - bpp]! : 0
      const b = previous[i]!
      const c = i >= bpp ? previous[i - bpp]! : 0
      let value: number
      switch (filter) {
        case 0: value = x; break
        case 1: value = x + a; break
        case 2: value = x + b; break
        case 3: value = x + ((a + b) >> 1); break
        case 4: value = x + paeth(a, b, c); break
        default: throw new Error(`bad PNG filter ${filter} on row ${y}`)
      }
      line[i] = value & 0xff
    }
    rows.set(line, y * stride)
    previous.set(line)
  }
  return { width, height, rows }
}
