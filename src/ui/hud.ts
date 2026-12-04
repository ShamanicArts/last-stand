// In-run HUD: bars, hotbar, score, minimap, spoils, the choice after a wave. The bottom bar (bars, hotbar, Frenzy),
// the wave's badge and the choice are the page's out of sight: the engine draws them from what this writes there
// (bottomBar.ts, waveBadge.ts, decisionPanel.ts).
import { duelObjective } from './duelHud';
import { G } from '../state';
import { queryFoeBox } from '../world/foeGrid';
import { input } from '../core/input';
import { rarityCounts } from '../loot/items';
import { bossOfWave } from '../data/biomes';
import { WAVES } from '../data/waves';
import { partnerOf } from '../entities/bossKit';
import { bindTooltip, skillTooltip, updateSkillCost } from './tooltip';
import { on } from '../events';
import { buildTouchSkills } from './touch';
import { partyDecision, waitingForParty } from './coop';
import { choiceTaught } from './choiceLesson';
import { isCoop, readying } from '../net/role';
import { skillArt } from './skillArt';
import { drawVillageOnMinimap } from './villageMinimap';
import { initMinimapColumn } from './minimapColumn';
import { initTrainingPanel } from './trainingPanel';

import { SKILL_KEYS } from '../loot/loadout';
import { FRENZY } from '../data/balance';
import { buildsFrenzy, frenzyCap } from '../combat/frenzy';
import type { Player } from '../entities/player';
import type { Enemy } from '../entities/enemy';
import type { Item, SkillDef, SkillKey } from '../types';
import { statusRowAhead, updateStatusRow } from './statusRow';
import { showTarget } from './targetFrame';
import { drawWaveBadge } from './waveBadge';
import { drawBanner } from './bannerPanel';
import { drawAimMarks } from './aimMarks';
import { drawStatusRow } from './statusRowPanels';
import { drawDuelPanels } from './duelPanels';
import { drawParty } from './partyPanel';
import { drawDownedPanels } from './downedPanels';
import { drawDiag } from './diagPanels';
import { drawChat } from './chatPanels';
import { drawTouch } from './touchPanels';
import { drawVillageCard } from './villageCardPanel';
import { drawLobbyPanels } from './lobbyPanels';
import { drawTooltip } from './tooltipPanel';
import { drawItemSheet } from './itemSheetPanel';
import { drawSummary } from './summaryPanel';
import { drawToasts } from './toastSheet';
import { drawPause } from './pauseSheet';
import { drawDialogs } from './dialogsSheet';
import { drawCoop } from './coopSheet';
import { drawCoopBar } from './coopBarSheet';
import { drawCrest } from './crestPanel';
import { drawSaves } from './savesSheet';
import { drawHeroes } from './heroesSheet';
import { drawDrink } from './screens/drink/drinkSheet';
import { drawTrade } from './screens/trade/tradeSheet';
import { drawInspect } from './screens/inspect/inspectSheet';
import { drawReadying } from './readyingSheet';
import { drawMerchant } from './screens/merchant/merchantSheet';
import { drawVillageMap } from './villageMapSheet';
import { drawGuide } from './guide/guideSheet';
import { drawDecision } from './decisionPanel';
import { drawBottomBar } from './bottomBar';
import { barReading } from './barReading';
export { MINIMAP_METRES } from './minimapHooks';

/** querySelector that asserts the element exists (HUD markup is static). */
const $ = <T extends Element = HTMLElement>(s: string, root: ParentNode = document): T => root.querySelector<T>(s)!;
export const KEY_LABEL: Record<SkillKey, string> = { mouse0: 'LMB', mouse2: 'RMB', '1': '1', '2': '2', '3': '3', '4': '4', q: 'Q' };

interface HotbarSlot { key: SkillKey; el: HTMLElement; cd: HTMLElement; cdt: HTMLElement; def: SkillDef | null }
let slots: HotbarSlot[] = [];
/** the hero the hotbar was built for */
let builtFor: Player | null = null;
let bannerTimer: ReturnType<typeof setTimeout> | undefined;
/** how many times the banner was shown: the engine's begins again at each (`bannerPanel.ts`) */
let bannersShown = 0;
let mmCtx: CanvasRenderingContext2D;

export function initHud(): void {
  // (the choice first: the badge is drawn over it, as its z-index had it)
  drawDecision();
  drawWaveBadge();
  drawBanner();
  drawAimMarks();
  drawStatusRow();
  drawDuelPanels();
  drawParty();
  drawDownedPanels();
  drawDiag();
  drawChat();
  drawTouch();
  drawLobbyPanels();
  drawVillageCard();
  // (the tooltip last: over the modals, as its z-index stood it)
  drawSummary();
  drawToasts();
  drawHeroes();
  drawSaves();
  drawPause();
  drawDialogs();
  drawCoop();
  drawCoopBar();
  drawCrest();
  drawDrink();
  drawTrade();
  drawInspect();
  drawReadying();
  drawMerchant();
  drawVillageMap();
  drawGuide();
  drawItemSheet();
  drawTooltip();
  drawBottomBar();
  // (the minimap's column, the training's tracker in it)
  initMinimapColumn();
  initTrainingPanel();
  mmCtx = $<HTMLCanvasElement>('#minimap').getContext('2d')!;
  fitBagBar();
  on('lootGained', renderSpoils);
  on('waveStarted', () => renderSpoils());
}

/** The room the bag's panel leaves at the window's left (`--bag-room`, css px), where the bottom bar stands with the
 *  bag open (`#hud.bag`): read as the panel's size or the window's changes, never a frame (its width, not where it
 *  stands: it slides in from aside). */
function fitBagBar(): void {
  const panel = $('.menu-right');
  const fit = () => $('#hud').style.setProperty('--bag-room', `${window.innerWidth - panel.getBoundingClientRect().width}px`);
  new ResizeObserver(fit).observe(panel);
  window.addEventListener('resize', fit);
}

/** The HUD shown or not: a run's whole, or the lobby's, its minimap alone and with `practice` the run's bottom bar. */
export function showHud(v: boolean, lobby = false, practice = false, bag = false): void {
  $('#hud').classList.toggle('hidden', !v);
  $('#hud').classList.toggle('lobby', lobby);
  $('#hud').classList.toggle('practice', practice);
  // (the bag open where the bottom bar is its skill bar: ui/menus.ts `barInBag`)
  $('#hud').classList.toggle('bag', bag);
  // (the target frame is the engine's, not the page's: hidden with the HUD and in the lobby)
  if (!v || lobby) showTarget(null, false);
  $('.mm-title').textContent = lobby ? 'Wardenhollow' : 'The Last Stand';
  if (!lobby) minimapOut(true);
}

/** whether the minimap is out, as the village last asked */
let minimapShown = true;
function minimapOut(shown: boolean): void {
  if (shown === minimapShown) return;
  minimapShown = shown;
  $('#minimap-wrap').classList.toggle('hidden', !shown);
}

/** The village's frame of the minimap: out while the village takes the hero's input (no panel, map or screen over
 *  it), as in a run, so a player knows it before their first fight. Inside a house (`indoors`) its column stands with
 *  the minimap and the rest of it put away, so a quest's card under it still shows there (ui/questTracker.ts). */
export function updateVillageMinimap(_dt: number, visible: boolean, indoors = false): void {
  if (G.mode === 'run') return;
  minimapOut(visible || indoors);
  setIndoors(!visible && indoors);
}

/** whether the minimap's column stands inside a house, its card alone (as last set) */
let indoorsShown = false;
function setIndoors(on: boolean): void {
  if (on === indoorsShown) return;
  indoorsShown = on;
  $('#minimap-wrap').classList.toggle('indoors', on);
}

/** Warms up the village minimap plan canvas once under the loading screen: its first draw takes ~20 ms, which would
 *  otherwise stall the first frame after the reveal (`drawVillageOnMinimap`). Live rendering runs on GPU panels in
 *  `minimapGpu.ts`. */
export function readyMinimap(): void {
  const c = mmCtx, W = 200;
  c.save();
  c.translate(W / 2, W / 2);
  drawVillageOnMinimap(c, W);
  c.restore();
}

/**
 * The run's HUD laid out under the loading screen, its banner with it (hidden again as the lobby is entered, the
 * banner by its own fade): their first raster builds Skia's programs on the GPU process's main thread, and on a
 * first visit the run's first frames after the fight's loading bar held up 285 ms for its 26 (`npm run stalls --
 * --scenario boot`, the frames held up from Start). The status row's icons with it (`statusRowAhead`).
 */
export function layOutHudAhead(): void {
  showHud(true);
  banner('The Last Stand', 'Wave 1');
  slotsAhead(true);
  statusRowAhead();
}

/**
 * Each slot of the bar laid out ahead as a cooldown, a lack of energy and a cast show it (`busy`), or at rest (not):
 * the boot rasters both in turn under the loading screen (the cooldown's sweep first drawn as the hero walked into the
 * yard held a first visit's GPU process 1.1 s, and the bar at rest, rastered ahead in its busy look alone, 0.8 s:
 * `npm run stalls -- --scenario walks`). The next update puts each right.
 */
export function slotsAhead(busy: boolean): void {
  for (const slot of slots) {
    setStyle(slot.cd, '--p', pct(busy ? 0.5 : 0));
    setText(slot.cdt, busy ? '3' : '');
    for (const look of ['nomana', 'active', 'busy']) slot.el.classList.toggle(look, busy);
  }
}

/** Whether two skill definitions show the same hotbar icon (a weapon-style switch makes fresh `SkillDef` objects via
 *  `forStyle` even for unchanged skills: only the tooltip's numbers differ). */
function sameSkillFace(a: SkillDef | null, b: SkillDef | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.impl === b.impl && a.icon.color === b.icon.color && a.icon.glyph === b.icon.glyph
    && skillArt(a) === skillArt(b);
}

/** Update a kept hotbar slot's icon and classes in place so `hotbarPanel.ts` keeps all 42 hotbar panels instead of
 *  destroying and repainting every slot on a weapon-style swap. */
function setSlotFace(el: HTMLElement, def: SkillDef | null): void {
  el.classList.toggle('empty', !def);
  const oldIcon = el.querySelector<HTMLElement>('.icon');
  if (!def) {
    delete el.dataset.impl;
    el.classList.remove('art');
    el.style.background = '';
    oldIcon?.remove();
    return;
  }
  el.dataset.impl = def.impl;
  const c = def.icon.color, art = skillArt(def);
  el.classList.toggle('art', !!art);
  el.style.background = art ? '' : `radial-gradient(circle at 50% 40%, ${c}40, #0b0a0c 75%)`;
  const icon = oldIcon ?? document.createElement('span');
  icon.className = art ? 'icon art' : 'icon';
  if (art) {
    icon.style.color = '';
    icon.style.backgroundImage = `url('${art}')`;
    icon.textContent = '';
  } else {
    icon.style.backgroundImage = '';
    icon.style.color = c;
    icon.textContent = def.icon.glyph;
  }
  if (!oldIcon) el.prepend(icon);
}

/** Build the in-run hotbar from the player's current loadout, updating kept slot elements in place so weapon-style
 *  swaps never destroy and repaint all 7 hotbar slots. */
export function buildHotbar(player: Player): void {
  const bar = $('#hotbar');
  const kept = slots.length === SKILL_KEYS.length && slots.every((s) => s.el.parentElement === bar);
  if (kept) {
    let anyDef = false;
    for (const slot of slots) {
      const def = player.skillAt(slot.key)?.def ?? null;
      if (slot.def === def) continue;
      anyDef = true;
      const prev = slot.def;
      slot.def = def;
      if (!sameSkillFace(prev, def)) setSlotFace(slot.el, def);
    }
    if (builtFor === player && !anyDef) return;
    builtFor = player;
    buildTouchSkills();
    return;
  }
  builtFor = player;
  bar.innerHTML = '';
  slots = SKILL_KEYS.map((key) => {
    const def = player.skillAt(key)?.def ?? null;
    const el = makeSkillSlot(def, key, 'none');
    if (key === 'q') el.classList.add('sep');
    const entry: HotbarSlot = { key, el, cd: $('.cd', el), cdt: $('.cdt', el), def };
    bindTooltip(el, () => (entry.def ? skillTooltip(entry.def, true)() : null));
    bar.appendChild(el);
    return entry;
  });
  // Circular (touch -> hud -> touch) but only used at runtime, which is safe.
  buildTouchSkills();
}

/** A skill icon slot. `def` null renders an empty slot; `key` adds a key label; `tooltip`: as the hero has the skill,
 *  its base figures alone (another save's), or none. */
/** What a skill's icon says over its sweep: the seconds of cooldown `left`, else the times its cost is raised (`raise`,
 *  Bloodrush cast again within its cooldown at a full Frenzy: "×2"), else nothing. */
export function cooldownText(left: number, raise: number): string {
  if (left > 0.05) return left < 1 ? left.toFixed(1) : String(Math.ceil(left));
  return raise > 1 ? `×${raise}` : '';
}

export function makeSkillSlot(def: SkillDef | null, key?: SkillKey, tooltip: 'hero' | 'base' | 'none' = 'hero'): HTMLElement {
  const el = document.createElement('div');
  el.className = 'slot' + (def ? '' : ' empty');
  const label = key ? `<span class="key">${KEY_LABEL[key]}</span>` : '';
  if (!def) {
    el.innerHTML = `<div class="cd"></div><div class="cdt"></div>${label}`;
    return el;
  }
  el.dataset.impl = def.impl;
  const c = def.icon.color, art = skillArt(def);
  // (a painted icon fills the slot, its frame drawn over it; a glyph glows in its colour)
  if (art) el.classList.add('art');
  else el.style.background = `radial-gradient(circle at 50% 40%, ${c}40, #0b0a0c 75%)`;
  const icon = art ? `<span class="icon art" style="background-image:url('${art}')"></span>` : `<span class="icon" style="color:${c}">${def.icon.glyph}</span>`;
  el.innerHTML = `${icon}<div class="cd"></div><div class="cdt"></div>${label}`;
  if (tooltip !== 'none') bindTooltip(el, skillTooltip(def, tooltip === 'hero'));
  return el;
}
export function banner(title: string, sub = ''): void {
  const b = $('#banner');
  // (shown, its fade begun again by its animations; hidden, shown it begins: a size read to begin it again laid the
  // page out in the middle of a run's start, 11.5 ms of its frame, `npm run stalls -- --scenario boot`)
  if (b.classList.contains('hidden')) b.classList.remove('hidden');
  else for (const animation of b.getAnimations()) { animation.cancel(); animation.play(); }
  $('.b-title', b).textContent = title;
  $('.b-sub', b).textContent = sub;
  b.dataset.shown = String(++bannersShown);
  // gone as its fade ends (its end follows the animation wherever it's taken: the lab ends it before a picture, and
  // left to a timer of its own it hid by the browser's clock, so a picture had it on the page or not, the HUD's
  // layers laid out another way); the timer only where no fade runs
  const hide = (): void => { clearTimeout(bannerTimer); b.classList.add('hidden'); };
  b.onanimationend = (event) => { if (event.target === b) hide(); };
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(hide, 2800);
}

/** The unbanked spoils as counts per rarity ("2 Epic"): what the items are shows only once banked. */
export function rarityChips(bag: Item[], cls = 'chip'): string {
  return rarityCounts(bag).map(({ rarity, n }) => `<span class="${cls}" data-r="${rarity.id}" style="color:${rarity.color}">${n} ${rarity.name}</span>`).join('');
}

let refreshDecision: (() => void) | null = null;
let decisionTimer: ReturnType<typeof setTimeout> | undefined;
/** The choice folds down to its two buttons after this long (once the player has been taught it: `choiceTaught`). */
const DECISION_DETAILS_MS = 10000;
/** A boss this many waves ahead or nearer is named on the choice. */
const BOSS_NEAR = 2;
/** How long the choice takes to fold back into the wave badge (`dc-close` in _hud.scss). */
const DECISION_CLOSE_MS = 650;

/**
 * The choice after a wave unfolds from the wave badge at the top (the badge fades as its frame grows
 * out of it), shows the details for a while, then folds down to its buttons. Called again while it
 * shows (a partner's vote, new loot), it only refreshes.
 */
export function showDecision(): void {
  const r = G.run;
  if (!r) return;
  const box = $('#decision');
  if (box.classList.contains('hidden') || box.classList.contains('closing')) {
    clearTimeout(decisionTimer);
    box.classList.remove('hidden', 'closing', 'compact', 'opening');
    void box.offsetWidth;   // restart the unfolding
    box.classList.add('opening');
    $('#wavebadge').classList.remove('back');
    $('#wavebadge').classList.add('morphed');
    // a new player's choice stays unfolded (it doesn't fold to its buttons by itself) until they have banked a few times
    const taught = choiceTaught();
    box.classList.toggle('taught', taught);
    if (!taught) decisionTimer = setTimeout(() => box.classList.add('compact'), DECISION_DETAILS_MS);
  }
  const refresh = () => {
    if (box.classList.contains('hidden') || box.classList.contains('closing')) return;
    $('.dc-title', box).textContent = `Wave ${r.wave} is broken`;
    const bag = $('.dc-bag', box);
    bag.innerHTML = '';
    if (!r.bag.length) bag.innerHTML = '<span class="chip" style="color:#9a8f7c">No spoils yet</span>';
    // what they are stays hidden until banked: the gamble is on the counts alone
    else bag.innerHTML = rarityChips(r.bag) + '<span class="chip sealed">revealed when you bank</span>';
    // with nothing in the bag there's nothing to lose
    $('.dc-risk', box).innerHTML = `If you fall, <b>${r.bag.length} unbanked item${r.bag.length === 1 ? '' : 's'}</b> will be lost forever.`;
    $('.dc-risk', box).classList.toggle('hidden', !r.bag.length);
    $('.bank-label', box).textContent = r.training ? 'Leave training' : 'Bank spoils & leave';
    if (r.training) bag.textContent = 'Training · No loot or score';
    const next = r.training ? r.wave : r.wave + 1;
    // co-op: the next wave waits for everyone staying
    const waiting = waitingForParty();
    // (a guest's Continue on its way to the host, or the next boss readying: its key cap a spinner till it's counted,
    // the labels as they were, and the button back if it never is; from the owner: "replace key with spinner while
    // sending", as its key does nothing meanwhile)
    $('.cont', box).classList.toggle('sending', !!r.sending);
    // (a boss's own wave named by its stake, not its label: "Face wave 55 (Ossuary Twins)" widened the button past
    // the choice's frame, #1095)
    const bossNext = bossOfWave(G.arena.biome, next)?.short;
    $('.cont-label', box).textContent = waiting ? 'Waiting for the others…'
      : r.training ? `Repeat wave ${r.wave}` : bossNext ? `Face wave ${next}` : `Continue to wave ${next}`;
    $<HTMLButtonElement>('.cont', box).disabled = waiting || !!r.sending;
    const party = partyDecision();
    $('.dc-party', box).textContent = party;
    $('.dc-party', box).classList.toggle('hidden', !party);
    // what each choice stakes, a small line inside its button (training stakes nothing, and its buttons are main's);
    // co-op: each keeps their own spoils, and a bank takes only yours out of the run. The next boss named once near,
    // and on its own wave
    box.classList.toggle('staked', !r.training);
    $('.bank-stake', box).textContent = r.training ? '' : isCoop() ? 'Keep yours · the rest fight on' : 'Keep all you carry · the run ends';
    // (the next boss wave's boss, its rung on the battleground's ladder)
    const boss = Math.ceil(next / WAVES.bossEvery) * WAVES.bossEvery;
    const bossShort = bossOfWave(G.arena.biome, boss)?.short;
    $('.cont-stake', box).textContent = r.training || waiting ? ''
      : bossNext ? `Boss: ${bossNext} · better loot`
      : bossShort && boss - r.wave <= BOSS_NEAR ? `${bossShort} at wave ${boss} · better loot` : 'A harder wave · better loot';
  };
  refresh();
  refreshDecision = refresh;
}

/** Folds the choice back into the wave badge, which pops up again (with the next wave's number). */
export function hideDecision(): void {
  const box = $('#decision'), badge = $('#wavebadge');
  if (box.classList.contains('hidden') || box.classList.contains('closing')) return;
  clearTimeout(decisionTimer);
  box.classList.remove('opening');
  box.classList.add('closing');
  // the badge fades in under the shrinking circle, and flares once the box is gone
  decisionTimer = setTimeout(() => {
    badge.classList.remove('morphed');
    decisionTimer = setTimeout(() => {
      box.classList.add('hidden');
      box.classList.remove('closing', 'compact');
      badge.classList.add('back');
    }, DECISION_CLOSE_MS * 0.6);
  }, DECISION_CLOSE_MS * 0.4);
}

/** The choice gone at once, mid-animation or not: a run left without choosing (abandoned, or a new one starting) must not
 * show the last one's. */
export function resetDecision(): void {
  clearTimeout(decisionTimer);
  $('#decision').classList.remove('opening', 'closing', 'compact');
  $('#decision').classList.add('hidden');
  $('#wavebadge').classList.remove('morphed', 'back');
}

/** `gained`: the item just added, whose rarity's count pulses. */
export function renderSpoils(gained?: Item): void {
  const r = G.run;
  if (!r) return;
  $('#spoils').classList.toggle('hidden', r.training);
  $('.sp-count').textContent = String(r.bag.length);
  const list = $('.sp-list');
  list.innerHTML = rarityChips(r.bag, 'sp-r');
  if (gained) list.querySelector(`[data-r="${gained.rarity}"]`)?.classList.add('bump');
  refreshDecision?.();
}

/** The Frenzy pips' colours, a pip a stack: from a hot orange through red to a deep blood red at the last. */
function pipColour(i: number): string {
  const k = i / (FRENZY.unchained - 1);
  const r = Math.round(255 - 115 * k), g = Math.round(176 * (1 - k) ** 1.4 + 14 * k), b = Math.round(64 * (1 - k) + 14 * k);
  return `rgb(${r},${g},${b})`;
}

/** what the Frenzy pips last showed (stacks, cap, shown), written to the page only as it changes */
let frenzyShown = '';

/**
 * The warrior's Frenzy (combat/frenzy.ts) as a row of pips over the skill bar, while a skill on it builds or spends
 * it: lit a pip a stack, the five past the usual cap shown only under Unchained. Written only as it changes: nothing of
 * it moves every frame.
 */
function updateFrenzy(p: Player): void {
  const el = h('#frenzy');
  const uses = buildsFrenzy(p);
  const cap = frenzyCap(p), state = uses ? `${p.frenzy}/${cap}` : '';
  if (state === frenzyShown) return;
  frenzyShown = state;
  el.classList.toggle('hidden', !uses);
  if (!uses) return;
  const pips = h('#frenzy .fz-pips');
  if (!pips.children.length) {
    for (let i = 0; i < FRENZY.unchained; i++) {
      const pip = document.createElement('i');
      pip.style.setProperty('--c', pipColour(i));
      pips.append(pip);
    }
  }
  [...pips.children].forEach((pip, i) => {
    pip.classList.toggle('on', i < p.frenzy);
    pip.classList.toggle('extra', i >= FRENZY.cap);
    pip.classList.toggle('shown', i < cap);
  });
  el.classList.toggle('unchained', cap > FRENZY.cap);
  el.classList.toggle('full', p.frenzy >= FRENZY.cap);
  el.setAttribute('aria-valuemax', String(cap));
  el.setAttribute('aria-valuenow', String(p.frenzy));
}

// The HUD updates every frame. Look static elements up once, and only write values that
// changed: every DOM write invalidates style, which the browser then recalculates.
const hudEls = new Map<string, HTMLElement>();
const h = (s: string): HTMLElement => { let e = hudEls.get(s); if (!e) hudEls.set(s, e = $(s)); return e; };
const written = new WeakMap<Element, string>();
function setText(el: Element, v: string): void { if (written.get(el) !== v) { el.textContent = v; written.set(el, v); } }
/** `v` shown in `el`, whatever wrote it last (its text read: a single node's, no layout) */
function showText(el: Element, v: string): void { if (el.textContent !== v) el.textContent = v; }
function setStyle(el: HTMLElement, prop: string, v: string): void {
  const key = `${prop}:${v}`;
  if (written.get(el) !== key) { el.style.setProperty(prop, v); written.set(el, key); }
}
const pct = (k: number): string => `${(k * 100).toFixed(1)}%`;
let partyT = 0;

/** The held countdown's line: on the host, who it waits for by name tag (two at the most, else how many: the
 *  party frames say how far each is); on a guest, which isn't told, the players. */
function waitingFor(guests: string[]): string {
  if (!guests.length) return 'Waiting for players…';
  if (guests.length > 2) return `Waiting for ${guests.length} players…`;
  return `Waiting for ${guests.join(' and ')}…`;
}

export function updateHud(): void {
  // (in the lobby's practice, the bottom bar alone: there is no run)
  const p = G.player, r = G.mode === 'run' ? G.run : null;
  if (!p) return;
  // (a skill's card showing keeps its raised cost up to the moment: Bloodrush's)
  updateSkillCost();
  const s = p.stats;
  const lifeK = Math.max(0, p.life / s.maxLife);
  setStyle(h('.bar.life .fill'), 'width', pct(lifeK));
  setStyle(h('.bar.life .lag'), 'width', pct(lifeK));
  h('.bar.life').classList.toggle('low', lifeK < 0.3);
  setText(h('.bar.life .txt'), barReading(p.life, s.maxLife, 'up'));
  setStyle(h('.bar.energy .fill'), 'width', pct(p.energy / s.maxEnergy));
  setText(h('.bar.energy .txt'), barReading(p.energy, s.maxEnergy, 'down'));
  updateFrenzy(p);
  // (against what it shows, not what it last wrote: a duel writes its rounds there (ui/duelHud.ts), and a run after
  // one at the wave last written here kept the duel's last round, from play: "players sometimes see the wrong wave
  // number (often wave 1)", #855)
  if (r && !r.duel) showText(h('.gem-num'), String(r.wave));

  for (const slot of slots) {
    const sk = p.skillAt(slot.key);
    if (!sk) continue;
    // cooldowns belong to the skill, so duplicates on several keys share one timer
    const left = p.cooldownLeft(sk.def.impl), total = p.cooldownOf(sk.def);
    const k = total > 0 ? left / total : 0;
    setStyle(slot.cd, '--p', pct(k));
    setText(slot.cdt, cooldownText(left, p.costOf(sk.def) / sk.def.cost));
    slot.el.classList.toggle('nomana', p.energy < (sk.def.channel ? sk.def.cost * 0.2 : p.costOf(sk.def)));
    slot.el.classList.toggle('active', p.channel?.key === slot.key || p.casting?.skill === sk || p.aiming?.key === slot.key);
    slot.el.classList.toggle('busy', p.heldUp(sk));
  }

  // the status row over the health bar: his effects in a fight alone (ui/statusRow.ts)
  updateStatusRow(p, !!r);

  if (!r) return;
  // objectives
  const ol = h('.obj-line');
  const txt = r.duel ? duelObjective(r.duel)
    : r.phase === 'countdown' && r.held ? waitingFor(readying.guests)
    : r.phase === 'countdown' ? `Wave ${r.wave} begins in ${Math.ceil(r.timer)}…`
    : r.phase === 'fighting' ? `Eliminate all enemies (${r.remaining})`
    : r.phase === 'cleared' ? (G.player.active ? (r.training ? 'Leave training or repeat this wave' : 'Bank your spoils or continue') : 'The others decide')
    : G.player.out === 'watching' ? 'Watching your party' : G.player.out === 'banked' ? (r.training ? 'Training complete' : 'Spoils banked') : G.player.out === 'dead' ? 'Fallen' : 'The run is over';

  setText(h('.obj-line .obj-text'), txt);
  ol.classList.toggle('done', r.phase === 'cleared');

  // co-op: the partners' choices after a wave come in as the host reports them
  if (r.phase === 'cleared' && isCoop()) { partyT -= G.dt; if (partyT <= 0) { partyT = 0.25; refreshDecision?.(); } }

  updateTarget();
}

const _targetNear: Enemy[] = [];

function updateTarget() {
  // (an encounter's main boss, never one of its guards: from play, the bar named a guard "The Bell-Warden" at the
  // Ossuary Cantor's wave; each guard's own bar is over it in the world)
  let e: Enemy | undefined;
  const list = G.enemies;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x.boss && !x.guard && x.alive) { e = x; break; }
  }
  if (!e) {
    let best = 2.2;
    const gx = input.ground.x, gz = input.ground.z;
    queryFoeBox(gx - 3.5, gz - 3.5, gx + 3.5, gz + 3.5, _targetNear);
    for (let i = 0; i < _targetNear.length; i++) {
      const x = _targetNear[i];
      // (a partner's stand-in is no foe: framed, he showed as one with a foe's bar, from play: "in coop sometimes
      // another player appears as enemy with its enemy health bar")
      if (!x.alive || x.spawning || x.ally) continue;
      const d = Math.hypot(x.pos.x - gx, x.pos.z - gz) - x.radius;
      if (d < best) { best = d; e = x; }
    }
    _targetNear.length = 0;
  }
  const duel = h('#hud').classList.contains('duel');
  if (!e) { showTarget(null, duel); return; }
  showTarget({
    // (a pair sharing one life named as the pair while both stand: data/enemies.ts `pair`)
    name: e.def.pair && partnerOf(e) ? e.def.pair : e.name,
    sub: e.guard ? 'Guard' : e.boss ? bossLine(e) : e.hero ? 'Hero' : '',
    life: e.life / e.maxLife,
    // (a guard aimed at is a target as any foe is, named a guard: no boss's bar of its own)
    boss: e.boss && !e.guard,
  }, duel);
}

/** A boss's line under its name: warded, and by how many guards still standing, while its guards stand (so the
 *  player knows why it takes so little and what to strike first). */
function bossLine(e: Enemy): string {
  if (!e.warded) return 'Boss';
  const guards = G.enemies.filter((x) => x.guard && x.alive).length;
  return guards ? `Boss · Warded while ${guards} ${guards === 1 ? 'guard stands' : 'guards stand'}` : 'Boss · Warded';
}
