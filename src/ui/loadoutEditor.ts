// Lobby spell loadout editor: the key bar, and a spellbook row (every class spell) that opens over it only to remap:
// the chevron beside the bar, or a click on a key (which picks that key). Click a key then a skill (or tap, on touch)
// to bind; drag spellbook -> key to bind (duplicates allowed), key -> key to swap, key -> spellbook (or right-click)
// to clear. Saved via Player.bind (cookie), one loadout per weapon style for a class whose skills depend on the gear
// held. The key bar is the run's own skill bar with the bag open on a desktop (`barLayout`: the HUD's bottom bar, the
// book over it under the Frenzy's pips), and the loadout panel's own row on touch and on a short or upright screen.
import { emit } from '../events';
import { G } from '../state';
import { SKILL_KEYS, usableFirst } from '../loot/loadout';
import { makeSkillSlot } from './hud';
import { hideTooltip } from './tooltip';
import { isTouch } from './touch';
import { barLayout } from './menus';
import { sfx } from '../core/audio';
import { cachedId } from './domCache';
import type { SkillKey } from '../types';
import type { HeldStyle } from '../types';

const STYLE_NAME: Record<HeldStyle, string> = {
  shield: 'Weapon and shield', twoHanded: 'Two-handed weapon', dual: 'A weapon in each hand', oneHanded: 'One-handed weapon',
  arcane: 'Arcane staff', fire: 'Fire staff', lightning: 'Lightning staff', healing: 'Healing staff', bare: 'No staff',
};

type Payload = { kind: 'book'; id: string } | { kind: 'slot'; key: SkillKey };
let drag: Payload | null = null;
let onChange: () => void = () => {};
/** the key picked to receive the next skill clicked (or tapped) in the book */
let picked: SkillKey | null = null;
let open = false;

const book = () => document.getElementById('spellbook')!;
const bar = () => document.getElementById('loadout-bar')!;
const hud = () => document.getElementById('hud')!;
const TOGGLES = ['lo-toggle', 'bb-toggle'];

/** Whether the run's bottom bar is the key bar now: the bag open where it shows (`#hud.bag`, set by main.ts). */
const onHotbar = (): boolean => hud().classList.contains('bag');

export function initLoadoutEditor(changed: () => void): void {
  onChange = changed;
  document.getElementById('btn-lo-reset')!.onclick = () => { G.player.resetLoadout(); picked = null; hideTooltip(); sfx.click(); commit(); };
  for (const id of TOGGLES) document.getElementById(id)!.onclick = () => { sfx.click(); openBook(!open); };
  // dropping a key onto the spellbook clears it
  const b = book();
  b.addEventListener('dragover', (e) => { if (drag?.kind === 'slot') { e.preventDefault(); b.classList.add('over'); } });
  b.addEventListener('dragleave', () => b.classList.remove('over'));
  b.addEventListener('drop', (e) => {
    e.preventDefault();
    if (drag?.kind === 'slot') { G.player.bind(drag.key, null); sfx.salvage(); }
    endDrag();
    commit();
  });
  wireHotbar();
}

let bookHomeBarEl: HTMLElement | null = null;

/** The skill book where the key bar is: over the run's bottom bar (under the Frenzy's pips) on a desktop, in the
 *  loadout's panel over its own row elsewhere. Moved only when its place changes. */
export function placeBook(): void {
  const lo = cachedId('lo-book')!;
  const isBar = barLayout();
  let home: HTMLElement;
  if (isBar) {
    if (!bookHomeBarEl || !bookHomeBarEl.isConnected) bookHomeBarEl = hud().querySelector<HTMLElement>('.bb-book');
    home = bookHomeBarEl!;
  } else {
    home = cachedId('loadout')!;
  }
  if (lo.parentElement === home) return;
  if (home.id === 'loadout') home.prepend(lo);
  else home.appendChild(lo);
  // (switching from desktop `barLayout` to mobile/short reveals `#loadout-bar` and `#spellbook`: bring them up to date)
  if (!isBar) renderLoadoutEditor();
}

/** Open the skill book over the key bar, or close it (which drops a picked key). */
export function openBook(v: boolean): void {
  open = v;
  placeBook();
  document.getElementById('loadout')!.classList.toggle('open', v);
  hud().classList.toggle('book-open', v);
  for (const id of TOGGLES) {
    const t = document.getElementById(id)!;
    t.setAttribute('aria-expanded', String(v));
    t.title = v ? 'Close the skill book' : 'Remap keys';
    t.setAttribute('aria-label', t.title);
  }
  if (v || picked) {
    if (!v) picked = null;
    renderLoadoutEditor();
  }
}

function startDrag(e: DragEvent, payload: Payload, el: HTMLElement): void {
  drag = payload;
  hideTooltip();
  e.dataTransfer!.effectAllowed = 'copyMove';
  e.dataTransfer!.setData('text/plain', payload.kind);
  el.classList.add('dragging');
  document.body.classList.add('lo-drag-' + payload.kind);
}

function endDrag(): void {
  drag = null;
  document.body.classList.remove('lo-drag-book', 'lo-drag-slot');
  document.querySelectorAll('#lo-book .over, #loadout-bar .over, #hotbar .over, .slot.dragging')
    .forEach((n) => n.classList.remove('over', 'dragging'));
}

function commit(): void {
  renderLoadoutEditor();
  onChange();
  markHotbar();
}

function dropOnKey(key: SkillKey): void {
  const p = G.player;
  if (!drag) return;
  if (drag.kind === 'book') p.bind(key, drag.id);
  else if (drag.key !== key) {
    // swap the two keys' spells
    const a = p.loadout[drag.key], b = p.loadout[key];
    p.bind(key, a);
    p.bind(drag.key, b);
  }
  sfx.click();
}

/** A key clicked (or tapped): picked (opening the book), again to let it go; touch has no right-click, so a second
 *  tap clears it. */
function clickKey(key: SkillKey): void {
  hideTooltip();
  if (picked !== key) { picked = key; sfx.click(); openBook(true); emit('skillKeyPicked'); }
  else if (isTouch()) { G.player.bind(key, null); picked = null; sfx.salvage(); }
  else { picked = null; sfx.click(); }
  commit();
}

/** A key's binding cleared (its right-click). */
function clearKey(key: SkillKey): void {
  G.player.bind(key, null);
  hideTooltip();
  sfx.salvage();
  commit();
}

/** The key a slot of the run's bottom bar is, while it's the key bar (none in a run or practice). */
function hotbarKey(target: EventTarget | null): SkillKey | null {
  if (!onHotbar() || !(target instanceof Element)) return null;
  const slot = target.closest('#hotbar > .slot');
  if (!slot) return null;
  return SKILL_KEYS[[...slot.parentElement!.children].indexOf(slot)] ?? null;
}

/** The run's bottom bar as the key bar with the bag open: its slots take the clicks, drags and drops the panel's row
 *  takes, by one listener each on the bar (it's built again as the keys change: `buildHotbar`). */
function wireHotbar(): void {
  const hotbar = document.getElementById('hotbar')!;
  hotbar.addEventListener('click', (e) => { const key = hotbarKey(e.target); if (key) clickKey(key); });
  hotbar.addEventListener('contextmenu', (e) => {
    const key = hotbarKey(e.target);
    if (!key) return;
    e.preventDefault();
    if (G.player.skillAt(key)) clearKey(key);
  });
  hotbar.addEventListener('dragstart', (e) => {
    const key = hotbarKey(e.target);
    if (key) startDrag(e, { kind: 'slot', key }, (e.target as Element).closest<HTMLElement>('.slot')!);
  });
  hotbar.addEventListener('dragend', endDrag);
  hotbar.addEventListener('dragover', (e) => {
    if (!drag || !hotbarKey(e.target)) return;
    e.preventDefault();
    (e.target as Element).closest('.slot')!.classList.add('over');
  });
  hotbar.addEventListener('dragleave', (e) => { if (e.target instanceof Element) e.target.closest('.slot')?.classList.remove('over'); });
  hotbar.addEventListener('drop', (e) => {
    const key = hotbarKey(e.target);
    if (!key) return;
    e.preventDefault();
    dropOnKey(key);
    endDrag();
    commit();
  });
}

/** The run's bottom bar's slots as the key bar shows them: the picked one lit, those bound draggable (only with the
 *  bag open: in a run or practice a press on the bar drags nothing). */
export function markHotbar(): void {
  const editing = onHotbar();
  const slots = document.querySelectorAll<HTMLElement>('#hotbar > .slot');
  slots.forEach((el, i) => {
    const key = SKILL_KEYS[i];
    el.classList.toggle('picking', editing && key === picked);
    const drag = editing && !!G.player.skillAt(key);
    if (el.draggable !== drag) el.draggable = drag;
  });
}

/** last rendered signature of the spellbook and key bar: skipped when a gear swap changes neither */
let bookRendered = '';
let barRendered = '';

export function renderLoadoutEditor(): void {
  const p = G.player;
  placeBook();
  const desktopBar = barLayout();
  // the bindings shown belong to the weapon style held (each style keeps its own)
  const style = p.weaponStyle;
  // (on desktop `barLayout`, `#lo-book` is hidden until opened and `#loadout-bar` is hidden by `#hud.bag`: skip
  // rebuilding hidden DOM on weapon-style swaps so `#menu`'s and `bagBook`'s SheetTrees stay settled)
  if (!desktopBar || open) {
    const styleText = style ? `${style === 'bare' && !p.cls.schools ? 'Empty hands' : STYLE_NAME[style]} ·` : '';
    const styleEl = document.querySelector('#lo-book .lo-style-name')!;
    if (styleEl.textContent !== styleText) styleEl.textContent = styleText;

    const bookDefs = usableFirst([...p.known.values()].map((known) => known.def), p.gear);
    const bookKey = `${p.cls.id}|${style ?? ''}|${bookDefs.map((d) => `${d.impl}:${p.usable(d) ? 1 : 0}`).join(',')}`;
    const b = book();
    if (bookKey !== bookRendered || b.childElementCount !== bookDefs.length) {
      bookRendered = bookKey;
      b.innerHTML = '';
      for (const def of bookDefs) {
        const el = makeSkillSlot(def);
        el.classList.toggle('unusable', !p.usable(def));   // not with the gear held (see its tooltip)
        el.draggable = true;
        el.addEventListener('dragstart', (e) => startDrag(e, { kind: 'book', id: def.impl }, el));
        el.addEventListener('dragend', endDrag);
        // a clicked (or tapped) skill goes onto the picked key (with no key picked, a tap shows its tooltip)
        el.addEventListener('click', () => {
          if (!picked) return;
          p.bind(picked, def.impl);
          picked = null;
          hideTooltip();
          sfx.click();
          commit();
        });
        b.appendChild(el);
      }
    }
  }

  if (!desktopBar) {
    const barSkills = SKILL_KEYS.map((key) => p.skillAt(key));
    const barKey = `${p.cls.id}|${style ?? ''}|${picked ?? ''}|${barSkills.map((s) => s?.def.impl ?? '').join(',')}`;
    const k = bar();
    if (barKey !== barRendered || k.childElementCount !== SKILL_KEYS.length) {
      barRendered = barKey;
      k.innerHTML = '';
      SKILL_KEYS.forEach((key, i) => {
        const skill = barSkills[i];
        const el = makeSkillSlot(skill?.def ?? null, key);
        if (key === 'q') el.classList.add('sep');
        el.classList.toggle('picking', key === picked);
        el.addEventListener('click', () => clickKey(key));
        if (skill) {
          el.draggable = true;
          el.addEventListener('dragstart', (e) => startDrag(e, { kind: 'slot', key }, el));
          el.addEventListener('dragend', endDrag);
          el.addEventListener('contextmenu', (e) => { e.preventDefault(); clearKey(key); });
        }
        el.addEventListener('dragover', (e) => { if (drag) { e.preventDefault(); el.classList.add('over'); } });
        el.addEventListener('dragleave', () => el.classList.remove('over'));
        el.addEventListener('drop', (e) => { e.preventDefault(); dropOnKey(key); endDrag(); commit(); });
        k.appendChild(el);
      });
    }
  }
  markHotbar();
}
