// The run's bottom bar drawn by the engine (ui/kit; #973): the health and the energy either side of the skill bar
// (`hotbarPanel.ts`), the warrior's Frenzy over it (`frenzyPips.ts`), in one row at the foot of the screen; on touch a
// column of the two bars beside the top left buttons, the Frenzy under them, no skill bar (the touch controls' own
// buttons are its). It was `#bottombar`, styled by `_hud.scss` and `_touch.scss`, in px of the HUD's reference
// layout (the touch controls' scale on touch). The page's `#bottombar` stays, out of sight (`.kit-mirror`): `hud.ts`
// writes it as before, and the panels here follow it each frame (its bars' widths, words and low health, whether it
// shows: the lobby's practice and the watching bar hide it by the page's own rules). A fill's width eases as the
// page's did (`transition`), and low health pulses. With the bag open on a desktop (`#hud.bag`, main's #1041) it's
// the bag's key bar: it stands in the room the bag's panel leaves, its bars narrowed to leave the keys room, a chevron
// beside the keys opens the skill book over them (`bagBook.ts`), and its slots take the clicks and drags the loadout's
// own key bar takes (`loadoutEditor.ts` listens on the page's `#hotbar`; `kit/forward.ts` tells it).
import { Panel, onFrame, type Scaled } from './kit/panel';
import { pressable, standIn, type PressState } from './kit/press';
import { forwards } from './kit/forward';
import { HIGHLIGHT, alpha } from './kit/theme';
import { accent } from './diagFrame';
import { reducedMotion } from './kit/motion';
import { bagBookHeight, bagRoom, barTopIs, drawBagBook } from './bagBook';
import { input } from '../core/input';
import { uiScales } from './scale';
import { ease, easeOut, keyframed, now } from './kit/motion';
import type { TextStyle } from './overlay/paint';
import { holdLayout, type Length } from '../engine/ui';
import { HOTBAR_HEIGHT, followHotbar, hotbarWidth, makeHotbar, pageHotbarWidth, type Hotbar } from './hotbarPanel';
import { FRENZY_BLEED, frenzyKey, frenzyOf, frenzySize, paintFrenzy } from './frenzyPips';
import { shownOnPage } from './kit/shownOnPage';
import { cachedId } from './domCache';

const FRAME = '#a07c46';
const FRAME_DARK = '#4a3620';
/** a bar's colours: its well, its fill's three stops, the damage taken still shown */
const WELL: [string, string] = ['#0a0808', '#1a1414'];
const LIFE = ['#ff5a4a', '#c4141c', '#6a0408'];
const ENERGY = ['#7affd8', '#1fae8a', '#0a4a3c'];
const LAG = 'rgba(255,210,140,.45)';
/** the bottom bar's drop shadow (`filter: drop-shadow(0 6px 14px rgba(0,0,0,.85))`) */
const DROP = { blur: 14, y: 6, color: 'rgba(0,0,0,.85)' };
/** a fill's easing to a new width, the damage's after a wait, low health's pulse (s: their CSS transitions) */
const FILL_TIME = 0.1;
const LAG_TIME = 0.6;
const LAG_WAIT = 0.15;
const PULSE = 0.6;

/** A bar's size and edge, at a size of screen: the desktop's or the touch HUD's. */
interface BarFit { w: number; h: number; border: number; radius: number; text: TextStyle; label: boolean }

const TEXT: TextStyle = {
  face: 'display', size: 17, weight: 700, color: '#fff',
  shadows: [{ x: 0, y: 1, blur: 2, color: '#000' }, { x: 0, y: 0, blur: 4, color: '#000' }],
};
const LABEL: TextStyle = {
  face: 'body', size: 10, spacing: 2, upper: true, color: 'rgba(255,255,255,.55)',
  shadows: [{ x: 0, y: 1, blur: 2, color: '#000' }],
};
const DESKTOP: BarFit = { w: 300, h: 46, border: 2, radius: 23, text: TEXT, label: true };
/** a bar's width with the bag open: its room's half less 300, at most 300 (`#hud.bag .bar`) */
const BAG_BAR = { most: 300, less: 300 };
/**
 * What a narrow window leaves a desktop bar (px of the HUD): each takes half the row the keys leave, its label
 * shown from `label` wide, its words from `words`, the bar itself from `bare` (below it the bars go and the keys
 * stay), `edge` kept clear at each side of the window. At 300 each whatever the window, a window 628 css px wide
 * cut the health's and the energy's words off at its edges (from play on #975's preview: "all UI should be visible,
 * if some parts cannot be fit... they need to go, but other parts need to remain visible and functional").
 */
const NARROW = { label: 220, words: 110, bare: 48, edge: 8 };
/** the chevron beside the keys with the bag open (`#hud.bag #bb-toggle`): its width, its margin, its corners; its
 *  arrow (px of the art, its path drawn in a box 20 by 12), its slow beckon while the book is shut (its glow's opacity
 *  from 0.1 to 1 and back, 1.8 s a way; still at 0.7 with reduced motion) */
const TOGGLE = { width: 30, margin: [4, 0, 4, -3] as [number, number, number, number], radius: [0, 4, 4, 0] };
const CHEVRON = { w: 16, h: 10, line: 2.6 };
const BECKON = { period: 1.8, least: 0.1, still: 0.7 };
/** a slot of the key bar as the book binds it: picked, dragged over, or a drag under way (`#hud.bag #hotbar .slot`) */
const PICKED = { border: HIGHLIGHT, shadow: { blur: 16, color: alpha(HIGHLIGHT, 0.7) } };
const DROPPABLE = { border: alpha(HIGHLIGHT, 0.55), shadow: { blur: 10, color: alpha(HIGHLIGHT, 0.25) } };
const TOUCH: BarFit = { w: 220, h: 24, border: 1, radius: 12, text: { ...TEXT, size: 13 }, label: false };

/** A width easing to where it goes: from where it stood, from when (s), over how long. */
interface Eased { from: number; to: number; at: number; time: number; curve: (t: number) => number }

/** A bar drawn: which, its panels, its fill's and its damage's widths easing. */
interface DrawnBar {
  life: boolean;
  inner: { w: number; h: number };
  ring: Panel;
  /** the well inside its border, as wide as a full fill */
  well: Panel;
  fillClip: Panel;
  fill: Panel;
  glow: Panel;
  lagClip: Panel | null;
  text: Panel;
  fit: BarFit;
  filled: Eased;
  lag: Eased;
  pageEl: Element | null;
  fillEl: HTMLElement | null;
  lagEl: HTMLElement | null;
  txtEl: Element | null;
}

/** The bottom bar drawn, for the desktop or for touch. */
interface Drawn {
  touch: boolean;
  root: Panel;
  life: DrawnBar;
  energy: DrawnBar;
  hotbar: Hotbar | null;
  spacer: Panel | null;
  /** the chevron beside the keys with the bag open, and its beckoning glow (none on touch) */
  toggle: { panel: Panel; glow: Panel; arrow: Panel } | null;
  /** the row of the bars and the keys, and the Frenzy's room over it */
  row: Panel;
  /** the keys' room over the row (none on touch) */
  over: Panel | null;
  frenzyAt: Panel;
  frenzy: Panel;
  /** the pips' picture over their box, reaching past it by their ring and glow */
  frenzyArt: Panel;
}

let drawn: Drawn | null = null;

/** Where an eased width stands now. */
function easedNow(e: Eased): number {
  const t = e.time > 0 ? Math.max(0, Math.min(1, (now() - e.at) / e.time)) : 1;
  return e.from + (e.to - e.from) * e.curve(t);
}

/** `e` eased to `to` from where it stands, after `wait` s. */
function easeTo(e: Eased, to: number, wait = 0): void {
  if (e.to === to) return;
  e.from = easedNow(e);
  e.to = to;
  e.at = now() + wait;
}

/** (Painted in px of the art, as the atlas's context is scaled already: `scale` for what it doesn't scale.)
 *  A fill's three colours from top to bottom with its top's light line (`inset 0 1px 0 rgba(255,255,255,.35)`),
 *  `w` by `h` (the bar's whole width: a few px stretched across it blended at its ends with the atlas's empty
 *  pixels beside them), `bright` times as bright (low health's pulse at its height). */
function paintFill(stops: string[], w: number, h: number, bright: number) {
  return (c: CanvasRenderingContext2D, _scale: number): void => {
    const fill = c.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, stops[0]);
    fill.addColorStop(0.35, stops[1]);
    fill.addColorStop(1, stops[2]);
    c.filter = bright === 1 ? 'none' : `brightness(${bright})`;
    c.fillStyle = fill;
    c.fillRect(0, 0, w, h);
    c.filter = 'none';
    c.fillStyle = 'rgba(255,255,255,.35)';
    c.fillRect(0, 0, w, 1);
  };
}

/** The well's inner line and its shade from the top (`inset 0 0 0 1px $frame, inset 0 8px 14px rgba(0,0,0,.6)`),
 *  painted inside the bar's border, `radius` its corners on the side it's rounded. */
function paintWell(w: number, h: number, radii: number[]) {
  return (c: CanvasRenderingContext2D, scale: number): void => {
    const [W, H] = [w, h];
    const r = radii;
    c.save();
    c.beginPath();
    c.roundRect(0, 0, W, H, r);
    c.clip();
    c.shadowColor = 'rgba(0,0,0,.6)';
    c.shadowBlur = 14 * scale;
    c.shadowOffsetY = 8 * scale;
    c.fillStyle = '#000';
    c.beginPath();
    c.rect(-W, -H * 3, W * 3, H * 7);
    c.roundRect(0, 0, W, H, r);
    c.fill('evenodd');
    c.restore();
    c.lineWidth = 1;
    c.strokeStyle = FRAME;
    c.beginPath();
    c.roundRect(0.5, 0.5, W - 1, H - 1, r.map((v) => Math.max(0, v - 0.5)));
    c.stroke();
  };
}

/** A bar made in `parent`: the health (`life`) or the energy, at `fit`. */
function makeBar(parent: Panel, life: boolean, fit: BarFit, touch: boolean): DrawnBar {
  const { w, h, border: b, radius: r } = fit;
  const outer = touch ? [r, r, r, r] : life ? [r, 0, 0, r] : [0, r, r, 0];
  const border: [number, number, number, number] = touch ? [b, b, b, b] : life ? [b, 0, b, b] : [b, b, b, 0];
  const inner = { w: w - border[1] - border[3], h: h - border[0] - border[2] };
  const radii = outer.map((v) => Math.max(0, v - b));
  // (its black ring and the bar's drop shadow, laid out as if they weren't there)
  const ring = new Panel(parent, { border: 1, margin: -1 }, {
    border: '#000', radius: outer.map((v) => (v ? v + 1 : 0)) as [number, number, number, number], shadow: DROP,
  });
  const bar = new Panel(ring, { position: 'relative', width: w, height: h, border, overflow: 'hidden' }, {
    fill: WELL, border: FRAME_DARK, radius: outer as [number, number, number, number],
  });
  const full = { position: 'absolute', width: inner.w, height: inner.h } as const;
  const edge: [Length, Length, Length, Length] = life ? [0, 0, 0, 'auto'] : [0, 'auto', 0, 0];
  const anchored = { inset: edge };
  const round = { radius: radii as [number, number, number, number] };
  const well = new Panel(bar, { ...full, inset: 0 }, round).picture(`well${inner.w}x${inner.h}`, inner.w, inner.h,
    paintWell(inner.w, inner.h, radii));
  let lagClip: Panel | null = null;
  if (life) {
    lagClip = new Panel(bar, { position: 'absolute', ...anchored, height: inner.h, overflow: 'hidden' });
    new Panel(lagClip, { ...full, ...anchored }, { ...round, fill: LAG });
  }
  const fillClip = new Panel(bar, { position: 'absolute', ...anchored, height: inner.h, overflow: 'hidden' });
  const stops = life ? LIFE : ENERGY;
  const fill = new Panel(fillClip, { ...full, ...anchored }, round).picture('fill', inner.w, inner.h,
    paintFill(stops, inner.w, inner.h, 1));
  const glow = new Panel(fill, { position: 'absolute', inset: 0 }, { ...round, opacity: 0 }).picture('bright',
    inner.w, inner.h, paintFill(stops, inner.w, inner.h, 1.8));
  const middle = new Panel(bar, { position: 'absolute', inset: 0, alignItems: 'center', justify: 'center' });
  const text = new Panel(middle, {});
  if (fit.label && (touch || w >= NARROW.label)) {
    const label = new Panel(bar, { position: 'absolute', inset: life ? [3, 'auto', 'auto', 22] : [3, 22, 'auto', 'auto'] });
    label.say(life ? 'Health' : 'Energy', LABEL);
  }
  const eased = (time: number, curve: (t: number) => number): Eased => ({ from: 1, to: 1, at: 0, time, curve });
  const pageEl = document.querySelector(`#bottombar .bar.${life ? 'life' : 'energy'}`);
  return {
    life, inner, ring, well, fillClip, fill, glow, lagClip, text, fit,
    filled: eased(FILL_TIME, (t) => t), lag: eased(LAG_TIME, easeOut),
    pageEl,
    fillEl: pageEl?.querySelector<HTMLElement>('.fill') ?? null,
    lagEl: pageEl?.querySelector<HTMLElement>('.lag') ?? null,
    txtEl: pageEl?.querySelector('.txt') ?? null,
  };
}

/** The chevron's arrow (`M3 9.5l7-6.5 7 6.5` in a box 20 by 12), up, or down with the book open, in `color`. */
function paintChevron(color: string, down: boolean) {
  return (c: CanvasRenderingContext2D, _scale: number): void => {
    c.save();
    if (down) {
      c.translate(CHEVRON.w, CHEVRON.h);
      c.rotate(Math.PI);
    }
    c.scale(CHEVRON.w / 20, CHEVRON.h / 12);
    c.strokeStyle = color;
    c.lineWidth = CHEVRON.line;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(3, 9.5);
    c.lineTo(10, 3);
    c.lineTo(17, 9.5);
    c.stroke();
    c.restore();
  };
}

/** The chevron made in `row` after the keys, standing for the page's `#bb-toggle` (shown with the bag open). */
function makeToggle(row: Panel): Drawn['toggle'] {
  const page = document.getElementById('bb-toggle');
  const panel = new Panel(row, {
    position: 'relative', width: TOGGLE.width, shrink: 0, margin: TOGGLE.margin, alignSelf: 'stretch',
    alignItems: 'center',
    justify: 'center', border: 1,
  }, { fill: TRAY_FILL, border: alpha(FRAME, 0.6), radius: TOGGLE.radius as [number, number, number, number] });
  const glow = new Panel(panel, { position: 'absolute', inset: 0 }, {
    radius: TOGGLE.radius as [number, number, number, number], border: alpha(HIGHLIGHT, 0.5),
    shadow: { blur: 12, color: alpha(HIGHLIGHT, 0.75) }, opacity: 0,
  });
  const arrow = new Panel(panel, { width: CHEVRON.w, height: CHEVRON.h });
  if (page instanceof HTMLButtonElement) {
    const shows = (state: PressState): void => {
      panel.look({ fill: state === 'none' ? TRAY_FILL : TRAY_HOVER });
    };
    pressable({ panel, mirror: page, shows });
  }
  panel.show(false);
  return { panel, glow, arrow };
}

/** the chevron's tray (`$tray`), and brighter under the mouse (`filter: brightness(1.3)`) */
const TRAY_FILL: [string, string] = ['#1a1614', '#0a0909'];
const TRAY_HOVER: [string, string] = ['#221d1a', '#0d0c0c'];

/** The bottom bar made for the desktop or for touch, standing for the page's `#bottombar`; on the desktop its bars
 *  `w` wide (narrowed with the bag open). */
function make(touch: boolean, w = DESKTOP.w): Drawn {
  const scaled: Scaled = touch ? 'touch' : 'hud';
  const fit = touch ? { ...TOUCH, w: touchBarWidth() } : { ...DESKTOP, w };
  const root = new Panel(null, touch
    ? { position: 'absolute', direction: 'column', alignItems: 'stretch', gap: 4 }
    : { position: 'absolute', inset: ['auto', 0, 12, 0], direction: 'row', justify: 'center' }, {}, scaled);
  const row = touch ? root : new Panel(root, { position: 'relative', direction: 'row', alignItems: 'center' });
  const life = makeBar(row, true, fit, touch);
  // (the skill bar's room in the row, as tall as it: it's laid over the row, drawn after both bars as the page's
  // z-index drew it over them)
  const spacer = touch ? null : new Panel(row, { height: HOTBAR_HEIGHT });
  // (on touch the page's empty skill book's box stands between the bars, `.bb-above { display: contents }`: a second
  // gap of the column's between them, 5 px of the touch HUD where the kit's stood closer)
  if (touch) new Panel(row, { height: 0 });
  const toggle = touch ? null : makeToggle(row);
  const energy = makeBar(row, false, fit, touch);
  let hotbar: Hotbar | null = null;
  let over: Panel | null = null;
  if (!touch) {
    over = new Panel(row, { position: 'absolute', inset: 0, alignItems: 'center', justify: 'center' });
    hotbar = makeHotbar(over);
  }
  const frenzyAt = touch ? root : new Panel(row, {
    position: 'absolute', inset: ['auto', 0, '100%', 0], margin: [0, 0, 6, 0], justify: 'center',
  });
  const frenzy = new Panel(frenzyAt, touch ? { alignSelf: 'start' } : {});
  const frenzyArt = new Panel(frenzy, { position: 'absolute', inset: -FRENZY_BLEED });
  const page = document.getElementById('bottombar');
  if (page) standIn(page, row);
  for (const [bar, cls] of [[life, 'life'], [energy, 'energy']] as const) {
    const element = document.querySelector(`#bottombar .bar.${cls}`);
    if (element) standIn(element, bar.ring);
  }
  const pips = document.getElementById('frenzy');
  if (pips) standIn(pips, frenzy);
  const chevron = document.getElementById('bb-toggle');
  if (chevron && toggle) standIn(chevron, toggle.panel);
  return { touch, root, life, energy, hotbar, spacer, toggle, row, frenzyAt, frenzy, frenzyArt, over };
}

/** Whether the bottom bar is the bag's key bar now (`#hud.bag`: the bag open on a desktop). */
const inBag = (): boolean => !!document.getElementById('hud')?.classList.contains('bag');

/** A desktop bar's width now (px of the HUD): half the row the keys leave in the window, 300 at most, or with the
 *  bag open its room's half less 300. Under `NARROW.bare` the bars aren't drawn (`follow`). */
function barWidth(bag: boolean, room: number): number {
  const scale = uiScales.hud || 1;
  if (bag) return Math.round(Math.min(BAG_BAR.most, room / scale / 2 - BAG_BAR.less));
  // (the page's keys as they stand now: read off the drawn tray, a change of the keys (the yard's practice) remade the
  // bars once as the tray followed and again the frame after, 10 ms each with the CPU 4 times slower)
  const page = document.getElementById('hotbar');
  const keys = page ? pageHotbarWidth(page) : 2 * BAG_BAR.less;
  const avail = (innerWidth - 2 * NARROW.edge) / scale;
  return Math.floor(Math.min(DESKTOP.w, (avail - keys) / 2));
}

/** The chevron brought up to the page's: shown with the bag open, its arrow down with the book open, its glow
 *  beckoning while the book is shut. */
function followToggle(toggle: NonNullable<Drawn['toggle']>, bag: boolean): void {
  toggle.panel.show(bag);
  if (!bag) return;
  const open = !!document.getElementById('hud')?.classList.contains('book-open');
  const color = accent();
  toggle.arrow.picture(`chevron${color}${open ? 'down' : 'up'}`, CHEVRON.w, CHEVRON.h, paintChevron(color, open));
  const phase = (now() / BECKON.period) % 2;
  const swing = keyframed([[0, 0], [1, 1]], phase < 1 ? phase : 2 - phase, ease);
  const beckon = reducedMotion() ? BECKON.still : BECKON.least + (1 - BECKON.least) * swing;
  toggle.glow.look({ opacity: open ? 0 : beckon });
}

const boundSlots = new WeakSet<Panel>();

/** A slot of the key bar shown as the book binds it: picked, dragged over, or ringed while a drag is under way. */
let hasBoundSlots = false;

function followBinding(bar: Hotbar, bag: boolean): void {
  if (!bag && !hasBoundSlots) return;
  const bc = document.body.classList;
  const dragging = bag && (bc.contains('lo-drag-book') || bc.contains('lo-drag-slot'));
  let any = false;
  for (const slot of bar.slots) {
    const looks = slot.page.classList;
    const lit = bag && (looks.contains('picking') || looks.contains('over'));
    const mark = lit ? PICKED : dragging ? DROPPABLE : null;
    if (mark) {
      boundSlots.add(slot.root);
      any = true;
      slot.root.look({ border: mark.border, shadow: mark.shadow });
    } else if (boundSlots.has(slot.root)) {
      boundSlots.delete(slot.root);
      slot.root.look({ border: '#000', shadow: undefined });
    }
  }
  hasBoundSlots = any;
}

/** The key bar's slots and chevron as the pointer finds them with the bag open (`kit/forward.ts`): the page's
 *  element under a point, told the pointer's events as the page's own slots were (none in a run or practice: there a
 *  slot shows its tip alone, its press the world's). */
const BAG_KEYS = {
  elementAt(x: number, y: number): Element | null {
    if (!drawn?.hotbar || drawn.touch || !inBag() || !drawn.root.seen) return null;
    for (const slot of drawn.hotbar.slots) {
      const box = slot.root.rect();
      if (box && x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h) return slot.page;
    }
    return null;
  },
  hovers(): void {
    // (a slot shows no hover of its own: its tip is the mouse's over it)
  },
};

/** The touch bars' width (px: `--touch-bar`). */
function touchBarWidth(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--touch-bar')) || TOUCH.w;
}

/** A share of a width the page wrote (`"62.5%"`), 0 to 1. */
function shareOf(element: HTMLElement | null): number {
  const share = parseFloat(element?.style.width ?? '');
  return Number.isFinite(share) ? Math.max(0, Math.min(1, share / 100)) : 1;
}

/** A bar brought up to the page's: its fill's and its damage's widths, its words, low health's pulse. */
function followBar(bar: DrawnBar): void {
  const page = bar.pageEl;
  if (!page) return;
  easeTo(bar.filled, shareOf(bar.fillEl));
  bar.fillClip.style({ width: Math.round(bar.inner.w * easedNow(bar.filled) * 2) * 0.5 });
  if (bar.lagClip) {
    easeTo(bar.lag, shareOf(bar.lagEl), LAG_WAIT);
    bar.lagClip.style({ width: Math.round(bar.inner.w * easedNow(bar.lag) * 2) * 0.5 });
  }
  // (none where the bar's too narrow for them: `NARROW.words`)
  const words = bar.fit.label && bar.fit.w < NARROW.words ? '' : bar.txtEl?.textContent ?? '';
  bar.text.say(words, bar.fit.text);
  // (`lowpulse`: its brightness to 1.8 and back, each way eased, as the page's alternating animation)
  const low = page.classList.contains('low');
  if (low) {
    const phase = (now() / PULSE) % 2;
    const pulse = keyframed([[0, 0], [1, 1]], phase < 1 ? phase : 2 - phase, ease);
    bar.glow.look({ opacity: pulse });
  } else {
    bar.glow.look({ opacity: 0 });
  }
}

/** The Frenzy brought up to the page's `#frenzy`: painted again as its stacks change. Its box is the pips' own (where
 *  the lab reads it, `#frenzy` drawn here), its picture reaching past it by its ring and glow in a panel over it:
 *  the box with the bleed read 7.7 px into the book over the bar. */
function followFrenzy(panel: Panel, art: Panel, page: HTMLElement | null): void {
  const f = page ? frenzyOf(page) : null;
  panel.show(!!f?.shown);
  if (!f?.shown) return;
  const { w, h } = frenzySize(f);
  const bleed = FRENZY_BLEED;
  panel.style({ width: w, height: h });
  art.picture(frenzyKey(f), w + bleed * 2, h + bleed * 2, (c, scale) => paintFrenzy(c, f, scale), true);
}

/** Whether the page shows its bottom bar now (the run's, the lobby's practice: not the lobby's, nor watching). */
function pageShows(page: HTMLElement): boolean {
  return shownOnPage(page);
}

/** The bottom bar brought up to the page's each frame: made for the desktop or touch, shown as it is. */
function follow(): void {
  const page = cachedId('bottombar');
  if (!page) return;
  const shows = pageShows(page);
  if (!drawn && !shows) return;
  const touch = input.touchMode;
  const bag = !touch && inBag();
  // (boxes read as last laid out, like `minimapColumn.ts`: calling `rect()` / `bagRoom()` without `holdLayout` after
  // `Sheet(menu)` mutated panels triggered a full synchronous Rust Taffy layout in the middle of `beginFrame()`)
  const room = bag ? holdLayout(bagRoom) : 0;
  const wanted = touch ? touchBarWidth() : barWidth(bag, room);
  // (a bar too narrow to draw is made at the least and left out of the row: the keys keep the middle)
  const bare = !touch && wanted < NARROW.bare;
  const width = bare ? NARROW.bare : wanted;
  if (drawn && (drawn.touch !== touch || drawn.life.fit.w !== width)) {
    drawn.root.remove();
    drawn = null;
  }
  drawn ??= make(touch, width);
  const d = drawn;
  d.root.show(shows);
  if (!shows) {
    barTopIs(null);
    return;
  }
  if (d.touch) {
    // (beside the top left buttons, 10 px in and 54 px a button there, 12 px down: css px, the bar's own scale aside)
    const k = uiScales.touch || 1;
    d.root.style({ inset: [12 / k, 'auto', 'auto', 10 / k + 54] });
  } else {
    // (with the bag open, in the middle of the room its panel leaves at the window's left)
    const right = bag ? (innerWidth - room) / (uiScales.hud || 1) : 0;
    d.root.style({ inset: ['auto', right, 12, 0] });
  }
  followBar(d.life);
  followBar(d.energy);
  d.life.ring.show(!bare);
  d.energy.ring.show(!bare);
  const bar = cachedId('hotbar');
  if (d.hotbar && d.spacer && bar) {
    followHotbar(d.hotbar, bar);
    followBinding(d.hotbar, bag);
    d.spacer.style({ width: hotbarWidth(d.hotbar) });
  }
  if (d.toggle) followToggle(d.toggle, bag);
  // (the keys centred over their own room: the chevron after them takes its width less its overlap from the row)
  d.over?.style({ inset: [0, bag ? TOGGLE.width + TOGGLE.margin[3] : 0, 0, 0] });
  const rowY = d.touch ? null : holdLayout(() => d.row.rect()?.y ?? null);
  barTopIs(rowY);
  // (over the book with it open over the bar: main's `.bb-above` stacks the pips over it)
  const book = bag ? holdLayout(bagBookHeight) : 0;
  if (!d.touch) d.frenzyAt.style({ margin: [0, 0, 6 + (book > 0 ? book + 6 : 0), 0] });
  followFrenzy(d.frenzy, d.frenzyArt, cachedId('frenzy'));
}

/** How far each bar's fill is drawn now, a share of its well (the lab holds them to the page's), if it's drawn. */
export function drawnShares(): { life: number; energy: number } | null {
  if (!drawn?.root.seen) return null;
  const share = (bar: DrawnBar): number => {
    const fill = bar.fillClip.rect();
    const whole = bar.well.rect();
    return fill && whole ? fill.w / whole.w : 0;
  };
  return { life: share(drawn.life), energy: share(drawn.energy) };
}

/** The bottom bar drawn by the engine from now on, the page's kept out of sight. */
export function drawBottomBar(): void {
  document.getElementById('bottombar')?.classList.toggle('kit-mirror', true);
  onFrame(follow);
  forwards(BAG_KEYS);
  drawBagBook();
}
