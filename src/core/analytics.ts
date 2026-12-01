import type Phaser from 'phaser';
import { VERSION } from '../version';
import { LIGHT } from './light';

/**
 * Anonymous play analytics (PostHog, shared with Tee Party: every event carries `game: 'puffy'`).
 * The sender is the little script at the top of index.html (`window.PFA`): an event here is only a
 * push onto a list, which goes out every 15 s from a worker, or as a beacon when the page is hidden.
 * Nothing here runs in the game's frame loop: only on a level's start and end, a boss, a battle, the
 * start screen. Off for `?noan`, test browsers and localhost (see index.html).
 *
 * Events (beside the page's own app_open / app_hide / app_back):
 * - game_ready { boot_ms }: the loading screen's gone, the start screen's usable;
 * - level_start { level, hero, players, from: 'start' | 'checkpoint' };
 * - boss_start { level, boss, practice }: the level's boss (after its goal), or one from the Bosses menu;
 * - level_end { level, result: 'win' | 'lose', stage: 'level' | 'boss', secs, faints, ...score };
 * - boss_end { level, boss, result, secs }: a boss from the Bosses menu (practice);
 * - level_quit { level, stage, secs, faints }: left mid-level or mid-boss (the pause menu's Home);
 * - battle_start / battle_end { secs }: the online battle.
 * And `app_hide` says where the player was: `phase`, `level`, `secs_in_level` (see PFA.st).
 */

type Props = Record<string, unknown>;
type Pfa = { on: boolean; ev(name: string, props?: Props): void; set(p: Props): void; st?: () => Props | null };
const pfa = (): Pfa | null => {
  const a = (window as unknown as { PFA?: Pfa }).PFA;
  return a && a.on ? a : null;
};

/** Send one event (no-op where analytics is off). */
export function track(name: string, props?: Props) {
  try {
    pfa()?.ev(name, props);
  } catch {
    /* never in the game's way */
  }
}

const BOSS_NAMES: Record<string, string> = { Hoops: 'basketball', Wrestle: 'wrestling', Fishing: 'fishing' };

/** What's being played now (null: the start screen and its menus). */
let run: {
  kind: 'level' | 'boss' | 'battle';
  level: number;
  boss?: string;
  practice?: boolean;
  /** The run's start, and this stage's (a level's boss). */
  t0: number;
  stageT0: number;
  faints: number;
} | null = null;
const secs = (t: number) => Math.round((Date.now() - t) / 1000);

export function installAnalytics(game: Phaser.Game) {
  const a = pfa();
  if (!a) return;
  a.set({ build: VERSION, mode: LIGHT ? 'light' : 'full' });
  a.st = () => {
    try {
      if (!run) return { phase: 'menu' };
      return { phase: run.kind === 'battle' ? 'battle' : 'playing', level: run.level, stage: run.kind, secs_in_level: secs(run.t0) };
    } catch {
      return null;
    }
  };

  const ev = game.events;
  ev.once('assets-ready', () => {
    track('game_ready', { boot_ms: Math.round(performance.now()) });
    hook();
  });

  // a level: a fresh start (Play, Next, Try again), or back at a checkpoint after a faint
  ev.on('game-start', (s: Phaser.Scene, info: { fresh: boolean; atStart: boolean }) => {
    const d = (s.sys.settings.data ?? {}) as { level?: number; session?: { players?: { characterId?: string }[] } };
    const level = d.level ?? 1;
    // (a faint's restart; or a boss lost with lives left: back to the level's last checkpoint)
    if (!info.fresh || (run && !run.practice && run.kind !== 'battle' && run.level === level)) {
      if (run && run.kind !== 'battle') {
        run.faints++;
        if (run.kind === 'boss') run.kind = 'level', run.stageT0 = Date.now();
      }
      return;
    }
    quit();
    const now = Date.now();
    run = { kind: 'level', level, t0: now, stageT0: now, faints: 0 };
    track('level_start', { level, hero: d.session?.players?.[0]?.characterId ?? null, players: d.session?.players?.length ?? 1, from: info.atStart ? 'start' : 'checkpoint' });
  });

  // a boss: after its level's goal (the same run), or straight from the Bosses menu (practice)
  const bossStart = (key: string) => (s: Phaser.Scene) => {
    const d = (s.sys.settings.data ?? {}) as { level?: number; result?: { practice?: boolean } };
    const level = d.level ?? 1;
    const practice = !!d.result?.practice;
    const boss = BOSS_NAMES[key];
    const now = Date.now();
    // (the same boss again, a life lost — wrestling starts the match over)
    if (run && run.kind === 'boss' && run.boss === boss && run.level === level && !!run.practice === practice) {
      if (!practice) run.faints++;
      return;
    }
    if (!practice && run && run.kind === 'level' && run.level === level) {
      run.kind = 'boss';
      run.boss = boss;
      run.stageT0 = now;
    } else {
      quit();
      run = { kind: 'boss', level, boss, practice, t0: now, stageT0: now, faints: 0 };
    }
    track('boss_start', { level, boss, practice, level_secs: practice ? null : secs(run.t0) });
  };
  ev.on('hoops-start', bossStart('Hoops'));
  ev.on('wrestle-start', bossStart('Wrestle'));
  ev.on('fishing-start', bossStart('Fishing'));

  const end = (result: 'win' | 'lose', r?: Props) => {
    if (!run || run.kind === 'battle') return;
    const was = run;
    run = null;
    if (was.practice) return track('boss_end', { level: was.level, boss: was.boss, result, secs: secs(was.t0) });
    const score = r ? { aura: r.aura, popped: r.popped, giants: r.giants, rootbeer: r.rootbeer, lives: r.lives, score: r.hoops } : {};
    track('level_end', { level: was.level, result, stage: was.kind, boss: was.boss ?? null, secs: secs(was.t0), stage_secs: secs(was.stageT0), faints: was.faints, ...score });
  };
  ev.on('level-complete', (r: Props) => end('win', r));
  ev.on('boss-lost', (r: Props) => end('lose', r));
  ev.on('game-over', () => end('lose'));

  // back on the start screen with a run still open: they left it
  function quit() {
    if (!run) return;
    const was = run;
    run = null;
    if (was.kind === 'battle') return track('battle_end', { secs: secs(was.t0) });
    track('level_quit', { level: was.level, stage: was.kind, boss: was.boss ?? null, practice: !!was.practice, secs: secs(was.t0), faints: was.faints });
  }
  // (on the loading screen's end: every scene's made by then, and nothing's been played yet)
  function hook() {
    game.scene.getScene('Menu')?.sys.events.on('start', quit);
    const battle = game.scene.getScene('Battle');
    battle?.sys.events.on('start', () => {
      // (not the arena shown behind the battle menus while waiting: only a battle you're in)
      if ((battle.sys.settings.data as { spectate?: boolean } | undefined)?.spectate) return;
      quit();
      const now = Date.now();
      run = { kind: 'battle', level: 0, t0: now, stageT0: now, faints: 0 };
      track('battle_start');
    });
    battle?.sys.events.on('shutdown', () => {
      if (run?.kind === 'battle') quit();
    });
  }
}
