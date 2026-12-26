/**
 * Draws the canopy shell (`foliage/canopy-shell.ts`): picks the quadtree's
 * squares round the eye on the 5 Hz tick, has the terrain worker build the
 * missing ones nearest first, and swaps the drawn set only once every
 * wanted square has arrived, so a split or a merge never leaves a hole.
 * Owns its meshes and geometries; the material belongs to the caller.
 */
import { Box3, BufferAttribute, BufferGeometry, Mesh, Sphere, Vector3, type Material } from 'three/webgpu'
import { forestSquares, selectSquares, SHELL_LEVELS, squareDistance, squareKey, squareOrigin, type ShellArrays, type ShellBuilder, type ShellSquare } from '../../foliage/canopy-shell'
import type { Mask } from '../../terrain/masks'
import { SHELL_ATTRIBUTES } from '../../materials/nodes/canopy-shell'
import { staticGroup } from '../static-group'

/** Squares the worker builds at once, so terrain chunks queued behind them wait little. */
const MAX_IN_FLIGHT = 2
/** Eye travel, metres, before the squares are picked again. */
const RESELECT_METRES = 40
/** Draw order among opaque objects: after the plants, before the ground it hides. */
const SHELL_DRAW_ORDER = 0.4

interface Drawn {
  square: ShellSquare
  /** Null when no crown stands in the square. */
  mesh: Mesh | null
  /** Bumped when the heights or the forest under the square change. */
  version: number
  builtVersion: number
  pending: boolean
}

function toGeometry(arrays: ShellArrays): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(arrays.position, 3))
  geometry.setAttribute('normal', new BufferAttribute(arrays.normal, 3, true))
  geometry.setAttribute(SHELL_ATTRIBUTES.lift, new BufferAttribute(arrays.lift, 1))
  geometry.setAttribute(SHELL_ATTRIBUTES.kind, new BufferAttribute(arrays.kind, 4, true))
  geometry.setAttribute(SHELL_ATTRIBUTES.crown, new BufferAttribute(arrays.crown, 4, true))
  geometry.setIndex(new BufferAttribute(arrays.index, 1))
  const box = new Box3(new Vector3(...arrays.min), new Vector3(...arrays.max))
  geometry.boundingBox = box
  geometry.boundingSphere = box.getBoundingSphere(new Sphere())
  return geometry
}

export class CanopyShell {
  readonly group = staticGroup()
  private readonly squares = new Map<number, Drawn>()
  private readonly split = new Set<number>()
  private wanted: ShellSquare[] = []
  private forest: Uint8Array[] | null = null
  private inFlight = 0
  private readonly lastEye = new Vector3(Infinity, 0, 0)
  private disposed = false
  /** Squares wholly nearer than this, metres, are left to the trees. */
  private nearest = Infinity

  constructor(
    private readonly half: number,
    private readonly builder: ShellBuilder,
    /** Shared by every square; the caller made it and disposes it. */
    private readonly material: Material,
  ) {}

  /** The shell starts rising `metres` from the eye (`ShellBand.rise`). */
  setNearest(metres: number): void {
    if (metres === this.nearest) return
    this.nearest = metres
    this.lastEye.set(Infinity, 0, 0)
  }

  /** The forest mask arrived or changed: every square is picked and built again. */
  setForest(mask: Mask): void {
    this.forest = forestSquares(mask)
    for (const drawn of this.squares.values()) drawn.version++
    this.lastEye.set(Infinity, 0, 0)
  }

  /** Heights changed in the world rectangle: the squares over it are built again. */
  groundChanged(x0: number, z0: number, x1: number, z1: number): void {
    for (const drawn of this.squares.values()) {
      const { level, i, j } = drawn.square
      const size = SHELL_LEVELS[level]!.size
      const sx = squareOrigin(this.half, level, i)
      const sz = squareOrigin(this.half, level, j)
      if (sx > x1 || sz > z1 || sx + size < x0 || sz + size < z0) continue
      drawn.version++
    }
  }

  /** Squares wanted and not yet built at their latest version. */
  pendingCount(): number {
    let count = 0
    for (const square of this.wanted) {
      const drawn = this.squares.get(squareKey(square))
      if (!drawn || drawn.builtVersion !== drawn.version) count++
    }
    return count
  }

  triangles(): number {
    let sum = 0
    for (const square of this.wanted) {
      const mesh = this.squares.get(squareKey(square))?.mesh
      if (mesh?.visible) sum += (mesh.geometry.index?.count ?? 0) / 3
    }
    return sum
  }

  /** On the 5 Hz tick: picks the squares for the eye and sends the nearest missing ones to the worker. */
  update(eye: Vector3): void {
    const forest = this.forest
    if (!forest || this.disposed) return
    if (eye.distanceTo(this.lastEye) > RESELECT_METRES) {
      this.lastEye.copy(eye)
      this.wanted = selectSquares(this.half, forest, eye.x, eye.z, this.split, this.nearest)
      this.wanted.sort((a, b) => squareDistance(this.half, a, eye.x, eye.z) - squareDistance(this.half, b, eye.x, eye.z))
      for (const square of this.wanted) {
        const key = squareKey(square)
        if (!this.squares.has(key)) this.squares.set(key, { square, mesh: null, version: 1, builtVersion: 0, pending: false })
      }
    }
    this.pump()
  }

  /** Sends the nearest squares still to build, up to the in-flight limit; swaps once none is left. */
  private pump(): void {
    for (const square of this.wanted) {
      if (this.inFlight >= MAX_IN_FLIGHT) break
      const drawn = this.squares.get(squareKey(square))!
      if (drawn.pending || drawn.builtVersion === drawn.version) continue
      this.send(drawn)
    }
    if (this.pendingCount() === 0) this.swap()
  }

  private send(drawn: Drawn): void {
    drawn.pending = true
    this.inFlight++
    const version = drawn.version
    this.builder.buildShell(drawn.square).then((arrays) => {
      this.inFlight--
      drawn.pending = false
      if (this.disposed) return
      const shown = drawn.mesh?.visible ?? false
      if (drawn.mesh) {
        drawn.mesh.geometry.dispose()
        this.group.remove(drawn.mesh)
        drawn.mesh = null
      }
      drawn.builtVersion = version
      if (!arrays) return
      const mesh = new Mesh(toGeometry(arrays), this.material)
      mesh.name = `canopy-shell-${drawn.square.level}-${drawn.square.i}-${drawn.square.j}`
      mesh.matrixAutoUpdate = false
      mesh.receiveShadow = true
      mesh.castShadow = false
      mesh.renderOrder = SHELL_DRAW_ORDER
      mesh.visible = shown
      this.group.add(mesh)
      drawn.mesh = mesh
      this.pump()
    }).catch((error: unknown) => {
      this.inFlight--
      drawn.pending = false
      console.error(`canopy shell square failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** Shows exactly the wanted squares and frees the others. */
  private swap(): void {
    const keep = new Set(this.wanted.map(squareKey))
    for (const [key, drawn] of this.squares) {
      if (keep.has(key)) {
        if (drawn.mesh) drawn.mesh.visible = true
        continue
      }
      if (drawn.pending) continue
      if (drawn.mesh) {
        drawn.mesh.geometry.dispose()
        this.group.remove(drawn.mesh)
      }
      this.squares.delete(key)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const drawn of this.squares.values()) drawn.mesh?.geometry.dispose()
    this.squares.clear()
    this.group.clear()
  }
}
