/**
 * Counts the draws of one frame by camera, object and material, the same
 * draws `renderer.info.render.drawCalls` counts, so a view over its draw
 * limit shows what fills it. Private renderer members are touched only here.
 */
import type { Camera, Material, Object3D, WebGPURenderer } from 'three/webgpu'

interface DrawnObject {
  object: Object3D
  material: Material
  camera: Camera
  getDrawParameters(): { vertexCount: number; instanceCount: number } | null
}

interface DrawInternals {
  backend: {
    draw(renderObject: DrawnObject, info: unknown): void
  }
}

/** One line of the census: draws of `object` with `material` from `camera`. */
export interface CensusLine {
  camera: string
  object: string
  material: string
  draws: number
  /** Triangles of those draws, from their vertex and instance counts; an indirect draw counts what its geometry holds. */
  triangles: number
}

export class DrawCensus {
  private readonly backend: DrawInternals['backend']
  private readonly counts = new Map<string, CensusLine>()
  private original: DrawInternals['backend']['draw'] | null = null

  constructor(renderer: WebGPURenderer) {
    this.backend = (renderer as unknown as DrawInternals).backend
  }

  get counting(): boolean {
    return this.original !== null
  }

  start(): void {
    if (this.original) return
    this.counts.clear()
    const original = this.backend.draw
    this.original = original
    this.backend.draw = (renderObject, info) => {
      this.add(renderObject)
      original.call(this.backend, renderObject, info)
    }
  }

  /** Stops counting and returns the lines, most draws first. */
  stop(): CensusLine[] {
    if (this.original) this.backend.draw = this.original
    this.original = null
    return [...this.counts.values()].sort((a, b) => b.draws - a.draws)
  }

  private add(drawn: DrawnObject): void {
    const { object, material, camera } = drawn
    const parameters = drawn.getDrawParameters()
    const triangles = parameters ? Math.floor(parameters.vertexCount / 3) * parameters.instanceCount : 0
    const cameraName = `${camera.name || camera.type} ${camera.id}`
    const objectName = object.name || object.type
    const materialName = material.name || material.type
    const key = `${cameraName}|${objectName}|${materialName}`
    const line = this.counts.get(key)
    if (line) {
      line.draws++
      line.triangles += triangles
    } else {
      this.counts.set(key, { camera: cameraName, object: objectName, material: materialName, draws: 1, triangles })
    }
  }
}
