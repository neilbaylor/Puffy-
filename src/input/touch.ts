import { emptyInput, type InputSource, type InputState } from './types';

/** Written by the on-screen touch controls (ui/touchControls.ts), read by the player. */
export const touchState: InputState = emptyInput();

/** Buttons to read as let go once (the next poll), though held: a new press of one already held. */
const letGo = new Set<'jump' | 'fire' | 'bomb'>();
/** A button pressed anew while it reads held (see touchControls): seen let go once, so it's a press. */
export const pressAgain = (b: 'jump' | 'fire' | 'bomb') => letGo.add(b);

export const isTouchDevice = (): boolean =>
  'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;

/**
 * Is the player using touch right now? Starts from "is the main pointer a
 * finger" (phones, tablets) — a laptop with a touchscreen counts as a
 * keyboard/mouse device — then follows what they actually use: a game key
 * switches to keyboard mode, a touch on the screen switches back.
 */
let touchMode = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)').matches : isTouchDevice();
const listeners = new Set<(touch: boolean) => void>();
export const usingTouch = () => touchMode;
export function onInputModeChange(fn: (touch: boolean) => void) {
  listeners.add(fn);
}
function setTouchMode(t: boolean) {
  if (t === touchMode) return;
  touchMode = t;
  listeners.forEach((fn) => fn(t));
}
if (typeof window !== 'undefined') {
  window.addEventListener('touchstart', () => setTouchMode(true), { passive: true, capture: true });
  // (no pinch zoom: iOS Safari ignores the viewport tag's user-scalable=no, and a second finger
  // landing mid-play zoomed the page. Its own gesture events are cancelled — only pinches, so plain
  // touches aren't held up the way a cancelling touch listener would hold them. Not on the hidden
  // device-check page, which can be zoomed to read)
  const noPinch = (e: Event) => {
    if (!document.documentElement.classList.contains('benching')) e.preventDefault();
  };
  for (const type of ['gesturestart', 'gesturechange']) window.addEventListener(type, noPinch, { passive: false });
  window.addEventListener(
    'keydown',
    (e) => {
      // (typing in a box — a name, a password, a room code — is the phone's own keyboard, not a real one)
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Space', 'KeyA', 'KeyD', 'KeyW', 'KeyF', 'KeyJ', 'ShiftLeft', 'ShiftRight', 'Enter'].includes(e.code)) setTouchMode(false);
    },
    { capture: true },
  );
}

export const touchSource: InputSource = {
  id: 'touch',
  kind: 'touch',
  label: 'Touch',
  hint: 'Left thumb: drag to walk, drag far to run · Right thumb: jump & fire',
  poll: () => {
    const s = { ...touchState };
    for (const k of letGo) s[k] = false;
    letGo.clear();
    return s;
  },
  connected: () => true,
};
