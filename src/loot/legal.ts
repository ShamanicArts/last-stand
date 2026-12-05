// Gear held to what honest play could make (#1058): each stat on an item to the most its roll could give at its item
// level, rarity, slot and class (`rollStat`'s own formula), and a hero's saved profile signed, so a hand-edited save is
// told from an honest one. Nothing is refused: what stands over is cut down, silently. A browser game's client is the
// player's, so this stops the easy edits (a stat typed into the save, gear forged by a partner's game), not a patched
// game: the checksum's key is in the bundle.
import { CLASSES } from '../data/classes/index';
import { SLOT_INFO, STATS } from '../data/items';
import { LEGAL } from '../data/legal';
import { basesFor, implicitsFor, rarityOf } from './items';
import type { ClassDef, Item, Profile, StatKey } from '../types';

/** The top of a roll (`rollStat`'s `rand(0.75, 1.05)`). */
const ROLL_TOP = 1.05;
/** An affix's weight against an implicit's (`makeItem`). */
const AFFIX_WEIGHT = 0.8;
/** A two-handed weapon's implicit, against a one-hander's (`makeItem`). */
const TWO_HANDED = 1.8;

/** How an item is cut down: by `margin` over the legal roll, its level to `ilvlMost` at most. */
export interface Strictness { margin: number; ilvlMost: number }

/** The most `stat` can roll on `item` for `cls`: the larger of its weight as an implicit of the slot (the class's own
 *  or the defaults: an item may be from before the class had its own) and as an affix. */
export function statMost(stat: StatKey, item: Item, cls: ClassDef | undefined, margin: number): number {
  const s = STATS[stat];
  const hands = cls?.twoHanded?.includes(item.base) ? TWO_HANDED : 1;
  const implicits = [...implicitsFor(item.slot, cls), ...(SLOT_INFO[item.slot]?.implicit ?? [])].filter(([k]) => k === stat);
  const weight = Math.max(s.implicitOnly ? 0 : AFFIX_WEIGHT, ...implicits.map(([, w]) => w * hands));
  const life = stat === 'life' ? cls?.gearLife ?? 1 : 1;
  const power = rarityOf(item.rarity).power;
  let most = s.base * (1 + s.grow * (Math.max(1, item.ilvl) - 1)) * power * weight * life * ROLL_TOP;
  if (s.cap) most = Math.min(most, s.cap);
  // (a roll is rounded to its decimals, up to half a step over its most, and never under its least: `rollStat`)
  const step = 10 ** -(s.dec ?? 0);
  return Math.max(step, most + step / 2) * margin;
}

/** The classes that could have rolled `item`: `cls` (its holder's, where known) and every class whose bases for its
 *  slot hold its base. A shared base (a ring, an amulet) rolls by its class: a warrior's Health 1.6 times a mage's
 *  (`gearLife`), so judged by the first class to hold it, the mage, an honest warrior's ring from a co-op host was cut
 *  down and named a cheater's. */
function judgesOf(item: Item, cls: ClassDef | undefined): (ClassDef | undefined)[] {
  const holders = Object.values(CLASSES).filter((c) => c !== cls && basesFor(item.slot, c).includes(item.base));
  const judges = cls ? [cls, ...holders] : holders;
  return judges.length ? judges : [cls];
}

/** The most `stat` can roll on `item` for any class that could have rolled it (`judgesOf`). */
export function itemMost(stat: StatKey, item: Item, cls: ClassDef | undefined, margin: number): number {
  return Math.max(...judgesOf(item, cls).map((judge) => statMost(stat, item, judge, margin)));
}

/** What an item caught with absurd values is called from then on (from the owner: "we will rename it to "Cheater's
 *  something"   like Cheater's Robe of Clarity"). */
export const CHEATERS = "Cheater's ";
/** the longest name an item may have (a trade refuses longer: loot/trade.ts `cleanItem`) */
const NAME_MOST = 80;

/** Calls `item` a cheater's, once. */
function brand(item: Item): void {
  if (item.name.startsWith(CHEATERS)) return;
  item.name = CHEATERS + item.name.slice(0, NAME_MOST - CHEATERS.length);
}

/** Cuts `item` down to legal in place: its level to `ilvlMost`, each stat to its most (an unknown or broken one taken
 *  off). An item with a stat past what any save's margin keeps (absurd, not merely rolled under older tables) is
 *  branded a cheater's too. Returns whether anything was cut. */
export function legalItem(item: Item, cls: ClassDef | undefined, how: Strictness): boolean {
  let cut = false, absurd = false;
  if (typeof item.name !== 'string') item.name = item.base ?? 'Item';
  if (Number.isFinite(item.ilvl) && item.ilvl > LEGAL.ilvlMost) absurd = true;
  const ilvlMost = Math.min(LEGAL.ilvlMost, Math.max(1, how.ilvlMost));
  if (!Number.isFinite(item.ilvl) || item.ilvl < 1 || item.ilvl > ilvlMost) {
    item.ilvl = Number.isFinite(item.ilvl) ? Math.min(ilvlMost, Math.max(1, Math.round(item.ilvl))) : 1;
    cut = true;
  }
  for (const [key, value] of Object.entries(item.stats ?? {})) {
    const stat = key as StatKey;
    if (!Object.hasOwn(STATS, stat) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      delete item.stats[stat];
      cut = absurd = true;
      continue;
    }
    if (value > itemMost(stat, item, cls, LEGAL.margin)) absurd = true;
    const most = itemMost(stat, item, cls, how.margin);
    if (value > most) {
      const dec = STATS[stat].dec ?? 0;
      item.stats[stat] = Math.floor(most * 10 ** dec) / 10 ** dec;
      cut = true;
    }
  }
  if (absurd) brand(item);
  return cut || absurd;
}

/** The highest item level a hero's own play could have dropped: his best wave reached anywhere, and `LEGAL.ilvlAhead`. */
export function ilvlReached(p: Profile): number {
  const r = p.records;
  const waves = [r?.bestWave ?? 0, ...Object.values(r?.bestBanked ?? {}), ...Object.values(r?.bestReached ?? {})];
  return Math.max(1, ...waves.map((w) => (Number.isFinite(w) ? w as number : 0))) + LEGAL.ilvlAhead;
}

/** Cuts every item a profile keeps down to legal: worn, in the inventory or the stash, the merchant's stock. Strict (its checksum
 *  failed): exactly legal, and no item past the hero's best wave; else with `LEGAL.margin`. Returns whether any was cut. */
export function legalProfile(p: Profile, cls: ClassDef | undefined, strict: boolean): boolean {
  const how: Strictness = strict ? { margin: 1, ilvlMost: ilvlReached(p) } : { margin: LEGAL.margin, ilvlMost: LEGAL.ilvlMost };
  const items = [...Object.values(p.equipped ?? {}), ...(p.inventory ?? []), ...(p.stash ?? []), ...(p.merchant?.stock ?? [])];
  let cut = false;
  for (const it of items) if (it && legalItem(it, cls, how)) cut = true;
  return cut;
}

/** An item another game sent (a co-op host's loot or gift, a partner's trade or gear): cut down to exactly legal for
 *  any class that could have rolled it (`judgesOf`), its level to `ilvlMost` (the wave it dropped at, or the best wave the sender or we
 *  have reached, `LEGAL.ilvlAhead` over). */
export const legalFrom = (item: Item, ilvlMost: number): boolean =>
  !!item && typeof item === 'object' && !!item.stats && legalItem(item, undefined, { margin: 1, ilvlMost });

/** A partner's worn gear as its game said it (net/session.ts), cut down as `legalFrom` cuts an item, to `best` (the
 *  best wave it says its hero has reached). */
export function legalGear(eq: Profile['equipped'] | undefined, best: unknown): void {
  const ilvlMost = (typeof best === 'number' && Number.isFinite(best) ? best : 0) + LEGAL.ilvlAhead;
  for (const it of Object.values(eq ?? {})) if (it) legalFrom(it, ilvlMost);
}

// --- the save's checksum -------------------------------------------------------------------------------------------
// (a key in the bundle: it tells a save typed into by hand from one this game wrote, no more)
const SALT = 'last-stand:profile:1058';

/** cyrb53: a quick 53-bit hash of a string, as hex. */
function hash(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** A profile as it's stored: its JSON with its checksum (`sum`) last. */
export function signedProfile(p: Profile): string {
  const body = JSON.stringify({ ...p, sum: undefined });
  return `${body.slice(0, -1)},"sum":"${hash(SALT + body)}"}`;
}

/** Whether a stored profile, parsed, is as this game wrote it: 'ok', 'none' (no checksum: saved before there was one,
 *  or by an older build) or 'bad' (edited). Takes its `sum` off. */
export function checkSum(p: Profile & { sum?: unknown }): 'ok' | 'none' | 'bad' {
  const sum = p.sum;
  if (sum === undefined) return 'none';
  delete p.sum;
  // (parsed back, its keys keep their order and its numbers their text: the JSON it was hashed as, `sum` left out)
  return typeof sum === 'string' && sum === hash(SALT + JSON.stringify(p)) ? 'ok' : 'bad';
}
