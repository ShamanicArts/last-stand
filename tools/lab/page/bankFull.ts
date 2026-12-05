// `lab bankfull`: a bank into full stores, as a player met it (from play: "Bug, finished a match, all items got
// dropped": a co-op bag of some 100 items, uniques among them, banked with the inventory and the stash both full,
// thrown on the lobby floor and lost two minutes later). The hero's 40 + 40 are filled, a run started, a bag of
// `BAG` items of every rarity gained, the wave cleared and Bank pressed, the summary closed back to the village. Then
// every one of his items must be his: none on the floor, each of the bag's in a store, the stores' items as they were,
// and the save as stored loaded back with all of them. `--canary` takes one banked item out of the profile once the
// bank is made, which must be caught.
import { G } from '../../../src/state';
import { CLASSES } from '../../../src/data/classes/index';
import { RARITIES } from '../../../src/data/items';
import { RUN } from '../../../src/data/balance';
import { gainLoot, startRun } from '../../../src/game/run';
import { groundDrops } from '../../../src/game/groundItems';
import { makeItem } from '../../../src/loot/items';
import { loadProfile, saveProfile } from '../../../src/loot/profile';
import type { Fixture, Lab, Report } from './lab';
import type { Item } from '../../../src/types';

export interface BankFullOptions {
  fixture: Fixture;
  /** take one banked item out of the profile once the bank is made, which must be caught */
  canary: boolean;
}

/** the bag banked: the report's some 100 */
const BAG = 100;
/** frames the lab waits on a step of the game's (a run's start, the summary) */
const WAIT = 900;

/** `count` items of the hero's class, every rarity in turn. */
function itemsOf(count: number, ilvl: number): Item[] {
  const cls = CLASSES[G.profile.classId];
  return Array.from({ length: count }, (_, i) => makeItem({ cls, rarity: RARITIES[i % RARITIES.length].id, ilvl }));
}

async function click(lab: Lab, selector: string): Promise<void> {
  await lab.until(() => !!document.querySelector<HTMLElement>(selector)?.checkVisibility(), WAIT,
    `bankfull: ${selector} never showed`);
  await lab.clickOn(document.querySelector<HTMLElement>(selector)!);
}

/** The wave cleared with no fight (its foes never sent), so the choice after it shows. */
async function clearWave(lab: Lab): Promise<void> {
  const run = G.run!;
  run.timer = 0;
  await lab.until(() => run.phase === 'fighting', 30, 'bankfull: the countdown never ended');
  run.queue = [];
  run.boss = null;
  await lab.until(() => run.phase === 'cleared', 60, 'bankfull: the wave never cleared');
}

/** The ids `ids` names that `held` hasn't got. */
const missing = (ids: string[], held: Item[]): string[] => {
  const have = new Set(held.map((it) => it.id));
  return ids.filter((id) => !have.has(id));
};

/** A bank into full stores: every item kept, none on the floor (the module's header says how). */
export async function bankFull(lab: Lab, options: BankFullOptions): Promise<Report> {
  await lab.setup(options.fixture);
  const lines: string[] = [];
  const problems: string[] = [];
  const p = G.profile;
  p.inventory = itemsOf(RUN.stores.inventory, 5);
  p.stash = itemsOf(RUN.stores.stash, 5);
  saveProfile(p);
  const stored = [...p.inventory, ...p.stash].map((it) => it.id);
  const floorBefore = groundDrops().length;

  // (the set-up's own run, its wave let come: the set-up holds it back)
  if (!G.run) startRun(1);
  lab.letWavesCome();
  await lab.until(() => G.mode === 'run' && G.run?.phase === 'countdown', WAIT, 'bankfull: the run never started');
  for (const item of itemsOf(BAG, 1)) gainLoot(item);
  const bag = G.run!.bag.map((it) => it.id);
  await clearWave(lab);
  await click(lab, '#decision .bank');
  await click(lab, '#btn-summary');
  await lab.until(() => G.mode === 'menu' && !G.run, WAIT, 'bankfull: the summary never returned to the village');
  await lab.step(30);
  // (the canary: one banked item gone from the profile, as the floor's timer lost them)
  if (options.canary) G.profile.stash.pop();

  const held = [...G.profile.inventory, ...G.profile.stash];
  const onFloor = groundDrops().length - floorBefore;
  const bagLost = missing(bag, held);
  const storedLost = missing(stored, held);
  if (options.canary) saveProfile(G.profile);
  const reloaded = loadProfile(G.profile.classId);
  const savedLost = missing([...stored, ...bag], [...reloaded.inventory, ...reloaded.stash]);
  lines.push(`stores ${RUN.stores.inventory} + ${RUN.stores.stash} full, a bag of ${bag.length} banked: `
    + `inventory ${G.profile.inventory.length}, stash ${G.profile.stash.length}, ${onFloor} on the floor`);
  lines.push(`the bag's items missing from the stores: ${bagLost.length}; the stores' own: ${storedLost.length}; `
    + `missing from the save loaded back: ${savedLost.length}`);
  if (bag.length !== BAG) problems.push(`the bag held ${bag.length} of the ${BAG} gained`);
  if (onFloor > 0) problems.push(`${onFloor} banked items thrown on the lobby floor, lost when its time runs out`);
  if (bagLost.length) problems.push(`${bagLost.length} banked items in neither store`);
  if (storedLost.length) problems.push(`${storedLost.length} of the stores' items gone after the bank`);
  if (savedLost.length) problems.push(`${savedLost.length} items missing from the save loaded back`);
  if (!options.canary) return { text: lines.join('\n'), problems };
  const caught = problems.length > 0;
  lines.push(`canary: a banked item taken out ${caught ? 'caught' : 'missed'}`);
  return { text: lines.join('\n'), problems: caught ? [] : ['the canary\'s lost item went unseen'] };
}
