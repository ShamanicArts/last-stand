// `lab autowave`: Auto quality never switches a level mid-fight (src/core/quality.ts, `inFight`; from the owner: "we
// should never change quality mid-fight"). A contributor's Forest test saw Auto step between levels mid-fight and the
// engine ask for some 52 pipelines on the spot. A run is started with Auto settled on High, its wave let come, and
// then, the wave being fought, the lab's frames made slow (`SLOW_MS` each, a GPU as slow: its times handed to Auto as
// the engine's clock hands them) until Auto decides a step. The level must stay High through the wave, the step held
// (`autoHeld`), and come once the wave is won, at the choice after it. The state it measures is checked to have
// happened: a wave fought, Auto's step decided, the wave won. Then Auto's trial of the level above, begun in the
// village, must end at the level it left as a run begins, never carried into the fight. `--canary` lets Auto switch
// any time, as it did before (`__autoAnyTime`, a dev build's): the level then switches mid-wave and the trial goes on
// into the fight, both of which must be caught. On a commit from before the hold (an A/B's main) the measure fails as
// its canary does.
import type { Fixture, Lab, Report } from './lab';
import { G } from '../../../src/state';
import * as quality from '../../../src/core/quality';
import { readCookie, removeCookie, writeCookie } from '../../../src/core/cookies';
import type { QualityLevel } from '../../../src/data/quality';

declare global {
  interface Window {
    /** Auto let switch mid-fight (a dev build's canary): absent on a commit from before the hold */
    __autoAnyTime?: (on: boolean) => void;
  }
}

export interface AutoWaveOptions {
  fixture: Fixture;
  /** Auto let switch any time, as before the hold: a switch mid-wave must be caught */
  canary: boolean;
}

/** the cookies Auto keeps (core/quality.ts): its level, its missed trial, the best frame rate the device shows */
const COOKIES = ['last-stand-quality-auto', 'last-stand-quality-trial', 'last-stand-quality-best'];
/** a slow frame's time and its GPU's (ms): 10 frames a second, far under any target */
const SLOW_MS = 100;
/** the GPU times handed to Auto a frame, so the window's middle is the slow GPU's whatever the engine's clock adds */
const GPU_TIMES_A_FRAME = 3;
/** the most slow frames before Auto must have decided (its settle, 2 s, and a quick window, 1 s, are 30) */
const SLOW_MOST = 120;
/** the frames after Auto decided, still slow, that must leave the level as it was */
const SLOW_AFTER = 30;
/** the most frames a step of the run's may take (the countdown, the wave cleared) */
const WAIT = 600;
/** the most frames after the wave is won before the held step must have come */
const AFTER_WON_MOST = 10;

/** the level a fight held, read where the commit has the hold (an A/B's main hasn't) */
const heldLevel = (): QualityLevel | null => ('autoHeld' in quality ? quality.autoHeld() : null);

/** Whether a wave is fought (its countdown too): Auto may switch nothing then. */
const fighting = (): boolean => G.run?.phase === 'countdown' || G.run?.phase === 'fighting';

/** Every foe of the wave killed, and none left to come: it's won at its next frames. */
function winTheWave(): void {
  const run = G.run!;
  run.queue = [];
  run.boss = null;
  for (const foe of G.enemies) if (foe.alive && !foe.ally) foe.die();
}

/** the level Auto settled on for the trial part, and the GPU's time a frame there (ms): room for the level above */
const TRIAL_FROM: QualityLevel = 'medium';
const FAST_GPU_MS = 2;
/** the most frames in the village before Auto tries the level above (its settle and a window read first) */
const TRIAL_MOST = 600;

/**
 * Auto's trial of the level above, begun in the village and still under way as a run begins: the run's fight must
 * start back at the level the trial left (`autoRunBegins`), never judge the trial in it, and switch nothing while the
 * wave is fought. On a commit from before, the trial goes on into the fight.
 */
async function trialIntoARun(lab: Lab, options: AutoWaveOptions, lines: string[], problems: string[]): Promise<void> {
  await lab.abandonRun();
  writeCookie(COOKIES[1], '0/0');
  quality.bootAuto(TRIAL_FROM);
  await lab.until(() => {
    quality.noteGpuFrame(FAST_GPU_MS);
    return quality.autoTrying() && quality.qualityLevel() !== TRIAL_FROM;
  }, TRIAL_MOST, 'autowave: Auto never tried the level above in the village');
  const tried = quality.qualityLevel();
  await lab.setup(options.fixture);
  const atStart = quality.qualityLevel();
  lines.push(`a trial of ${tried} from ${TRIAL_FROM} under way as a run began: the fight at ${atStart}`
    + `${quality.autoTrying() ? ', still trying' : ''}`);
  if (atStart !== TRIAL_FROM || quality.autoTrying()) {
    problems.push(`the trial of ${tried} went on into the fight (at ${atStart}): it must end at ${TRIAL_FROM}`);
  }
}

export async function measureAutoWave(lab: Lab, options: AutoWaveOptions): Promise<Report> {
  await lab.setup(options.fixture);
  const clock = window.__labClock;
  const frameMs = clock.frame;
  const setting = quality.qualitySetting();
  const kept = COOKIES.map((name) => readCookie(name));
  const lines: string[] = [];
  const problems: string[] = [];
  try {
    // (the best frame rate known, today's: no read of the lowest level, which a fight leaves for the village)
    const today = Math.floor(Date.now() / 86_400_000);
    writeCookie(COOKIES[2], `${(1000 / frameMs).toFixed(1)}/${today}`);
    quality.setQuality('auto');
    quality.bootAuto('high');
    window.__autoAnyTime?.(options.canary);
    if (options.canary && !window.__autoAnyTime) problems.push('the commit has no __autoAnyTime: no canary to plant');

    lab.letWavesCome();
    const run = G.run!;
    run.timer = 0;
    await lab.until(() => run.phase === 'fighting', WAIT, 'autowave: the countdown never ended');
    await lab.until(() => G.enemies.some((foe) => foe.alive && !foe.ally), WAIT, 'autowave: no foe of the wave came');
    const start = quality.qualityLevel();
    lines.push(`wave ${run.wave} fought at ${start}, ${G.enemies.filter((foe) => foe.alive).length} foes up`);

    // (the slow frames, the wave fought: each level switch while it is, counted)
    clock.frame = SLOW_MS;
    const switched: string[] = [];
    let level = start;
    let decidedAt = -1;
    for (let f = 0; f < SLOW_MOST + SLOW_AFTER && (decidedAt < 0 || f < decidedAt + SLOW_AFTER); f++) {
      for (let i = 0; i < GPU_TIMES_A_FRAME; i++) quality.noteGpuFrame(SLOW_MS);
      await lab.step(1);
      const now = quality.qualityLevel();
      if (now !== level && fighting()) switched.push(`${level} -> ${now} at slow frame ${f + 1}`);
      level = now;
      if (decidedAt < 0 && (heldLevel() !== null || now !== start)) decidedAt = f + 1;
    }
    clock.frame = frameMs;
    const held = heldLevel();
    lines.push(decidedAt < 0
      ? `Auto decided no step in ${SLOW_MOST} slow frames`
      : `Auto decided at slow frame ${decidedAt}: ${held ? `${held}, held` : `switched to ${level}`}`);
    lines.push(`level switches while the wave was fought: ${switched.length ? switched.join('; ') : 'none'}`);
    if (!fighting()) problems.push('the wave ended during the slow frames: nothing measured mid-wave');
    if (decidedAt < 0) problems.push(`Auto decided no step at ${1000 / SLOW_MS} frames a second: nothing measured`);

    // (the wave won: the held step comes at the choice after it)
    await lab.until(() => {
      winTheWave();
      return run.phase === 'cleared';
    }, WAIT, 'autowave: the wave was never won');
    let cameAt = -1;
    for (let f = 1; f <= AFTER_WON_MOST && cameAt < 0; f++) {
      await lab.step(1);
      if (quality.qualityLevel() !== start) cameAt = f;
    }
    lines.push(`after the wave: ${quality.qualityLevel()}${cameAt > 0 ? `, ${cameAt} frames after it was won` : ''}`
      + ` (${run.phase})`);

    if (switched.length) problems.push(`the level switched mid-wave: ${switched.join('; ')}`);
    if (decidedAt > 0 && quality.qualityLevel() === start) {
      problems.push(`the step Auto decided never came after the wave (still ${start})`);
    }
    await trialIntoARun(lab, options, lines, problems);
  } finally {
    clock.frame = frameMs;
    window.__autoAnyTime?.(false);
    quality.setQuality(setting);
    COOKIES.forEach((name, i) => (kept[i] === null ? removeCookie(name) : writeCookie(name, kept[i]!)));
  }
  if (!options.canary) return { text: lines.join('\n'), problems };
  // (both plants: the switch mid-wave, and the trial carried into the fight)
  const switchCaught = problems.some((problem) => problem.startsWith('the level switched mid-wave'));
  const trialCaught = problems.some((problem) => problem.startsWith('the trial of'));
  const caught = switchCaught && trialCaught;
  lines.push(`canary: Auto let switch any time, ${caught ? 'caught' : 'missed'} (the switch mid-wave `
    + `${switchCaught ? 'caught' : 'missed'}, the trial into the fight ${trialCaught ? 'caught' : 'missed'})`);
  return { text: lines.join('\n'), problems: caught ? [] : ['the canary went unseen'] };
}
