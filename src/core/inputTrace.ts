/**
 * The last few touches the page was told of, for the testers' recordings (see core/playLog): to
 * tell, after the touch controls lock up on a phone, whether the browser stopped telling the page
 * of touches at all, or told it and the controls didn't answer (and what was under the finger).
 * Kept in memory only: nothing on screen, sent only with a tester's recording.
 *
 * A line each: seconds since the page opened, what happened, the game's frame count (whether the
 * game was still running) and the hero (where, how fast across, its state: whether it answered),
 * then what it was — touches on the screen, the finger(s) it was about and where (screen px), what's
 * under it — and what the controls held then (see TouchControls).
 */
const MAX = 80;
const lines: string[] = [];
let controls: (() => string) | null = null;
let frame: () => string = () => '';
/** Finger moves since the line before (not a line each: there are a great many). */
let moves = 0;

/** What the touch controls hold right now (see TouchControls). */
export const setControlsProbe = (fn: () => string) => (controls = fn);
/** The game's frame count and the hero (see playLog). */
export const setFrameProbe = (fn: () => string) => (frame = fn);

const secs = () => (performance.now() / 1000).toFixed(2);
const under = (e: Event) => {
  const el = e.target;
  if (!(el instanceof Element)) return el === window ? 'window' : el === document ? 'document' : '?';
  return el.tagName.toLowerCase() + (el.classList[0] ? `.${el.classList[0]}` : '');
};
function line(what: string, detail = '') {
  const m = moves ? ` (+${moves} moves)` : '';
  moves = 0;
  lines.push(`${secs()} ${what} ${frame()} ${detail}${m} | ${controls?.() ?? ''}`);
  if (lines.length > MAX) lines.shift();
}

/** A moment worth a line of its own (the game paused, resumed…). */
export const traceMark = (what: string) => line(what);
/** The lines so far, oldest first. */
export const traceLines = () => [...lines];

if (typeof window !== 'undefined') {
  const opt = { capture: true, passive: true };
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const)
    addEventListener(type, (e) => line(type, `n${e.touches.length} [${[...e.changedTouches].map((t) => `${t.identifier}@${Math.round(t.clientX)},${Math.round(t.clientY)}`).join(' ')}] ${under(e)}`), opt);
  addEventListener('touchmove', () => moves++, opt);
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture'] as const)
    addEventListener(type, (e) => line(type, `p${e.pointerId}${e.isPrimary ? '*' : ''} ${e.pointerType} ${under(e)}`), opt);
  // (Safari's own pinch gestures, and the page's zoom: a gesture iOS keeps for itself takes the touches)
  for (const type of ['gesturestart', 'gestureend'])
    addEventListener(type, (e) => line(type, `scale ${((e as unknown as { scale?: number }).scale ?? 1).toFixed(2)}`), opt);
  visualViewport?.addEventListener('resize', () => line('zoom', `scale ${visualViewport!.scale.toFixed(2)} ${Math.round(visualViewport!.width)}×${Math.round(visualViewport!.height)}`));
  addEventListener('blur', () => line('blur'));
  addEventListener('focus', () => line('focus'));
  document.addEventListener('visibilitychange', () => line(`page ${document.visibilityState}`), { capture: true });
}
