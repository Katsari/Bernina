/** The centred part of a `w` by `h` image with the aspect of `tw` by `th`, as a thumbnail crops it. */
export function coverCrop(w: number, h: number, tw: number, th: number): { x: number; y: number; w: number; h: number } {
  const aspect = tw / th
  let cw = w
  let ch = w / aspect
  if (ch > h) {
    ch = h
    cw = ch * aspect
  }
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch }
}
