/**
 * The painting worker: plays back a picture's drawing calls (written down on the game's thread, see
 * paint.ts) onto a canvas of its own, off the game's thread, and sends the picture back.
 */
import { pixels, play } from './paintOps';
import { piecesOf } from './layerPieces';

export type PaintJob = {
  id: number;
  w: number;
  h: number;
  opts?: CanvasRenderingContext2DSettings;
  ops: Float64Array;
  n: number;
  S: unknown[];
  /** It draws text: the game's fonts must be loaded first. */
  text: boolean;
  /** Work out a background layer's pieces from its pixels (see layerPieces.ts). */
  pieces: boolean;
};
export type PaintFont = { family: string; src: string; descriptors: FontFaceDescriptors };

const scope = self as unknown as { postMessage(m: unknown, t?: Transferable[]): void; fonts: FontFaceSet; onmessage: ((e: MessageEvent) => void) | null };

let fonts: PaintFont[] = [];
let fontsReady: Promise<unknown> | null = null;
const loadFonts = () =>
  (fontsReady ??= Promise.all(
    fonts.map((f) => {
      const ff = new FontFace(f.family, f.src, f.descriptors);
      scope.fonts.add(ff);
      return ff.load().catch(() => {});
    }),
  ));

scope.onmessage = async (e: MessageEvent) => {
  const m = e.data as { fonts?: PaintFont[]; job?: PaintJob };
  if (m.fonts) {
    fonts = m.fonts;
    return;
  }
  const j = m.job;
  if (!j) return;
  try {
    if (j.text) await loadFonts();
    const oc = new OffscreenCanvas(j.w, j.h);
    const ctx = oc.getContext('2d', j.opts)!;
    play(ctx, j.ops, j.n, j.S, pixels);
    const pieces = j.pieces ? piecesOf(ctx.getImageData(0, 0, j.w, j.h).data, j.w, j.h) : undefined;
    const bmp = oc.transferToImageBitmap();
    scope.postMessage({ id: j.id, bmp, pieces }, [bmp]);
  } catch (err) {
    scope.postMessage({ id: j.id, err: String(err) });
  }
};
