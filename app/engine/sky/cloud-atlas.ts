/**
 * Where each painted cloud sprite sits in `public/textures/painterly/clouds/atlas.webp`,
 * in texels from the atlas's top left. Written by `scripts/painterly/pack-clouds.ts`; do not edit.
 */
export type CloudSet = 'noon' | 'golden' | 'overcast'

export interface CloudSprite {
  set: CloudSet
  x: number
  y: number
  width: number
  height: number
}

export const CLOUD_ATLAS_PATH = '/textures/painterly/clouds/atlas.webp'
export const CLOUD_ATLAS_WIDTH = 2048
export const CLOUD_ATLAS_HEIGHT = 1344

export const CLOUD_SPRITES: readonly CloudSprite[] = [
  { set: 'noon', x: 4, y: 4, width: 560, height: 338 },
  { set: 'noon', x: 4, y: 346, width: 500, height: 263 },
  { set: 'noon', x: 568, y: 1046, width: 278, height: 155 },
  { set: 'noon', x: 568, y: 4, width: 560, height: 308 },
  { set: 'noon', x: 850, y: 1046, width: 297, height: 155 },
  { set: 'noon', x: 4, y: 613, width: 453, height: 239 },
  { set: 'golden', x: 461, y: 613, width: 560, height: 238 },
  { set: 'golden', x: 1520, y: 1046, width: 211, height: 100 },
  { set: 'golden', x: 465, y: 856, width: 556, height: 184 },
  { set: 'golden', x: 4, y: 856, width: 457, height: 186 },
  { set: 'golden', x: 1122, y: 1206, width: 134, height: 79 },
  { set: 'golden', x: 1151, y: 1046, width: 365, height: 146 },
  { set: 'golden', x: 1132, y: 4, width: 560, height: 308 },
  { set: 'golden', x: 508, y: 346, width: 541, height: 242 },
  { set: 'overcast', x: 1025, y: 856, width: 560, height: 178 },
  { set: 'overcast', x: 4, y: 1046, width: 560, height: 156 },
  { set: 'overcast', x: 4, y: 1206, width: 560, height: 95 },
  { set: 'overcast', x: 568, y: 1206, width: 291, height: 91 },
  { set: 'overcast', x: 1025, y: 613, width: 560, height: 207 },
  { set: 'overcast', x: 863, y: 1206, width: 255, height: 84 },
  { set: 'overcast', x: 1053, y: 346, width: 541, height: 242 },
]
