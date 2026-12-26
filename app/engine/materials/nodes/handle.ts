import type { Material } from 'three/webgpu'

/** What every node material factory returns: the material and the release of everything it made. */
export interface MaterialHandle<T extends Material> {
  material: T
  dispose(): void
}
