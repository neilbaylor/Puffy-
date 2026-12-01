import Phaser from 'phaser';
import { installInput } from './input/devices';
import { BootScene } from './scenes/BootScene';
import { GameScene } from './scenes/GameScene';
import { MenuScene } from './scenes/MenuScene';
import { HoopsScene } from './scenes/HoopsScene';
import { BattleScene } from './scenes/BattleScene';
import { WrestleScene } from './scenes/WrestleScene';
import { FishingScene } from './scenes/FishingScene';
import { UI } from './ui/ui';
// (offline play: set up once the start screen is up)
import './core/offline';
import { BENCH, LIGHT, LIGHT_AUTO, LIGHT_KEY } from './core/light';
import { diag, showDiag } from './core/diag';
import { trackBossArt } from './gfx/textures';
import { refreshMs } from './core/refresh';
import { gateFrames, setHomeFrames } from './core/frames';
import { trimRenderTargets } from './core/renderTargets';
import { fixArcadeGroupWalk } from './core/physicsFix';
import { installUprightUploads } from './core/uprightUploads';
import { skipClearCameraFills } from './core/fadeFix';
import { roundTextureIds } from './core/texIdFix';
import { warmBatchShaders } from './core/shaderWarm';
import { freeSwappedRenderTextures } from './core/dynamicTextureFix';
import { installPlayLog, playFlush } from './core/playLog';
import { installAnalytics } from './core/analytics';

// (before any scene: see physicsFix)
fixArcadeGroupWalk();
installUprightUploads();
freeSwappedRenderTextures();
skipClearCameraFills();

installInput();

/**
 * The canvas is sized to the window in *device* pixels (capped at 2x) and
 * shown at CSS size via `zoom`, so everything stays sharp on phones.
 * Each scene then zooms its camera so exactly VIEW_H world pixels are visible
 * vertically; the visible width follows the screen's aspect ratio.
 */
// Cap the render resolution: full 1.5x on phones, 1.375x on big tablet screens (halfway to light mode's 1x:
// was 2x and 1.75x; keeps phones and Android tablets smooth);
// light mode (older devices: see core/light) draws at 1x everywhere.
const resCap = LIGHT ? 1 : 0;
// The start screen always draws at no more than 1.25x: its scenery is soft (a little less sharpness
// doesn't show; the title and buttons are page elements, always sharp) and it keeps Part switching
// smooth on every device. Gameplay draws at full sharpness again.
const HOME_RES = 1.25;
let home = true;

/**
 * If something goes wrong while loading, say so on the loading screen (instead of it just
 * stopping), with the browser's message: something to go on when it happens on a device we
 * can't test on.
 */
// (light mode: the page knows too, for its still titles — see style.css)
if (LIGHT) document.documentElement.classList.add('light');

function bootTrouble(msg: string) {
  const boot = document.getElementById('boot');
  if (!boot) return;
  let el = boot.querySelector<HTMLElement>('.boot-error');
  if (!el) {
    el = document.createElement('div');
    el.className = 'boot-error';
    boot.querySelector('.boot-in')?.appendChild(el);
  }
  el.textContent = `Oops, loading hit a problem: ${msg}`.slice(0, 300);
}
window.addEventListener('error', (e) => bootTrouble(e.message || String(e.error)));
window.addEventListener('unhandledrejection', (e) => bootTrouble(String((e.reason as Error)?.message ?? e.reason)));
/**
 * The size of the page. Opened from the iOS home screen in landscape, the page is sometimes told it's
 * shorter than the screen — by the status bar's height, or more (up to a sixth of it on an iPhone with
 * the Dynamic Island) — and no resize ever comes: the game was drawn that much short, with a band of
 * the page's blue under it. A home-screen app on an iPhone always fills the whole screen, so there
 * it's simply the screen's size (the right way round); on an iPad (which can share the screen) only
 * when it's as wide as the screen and a little short. The page's own boxes are stretched to match
 * (and let go again if iOS puts it right).
 */
const iosApp = (navigator as Navigator & { standalone?: boolean }).standalone === true;
const iPhone = /iPhone|iPod/.test(navigator.userAgent);
let tallFix = -1;
function viewSize() {
  let w = window.innerWidth;
  let h = window.innerHeight;
  const told = `${w}×${h} (screen ${screen.width}×${screen.height}${iosApp ? ', home-screen app' : ''})`;
  if (iosApp) {
    const long = Math.max(screen.width, screen.height);
    const short = Math.min(screen.width, screen.height);
    const sw = w > h ? long : short;
    const sh = w > h ? short : long;
    if (iPhone) {
      w = sw;
      h = sh;
    } else if (Math.abs(w - sw) <= 2 && h < sh && sh - h <= 120) h = sh;
    const fix = h > window.innerHeight ? h : 0;
    if (fix !== tallFix) {
      tallFix = fix;
      const px = fix ? `${fix}px` : '';
      document.documentElement.style.height = px;
      document.body.style.height = px;
      for (const id of ['game', 'ui']) {
        const el = document.getElementById(id);
        if (el) {
          el.style.height = px;
          el.style.bottom = fix ? 'auto' : '';
        }
      }
    }
  }
  diag.view = `told ${told} · using ${w}×${h}`;
  return { w, h };
}
const dpr = () => {
  const { w: vw, h: vh } = viewSize();
  const big = Math.min(vw, vh) >= 700;
  let r = Math.min(window.devicePixelRatio || 1, big ? 1.375 : 1.5);
  if (resCap) r = Math.min(r, resCap);
  return home ? Math.min(r, HOME_RES) : r;
};
const size = () => {
  const { w, h } = viewSize();
  const r = dpr();
  return { w: Math.max(1, Math.round(w * r)), h: Math.max(1, Math.round(h * r)) };
};

/**
 * Frame rate: everything runs at 60 fps, the rate the game is tuned for and
 * the rate physics steps at. Most phones refresh at 60Hz anyway; on 120Hz
 * screens we measure the refresh rate first (core/refresh) and draw on every 2nd refresh,
 * so motion stays perfectly even (and saves battery).
 */
/**
 * Pictures are drawn in runs, and Phaser can put pictures from up to 16 different textures in one
 * run: each pixel then works out which of them it's from, comparing its texture's number with
 * each in turn, so the more textures in a run, the dearer every pixel of it. Phaser already keeps
 * to one texture a run on phones and tablets it recognises (its `autoMobileTextures`: "can help
 * performance on some devices"), but not on anything that says it's a computer — and Android
 * tablets' Chrome asks for the desktop version of sites by default, so says just that. Here it's
 * one texture a run everywhere: a few more runs a frame (~10 → ~30, nothing for the processor),
 * each pixel cheaper. Measured with the software graphics chip of the test browser: a still
 * frame −15..25% in every scene, both modes. The picture is the same.
 */
function oneTexturePerBatch(game: Phaser.Game) {
  const nodes = (game.renderer as unknown as { renderNodes?: { setMaxParallelTextureUnits?(n: number): void } }).renderNodes;
  nodes?.setMaxParallelTextureUnits?.(1);
}

/**
 * The WebGL context, made here rather than by Phaser: its settings, but no depth or stencil buffer.
 * Phaser asks for both; nothing here uses them (no depth testing in 2D, and the stencil is only for
 * geometry masks: there are none), and the screen-sized buffer they share — four samples a pixel
 * with antialiasing, ~21 MB at 2x on a phone — was kept and cleared every frame for nothing.
 * Null where WebGL can't be had: Phaser then picks its canvas renderer as before.
 */
function makeGl(): { canvas: HTMLCanvasElement; context: WebGLRenderingContext } | null {
  try {
    const canvas = document.createElement('canvas');
    const attrs: WebGLContextAttributes = {
      alpha: false,
      desynchronized: false,
      depth: false,
      stencil: false,
      // (no smoothing of the screen's edges, in either mode: it keeps four samples of every pixel of
      // the screen, and works them all each frame. The art's own pictures have soft edges of their
      // own; the shapes drawn as the game goes — ropes, nets, fishing lines, rings, shadows — are
      // drawn with soft edges of their own too, see gfx/softShapes (not in light mode, where
      // plain hard-edged shapes measured faster). Only plain rectangles are still shapes with hard
      // edges, and they're square to the screen)
      antialias: false,
      premultipliedAlpha: true,
      failIfMajorPerformanceCaveat: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    };
    const context = (canvas.getContext('webgl', attrs) ?? canvas.getContext('experimental-webgl', attrs)) as WebGLRenderingContext | null;
    if (context) roundTextureIds(context);
    return context && !context.isContextLost() ? { canvas, context } : null;
  } catch {
    return null;
  }
}

function start(refreshMs: number) {
  const { w, h } = size();
  const gl = makeGl();
  const game = new Phaser.Game({
    // WebGL (on our own context), with Canvas fallback
    // (Phaser types `context` as a 2D one; it takes a WebGL one for the WebGL renderer)
    ...(gl ? { type: Phaser.WEBGL, canvas: gl.canvas, context: gl.context as unknown as CanvasRenderingContext2D } : { type: Phaser.AUTO }),
    parent: 'game',
    backgroundColor: '#8fd3ff',
    width: w,
    height: h,
    scale: { mode: Phaser.Scale.NONE, zoom: 1 / dpr() },
    // (stencil off: Phaser 4 otherwise gives every drawing surface it makes — the basketball arena's
    // darkness, 1600 × 900, the jumbotrons' rays — a stencil buffer the size of it, used only by its
    // Stencil objects, which nothing here has; the screen itself has none, see makeGl)
    render: { antialias: true, pixelArt: false, roundPixels: false, powerPreference: 'high-performance', stencil: false },
    // (no pre-effects — glow, shadow… on a sprite — anywhere: without them Phaser doesn't keep their
    // dozens of drawing surfaces on the graphics chip; see also trimRenderTargets)
    // (Phaser's own input off: the game reads touches, keys and gamepads itself — ui/touchControls,
    // input/keyboard, input/gamepad. Phaser's touch input listened to every touch on the page with
    // listeners that may cancel them, so iOS held each touch until the game's code had answered it;
    // nothing used what it gathered)
    input: { keyboard: false, mouse: false, touch: false, gamepad: false, windowEvents: false },
    // (no tree of moving bodies: Phaser rebuilt it from every body on every physics step, a few
    // times a frame on a slow phone, to speed up checks among a few dozen bodies that mostly sit
    // still — nuggies, sleeping bad guys. Checking each one directly finds the same overlaps,
    // for a fraction of the cost. Nothing here searches the tree: no overlapRect / overlapCirc.)
    physics: { default: 'arcade', arcade: { gravity: { x: 0, y: 1600 }, debug: false, useTree: false } },
    fps: { target: 60, smoothStep: true },
    // (Phaser's own sound system isn't used: the music and sound effects have their own audio
    // context, see core/sfx. Without this it made a second one at start-up, for nothing.)
    audio: { noAudio: true },
    scene: [BootScene, MenuScene, GameScene, HoopsScene, BattleScene, WrestleScene, FishingScene],
  });

  // (every other screen frame on 120 / 144 Hz screens: see core/frames)
  gateFrames(game, refreshMs);
  // (the start screen's up first)
  setHomeFrames(LIGHT ? 0 : 30);

  const resize = () => {
    const s = size();
    const z = 1 / dpr();
    if (s.w === game.scale.width && s.h === game.scale.height && z === game.scale.zoom) return;
    game.scale.resize(s.w, s.h);
    game.scale.setZoom(z);
  };
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));
  // (iOS can put the page's size right later without saying so: look again a few times after
  // opening and on coming back — resizing to the same size does nothing)
  if (iosApp) {
    for (const ms of [300, 1000, 2500]) setTimeout(resize, ms);
    window.addEventListener('pageshow', () => setTimeout(resize, 100));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') setTimeout(resize, 100);
    });
  }

  // start screen on → its lower resolution; off (Play, a boss, Battle) → gameplay's. (Clicking
  // Play stops the start screen straight away, before the next scene is built, so the switch costs
  // nothing extra on screen.)
  const setHome = (on: boolean) => {
    if (home === on) return;
    home = on;
    resize();
    // (and in full mode it runs 30 frames a second: its scenery glides slowly — see core/frames)
    setHomeFrames(on && !LIGHT ? 30 : 0);
  };
  game.events.once(Phaser.Core.Events.READY, () => {
    const g = (game.renderer as unknown as { gl?: WebGLRenderingContext }).gl;
    diag.smooth = g ? `${g.getContextAttributes()?.antialias ? 'on' : 'off'} (${g.getParameter(g.SAMPLES)} samples)` : 'canvas';
    diag.seenAs = game.device.os.desktop ? 'computer' : 'phone/tablet';
    oneTexturePerBatch(game);
    warmBatchShaders(game);
    trimRenderTargets(game);
    trackBossArt(game);
    const ev = game.scene.getScene('Menu').events;
    ev.on(Phaser.Scenes.Events.START, () => setHome(true));
    ev.on(Phaser.Scenes.Events.SHUTDOWN, () => setHome(false));
  });

  diag.refresh = `${Math.round(1000 / refreshMs)} Hz${refreshMs > 28 ? ' (30 fps cap)' : ''}`;
  showDiag();
  (window as unknown as { __res: () => unknown }).__res = () => ({ dpr: dpr(), cap: resCap, home, renderer: game.renderer.type === Phaser.WEBGL ? 'WebGL' : 'Canvas' });

  new UI(game);
  // the graphics chip gave up (out of memory, usually): switch this device to light mode (until the
  // next version). But not when it happened in the background: phones and tablets take the graphics
  // away from an app that's been put aside for a while, memory or not — then the game just starts
  // again, as it was, once it's back on screen.
  let shownAt = document.hidden ? 0 : performance.now();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) shownAt = performance.now();
  });
  game.canvas.addEventListener('webglcontextlost', () => {
    // (in the background, or within a moment of coming back: the loss belongs to the background)
    const background = document.hidden || performance.now() - shownAt < 2000;
    if (background) {
      const again = () => {
        if (document.hidden) return;
        document.removeEventListener('visibilitychange', again);
        location.reload();
      };
      document.addEventListener('visibilitychange', again);
      again();
      return;
    }
    // (not on the ?bench page: checking a device doesn't change its mode — it starts again quietly, below)
    if (!LIGHT && !BENCH) {
      const note = document.createElement('div');
      note.className = 'gl-lost';
      // the first time: switch this device to light mode (until the next version) and start again
      try {
        localStorage.setItem(LIGHT_KEY, LIGHT_AUTO);
      } catch {
        /* private mode */
      }
      note.textContent = 'Switching to light mode for this device…';
      document.body.appendChild(note);
      setTimeout(() => location.reload(), 900);
      return;
    }
    // already in light mode: start again quietly, so every picture is drawn afresh (left to Phaser,
    // the ones whose pixels were let go after upload would come back blank). Not again within a
    // minute: a device losing its graphics over and over isn't sent round a loop of restarts.
    try {
      const last = Number(sessionStorage.getItem('puffy.glReload') ?? 0);
      if (Date.now() - last < 60000) return;
      sessionStorage.setItem('puffy.glReload', String(Date.now()));
    } catch {
      return;
    }
    setTimeout(() => location.reload(), 300);
  });

  // handy for debugging from the console
  (window as unknown as { game: Phaser.Game; refreshHz: number }).game = game;
  (window as unknown as { refreshHz: number }).refreshHz = Math.round(1000 / refreshMs);
  // (anonymous play analytics: levels started, finished and left — see core/analytics and index.html)
  installAnalytics(game);
  // (a tester's level recording the last visit didn't get to send: now, once the start's settled — core/playLog)
  setTimeout(() => void playFlush().catch(() => {}), 8000);
  // (the testers' recorder of how levels, bosses and battles play: core/playLog)
  if (game.isBooted && game.renderer) installPlayLog(game);
  else game.events.once('ready', () => installPlayLog(game));
}

void refreshMs.then(start);

// What the hidden ?bench page (src/bench) reads from the game once it's started it: taken from here
// so none of the game's code is copied into the page's own file (or split out of this one).
export { LIGHT } from './core/light';
export { diag } from './core/diag';
export { VERSION } from './version';
export { stopMusic } from './core/music';
export { BG_LAYERS } from './gfx/textures';
export { DEFAULT_PALETTE, drawFarLayer, drawHillsLayer, drawNearLayer } from './gfx/world';
