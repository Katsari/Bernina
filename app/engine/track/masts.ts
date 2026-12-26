/** The catenary masts along the line, shared by the track that draws them and the eagle that flies past them. Metres. */
import { CONTACT_HEIGHT } from './heights'

export const MAST_SPACING = 50
export const MAST_OFFSET = MAST_SPACING / 2
/** The clamp length. */
export const ARM_ABOVE_CONTACT = 0.45
/** The pole: its middle `out` metres from the track's centre on the mast's +x side, `half` its half width, `top` over the track curve. */
export const POLE = { out: 2.45, half: 0.15, top: CONTACT_HEIGHT + ARM_ABOVE_CONTACT + 1.1 } as const
