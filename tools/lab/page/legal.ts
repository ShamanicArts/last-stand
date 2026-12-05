// `lab legal`: what the game holds legal of gear and hits (#1058; src/loot/legal.ts, src/combat/hitMost.ts), as
// an honest player and a cheat meet it. Honest first: every class's items rolled at every slot, rarity and a ladder
// of item levels are kept exactly as rolled (cut down at no margin at all), and a hero's save written and loaded
// again is signed and comes back unchanged. Then the cheats: an item typed up to 20000% All Damage in the save is
// cut down to its legal roll and named a cheater's, the checksum failing; the same with the checksum taken off is
// still cut and named; a hero wearing such gear adds up to no more than a full set of legal gear could; a trade's or
// a co-op host's item at an item level past the sender's reach is cut to it. Last the hits: each skill this hero can
// cast with his gear is cast at foes as `lab hits` casts it, and every hit must stand under the most the host would
// deal of it (`hitMost` without its headroom: what the skills' fields account for). Each class's honest rolls are
// judged too as another game sends them (a co-op host's loot, `legalFrom`) and as another class's hero keeps them
// (picked off the floor, traded): a ring is every class's base, and judged as the mage's, a warrior's honest Health
// on it (1.6 times a mage's) was cut and named a cheater's (from play: a guest's co-op loot full of "Cheater's" rings). `--canary` leaves the save's
// edited item as it was typed, which must be caught.
import type { Fixture, Lab, Report } from './lab';
import { G } from '../../../src/state';
import { CLASSES } from '../../../src/data/classes/index';
import { RARITIES, SLOTS, STATS } from '../../../src/data/items';
import { LEGAL } from '../../../src/data/legal';
import { computeStats, makeItem } from '../../../src/loot/items';
import { CHEATERS, checkSum, legalFrom, legalItem, signedProfile, statMost } from '../../../src/loot/legal';
import { loadProfile, saveProfile } from '../../../src/loot/profile';
import { saveKey } from '../../../src/loot/saveSlots';
import { hitMost } from '../../../src/combat/hitMost';
import { castAt } from './hits';
import { holdFor } from './cast';
import type { ClassDef, Item, Profile, Slot, StatKey } from '../../../src/types';

export interface LegalOptions {
  fixture: Fixture;
  /** leave the save's edited item as it was typed, which must be caught */
  canary: boolean;
}

/** a profile as stored, its checksum with it */
type Stored = Profile & { sum?: string };

/** the item levels every class's items are rolled at, and how many of each slot and rarity at each */
const LEVELS = [1, 3, 8, 15, 30, 60, 120, 300, 1000];
const ROLLS = 12;
/** the absurd value a cheat types into his save, and the stat */
const TYPED = 20000;
const TYPED_STAT: StatKey = 'damagePct';
/** the wave a sender of gear has reached, and the item level he sends past it */
const SENDER_BEST = 10;
const SENT_ILVL = 900;
/** honest rolls cut, listed at most */
const LISTED = 5;

const profileKey = (classId: string): string => saveKey(`last-stand.profile.${classId}.v1`);
const percent = (share: number): string => `${(share * 100).toFixed(0)}%`;

/** `ROLLS` items of one class, slot, rarity and level, each cut down at no margin: those cut, before and after. */
function rollsCut(cls: ClassDef, slot: Slot, rarity: Item['rarity'], ilvl: number): string[] {
  const cut: string[] = [];
  for (let i = 0; i < ROLLS; i++) {
    const item = makeItem({ slot, rarity, ilvl, cls });
    const before = JSON.stringify(item);
    const exact = { margin: 1, ilvlMost: LEGAL.ilvlMost };
    if (legalItem(item, cls, exact)) cut.push(`${cls.id} ${before} -> ${JSON.stringify(item)}`);
  }
  return cut;
}

/** Every class's items rolled honestly, cut down at no margin: none may be touched. */
function honestRolls(lines: string[], problems: string[]): void {
  let rolled = 0;
  const cut: string[] = [];
  for (const cls of Object.values(CLASSES)) {
    const slots = SLOTS.filter((slot) => !cls.excludeSlots?.includes(slot));
    for (const slot of slots) {
      for (const rarity of RARITIES) {
        for (const ilvl of LEVELS) {
          cut.push(...rollsCut(cls, slot, rarity.id, ilvl));
          rolled += ROLLS;
        }
      }
    }
  }
  lines.push(`honest rolls: ${rolled} items of every class, slot, rarity and level, ${cut.length} cut`);
  for (const line of cut.slice(0, LISTED)) problems.push(`an honest roll was cut: ${line}`);
}

/** An honest roll judged as another game sends it and as each other class's hero keeps it: what was cut. */
function judgedElsewhere(cls: ClassDef, item: Item): string[] {
  const cut: string[] = [];
  const before = JSON.stringify(item);
  const sent = structuredClone(item);
  legalFrom(sent, item.ilvl + LEGAL.ilvlAhead);
  if (JSON.stringify(sent) !== before) cut.push(`${cls.id}'s, sent: ${before} -> ${JSON.stringify(sent)}`);
  for (const other of Object.values(CLASSES)) {
    if (other === cls) continue;
    const kept = structuredClone(item);
    legalItem(kept, other, { margin: LEGAL.margin, ilvlMost: LEGAL.ilvlMost });
    if (JSON.stringify(kept) !== before) cut.push(`${cls.id}'s, kept by a ${other.id}: ${before} -> ${JSON.stringify(kept)}`);
  }
  return cut;
}

/** Every class's honest rolls sent by another game and kept by another class's hero: none may be touched. */
function rollsElsewhere(lines: string[], problems: string[]): void {
  let rolled = 0;
  const cut: string[] = [];
  for (const cls of Object.values(CLASSES)) {
    const slots = SLOTS.filter((slot) => !cls.excludeSlots?.includes(slot));
    for (const slot of slots) {
      for (const rarity of RARITIES) {
        for (const ilvl of LEVELS) {
          for (let i = 0; i < ROLLS; i++) {
            cut.push(...judgedElsewhere(cls, makeItem({ slot, rarity: rarity.id, ilvl, cls })));
            rolled++;
          }
        }
      }
    }
  }
  const named = cut.filter((line) => line.includes(CHEATERS)).length;
  lines.push(`honest rolls elsewhere: ${rolled} items sent and kept by the other classes, ${cut.length} cut, `
    + `${named} named a cheater's`);
  for (const line of cut.slice(0, LISTED)) problems.push(`an honest roll was cut elsewhere: ${line}`);
}

/** The worn weapon (or the first worn item) of a profile. */
const wornOf = (p: Profile): Item => p.equipped.weapon ?? Object.values(p.equipped).find(Boolean)!;

/** The hero's save as stored, edited by `edit`, and loaded again. */
function loadEdited(classId: string, edit: (stored: Stored) => void): Profile {
  const key = profileKey(classId);
  const stored = JSON.parse(localStorage.getItem(key)!) as Stored;
  edit(stored);
  localStorage.setItem(key, JSON.stringify(stored));
  return loadProfile(classId);
}

/** A save's worn item typed up to `TYPED`. */
function typedUp(stored: Stored): void {
  wornOf(stored).stats[TYPED_STAT] = TYPED;
}

/** The hero's save written and loaded back: signed, and unchanged. */
function honestSave(lines: string[], problems: string[]): void {
  const classId = G.profile.classId;
  saveProfile(G.profile);
  const stored = JSON.parse(localStorage.getItem(profileKey(classId))!) as Stored;
  const signed = checkSum(stored);
  const loaded = loadProfile(classId);
  const gearOf = (p: Profile): string => JSON.stringify([p.equipped, p.inventory, p.stash]);
  const same = gearOf(loaded) === gearOf(G.profile);
  lines.push(`honest save: checksum ${signed}, loaded back ${same ? 'unchanged' : 'CHANGED'}`);
  if (signed !== 'ok') problems.push(`an honest save's checksum read ${signed}`);
  if (!same) problems.push('an honest save came back changed');
}

/** A save typed up by hand, signed (its checksum failing) and with its checksum taken off. */
function editedSaves(lines: string[], problems: string[], canary: boolean): void {
  const classId = G.profile.classId;
  const cls = CLASSES[classId];
  const item = wornOf(loadEdited(classId, typedUp));
  // (the canary: the typed value left as it was)
  if (canary) item.stats[TYPED_STAT] = TYPED;
  const most = statMost(TYPED_STAT, item, cls, 1);
  const read = item.stats[TYPED_STAT] ?? 0;
  lines.push(`edited save (${TYPED_STAT} ${TYPED}): read as ${read} of a legal ${most.toFixed(1)}, "${item.name}"`);
  if (read > most) problems.push(`a save edited to ${TYPED} ${TYPED_STAT} kept ${read}`);
  if (!item.name.startsWith(CHEATERS)) problems.push(`an absurd item was not named a cheater's: "${item.name}"`);

  const unsigned = wornOf(loadEdited(classId, (stored) => {
    typedUp(stored);
    delete stored.sum;
  }));
  const unsignedRead = unsigned.stats[TYPED_STAT] ?? 0;
  const unsignedMost = statMost(TYPED_STAT, unsigned, cls, LEGAL.margin);
  lines.push(`edited save, checksum taken off: read as ${unsignedRead}, "${unsigned.name}"`);
  if (unsignedRead > unsignedMost) problems.push(`an unsigned edited save kept ${unsignedRead}`);
  if (!unsigned.name.startsWith(CHEATERS)) problems.push('an unsigned edited save was not named a cheater\'s');
}

/** A hero wearing gear forged past every cap: his sum held to what a full set of legal gear makes. */
function forgedGear(lines: string[], problems: string[]): void {
  const cls = CLASSES[G.profile.classId];
  const forged: Profile['equipped'] = {};
  for (const slot of SLOTS) {
    const item = makeItem({ slot, rarity: 'ultimate', ilvl: LEGAL.ilvlMost, cls });
    forged[slot] = { ...item, stats: { [TYPED_STAT]: TYPED, critDmg: TYPED } };
  }
  const stats = computeStats(cls.base, forged);
  const most = (STATS[TYPED_STAT].cap ?? 0) * SLOTS.length * LEGAL.margin;
  lines.push(`forged gear: ${stats.damagePct}% All Damage, ${stats.critDmg}% Critical Damage (most ${most})`);
  if (stats.damagePct > most) problems.push(`forged gear added up to ${stats.damagePct}% All Damage`);
}

/** An item another game sends at an item level past its sender's reach: cut to it. */
function sentGear(lines: string[], problems: string[]): void {
  const cls = CLASSES[G.profile.classId];
  const item = makeItem({ slot: 'weapon', rarity: 'ultimate', ilvl: SENT_ILVL, cls });
  const reach = SENDER_BEST + LEGAL.ilvlAhead;
  legalFrom(item, reach);
  const over = Object.entries(item.stats).filter(([stat, value]) => value > statMost(stat as StatKey, item, cls, 1));
  lines.push(`sent at level ${SENT_ILVL} by a hero of wave ${SENDER_BEST}: kept at ${item.ilvl}, "${item.name}"`);
  if (item.ilvl > reach || over.length) problems.push('gear sent past its sender\'s reach was kept');
  if (checkSum(JSON.parse(signedProfile(G.profile))) !== 'ok') problems.push('a signed profile read back unsigned');
}

/** The save's tests, the hero's save put back as it was after. */
function saves(lines: string[], problems: string[], canary: boolean): void {
  const classId = G.profile.classId;
  const key = profileKey(classId);
  const kept = localStorage.getItem(key);
  try {
    honestSave(lines, problems);
    editedSaves(lines, problems, canary);
  } finally {
    if (kept === null) localStorage.removeItem(key);
    else localStorage.setItem(key, kept);
    G.profile = loadProfile(classId);
  }
}

/** Each skill this hero can cast with his gear, cast at foes: every hit under the most the host deals of it. */
async function hits(lab: Lab, fixture: Fixture, lines: string[], problems: string[]): Promise<void> {
  const known = [...G.player.known.values()].map((each) => each.def);
  const skills = known.filter((def) => G.player.usable(def) && def.damage);
  for (const def of skills) {
    const cast = await castAt(lab, fixture, def.name, (skill) => holdFor(skill.def), null);
    let worst = 0;
    for (const hit of cast.hits) {
      const bound = hitMost(G.player, cast.foes[hit.foe]) / LEGAL.hitHeadroom;
      worst = Math.max(worst, hit.amount / bound);
    }
    lines.push(`${def.name}: ${cast.hits.length} hits, the largest ${percent(worst)} of the most dealt`);
    if (worst > 1) problems.push(`${def.name} hit for ${percent(worst)} of hitMost's base: a scaling it doesn't know`);
  }
}

/** Gear and hits held legal (the module's header says how). */
export async function legal(lab: Lab, options: LegalOptions): Promise<Report> {
  await lab.setup(options.fixture);
  const lines: string[] = [];
  const problems: string[] = [];
  honestRolls(lines, problems);
  rollsElsewhere(lines, problems);
  saves(lines, problems, options.canary);
  forgedGear(lines, problems);
  sentGear(lines, problems);
  await hits(lab, options.fixture, lines, problems);
  if (!options.canary) return { text: lines.join('\n'), problems };
  const caught = problems.some((problem) => problem.includes(`edited to ${TYPED}`));
  lines.push(`canary: the typed value left in the save ${caught ? 'caught' : 'missed'}`);
  return { text: lines.join('\n'), problems: caught ? [] : ['the canary\'s edited save went unseen'] };
}
