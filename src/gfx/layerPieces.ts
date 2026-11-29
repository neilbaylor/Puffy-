/**
 * A background layer's pieces and its solid band, from its pixels (RGBA, as getImageData gives them):
 * see measurePieces in textures.ts. Nothing here touches the page (the painting worker works them out too).
 */

/** A piece of a background layer's picture (canvas pixels): `w` wide from `x`, from row `top` down. */
export type LayerPiece = { x: number; w: number; top: number };
/**
 * Where a background layer's picture is solid (nothing of what's behind it shows through), in columns
 * `col` pixels wide: column k from row `top[k]` down to row `bottom[k]` (picture pixels, edges of rows;
 * top ≥ bottom: nowhere). `toEnd[k]`: it's solid all the way to the foot of the picture there.
 */
export type LayerSolid = { col: number; top: Float32Array; bottom: Float32Array; toEnd: Uint8Array };

/** How many pieces a layer's picture is cut into, at most (see measurePieces). */
export const LAYER_PIECES = 8;

export function piecesOf(data: Uint8ClampedArray | Uint8Array, W: number, H: number): { pieces: LayerPiece[]; solid: LayerSolid } {
  let solid!: LayerSolid;
  const COL = 32;
  const cols = Math.ceil(W / COL);
  const px = new Uint32Array(data.buffer, data.byteOffset, W * H);
  // (alpha is the top byte of each pixel read as one number on little-endian devices — all phones —
  // and the bottom one otherwise)
  const A = new Uint8Array(new Uint32Array([0x01000000]).buffer)[3] === 1 ? 0xff000000 : 0x000000ff;
  // each pixel column's first row with anything in it
  const first = new Int32Array(W).fill(H);
  let left = W;
  for (let y = 0; y < H && left > 0; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++)
    if (first[x] === H && px[row + x] & A) {
      first[x] = y;
      left--;
    }
  }
  // each pixel column's solid band: its lowest run of wholly solid pixels (from the foot of the
  // picture up: the hills and the cloud seas are solid from their outline down)
  // (a wholly solid pixel: its alpha byte all ones — compared as the 32-bit integer `&` gives)
  const AS = A | 0;
  const sTop = new Int32Array(W).fill(H);
  const sBot = new Int32Array(W).fill(-1);
  for (let x = 0; x < W; x++) {
    let y = H - 1;
    while (y >= 0 && (px[y * W + x] & A) !== AS) y--;
    if (y < 0) continue;
    sBot[x] = y;
    while (y >= 0 && (px[y * W + x] & A) === AS) y--;
    sTop[x] = y + 1;
  }
  // (the foot of the picture: its 2 see-through rows, below what was drawn — see hiresPadV)
  const foot = H - 3;
  // each 32-pixel column's: the band all its own pixel columns and the one either side share (the
  // graphics chip blends a pixel from its neighbours, across and up and down: a row's kept clear of
  // the band's ends — the band is solid to the pixel inside them)
  {
    const top = new Float32Array(cols);
    const bottom = new Float32Array(cols);
    const toEnd = new Uint8Array(cols);
    for (let k = 0; k < cols; k++) {
    let t = 0;
    let b = H;
    for (let x = Math.max(0, k * COL - 1); x < Math.min(W, (k + 1) * COL + 1); x++) {
      t = Math.max(t, sTop[x]);
      b = Math.min(b, sBot[x]);
    }
    top[k] = t + 1;
    bottom[k] = b;
    toEnd[k] = b >= foot && top[k] < bottom[k] ? 1 : 0;
    }
    solid = { col: COL, top, bottom, toEnd };
  }
  // each 32-pixel column's top: its own pixel columns and the one either side of it (the graphics
  // chip blends a pixel from its neighbours, across as well as up and down), 2 rows of margin; a
  // column with nothing in it at all keeps its last row, as an empty piece
  const top: number[] = [];
  for (let k = 0; k < cols; k++) {
    let t = H;
    for (let x = Math.max(0, k * COL - 1); x < Math.min(W, (k + 1) * COL + 1); x++) t = Math.min(t, first[x]);
    top.push(Math.max(0, Math.min(H - 1, t) - 2));
  }
  // join columns: the two neighbouring pieces whose join wastes least, until few enough
  let pieces: LayerPiece[] = top.map((t, k) => ({ x: k * COL, w: Math.min(COL, W - k * COL), top: t }));
  while (pieces.length > LAYER_PIECES) {
    let best = 0;
    let cost = Infinity;
    for (let i = 0; i + 1 < pieces.length; i++) {
    const a = pieces[i];
    const b = pieces[i + 1];
    const t = Math.min(a.top, b.top);
    const extra = (a.top - t) * a.w + (b.top - t) * b.w;
    if (extra < cost) {
      cost = extra;
      best = i;
    }
    }
    const a = pieces[best];
    const b = pieces[best + 1];
    pieces = [...pieces.slice(0, best), { x: a.x, w: a.w + b.w, top: Math.min(a.top, b.top) }, ...pieces.slice(best + 2)];
  }
  return { pieces, solid };
}
