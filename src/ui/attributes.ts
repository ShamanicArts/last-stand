// Attributes tab: one table drives both the rows and the hover breakdown that
// lists the class base value and every equipped item contributing to a stat. The local hero's rows are live
// (`updateAttributes`, each frame while the tab shows): what his skills do to a stat now laid over his gear's figure
// (ui/liveStats.ts), the value green where a skill raises it and red where one lowers it, and each such skill's icon
// beside the label with its cooldown and what it does (from play: "attributes should display modified health regen
// and other params from skills... and show a skill icon with tooltip next to skill label, cooldown should be
// displayed too, if being healed by healing staff should also display effective rate").
import { G } from '../state';
import { SLOTS, STATS } from '../data/items';
import { rarityOf } from '../loot/items';
import { itemIconSVG } from './itemIcons';
import { bindTooltip, type TooltipContent } from './tooltip';
import { skillArt } from './skillArt';
import { liveStat, type HealComing, type LiveState, type LiveStat, type StatMod } from './liveStats';
import { unchained } from '../combat/frenzy';
import { aleBoost, aleLifeShare } from '../game/aleBoost';
import { ALE } from '../data/tavern';
import { cachedId } from './domCache';
import type { Player } from '../entities/player';
import type { BaseStats, DerivedStats, Profile, SkillDef, StatKey } from '../types';

interface AttributeDef {
  label: string;
  /** derived value shown in the row */
  value: keyof DerivedStats;
  /** item stat that feeds it (if any) */
  stat?: StatKey;
  /** class base stat that feeds it (if any) */
  base?: keyof BaseStats;
  /** item contributions are a % bonus on the base (movement speed) */
  percentOfBase?: boolean;
  cap?: number;
  fmt: (v: number) => string;
  note?: string;
}

const pct = (v: number) => `${Math.round(v)}%`;
const plusPct = (v: number) => `+${Math.round(v)}%`;
const perSec = (v: number) => `${v.toFixed(1)} / s`;

export const ATTRIBUTE_GROUPS: [string, AttributeDef[]][] = [
  ['Vitals', [
    { label: 'Health', value: 'maxLife', stat: 'life', base: 'life', fmt: (v) => String(Math.round(v)) },
    { label: 'Health regeneration', value: 'lifeRegen', stat: 'lifeRegen', base: 'lifeRegen', percentOfBase: true, fmt: perSec,
      note: 'Items add a percentage of the base regeneration.' },
    { label: 'Energy', value: 'maxEnergy', stat: 'energy', base: 'energy', fmt: (v) => String(Math.round(v)) },
    { label: 'Energy regeneration', value: 'energyRegen', stat: 'energyRegen', base: 'energyRegen', fmt: perSec },
    { label: 'Movement speed', value: 'moveSpeed', stat: 'moveSpeed', base: 'moveSpeed', percentOfBase: true, cap: 40, fmt: (v) => v.toFixed(1),
      note: 'Items add a percentage of the base speed (bonus capped at 40%).' },
  ]],
  ['Offense', [
    { label: 'All damage', value: 'damagePct', stat: 'damagePct', fmt: plusPct, note: 'Applies to every skill.' },
    { label: 'Arcane damage', value: 'arcanePct', stat: 'arcanePct', fmt: plusPct, note: 'Applies to arcane skills.' },
    { label: 'Elemental damage', value: 'elementalPct', stat: 'elementalPct', fmt: plusPct, note: 'Applies to cold, fire and lightning skills.' },
    { label: 'Critical chance', value: 'crit', stat: 'crit', base: 'crit', cap: 75, fmt: (v) => `${v.toFixed(1)}%` },
    { label: 'Critical damage', value: 'critDmg', stat: 'critDmg', base: 'critDmg', fmt: plusPct },
    { label: 'Casting speed', value: 'castSpeed', stat: 'castSpeed', cap: 60, fmt: plusPct },
    { label: 'Cooldown reduction', value: 'cdr', stat: 'cdr', cap: 40, fmt: pct },
    { label: 'Life leech', value: 'leech', stat: 'leech', cap: 15, fmt: (v) => `${v.toFixed(1)}%`, note: 'Share of damage dealt returned as health.' },
  ]],
  ['Defense', [
    { label: 'Physical reduction', value: 'armor', stat: 'armor', base: 'armor', cap: 70, fmt: pct },
    { label: 'Magic resistance', value: 'resist', stat: 'resist', base: 'resist', cap: 75, fmt: pct },
    { label: 'Block chance', value: 'block', stat: 'block', cap: 60, fmt: pct, note: 'Shields only. After a block the shield needs a moment to recover.' },
    { label: 'Block amount', value: 'blockAmount', stat: 'blockAmount', fmt: (v) => String(Math.round(v)), note: 'Damage a block absorbs. A raised shield blocks every hit from the front, for more.' },
  ]],
];

/** how long a heal coming in is shown after it last gave (s): a beam let go leaves the row */
const HEAL_SHOWN = 0.3;

/** The heals coming in on `p` now, summed a skill (two healers' beams together), in the order they began. */
function healsOf(p: Player): HealComing[] {
  const bySkill = new Map<string, HealComing>();
  for (const [healer, heal] of p.healsIn) {
    if (G.time - heal.at >= HEAL_SHOWN) {
      p.healsIn.delete(healer);
      continue;
    }
    const sum = bySkill.get(heal.def.impl);
    if (!sum) {
      bySkill.set(heal.def.impl, { rate: heal.rate, healers: 1, took: heal.took, def: heal.def });
      continue;
    }
    sum.rate += heal.rate;
    sum.healers++;
    sum.took ||= heal.took;
  }
  return [...bySkill.values()];
}

/** The hero's state his live figures are worked out from. */
function liveOf(p: Player): LiveState {
  const channel = p.channel?.skill.def;
  const share = p.local ? aleLifeShare() : 1;
  return {
    frenzy: p.frenzy,
    unchained: unchained(p),
    frenzyDef: p.known.get('savageFists')?.def,
    unchainedDef: p.known.get('unchained')?.def,
    healsIn: healsOf(p),
    channel,
    shield: !!p.gear.shield,
    ale: share > 1 ? { share, waves: Math.max(1, aleBoost.waves), def: ALE } : undefined,
  };
}

/** A row's stat as it is now for `p`: his gear's figure, and what his skills do to it (none for another hero's, the
 *  hall of heroes'). */
function liveRow(def: AttributeDef, p: Player): LiveStat {
  const base = p.stats[def.value];
  return p.local ? liveStat(def.value, base, liveOf(p)) : { value: base, mods: [] };
}

/** What a skill changing a stat does, its tooltip: its name, the change, and its cooldown now. */
function modTip(mod: StatMod, p: Player): TooltipContent {
  const left = p.cooldownLeft(mod.def.impl);
  const cd = left > 0 ? `Cooldown: ${left.toFixed(1)} s left` : mod.def.cooldown > 0 ? 'Ready' : 'No cooldown';
  const html = `<div class="tt-card"><div class="tt-name">${mod.def.name}</div>`
    + `<div class="attr-mod-what ${mod.good ? 'up' : 'down'}">${mod.what}</div><div class="tt-foot">${cd}</div></div>`;
  return { html, color: mod.def.icon.color };
}

/** A skill's small icon by a row's label: its art (or glyph), and its cooldown's sweep and seconds over it. */
function modIcon(mod: StatMod, p: Player, now: () => StatMod): HTMLElement {
  const el = document.createElement('span');
  el.className = `attr-skill ${mod.good ? 'up' : 'down'}`;
  el.dataset.impl = mod.def.impl;
  const art = skillArt(mod.def);
  const icon = art
    ? `<span class="icon art" style="background-image:url('${art}')"></span>`
    : `<span class="icon" style="color:${mod.def.icon.color}">${mod.def.icon.glyph}</span>`;
  el.innerHTML = `${icon}<span class="cd"></span><span class="cdt"></span>`;
  // (what it does as it is now: a heal's rate changes every frame as its ramp grows, the icon kept)
  bindTooltip(el, () => modTip(now(), p));
  // (a tap on it is its own, not its row's too: bubbled, the row's card took the icon's place at once)
  el.addEventListener('click', (e) => e.stopPropagation());
  // (left for its row, the row's own breakdown shows again: the row's hover began before the icon's)
  el.addEventListener('mouseleave', (e) => {
    const row = el.closest<HTMLElement>('.row');
    if (row && e.relatedTarget instanceof Node && row.contains(e.relatedTarget)) {
      row.dispatchEvent(new MouseEvent('mouseenter', { clientX: e.clientX, clientY: e.clientY }));
    }
  });
  return el;
}

/** what each live row last showed, so the page is written only as it changes: the value's text and colour, its
 *  skills, and each icon's cooldown */
interface RowShown { text: string; tone: string; skills: string; mods: StatMod[]; cds: string }
const shownRows = new WeakMap<HTMLElement, RowShown>();

/** A row brought up to its live figure: written only where it changed. */
function showLive(row: HTMLElement, def: AttributeDef, p: Player): void {
  const live = liveRow(def, p);
  const shown = shownRows.get(row) ?? { text: '', tone: '', skills: '', mods: [], cds: '' };
  shownRows.set(row, shown);
  const text = def.fmt(live.value);
  const tone = live.mods.length === 0 ? '' : live.mods.some((m) => m.good) ? 'up' : 'down';
  const value = row.querySelector<HTMLElement>('b')!;
  if (text !== shown.text) { value.textContent = text; shown.text = text; }
  if (tone !== shown.tone) { value.className = tone; shown.tone = tone; }
  const icons = row.querySelector<HTMLElement>('.attr-mods')!;
  // (the icons are built again only as the skills change, not as what one does changes: its tooltip reads it now)
  const skills = live.mods.map((m) => `${m.def.impl}:${m.good}`).join('|');
  shown.mods = live.mods;
  if (skills !== shown.skills) {
    icons.replaceChildren(...live.mods.map((m, i) => modIcon(m, p, () => shown.mods[i] ?? m)));
    shown.skills = skills;
    shown.cds = '';
  }
  const cds = live.mods.map((m) => cooldownShown(m.def, p)).join('|');
  if (cds === shown.cds) return;
  shown.cds = cds;
  icons.querySelectorAll<HTMLElement>('.attr-skill').forEach((el, i) => {
    const [sweep, seconds] = cooldownShown(live.mods[i].def, p).split(':');
    el.querySelector<HTMLElement>('.cd')!.style.setProperty('--p', `${sweep}%`);
    el.querySelector<HTMLElement>('.cdt')!.textContent = seconds;
  });
}

/** A skill's cooldown as its icon shows it: the share left (whole per cent) and the seconds, `sweep:seconds`. */
function cooldownShown(def: SkillDef, p: Player): string {
  const left = p.cooldownLeft(def.impl), total = p.cooldownOf(def);
  if (left <= 0.05 || total <= 0) return '0:';
  return `${Math.round(left / total * 100)}:${left < 1 ? left.toFixed(1) : Math.ceil(left)}`;
}

let attrsPageEl: HTMLElement | null = null;

/** The local hero's attributes brought up to the moment, while the lobby's Attributes tab shows (each frame, from
 *  main's loop: nothing is read off the page's layout, and a row is written only as it changes). */
export function updateAttributes(): void {
  const menu = cachedId('menu');
  if (!menu || menu.classList.contains('stowed') || menu.classList.contains('hidden')) return;
  if (!attrsPageEl || !attrsPageEl.isConnected) {
    attrsPageEl = menu.querySelector<HTMLElement>('.tab-page[data-page="attrs"]');
  }
  if (!attrsPageEl || attrsPageEl.classList.contains('off')) return;
  refreshRows(cachedId('stats')!, G.player);
}

/** Each row of `el` at its live figure for `p`. */
function refreshRows(el: HTMLElement, p: Player): void {
  el.querySelectorAll<HTMLElement>('[data-attr]').forEach((row) => {
    const [gi, di] = row.dataset.attr!.split(':').map(Number);
    showLive(row, ATTRIBUTE_GROUPS[gi][1][di], p);
  });
}

function breakdown(def: AttributeDef, p: Player, profile: Profile): TooltipContent {
  const derived = p.stats[def.value];
  const live = liveRow(def, p);
  let html = `<div class="tt-card attr-card"><div class="tt-name">${def.label}</div>`;
  html += `<div class="attr-total">${def.fmt(live.value)}</div>`;
  const rows: string[] = [];
  if (def.base) {
    rows.push(`<div class="attr-row"><span class="attr-src base">${p.cls.name} base</span><b>${formatBase(def, p.cls.base[def.base])}</b></div>`);
  }
  let itemTotal = 0;
  if (def.stat) {
    for (const slot of SLOTS) {
      const it = profile.equipped[slot];
      const v = it?.stats[def.stat!];
      if (!it || !v) continue;
      itemTotal += v;
      rows.push(`<div class="attr-row"><span class="attr-src">${itemIconSVG(it)}<span style="color:${rarityOf(it.rarity).color}">${it.name}</span></span><b class="up">+${v}${STATS[def.stat!].fmt.includes('%') ? '%' : ''}</b></div>`);
    }
  }
  if (!def.base && itemTotal === 0) rows.push('<div class="attr-empty">No equipped item provides this.</div>');
  else if (def.stat && itemTotal === 0) rows.push('<div class="attr-empty">No equipped item adds to this.</div>');
  html += `<div class="attr-rows">${rows.join('')}</div>`;
  if (live.mods.length) {
    // (what his skills do to it now, after his gear's figure)
    const skills = live.mods.map((m) => `<div class="attr-row"><span class="attr-src">${m.def.name}</span>`
      + `<b class="${m.good ? 'up' : 'down'}">${m.what.replace(/^[^:]*: /, '')}</b></div>`).join('');
    html += `<div class="attr-rows attr-skills"><div class="attr-row"><span class="attr-src base">With gear</span>`
      + `<b>${def.fmt(derived)}</b></div>${skills}</div>`;
  }
  if (def.cap !== undefined) {
    const raw = def.percentOfBase ? itemTotal : (def.base ? p.cls.base[def.base] : 0) + itemTotal;
    const capped = raw > def.cap;
    html += `<div class="tt-foot${capped ? ' capped' : ''}">Maximum ${def.cap}%${capped ? ` — capped (you have ${Math.round(raw)}%)` : ''}</div>`;
  }
  if (def.note) html += `<div class="tt-foot">${def.note}</div>`;
  return { html: html + '</div>', color: '#a07c46' };
}

/** Format the class base value like the row does. */
function formatBase(def: AttributeDef, v: number): string {
  return def.percentOfBase ? v.toFixed(1) : def.fmt(v);
}

/** what each attributes container was last built for: same class keeps its rows and updates only values that changed */
const builtAttrs = new WeakMap<HTMLElement, { classId: string; player: Player; profile: Profile }>();

/** Render the attributes list into `el` and bind the breakdown tooltips: the lobby's hero's, or `player`'s in the gear
 *  `profile` wears (the hall of heroes'). */
export function renderAttributes(el: HTMLElement, player = G.player, profile = G.profile): void {
  const prev = builtAttrs.get(el);
  if (prev && prev.classId === player.cls.id && el.childElementCount > 0) {
    prev.player = player;
    prev.profile = profile;
    // (on the Equipment tab, `#stats` sits inside `.tab-page.off`: skip mutating hidden rows on gear swaps;
    // `updateAttributes()` refreshes them the moment the Attributes tab opens)
    if (el.id === 'stats' && el.closest('.tab-page.off')) return;
    refreshRows(el, player);
    return;
  }
  const state = { classId: player.cls.id, player, profile };
  builtAttrs.set(el, state);
  const s = player.stats, unused = player.cls.excludeStats ?? [];
  // stats the class can never roll are left out
  el.innerHTML = ATTRIBUTE_GROUPS.map(([title, defs], gi) =>
    `<div class="grp">${title}</div>` + defs.map((d, di) => (d.stat && unused.includes(d.stat) ? '' :
      `<div class="row" data-attr="${gi}:${di}">`
      + `<span class="attr-label">${d.label}<span class="attr-mods"></span></span>`
      + `<b>${d.fmt(s[d.value])}</b></div>`)).join('')).join('');
  el.querySelectorAll<HTMLElement>('[data-attr]').forEach((row) => {
    const [gi, di] = row.dataset.attr!.split(':').map(Number);
    bindTooltip(row, () => breakdown(ATTRIBUTE_GROUPS[gi][1][di], state.player, state.profile));
  });
  refreshRows(el, player);
}
