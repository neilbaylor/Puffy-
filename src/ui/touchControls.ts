import { pressAgain, touchState } from '../input/touch';
import { setControlsProbe } from '../core/inputTrace';

/**
 * On-screen controls for phones and tablets.
 *
 *   Left thumb:  a stick that appears where you touch (bottom-left area).
 *                It stays put — it never slides after your thumb. Most of the
 *                circle walks; only the outer ring runs (you feel a buzz).
 *   Right thumb: JUMP (big) and FIRE. Near-misses still count: a tap lands on
 *                whichever button is closest.
 *
 * Sizes scale with the screen so they suit both phones and tablets.
 */
// Fractions of the stick radius. Walking covers a wide band (0.14 → 0.86);
// you only run when you push the knob out into the outer ring.
const WALK_AT = 0.14;
const RUN_AT = 0.86;

export class TouchControls {
  readonly root: HTMLDivElement;
  private zone: HTMLDivElement;
  private base: HTMLDivElement;
  private knob: HTMLDivElement;
  private jumpBtn: HTMLDivElement;
  private fireBtn: HTMLDivElement;
  private bombBtn: HTMLDivElement;
  private stickId: number | null = null;
  private origin = { x: 0, y: 0 };
  private radius = 56;
  private buttonPointers = new Map<number, { x: number; y: number }>();

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'touch';
    this.root.innerHTML = `
      <div class="touch-left">
        <div class="stick-ghost" aria-hidden="true"><span>move</span></div>
        <div class="stick-base"><div class="stick-run-ring"></div><div class="stick-knob"></div></div>
      </div>
      <div class="touch-right">
        <div class="tbtn tbtn-bomb" aria-label="Bomb" hidden><span>BOMB</span><b>0</b></div>
        <div class="tbtn tbtn-fire" aria-label="Fire"><span>FIRE</span></div>
        <div class="tbtn tbtn-jump" aria-label="Jump"><span>JUMP</span></div>
      </div>`;
    parent.appendChild(this.root);
    const q = <T extends HTMLElement>(s: string) => this.root.querySelector(s) as T;
    this.zone = q('.touch-left');
    this.base = q('.stick-base');
    this.knob = q('.stick-knob');
    this.jumpBtn = q('.tbtn-jump');
    this.fireBtn = q('.tbtn-fire');
    this.bombBtn = q('.tbtn-bomb');

    const zone = this.zone;
    // (the only finger on the screen: any finger the stick or the buttons still hold is long gone, its
    // lifting never told — iOS sometimes doesn't, when the system cuts a touch short — and would leave
    // the stick deaf, or JUMP held (so never pressed again), till the game was paused)
    const fresh = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && e.isPrimary && (this.stickId !== null || this.buttonPointers.size)) this.release();
    };
    zone.addEventListener('pointerdown', (e) => {
      fresh(e);
      // (a finger already on the stick: two thumbs can't both be on it, so that one's long gone even
      // where iOS still counts it on the screen (then this one's not the first finger) — this one has it)
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {
        /* (no matter: its moves still come here) */
      }
      this.stickId = e.pointerId;
      this.radius = this.base.getBoundingClientRect().width / 2 || 56;
      // keep the whole stick on screen
      const r = zone.getBoundingClientRect();
      const R = this.radius;
      this.origin = {
        x: Math.min(Math.max(e.clientX, r.left + R + 6), r.right - R - 6),
        y: Math.min(Math.max(e.clientY, r.top + R + 6), r.bottom - R - 6),
      };
      this.base.style.left = `${this.origin.x - r.left}px`;
      this.base.style.top = `${this.origin.y - r.top}px`;
      this.root.classList.add('stick-active');
      this.moveStick(e.clientX, e.clientY);
      e.preventDefault();
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.stickId) this.moveStick(e.clientX, e.clientY);
    });
    const endStick = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      this.stickId = null;
      touchState.left = touchState.right = touchState.run = false;
      this.knob.style.transform = 'translate(-50%, -50%)';
      this.root.classList.remove('stick-active', 'running');
    };
    zone.addEventListener('pointerup', endStick);
    zone.addEventListener('pointercancel', endStick);
    zone.addEventListener('lostpointercapture', endStick);

    const right = q<HTMLDivElement>('.touch-right');
    // (the buttons' centres: measured as a finger goes down — and again after the screen's resized —
    // not on every move: measuring the page while the stick's knob has just moved made the browser
    // lay it all out again, there and then, on each move)
    addEventListener('resize', () => (this.centres = null));
    right.addEventListener('pointerdown', (e) => {
      this.centres = null;
      fresh(e);
      try {
        right.setPointerCapture(e.pointerId);
      } catch {
        /* (no matter: its moves still come here) */
      }
      // (another finger on the button this one's on: two can't press one button, so that one's long
      // gone, its lifting never told — else JUMP stays held and this press is never a press)
      const at = this.buttonAt({ x: e.clientX, y: e.clientY });
      if (at)
        for (const [id, q] of this.buttonPointers)
          if (id !== e.pointerId && this.buttonAt(q) === at) {
            this.buttonPointers.delete(id);
            pressAgain(at);
          }
      this.buttonPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.updateButtons(true);
      e.preventDefault();
    });
    right.addEventListener('pointermove', (e) => {
      if (!this.buttonPointers.has(e.pointerId)) return;
      this.buttonPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.updateButtons(false);
    });
    const endBtn = (e: PointerEvent) => {
      this.buttonPointers.delete(e.pointerId);
      this.updateButtons(false);
    };
    right.addEventListener('pointerup', endBtn);
    right.addEventListener('pointercancel', endBtn);
    right.addEventListener('lostpointercapture', endBtn);

    // (and once no finger's on the screen at all, whatever they still hold is let go — see fresh)
    const allUp = (e: TouchEvent) => {
      if (e.touches.length || (this.stickId === null && !this.buttonPointers.size)) return;
      this.release();
    };
    addEventListener('touchend', allUp, { capture: true, passive: true });
    addEventListener('touchcancel', allUp, { capture: true, passive: true });
    addEventListener('blur', () => this.release());

    // (the page never scrolls or zooms from game touches: touch-action none on the controls and the
    // page, see style.css — not a listener that may cancel each touch, which makes iOS hold every
    // touch until the game's code has answered it)
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    this.hide();
    // (what they hold, for the testers' recordings: see core/inputTrace)
    setControlsProbe(() => {
      const held = [touchState.left && 'L', touchState.right && 'R', touchState.run && 'run', touchState.jump && 'J', touchState.fire && 'F'].filter(Boolean).join('');
      const look = this.root.hidden ? ' hidden' : this.root.classList.contains('pre') ? ' pre' : '';
      return `stick ${this.stickId ?? '-'} buttons ${[...this.buttonPointers.keys()].join(',') || '-'} held ${held || '-'}${look}`;
    });
  }

  private moveStick(x: number, y: number) {
    const R = this.radius;
    const dx = x - this.origin.x;
    const dy = y - this.origin.y;
    // the knob is clamped to the ring; the base itself never moves
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, R / len);
    this.knob.style.transform = `translate(calc(-50% + ${dx * k}px), calc(-50% + ${dy * k}px))`;
    const fx = dx / R; // horizontal push as a fraction of the radius (can exceed 1)
    touchState.left = fx < -WALK_AT;
    touchState.right = fx > WALK_AT;
    const run = Math.abs(fx) >= RUN_AT;
    if (run && !touchState.run) navigator.vibrate?.(12);
    touchState.run = run;
    this.root.classList.toggle('running', run);
  }

  private centres: { j: { x: number; y: number; r: number }; f: { x: number; y: number; r: number }; bb: { x: number; y: number; r: number } | null } | null = null;

  /** The button a finger at `p` presses, if any (near-misses press the closest one). */
  private buttonAt(p: { x: number; y: number }): 'jump' | 'fire' | 'bomb' | null {
    const centre = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2 };
    };
    const { j, f, bb } = (this.centres ??= {
      j: centre(this.jumpBtn),
      f: this.fireBtn.hidden ? { x: -1e9, y: -1e9, r: 1 } : centre(this.fireBtn),
      bb: this.bombBtn.hidden ? null : centre(this.bombBtn),
    });
    const dj = Math.hypot(p.x - j.x, p.y - j.y) / j.r;
    const df = Math.hypot(p.x - f.x, p.y - f.y) / f.r;
    const db = bb ? Math.hypot(p.x - bb.x, p.y - bb.y) / bb.r : Infinity;
    if (Math.min(dj, df, db) > 2.1) return null; // generous: near-misses still press the closest button
    if (db < dj && db < df) return 'bomb';
    return dj <= df ? 'jump' : 'fire';
  }

  private updateButtons(pressed: boolean) {
    let jump = false;
    let fire = false;
    let bomb = false;
    for (const p of this.buttonPointers.values()) {
      const b = this.buttonAt(p);
      if (b === 'bomb') bomb = true;
      else if (b === 'jump') jump = true;
      else if (b === 'fire') fire = true;
    }
    if (pressed && ((jump && !touchState.jump) || (fire && !touchState.fire) || (bomb && !touchState.bomb))) navigator.vibrate?.(8);
    touchState.jump = jump;
    touchState.fire = fire;
    touchState.bomb = bomb;
    this.jumpBtn.classList.toggle('down', jump);
    this.fireBtn.classList.toggle('down', fire);
    this.bombBtn.classList.toggle('down', bomb);
  }

  show() {
    this.root.hidden = false;
    this.root.classList.remove('pre');
  }

  /** Laid out and drawn, but not seen and not touchable yet (shown at the end of a level's fly-over: see UI's prepHud). */
  showPre() {
    this.root.hidden = false;
    this.root.classList.add('pre');
  }

  /** The FIRE button shown or not. */
  setFire(on: boolean) {
    this.fireBtn.hidden = !on;
    if (!on) touchState.fire = false;
    if (on) this.setChair(false);
  }

  /** In Queen Plop's ring, holding the folding chair: the FIRE button swings it instead. */
  setChair(on: boolean) {
    this.fireBtn.classList.toggle('chair', on);
    this.fireBtn.setAttribute('aria-label', on ? 'Swing the chair' : 'Fire');
    this.fireBtn.querySelector('span')!.textContent = on ? 'CHAIR' : 'FIRE';
  }

  /** Online battles: the BOMB button shows (with how many) once you've picked some up. */
  setBombs(n: number) {
    const show = n > 0;
    if (this.bombBtn.hidden === show) this.bombBtn.hidden = !show;
    const b = this.bombBtn.querySelector('b')!;
    if (b.textContent !== String(n)) b.textContent = String(n);
    if (!show) touchState.bomb = false;
  }

  hide() {
    this.root.hidden = true;
    this.reset();
  }

  /** Every finger let go: the stick back in the middle, no button held. */
  private release() {
    this.stickId = null;
    this.knob.style.transform = 'translate(-50%, -50%)';
    this.buttonPointers.clear();
    this.reset();
  }

  reset() {
    this.stickId = null;
    this.buttonPointers.clear();
    touchState.left = touchState.right = touchState.run = touchState.jump = touchState.fire = touchState.bomb = false;
    this.root.classList.remove('stick-active', 'running');
    this.jumpBtn.classList.remove('down');
    this.fireBtn.classList.remove('down');
    this.bombBtn.classList.remove('down');
  }
}
