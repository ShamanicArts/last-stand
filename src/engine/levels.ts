// What the game's quality level and a profile's switches ask of the engine, told when they change: the samples a
// pixel and the sun's map, the bloom and its share of the scene's pixels, the sun's shadow held between its turns,
// the scene's depth drawn first; and the engine's GPU clock, which a profile asks. Each is the engine's own
// setting, none a number of the frame's globals.
import { PIPELINES, pipelinesOf } from './pipelinesAside';
import type { Core } from './core';
import { TUNE, type Grade } from './globals';
import { PlainSet, type Making } from './plainSet';
import { SightFog } from './sightFog';

type Size = { width: number; height: number };

/** whether the loading screens are done with: in play a making is switched to only once it's made (`plainSet.ts`) */
const inPlay = (): boolean => PIPELINES.waitLeft === Infinity;

export class Levels {
  private samples = 4;
  private shadowSize = 2048;
  private bloom = true;
  private bloomShare = 1;
  /** the share the engine was last told (the level's, by a dense screen's) */
  private bloomSent = 1;
  /** the samples wanted while the others are drawn, and whether their pipelines are all made (`quality`) */
  private samplesPending: { want: number; ready: () => boolean } | null = null;
  /** whether the engine was last told to read the scene's maps plainly (the barest level's) */
  private plainMaps = false;
  /** whether the scene's size the frame asks for is the screen's, which drawing straight onto the screen needs */
  private screenSized = false;
  /** whether the game left the sun's shadow out of the frame last drawn (a harness reads it) */
  shadowHeld = false;

  /** the fog over what the hero can't see, told with the frame's settings (`sightFog.ts`) */
  private readonly sight: SightFog;
  /** which making of the lit shaders draws the scene, switched with nothing left out (`plainSet.ts`) */
  private readonly plain: PlainSet;

  constructor(private readonly core: Core) {
    this.sight = new SightFog(core);
    this.plain = new PlainSet(core);
    // (ahead of the warm-ups: a material readied then is given the pipelines of the frame's two passes)
    core.engine.set_depth_first(TUNE.depthFirst > 0 && !PIPELINES.depthRefused);
  }

  /** Whether the scene is drawn straight onto the screen now (the barest level's making, `plainSet.ts`). */
  get direct(): boolean { return this.core.engine.draws_direct(); }

  /** Whether the making the scene would be drawn with after `change` (the lit shaders the other way, or the frame
   *  of light in place of the screen) has drawn a frame in this visit: its pipelines are made. A profile's part that
   *  switches to one never drawn has every pipeline compiled aside, its draws left out meanwhile. */
  otherMakingDrawn(change: { plain?: boolean; direct?: boolean }): boolean {
    const now = this.plain.now;
    return this.plain.wasDrawn({ plain: change.plain ?? now.plain, direct: change.direct ?? now.direct });
  }

  /** Whether the scene is to be drawn straight onto the screen: at the barest level, where the frame will fit it
   *  (one sample a pixel, the scene the screen's size: the engine's `direct_fits`), never fitted by the engine alone
   *  (`sceneSize`). With `TUNE.directAside` 0, wherever the level asks, as before: the engine fitted it at once. */
  private directAsked(bare: boolean, samples: number): boolean {
    if (!bare) return false;
    // (under the loading screens the engine fits it as it's sized, and they wait for what that makes: told before
    // the first size, a boot at 100% made the frame of light's pipelines and every one again for the screen's)
    if (TUNE.directAside <= 0 || !inPlay()) return true;
    return this.screenSized && samples < 4;
  }

  /** The making of the lit shaders the scene is drawn with now: the plain levels' own, or the whole ones. */
  get plainNow(): boolean { return this.plain.now.plain; }

  /** The GPU's clock asked, with no frame drawn: how many frames' times have come back, whether every slot of it
   *  has one on its way (a frame drawn now isn't timed), the last (ms), and the last frame drawn's number on it (0:
   *  not stamped). A profile of the frame reads it between its frames (perf/profiler.ts). */
  gpuClock(): { reads: number; busy: boolean; ms: number; frame: number } {
    this.core.engine.poll_clock();
    const stats = this.core.engine.stats();
    return { reads: stats[6], busy: stats[7] > 0, ms: stats[5], frame: stats[14] ?? 0 };
  }

  /** The frames' times come back since last asked, as [the frame's number on the clock, its time (ms), when it
   *  began on the GPU's own clock (ms)], oldest first: a profile times each frame it draws by its number, and
   *  reads what the GPU spent between two drawn one after the other from where each began (`perf/shownSteps.ts`). */
  clockTimes(): [frame: number, ms: number, began: number][] {
    const told = this.core.engine.take_clock_times();
    const times: [number, number, number][] = [];
    for (let at = 0; at + 2 < told.length; at += 3) times.push([told[at], told[at + 1], told[at + 2]]);
    return times;
  }

  /** The frames broken down by their parts from now on, or drawn as they are (Bulwark gpu/parts.rs): a
   *  profile's. A frame broken down isn't timed whole: `gpuClock` stays the last whole frame's. */
  setBreakdown(on: boolean): void { this.core.engine.set_breakdown(on); }

  /** The parts' names, in the order `breakdown` has their times. */
  breakdownNames(): string[] { return this.core.engine.breakdown_names().split('\n'); }

  /** Each part's time in the last frame broken down whose stamps have come back (ms), the passes it was stamped in, how many
   *  have, and whether one's are on their way; asked with no frame drawn. */
  breakdown(): { ms: number[]; passes: number; reads: number; busy: boolean } {
    const told = Array.from(this.core.engine.breakdown());
    const [passes, reads, busy] = told.slice(-3);
    return { ms: told.slice(0, -3), passes, reads, busy: busy > 0 };
  }

  /** The last frame broken down's parts' times by each shader of the page's that drew in them: the part's place
   *  among `breakdownNames`, the shader's id, its time (ms). */
  breakdownByShader(): { part: number; shader: number; ms: number }[] {
    const told = this.core.engine.breakdown_by_shader();
    const rows: { part: number; shader: number; ms: number }[] = [];
    for (let at = 0; at + 2 < told.length; at += 3) rows.push({ part: told[at], shader: told[at + 1], ms: told[at + 2] });
    return rows;
  }

  /**
   * The engine told the quality level's samples and shadow map, when they change: it drew 4 samples a pixel
   * and a map of 2048 at every level, a phone's Very low among them (26 ms a frame on its GPU, from play). New
   * samples make every pipeline the engine has met again; in play they're made aside first, as the plain making's
   * are (`plainSet.ts`), the scene drawn on at the samples before until each is ready: switched at once, stepping
   * High to Very low left 3276 draws out while its 120 pipelines compiled (`lab rustcheck`).
   */
  private quality(samples: number, shadowSize: number): void {
    if (samples !== this.samples && inPlay() && !this.samplesMade(samples, shadowSize)) {
      samples = this.samples;
    } else {
      this.samplesPending = null;
    }
    if (samples === this.samples && shadowSize === this.shadowSize) return;
    this.samples = samples;
    this.shadowSize = shadowSize;
    this.core.engine.set_quality(samples, shadowSize);
    this.core.freshViews();
  }

  /** Whether `samples`' pipelines are all made: asked for aside the first time, the engine switched there and
   *  straight back (the made ones kept, `pipelinesKept.ts`, so the switch for good asks for each again ready). */
  private samplesMade(samples: number, shadowSize: number): boolean {
    if (!this.samplesPending || this.samplesPending.want !== samples) {
      const engine = this.core.engine;
      const ready = pipelinesOf(() => {
        engine.set_quality(samples, shadowSize);
        engine.set_quality(this.samples, shadowSize);
      });
      this.samplesPending = { want: samples, ready };
    }
    return this.samplesPending.ready();
  }

  /** The samples the scene is drawn with, told ahead of the frame that would say so (`rustSamples`). */
  samplesAhead(samples: number): void {
    this.quality(samples, this.shadowSize);
  }

  /** The making of the scene's pipelines told ahead of the frame that would say so (`rustPlain`): the plain levels'
   *  lit shaders or the whole ones, and at the barest level straight onto the screen. */
  plainAhead(lite: boolean, bare: boolean): void {
    this.plain.ahead(makingWanted(lite, this.directAsked(bare, this.samples)));
  }

  /** The scene's size to tell the engine this frame: `want`, or `held` (its size now) while it's drawn straight
   *  onto the screen and `want` would end that. The engine fits that making by the scene's size, at once as it's
   *  told one, so a Resolution or a level that took the scene off the screen's size swapped every pipeline for one of
   *  the frame of light's, compiled with its draws left out; held, the frame's own `tell` makes those aside first
   *  (`TUNE.directAside`). Asked before the frame's settings are told: what it asks for follows the size. */
  sceneSize(want: Size, screen: Size, held: Size): Size {
    this.screenSized = want.width === screen.width && want.height === screen.height;
    if (TUNE.directAside <= 0 || !inPlay() || this.screenSized || !this.direct) return want;
    return held.width > 0 ? held : want;
  }

  /** whether a switch of the lit shaders' making or of the samples waits on its pipelines (Auto judges none of its
   *  frames) */
  get plainSwitching(): boolean { return this.plain.switching || this.samplesPending !== null; }

  /** A harness's: the samples and the shadow map's side the engine draws with, the level's bloom, and the share the
   *  engine was told to draw its bloom at (the level's, halved on a dense screen) and whether it draws it at all. */
  now(): { samples: number; shadowSize: number; bloomShare: number; bloomSent: number; bloomOn: boolean } {
    return {
      samples: this.samples, shadowSize: this.shadowSize, bloomShare: this.bloomShare, bloomSent: this.bloomSent,
      bloomOn: this.bloom,
    };
  }

  /** A frame's settings told, as its `grade` and the sun's map (`shadowSize`, a side) have them. */
  tell(grade: Grade, shadowSize: number): void {
    const engine = this.core.engine;
    this.quality(grade.samples ?? 4, shadowSize);
    if ((TUNE.bloom > 0) !== this.bloom) engine.set_bloom(this.bloom = TUNE.bloom > 0);
    this.shadowHeld = !!grade.shadowHeld;
    engine.hold_shadow(this.shadowHeld && TUNE.shadowTurns > 0);
    engine.set_depth_first(TUNE.depthFirst > 0 && !PIPELINES.depthRefused);
    engine.set_depth_kept(TUNE.depthKept > 0);
    engine.set_over_drawn(TUNE.overDrawn > 0);
    engine.set_fields_first(TUNE.fieldsFirst > 0);
    engine.set_skinned_first(TUNE.skinnedFirst > 0);
    // (the making switched once the samples are: made aside at the samples before, its pipelines were made twice)
    const making = makingWanted(!!grade.lite, this.directAsked(!!grade.bare, grade.samples ?? 4));
    if (!this.samplesPending) this.plain.tell(making);
    // (the barest level's maps read plainly: a material has both bind groups, so the switch makes nothing)
    const plainMaps = !!grade.bare && TUNE.plainMaps > 0;
    if (plainMaps !== this.plainMaps) engine.set_plain_maps(this.plainMaps = plainMaps);
    engine.set_fields_placed(TUNE.fieldsPlaced > 0);
    // (on a dense screen, three device pixels or more to a CSS one, the bloom at half its level's share: a glow is
    // a blur, and its first level was 1560 by 720 on a phone, 2.4 ms of its 18 ms frame at Medium, PSHZ-JAWP)
    const share = grade.bloomShare ?? 1, dense = window.devicePixelRatio >= 3 ? TUNE.bloomDense : 1;
    if (share * dense !== this.bloomSent) engine.set_bloom_share(this.bloomSent = share * dense);
    this.bloomShare = share;
    this.sight.tell(!!grade.lite);
  }
}

/** whether the scene is drawn by the lit shaders made for the plain levels at a level `lite` or not (2: at every
 *  level, the canary of `lab rustcheck`'s check of them) */
const plainWanted = (lite: boolean): boolean => TUNE.plainShader > 1 || (lite && TUNE.plainShader > 0);

/** The making of the scene's pipelines at a level `lite` or not, and drawn straight onto the screen or not
 *  (`direct`: the barest level's where the frame fits it, `Levels.directAsked`; `rust.direct` 0 never). */
const makingWanted = (lite: boolean, direct: boolean): Making => ({
  plain: plainWanted(lite), direct: direct && TUNE.direct > 0,
});
