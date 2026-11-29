/**
 * The drawing calls a picture is made of, written down as numbers (see paint.ts), and played back
 * onto a canvas: in the painting worker (paint.worker.ts), or on this thread if the worker can't.
 * Nothing here touches the page: the worker loads this file too.
 *
 * Each entry starts with one number, a "word": what kind of entry (K_*), which call or setting,
 * how many arguments, and which of them aren't plain numbers (those are in the side list `S`, by
 * index: strings, true/false, lists, a gradient or a path by id).
 */

import { recolorPixels } from './recolor';

/** The context's calls that are written down (the same list on both sides: an entry says which by its place here). */
export const CALLS = [
  'save', 'restore', 'scale', 'rotate', 'translate', 'transform', 'setTransform', 'resetTransform',
  'beginPath', 'closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect',
  'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'setLineDash', 'reset',
] as const;
/** The context's settings that are written down, with what a fresh context has. */
export const PROPS: [string, unknown][] = [
  ['globalAlpha', 1], ['globalCompositeOperation', 'source-over'], ['fillStyle', '#000000'], ['strokeStyle', '#000000'],
  ['lineWidth', 1], ['lineCap', 'butt'], ['lineJoin', 'miter'], ['miterLimit', 10], ['lineDashOffset', 0],
  ['shadowOffsetX', 0], ['shadowOffsetY', 0], ['shadowBlur', 0], ['shadowColor', 'rgba(0, 0, 0, 0)'],
  ['font', '10px sans-serif'], ['textAlign', 'start'], ['textBaseline', 'alphabetic'], ['direction', 'inherit'],
  ['letterSpacing', '0px'], ['wordSpacing', '0px'], ['fontKerning', 'auto'], ['fontStretch', 'normal'], ['fontVariantCaps', 'normal'],
  ['textRendering', 'auto'], ['imageSmoothingEnabled', true], ['imageSmoothingQuality', 'low'], ['filter', 'none'],
];
/** A path's own calls (Path2D). */
export const PATH_CALLS = ['moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect', 'closePath', 'addPath'] as const;

/** Kinds of entry. */
export const K_CALL = 0;
export const K_SET = 1;
/** A new path (id; its one argument, if any: an SVG path string or another path to copy). */
export const K_PATH = 2;
/** A call on a path (the path's id first, then the call's arguments). */
export const K_PATHCALL = 3;
/** A new gradient (id, which kind: 0 linear 1 radial 2 conic, then its numbers). */
export const K_GRAD = 4;
/** A colour stop on a gradient (id, offset, colour). */
export const K_STOP = 5;
/** Something done to the pixels drawn so far (which: P_*, then its numbers). */
export const K_PIXELS = 6;
/** Turn the hero's orange into a battle slot's colour (the slot): see recolor.ts. */
export const P_RECOLOR = 1;

/** One entry's word. `mask`: bit i set if argument i is in S. */
export const word = (kind: number, id: number, argc: number, mask: number) => kind + id * 8 + argc * 1024 + mask * 32768;

/** A value in S that stands for a gradient or a path (by id), or a matrix. */
export type Ref = { g: number } | { p: number } | { m: number[] };

export type Ctx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** What a playback has made along the way (its gradients and paths, by id): kept to go on drawing after it. */
export type Played = { grads: Map<number, CanvasGradient>; paths: Map<number, Path2D> };

/**
 * Play `n` numbers of `ops` (with their side list S) onto `ctx`. `pixels`: does a K_PIXELS entry
 * (it's given the context and the entry's numbers). Returns what was made, to go on from.
 */
export function play(ctx: Ctx2D, ops: Float64Array, n: number, S: unknown[], pixels: (ctx: Ctx2D, args: number[]) => void, made?: Played): Played {
  const grads = made?.grads ?? new Map<number, CanvasGradient>();
  const paths = made?.paths ?? new Map<number, Path2D>();
  const C = ctx as unknown as Record<string, unknown>;
  const val = (v: unknown): unknown => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const r = v as Record<string, unknown>;
      if ('g' in r) return grads.get(r.g as number);
      if ('p' in r) return paths.get(r.p as number);
      if ('m' in r) return r.m;
    }
    return v;
  };
  const args: unknown[] = [];
  let i = 0;
  while (i < n) {
    const w = ops[i++];
    const kind = w % 8;
    const id = Math.floor(w / 8) % 128;
    const argc = Math.floor(w / 1024) % 32;
    const mask = Math.floor(w / 32768);
    args.length = argc;
    for (let k = 0; k < argc; k++) {
      const x = ops[i++];
      args[k] = mask & (1 << k) ? val(S[x]) : x;
    }
    if (kind === K_CALL) {
      const name = CALLS[id];
      // (a matrix given to setTransform: its six numbers)
      if (name === 'setTransform' && argc === 1 && Array.isArray(args[0])) (ctx.setTransform as (...a: number[]) => void).apply(ctx, args[0] as number[]);
      else (C[name] as (...a: unknown[]) => void).apply(ctx, args);
    } else if (kind === K_SET) C[PROPS[id][0]] = args[0];
    else if (kind === K_PATH) {
      const pid = args[0] as number;
      paths.set(pid, argc > 1 ? new Path2D(args[1] as string | Path2D) : new Path2D());
    } else if (kind === K_PATHCALL) {
      const p = paths.get(args[0] as number)! as unknown as Record<string, (...a: unknown[]) => void>;
      p[PATH_CALLS[id]].apply(p, args.slice(1));
    } else if (kind === K_GRAD) {
      const [gid, type, ...a] = args as number[];
      grads.set(gid, type === 0 ? ctx.createLinearGradient(a[0], a[1], a[2], a[3]) : type === 1 ? ctx.createRadialGradient(a[0], a[1], a[2], a[3], a[4], a[5]) : ctx.createConicGradient(a[0], a[1], a[2]));
    } else if (kind === K_STOP) grads.get(args[0] as number)!.addColorStop(args[1] as number, args[2] as string);
    else if (kind === K_PIXELS) pixels(ctx, args as number[]);
  }
  return { grads, paths };
}

/** Done to the pixels drawn so far (a K_PIXELS entry's numbers): the same code in the worker and here. */
export function pixels(ctx: Ctx2D, a: number[]) {
  if (a[0] === P_RECOLOR) {
    const { width: w, height: h } = ctx.canvas;
    const img = ctx.getImageData(0, 0, w, h);
    recolorPixels(img.data, a[1]);
    ctx.putImageData(img, 0, 0);
  }
}
