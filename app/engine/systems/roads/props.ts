// Each built along +x with its foot at the origin.
import { BufferAttribute, BufferGeometry, Color } from 'three/webgpu'
import { palette } from '../../palette'
import { RAIL_SEGMENT } from '../../roads/furniture'
import { LIGHT_ATTRIBUTE, PAINT_ATTRIBUTE } from '../../materials/nodes/roads'

class Boxes {
  readonly position: number[] = []
  readonly normal: number[] = []
  readonly color: number[] = []
  readonly light: number[] = []
  private readonly c = new Color()

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, hex: number, light = 0, bottom = false): void {
    this.c.setHex(hex)
    const faces: [number[], number[], number[], number[], number[]][] = [
      [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]],
      [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0]],
      [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]],
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
      [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
    ]
    if (bottom) faces.push([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]])
    for (const [a, b, c, d, n] of faces) {
      for (const v of [a, b, c, a, c, d]) {
        this.position.push(...v)
        this.normal.push(...n)
        this.color.push(this.c.r, this.c.g, this.c.b)
        this.light.push(light)
      }
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry()
    const count = this.position.length / 3
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute(LIGHT_ATTRIBUTE, new BufferAttribute(new Float32Array(this.light), 1))
    g.setAttribute(PAINT_ATTRIBUTE, new BufferAttribute(new Float32Array(count), 1))
    return g
  }
}

/** 1.05 m. */
export function postGeometry(): BufferGeometry {
  const b = new Boxes()
  b.box(-0.06, -0.6, -0.06, 0.06, 0.8, 0.06, palette.postWhite)
  b.box(-0.06, 0.8, -0.06, 0.06, 1.0, 0.06, palette.postBlack)
  b.box(-0.06, 1.0, -0.06, 0.06, 1.05, 0.06, palette.postWhite)
  return b.geometry()
}

/** The beam faces -z, toward the road. */
export function railGeometry(): BufferGeometry {
  const b = new Boxes()
  const h = RAIL_SEGMENT / 2
  b.box(-h, 0.45, -0.05, h, 0.76, 0.02, palette.guardRail)
  b.box(-h + 0.05, -0.6, 0.02, -h + 0.17, 0.72, 0.12, palette.lampPole)
  return b.geometry()
}

export function lampGeometry(): BufferGeometry {
  const b = new Boxes()
  b.box(-0.07, -2, -0.07, 0.07, 6, 0.07, palette.lampPole)
  b.box(0, 5.9, -0.04, 1.3, 5.98, 0.04, palette.lampPole)
  b.box(0.95, 5.72, -0.14, 1.5, 5.9, 0.14, palette.lampPole)
  b.box(0.98, 5.7, -0.11, 1.47, 5.72, 0.11, palette.lampLight, 3, true)
  return b.geometry()
}
