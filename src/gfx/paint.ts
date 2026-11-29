/**
 * Painting pictures off the game's thread.
 *
 * The game's art is drawing code (lines, curves, fills…) run on a canvas. Run on a canvas of the page,
 * the browser paints those calls into pixels on the game's own thread, at the end of the frame or when
 * the picture is sent to the graphics chip: the frames that stutter as a battle's about to start (the
 * players' heroes drawn in their colours while the countdown runs). Here the same drawing code runs
 * as it always has, against a stand-in context (Recorder) that only writes each call down as numbers.
 * Those are sent to a worker (paint.worker.ts), which plays them back onto a canvas of its own (an
 * OffscreenCanvas) and sends the finished picture back; it's then copied into a canvas of the page
 * and sent to the graphics chip as before (see addCanvas).
 *
 * The same picture whichever way it's painted: anything the stand-in can't answer by itself (pixels
 * read back, another picture drawn in) makes it play what it has so far onto an OffscreenCanvas here,
 * and go on drawing there for real; the worker failing (or not answering) has the calls played back
 * here instead. An OffscreenCanvas here paints just as the worker's does — the same calls, the same
 * pixels (compared on every battle picture). Where the browser paints canvases on the graphics chip
 * (as on phones) that's also the same as a canvas of the page; where it paints them itself, it differs
 * a little at the edge of a clip (a pixel's shading, under the ink outline: accepted). Without
 * OffscreenCanvas (older Safari), or outside a painting "scope" (see paintScope), nothing changes: the
 * canvases of the page, as before.
 */
import { CALLS, K_CALL, K_GRAD, K_PATH, K_PATHCALL, K_PIXELS, K_SET, K_STOP, PATH_CALLS, PROPS, P_RECOLOR, pixels, play, word, type Played } from './paintOps';
import type { PaintFont, PaintJob } from './paint.worker';
import { piecesOf, type LayerPiece, type LayerSolid } from './layerPieces';
import PaintWorker from './paint.worker?worker&inline';

const CALL_ID = new Map<string, number>(CALLS.map((n, i) => [n, i]));
const PROP_ID = new Map<string, number>(PROPS.map(([n], i) => [n, i]));
const PATH_ID = new Map<string, number>(PATH_CALLS.map((n, i) => [n, i]));

/**
 * (localStorage puffy.paintWorker, for side-by-side checks: 'off' the canvases of the page as before;
 * 'here' every picture played back on this thread, never the worker; 'direct' drawn straight onto an
 * OffscreenCanvas here, nothing written down)
 */
const MODE = (() => {
  try {
    return localStorage.getItem('puffy.paintWorker') ?? '';
  } catch {
    return '';
  }
})();

/** OffscreenCanvas with a 2D context, here (the worker's is checked as it starts). */
export const OFFSCREEN = (() => {
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') return false;
    if (MODE === 'off') return false;
    const c = new OffscreenCanvas(1, 1).getContext('2d');
    return !!c && typeof (c as OffscreenCanvasRenderingContext2D).roundRect === 'function' && typeof c.createConicGradient === 'function';
  } catch {
    return false;
  }
})();

// ── the worker ──

/** The workers (two, where there are cores enough: pictures painted side by side come back sooner), and how many pictures each has. */
const workers: { w: Worker; has: number }[] = [];
const WORKERS = Math.max(1, Math.min(2, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2) - 1));
/** The workers failed to start or broke: everything's painted here from now on. */
let broken = !OFFSCREEN;
const waiting = new Map<number, { done: (r: { bmp?: ImageBitmap; pieces?: { pieces: LayerPiece[]; solid: LayerSolid }; err?: string }) => void }>();
let nextId = 1;

/** The game's fonts, as the page has them (each @font-face's file), for the worker to load. */
function pageFonts(): PaintFont[] {
  const out: PaintFont[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const r of Array.from(rules)) {
      if (!(r instanceof CSSFontFaceRule)) continue;
      const st = r.style;
      const src = st.getPropertyValue('src');
      const base = sheet.href ?? location.href;
      // (each url() made whole: the worker's from a blob, relative ones mean nothing there)
      const abs = src.replace(/url\((['"]?)([^'")]+)\1\)/g, (_m, _q, u: string) => `url("${new URL(u, base).href}")`);
      const d: FontFaceDescriptors = {};
      for (const [k, css] of [['weight', 'font-weight'], ['style', 'font-style'], ['unicodeRange', 'unicode-range'], ['stretch', 'font-stretch']] as const) {
        const v = st.getPropertyValue(css);
        if (v) (d as Record<string, string>)[k] = v;
      }
      out.push({ family: st.getPropertyValue('font-family').replace(/^['"]|['"]$/g, ''), src: abs, descriptors: d });
    }
  }
  return out;
}

/** The worker with least to do (started if there are fewer than WORKERS), or null: none (painted here). */
function getWorker(): { w: Worker; has: number } | null {
  if (broken || MODE === 'here') return null;
  try {
    if (workers.length < WORKERS && workers.every((x) => x.has > 0)) {
      const w = new PaintWorker();
      w.onmessage = (e: MessageEvent) => {
        const r = e.data as { id: number; bmp?: ImageBitmap; err?: string };
        const q = waiting.get(r.id);
        waiting.delete(r.id);
        q?.done(r);
      };
      w.onerror = () => breakWorker();
      w.postMessage({ fonts: pageFonts() });
      workers.push({ w, has: 0 });
    }
  } catch {
    breakWorker();
    return null;
  }
  let best: { w: Worker; has: number } | null = null;
  for (const x of workers) if (!best || x.has < best.has) best = x;
  return best;
}

/** The workers are no good: whatever they were painting is painted here (see deferCanvas), and everything after. */
function breakWorker() {
  broken = true;
  for (const x of workers)
    try {
      x.w.terminate();
    } catch {
      /* gone already */
    }
  workers.length = 0;
  const was = [...waiting.values()];
  waiting.clear();
  for (const w of was) w.done({ err: 'worker' });
}

/** How long the workers stay once they've nothing to do (then they're let go: their memory back, till next time). */
const IDLE_MS = 15000;
let idleTimer = 0;
function idleLater() {
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    if (queue.length || waiting.size) return idleLater();
    for (const x of workers) x.w.terminate();
    workers.length = 0;
  }, IDLE_MS);
}

/** How long a picture may take in the worker before it's painted here instead. */
const TIMEOUT_MS = 20000;

// ── the painting scope ──

let scopeDepth = 0;
/**
 * Run `fn` with its pictures painted off the game's thread (where it can be): the art drawn by `hires`,
 * `sheet`… (see textures.ts) is written down and sent to the worker, and its texture is added when it
 * comes back (see deferCanvas) — so only for drawing nobody needs straight away and that's waited for
 * (whenPainted): the battle's heroes drawn in the lobby as the countdown runs (see BattleUI.drawSheets).
 */
export function paintScope<T>(fn: () => T): T {
  if (broken) return fn();
  scopeDepth++;
  // (paths made meanwhile note their calls down too, so a picture drawn with one can be written down;
  // where a path can't be made that way, they're ordinary paths: such a picture's drawn here for real)
  const P = globalThis.Path2D;
  if (recPaths()) globalThis.Path2D = RecPath as unknown as typeof Path2D;
  try {
    return fn();
  } finally {
    globalThis.Path2D = P;
    scopeDepth--;
  }
}
/** Pictures drawn now can be painted off the game's thread (see paintScope). */
export const deferring = () => scopeDepth > 0 && !broken;

// ── the stand-in canvas and context ──

/** A path (Path2D) that also notes down its calls, so a picture drawn with it can be written down. */
class RecPath extends Path2D {
  /** Its calls so far: [which, ...arguments] each. */
  readonly calls: unknown[][] = [];
  readonly from?: string | Path2D;
  constructor(from?: string | Path2D) {
    super(from as string);
    this.from = from;
  }
}
const NativePath2D = Path2D;
for (const name of PATH_CALLS) {
  const real = (NativePath2D.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
  (RecPath.prototype as unknown as Record<string, unknown>)[name] = function (this: RecPath, ...a: unknown[]) {
    this.calls.push([name, ...a]);
    return real.apply(this, a);
  };
}

let recPathsOk: boolean | null = null;
/** Paths that note their calls down work here (they're a kind of Path2D). */
function recPaths() {
  if (recPathsOk === null)
    try {
      const p = new RecPath();
      p.moveTo(0, 0);
      recPathsOk = p instanceof NativePath2D && p.calls.length === 1;
    } catch {
      recPathsOk = false;
    }
  return recPathsOk;
}

/** A gradient made on the stand-in: its stops are written down as they're added. */
class RecGradient {
  constructor(
    private readonly rec: Recorder,
    readonly id: number,
  ) {}
  /** (once the stand-in plays onto a real canvas: that canvas's gradient) */
  real: CanvasGradient | null = null;
  addColorStop(offset: number, color: string) {
    if (this.real) return this.real.addColorStop(offset, color);
    this.rec.emit(K_STOP, 0, [this.id, offset, color]);
  }
}

/** The real context a stand-in goes on drawing on (see goReal). */
type Real = OffscreenCanvasRenderingContext2D;

/** Measures text for the stand-in (the same fonts, on this thread). */
let measurer: OffscreenCanvasRenderingContext2D | null = null;

/**
 * The stand-in context: notes each call down (as numbers, see paintOps.ts), keeping track of the
 * settings and the transform so the drawing code can read them back; text is measured on a little
 * canvas of its own. Anything it can't do (pixels read back, another picture drawn in) makes it play
 * what it has onto a real OffscreenCanvas and carry on there (`real`).
 */
class Recorder {
  ops = new Float64Array(4096);
  n = 0;
  S: unknown[] = [];
  text = false;
  real: Real | null = null;
  made: Played | null = null;
  grads: RecGradient[] = [];
  /** Paths written down so far, by path: id and how many of its calls. */
  paths = new Map<RecPath, { id: number; calls: number }>();
  nPaths = 0;
  /** The settings now, and the transform (a b c d e f), and those saved. */
  st: Record<string, unknown> = Object.fromEntries(PROPS);
  m = [1, 0, 0, 1, 0, 0];
  dash: number[] = [];
  stack: { st: Record<string, unknown>; m: number[]; dash: number[] }[] = [];
  constructor(readonly canvas: PendingCanvas) {}

  room(k: number) {
    if (this.n + k <= this.ops.length) return;
    const o = new Float64Array(Math.max(this.ops.length * 2, this.n + k));
    o.set(this.ops.subarray(0, this.n));
    this.ops = o;
  }

  /** Write down one entry (nothing, if a value can't be: Unwritable). */
  emit(kind: number, id: number, args: ArrayLike<unknown>) {
    const argc = args.length;
    let mask = 0;
    // (the values for the side list first: a path's own calls go down before this entry)
    let side: unknown[] | null = null;
    for (let i = 0; i < argc; i++)
      if (typeof args[i] !== 'number') {
        mask |= 1 << i;
        (side ??= [])[i] = this.ref(args[i]);
      }
    this.room(argc + 1);
    this.ops[this.n++] = word(kind, id, argc, mask);
    for (let i = 0; i < argc; i++) this.ops[this.n++] = mask & (1 << i) ? this.S.push(side![i]) - 1 : (args[i] as number);
  }

  /** A value for the side list: gradients and paths by id. */
  ref(v: unknown): unknown {
    if (v instanceof RecGradient) return { g: v.id };
    if (v instanceof RecPath) return { p: this.pathId(v) };
    if (Array.isArray(v)) return [...v];
    if (v && typeof v === 'object' && 'a' in v && 'f' in v) {
      const t = v as DOMMatrix2DInit;
      return { m: [t.a ?? 1, t.b ?? 0, t.c ?? 0, t.d ?? 1, t.e ?? 0, t.f ?? 0] };
    }
    if (v === undefined || v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    throw new Unwritable();
  }

  /** A path's id here, its calls since it was last used written down first. */
  pathId(p: RecPath): number {
    let w = this.paths.get(p);
    if (!w) {
      const from = p.from instanceof RecPath ? { p: this.pathId(p.from) } : p.from;
      if (p.from !== undefined && !(p.from instanceof RecPath) && typeof p.from !== 'string') throw new Unwritable();
      w = { id: this.nPaths++, calls: 0 };
      this.paths.set(p, w);
      if (from === undefined) this.emit(K_PATH, 0, [w.id]);
      else {
        this.room(3);
        const at = this.n++;
        this.ops[this.n++] = w.id;
        this.ops[this.n++] = this.S.push(from) - 1;
        this.ops[at] = word(K_PATH, 0, 2, 2);
      }
    }
    for (; w.calls < p.calls.length; w.calls++) {
      const [name, ...a] = p.calls[w.calls] as [string, ...unknown[]];
      this.emit(K_PATHCALL, PATH_ID.get(name)!, [w.id, ...a]);
    }
    return w.id;
  }

  /** Play what's written down onto a real canvas (here), and go on drawing there. */
  goReal(): Real {
    if (this.real) return this.real;
    const c = new OffscreenCanvas(this.canvas.width, this.canvas.height);
    const ctx = c.getContext('2d', this.canvas.opts)!;
    this.made = play(ctx, this.ops, this.n, this.S, pixels);
    for (const g of this.grads) g.real = this.made.grads.get(g.id) ?? null;
    this.real = ctx;
    this.canvas.real = c;
    return ctx;
  }
  /** A value for the real context: a gradient or path made here, as the real one. */
  realVal(v: unknown): unknown {
    if (v instanceof RecGradient) {
      if (!v.real) this.goReal();
      return v.real;
    }
    if (v instanceof RecPath) {
      const id = this.paths.get(v)?.id;
      // (made since: it's a real path too)
      return id === undefined ? v : (this.made!.paths.get(id) ?? v);
    }
    return v;
  }

  // the transform, kept up to date (markEyes reads it back)
  mul(a: number, b: number, c: number, d: number, e: number, f: number) {
    const m = this.m;
    this.m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  }
  getTransform() {
    if (this.real) return this.real.getTransform();
    return new DOMMatrix(this.m);
  }
  getLineDash() {
    return this.real ? this.real.getLineDash() : [...this.dash];
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
    return this.grad(0, [x0, y0, x1, y1]);
  }
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
    return this.grad(1, [x0, y0, r0, x1, y1, r1]);
  }
  createConicGradient(a: number, x: number, y: number) {
    return this.grad(2, [a, x, y]);
  }
  grad(type: number, a: number[]): CanvasGradient {
    if (this.real) {
      const r = this.real;
      return type === 0 ? r.createLinearGradient(a[0], a[1], a[2], a[3]) : type === 1 ? r.createRadialGradient(a[0], a[1], a[2], a[3], a[4], a[5]) : r.createConicGradient(a[0], a[1], a[2]);
    }
    const g = new RecGradient(this, this.grads.length);
    this.grads.push(g);
    this.emit(K_GRAD, 0, [g.id, type, ...a]);
    return g as unknown as CanvasGradient;
  }
  measureText(s: string): TextMetrics {
    if (this.real) return this.real.measureText(s);
    measurer ??= new OffscreenCanvas(1, 1).getContext('2d')!;
    const m = measurer as unknown as Record<string, unknown>;
    for (const k of ['font', 'letterSpacing', 'wordSpacing', 'fontKerning', 'fontStretch', 'fontVariantCaps', 'textRendering', 'direction', 'textAlign', 'textBaseline']) m[k] = this.st[k];
    this.text = true;
    return measurer.measureText(s);
  }
  /** A pixel step (see K_PIXELS) on what's drawn so far. */
  pixelStep(args: number[]) {
    if (this.real) return pixels(this.real, args);
    this.emit(K_PIXELS, 0, args);
  }
}
/** Raised for a value that can't be written down (it's drawn for real then). */
class Unwritable extends Error {}

{
  const R = Recorder.prototype as unknown as Record<string, unknown>;
  for (const name of CALLS) {
    const id = CALL_ID.get(name)!;
    const text = name === 'fillText' || name === 'strokeText';
    R[name] = function (this: Recorder, ...a: unknown[]) {
      if (this.real) {
        const r = this.real as unknown as Record<string, (...x: unknown[]) => unknown>;
        return r[name].apply(this.real, a.map((v) => this.realVal(v)));
      }
      // (kept track of: the settings, the transform)
      switch (name) {
        case 'save':
          this.stack.push({ st: { ...this.st }, m: this.m, dash: this.dash });
          break;
        case 'restore': {
          const s = this.stack.pop();
          if (s) ({ st: this.st, m: this.m, dash: this.dash } = s);
          break;
        }
        case 'translate':
          this.mul(1, 0, 0, 1, a[0] as number, a[1] as number);
          break;
        case 'scale':
          this.mul(a[0] as number, 0, 0, a[1] as number, 0, 0);
          break;
        case 'rotate': {
          const c = Math.cos(a[0] as number);
          const s = Math.sin(a[0] as number);
          this.mul(c, s, -s, c, 0, 0);
          break;
        }
        case 'transform':
          this.mul(...(a as [number, number, number, number, number, number]));
          break;
        case 'setTransform': {
          const t = a.length === 1 ? (a[0] as DOMMatrix2DInit) : null;
          this.m = t ? [t.a ?? 1, t.b ?? 0, t.c ?? 0, t.d ?? 1, t.e ?? 0, t.f ?? 0] : a.length ? (a.slice(0, 6) as number[]) : [1, 0, 0, 1, 0, 0];
          break;
        }
        case 'resetTransform':
          this.m = [1, 0, 0, 1, 0, 0];
          break;
        case 'setLineDash':
          this.dash = [...(a[0] as number[])];
          break;
        case 'reset':
          this.st = Object.fromEntries(PROPS);
          this.m = [1, 0, 0, 1, 0, 0];
          this.dash = [];
          this.stack = [];
          break;
      }
      if (text) this.text = true;
      try {
        this.emit(K_CALL, id, a);
      } catch (e) {
        if (!(e instanceof Unwritable)) throw e;
        // (something it can't write down: drawn for real from here)
        const r = this.goReal() as unknown as Record<string, (...x: unknown[]) => unknown>;
        return r[name].apply(this.real, a.map((v) => this.realVal(v)));
      }
    };
  }
  for (const [name] of PROPS) {
    const id = PROP_ID.get(name)!;
    Object.defineProperty(R, name, {
      get(this: Recorder) {
        return this.real ? (this.real as unknown as Record<string, unknown>)[name] : this.st[name];
      },
      set(this: Recorder, v: unknown) {
        if (this.real) {
          (this.real as unknown as Record<string, unknown>)[name] = this.realVal(v);
          return;
        }
        if (v instanceof RecGradient || typeof v !== 'object' || v === null) {
          this.st[name] = v;
          if (name === 'font') this.text = true;
          this.emit(K_SET, id, [v]);
          return;
        }
        // (a pattern, say: drawn for real from here)
        (this.goReal() as unknown as Record<string, unknown>)[name] = v;
      },
    });
  }
  // what it can't answer while writing down: played onto a real canvas first
  for (const name of ['drawImage', 'getImageData', 'putImageData', 'createPattern', 'createImageData', 'isPointInPath', 'isPointInStroke', 'getContextAttributes', 'isContextLost'])
    R[name] = function (this: Recorder, ...a: unknown[]) {
      const r = this.goReal() as unknown as Record<string, (...x: unknown[]) => unknown>;
      return r[name].apply(this.real, a.map((v) => (v instanceof PendingCanvas ? v.realCanvas() : this.realVal(v))));
    };
}
/**
 * A stand-in for a canvas (as `canvas()` makes in draw.ts): its context is the stand-in Recorder. Given
 * to addCanvas it's painted in the worker (see deferCanvas); `real`: it's been played onto a real
 * OffscreenCanvas here meanwhile (it was asked for something only a real one could give).
 */
export class PendingCanvas {
  readonly rec: Recorder;
  real: OffscreenCanvas | null = null;
  /** Work out its pieces from its pixels (a background layer: see makeBgLayer), given here once it's painted. */
  onPieces: ((r: { pieces: LayerPiece[]; solid: LayerSolid }) => void) | null = null;
  constructor(
    readonly width: number,
    readonly height: number,
    readonly opts?: CanvasRenderingContext2DSettings,
  ) {
    this.rec = new Recorder(this);
    if (MODE === 'direct') this.rec.goReal();
  }
  getContext(_kind: '2d') {
    return this.rec as unknown as CanvasRenderingContext2D;
  }
  /** The hero's orange turned into a battle slot's colour, on what's drawn so far (as recolorForSlot). */
  recolor(slot: number) {
    this.rec.pixelStep([P_RECOLOR, slot]);
  }
  realCanvas(): OffscreenCanvas {
    this.rec.goReal();
    return this.real!;
  }
}

/** A canvas (`w` × `h`) for drawing now: a stand-in if it can be painted off the game's thread (see paintScope). */
export function pendingCanvas(w: number, h: number, opts?: CanvasRenderingContext2DSettings): PendingCanvas | null {
  return deferring() ? new PendingCanvas(w, h, opts) : null;
}

// ── painting it, and the picture back ──

/** Pictures being painted (their textures not added yet), by texture key. */
const pendingKeys = new Map<string, Promise<void>>();
const allPending = new Set<Promise<void>>();
export const isPainting = (key: string) => pendingKeys.has(key);
export const isPaintingAny = () => allPending.size > 0;
/** Once every picture being painted is back (and its texture added). */
export async function whenPainted(): Promise<void> {
  while (allPending.size) await Promise.all([...allPending]);
}
/** A picture's pixels copied into a canvas of the page (that's what goes to the graphics chip, as ever). */
function toPage(bmp: ImageBitmap | OffscreenCanvas, w: number, h: number, opts?: CanvasRenderingContext2DSettings): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', opts)!;
  ctx.drawImage(bmp, 0, 0);
  if (bmp instanceof ImageBitmap) bmp.close();
  return c;
}

/** Painted here (the worker failed, or the stand-in went real): the same calls on an OffscreenCanvas. */
function paintHere(pc: PendingCanvas): { c: HTMLCanvasElement; pieces?: { pieces: LayerPiece[]; solid: LayerSolid } } {
  const oc = pc.realCanvas();
  let pieces;
  if (pc.onPieces)
    try {
      pieces = piecesOf(oc.getContext('2d')!.getImageData(0, 0, oc.width, oc.height).data, oc.width, oc.height);
    } catch {
      /* shown whole */
    }
  return { c: toPage(oc, pc.width, pc.height, pc.opts), pieces };
}

/** A picture waiting to be painted (or being painted in the worker). */
type Queued = { pc: PendingCanvas; done: (r: { bmp?: ImageBitmap; pieces?: { pieces: LayerPiece[]; solid: LayerSolid }; err?: string }) => void };
/** Pictures not sent to the worker yet, in order. */
const queue: Queued[] = [];
/** How many pictures a worker has at once (the next one's there as it finishes one: no wait between them). */
const AHEAD = 2;

/** Send the workers the next pictures in line. */
function pump() {
  while (queue.length) {
    const x = getWorker();
    if (!x) {
      // (no worker: painted here, in turn)
      queue.shift()!.done({ err: 'worker' });
      continue;
    }
    if (x.has >= AHEAD) return;
    const q = queue.shift()!;
    x.has++;
    const rec = q.pc.rec;
    const id = nextId++;
    // (a copy to the worker, moved there; the calls are kept here, to paint here if the worker fails)
    const ops = rec.ops.slice(0, rec.n);
    const job: PaintJob = { id, w: q.pc.width, h: q.pc.height, opts: q.pc.opts, ops, n: rec.n, S: rec.S, text: rec.text, pieces: !!q.pc.onPieces };
    const timer = setTimeout(() => {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      x.has = Math.max(0, x.has - 1);
      q.done({ err: 'timeout' });
      pump();
    }, TIMEOUT_MS);
    waiting.set(id, {
      done: (r) => {
        clearTimeout(timer);
        x.has = Math.max(0, x.has - 1);
        q.done(r);
        pump();
        idleLater();
      },
    });
    try {
      x.w.postMessage({ job }, [ops.buffer]);
    } catch {
      breakWorker();
    }
  }
}

/**
 * Paint `pc` (in the worker, if it's still only written down), then `ready` with the picture in a
 * canvas of the page: `key` is being painted till then (isPainting). Straight away if it was painted here.
 */
export function deferCanvas(key: string, pc: PendingCanvas, ready: (c: HTMLCanvasElement) => void) {
  const finish = (c: HTMLCanvasElement, pieces?: { pieces: LayerPiece[]; solid: LayerSolid }) => {
    if (pieces) pc.onPieces?.(pieces);
    ready(c);
  };
  if (pc.real || broken) {
    const r = paintHere(pc);
    return finish(r.c, r.pieces);
  }
  let resolve!: () => void;
  const p = new Promise<void>((r) => (resolve = r));
  const q: Queued = {
    pc,
    done: (r) => {
      try {
        if (r.bmp) finish(toPage(r.bmp, pc.width, pc.height, pc.opts), r.pieces);
        else {
          if (r.err && r.err !== 'worker') console.warn('Painted here instead:', key, r.err);
          const h = paintHere(pc);
          finish(h.c, h.pieces);
        }
      } catch (e) {
        console.error('A picture failed:', key, e);
      } finally {
        if (pendingKeys.get(key) === p) pendingKeys.delete(key);
        allPending.delete(p);
        resolve();
      }
    },
  };
  pendingKeys.set(key, p);
  allPending.add(p);
  queue.push(q);
  pump();
}
