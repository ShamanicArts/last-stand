// `lab levelswitch`: a quality level (and a Resolution) switched in play leaves nothing out of a frame. From the
// owner, at the village: "changing from 25% very low to 100% high gives this view for a few seconds, starting with
// plain white, then slowly showing things": the switch's pipelines were compiled aside with their draws left out
// meanwhile, the sky's colour in their place. Each step switches the page from where it stands to a level and a
// Resolution, and counts, frame by frame, the passes that set a pipeline still compiling (`PIPELINES.unready`: each
// a draw left out) and the pipelines first asked for in play (`PIPELINES.late`), until nothing is compiling and no
// switch waits. The page is booted at the first step's level (`--boot`), so the steps after meet a level cold.
// `--biome` switches in a run on that battleground instead of the village, its first wave's foes come (a contributor's
// Forest test saw Auto's steps mid-fight ask for some 52 pipelines at once).
import type { Lab, Pictured, Report } from './lab';
import { G } from '../../../src/state';
import type { BiomeId } from '../../../src/data/biomes';
import { PIPELINES } from '../../../src/engine/pipelinesAside';
import { RUST, rustSwitching } from '../../../src/engine';
import { type QualityLevel, QUALITY_ORDER } from '../../../src/data/quality';
import { qualityLevel, resolutionSetting, setQuality, setResolution } from '../../../src/core/quality';

/** A level and a Resolution the page is switched to, as `verylow@25`. */
export interface Stop {
  level: QualityLevel;
  /** the share of the screen's pixels each way, 0.25 to 1 */
  share: number;
}

export interface LevelSwitchOptions {
  /** the stops in turn, the first where the page starts (it was booted at its level) */
  stops?: string[];
  /** drawing straight onto the screen fitted by the engine at once, as before the fix (`rust.directAside` 0): its
   *  frames must leave draws out */
  canary?: boolean;
  /** switched in a run on this battleground, its first wave's foes come, not in the village */
  biome?: BiomeId;
}

/** the most frames a run's step may take (its countdown, its first foes) */
const RUN_WAIT = 600;

/** A run on `biome` set up and its first wave let come, its foes up: where the stops are switched. */
async function inAFight(lab: Lab, biome: BiomeId): Promise<string> {
  if (G.arena.biome !== biome) G.arena.setBiome(biome);
  await lab.setup({});
  lab.letWavesCome();
  const run = G.run!;
  run.timer = 0;
  await lab.until(() => run.phase === 'fighting', RUN_WAIT, 'levelswitch: the countdown never ended');
  const up = (): number => G.enemies.filter((foe) => foe.alive && !foe.ally).length;
  await lab.until(() => up() > 0, RUN_WAIT, 'levelswitch: no foe of the wave came');
  return `in a run on ${biome}, wave ${run.wave} fought, ${up()} foes up`;
}

/** the most frames a switch is given to settle: what it asked for compiled and the switch made */
const SETTLE_MOST = 900;
/** the frames drawn after a switch settles, for the frame's own late asks (a shadow drawn in turns) */
const AFTER_FRAMES = 6;
/** the frames pictured after each switch: the first ones, where the owner saw white */
const PICTURED_FRAMES = [1, 4];

/** What a switch did, frame by frame. */
interface Switched {
  stop: Stop;
  /** the frames until nothing compiled nor waited */
  frames: number;
  /** draws left out, all frames together, and the frames with any */
  leftOut: number;
  framesLeftOut: number;
  /** pipelines first asked for in play */
  late: number;
  /** still waiting after `SETTLE_MOST` frames */
  hung: boolean;
}

const nameOf = (stop: Stop): string => `${stop.level}@${Math.round(stop.share * 100)}`;

/** `verylow@25` as a stop; a level alone is at 100%. */
function stopOf(text: string): Stop {
  const [level, percent] = text.split('@');
  if (!(QUALITY_ORDER as readonly string[]).includes(level)) throw new Error(`no level "${level}" (${text})`);
  return { level: level as QualityLevel, share: percent ? Number(percent) / 100 : 1 };
}

/** whether the engine still compiles a pipeline asked for, or a switch waits on its own */
const waiting = (): boolean => PIPELINES.compiling > 0 || rustSwitching();

/** The page put at `stop` and stepped until it draws whole; what each frame left out on the way. */
async function switchTo(lab: Lab, stop: Stop, pictures: Pictured[] | null): Promise<Switched> {
  const late = PIPELINES.late;
  const done: Switched = { stop, frames: 0, leftOut: 0, framesLeftOut: 0, late: 0, hung: false };
  if (resolutionSetting() !== stop.share) setResolution(stop.share);
  if (qualityLevel() !== stop.level) setQuality(stop.level);
  let settled = 0;
  while (settled < AFTER_FRAMES && done.frames < SETTLE_MOST) {
    PIPELINES.unready = 0;
    await window.__labClock.realFrame();
    await lab.step(1);
    done.frames++;
    if (PIPELINES.unready > 0) done.framesLeftOut++;
    done.leftOut += PIPELINES.unready;
    if (pictures && PICTURED_FRAMES.includes(done.frames)) {
      pictures.push(await lab.screen(`${nameOf(stop)}: frame ${done.frames} after the switch`,
        [`${PIPELINES.unready} draws left out on it, ${PIPELINES.compiling} pipelines compiling`]));
    }
    settled = waiting() ? 0 : settled + 1;
  }
  done.hung = waiting();
  done.late = PIPELINES.late - late;
  return done;
}

const lineOf = (from: Stop, done: Switched): string => `${nameOf(from)} -> ${nameOf(done.stop)}: `
  + `${done.leftOut} draws left out over ${done.framesLeftOut} of ${done.frames} frames, ${done.late} pipelines `
  + 'first asked for in play';

export async function measureLevelSwitch(lab: Lab, options: LevelSwitchOptions): Promise<Report> {
  const stops = (options.stops?.length ? options.stops : ['verylow@25', 'high']).map(stopOf);
  const problems: string[] = [];
  const lines: string[] = [];
  const moments: Pictured[] = [];
  const counts: Record<string, number> = {};
  const drawing = lab.drawing;
  const aside = RUST.tune.directAside;
  lab.drawing = true;
  try {
    if (PIPELINES.waitLeft !== Infinity) return { text: '', problems: ['not in play: the loading screens wait'] };
    if (options.biome) lines.push(await inAFight(lab, options.biome));
    if (stops[0].level !== qualityLevel()) {
      problems.push(`booted at ${qualityLevel()}, not ${stops[0].level}: boot with --boot ${stops[0].level}`);
    }
    // (planted before the first stop is drawn: the engine is left asking for the barest level's making wherever it
    // stands, as before the fix, and fits it at once where a later stop makes the scene the screen's size)
    if (options.canary) RUST.tune.directAside = 0;
    // (the first stop is where the page starts: its Resolution set and drawn whole, its own switch not judged)
    const start = await switchTo(lab, stops[0], null);
    lines.push(`started at ${nameOf(stops[0])} (${start.frames} frames to draw whole)`);
    let from = stops[0];
    for (const stop of stops.slice(1)) {
      const done = await switchTo(lab, stop, moments);
      lines.push(lineOf(from, done));
      counts[`${nameOf(from)}->${nameOf(stop)} left out`] = done.leftOut;
      if (done.hung) problems.push(`${nameOf(from)} -> ${nameOf(stop)} still waited after ${done.frames} frames`);
      if (done.leftOut > 0 && !options.canary) {
        problems.push(`${nameOf(from)} -> ${nameOf(stop)} left ${done.leftOut} draws out over ${done.framesLeftOut} `
          + 'frames: a frame was shown with parts of the scene missing');
      }
      from = stop;
    }
    if (options.canary) {
      const caught = Object.values(counts).some((leftOut) => leftOut > 0);
      const said = caught ? 'left draws out, as before the fix' : 'and nothing was left out';
      lines.push(`the canary: drawing straight onto the screen fitted at once ${said}`);
      const missed = 'the canary was missed: fitted at once, drawing straight onto the screen left none out';
      if (!caught) problems.push(missed);
    }
  } finally {
    RUST.tune.directAside = aside;
    lab.drawing = drawing;
  }
  return { text: lines.join('\n'), problems, moments, counts };
}
