/**
 * The HUD panels open over the view, in the order they opened, so Escape and
 * a controller's back button close the top one only and leave the ones
 * beneath open.
 */

export type PanelName = 'menu' | 'sheet' | 'journal' | 'map'

export class PanelStack {
  private readonly open: PanelName[] = []

  /** Records a panel opening or closing. A panel that opens goes on top. */
  set(name: PanelName, on: boolean): void {
    const at = this.open.indexOf(name)
    if (at >= 0) this.open.splice(at, 1)
    if (on) this.open.push(name)
  }

  /** The panel opened last of those still open, or null when none is. */
  top(): PanelName | null {
    return this.open.at(-1) ?? null
  }

  /** How many panels are open. */
  get size(): number {
    return this.open.length
  }
}
