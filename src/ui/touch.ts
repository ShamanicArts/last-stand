// Touch controls for phones and tablets: a floating move stick on the left half of the screen, the
// skill buttons in an arc at the bottom right, pinch to zoom, two fingers twisted to turn the camera (as the middle
// drag turns it with the mouse) and a pause button. It drives
// core/input like the keyboard and mouse do.
//
// Skill buttons: the basic attack, channelled skills and drawn bows act while held, aimed at the nearest foe (a bow looses as it's let go).
// A skill aimed by holding (`SkillDef.aimed`) is held as its key is on the desktop, its own preview showing where it
// would land, and cast as the finger lifts. Other skills cast on release. Either goes where the finger dragged to (a
// plain ring shows the spot for one with no preview of its own), or after a tap at the nearest foe; a movement skill
// (Veilstep) tapped goes the way the move stick points, or the way the hero faces. The mode follows the last input
// used, so touch laptops work too.
import { seeThrough } from './kit/forward';
import { Mesh, Vec3 } from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { G } from '../state';
import { input, overPanels } from '../core/input';
import { cameraYaw, lookBy, viewMode, zoomBy } from '../core/renderer';
import { CAMERA } from '../data/balance';
import { completeStep } from '../game/training';
import { additive } from '../core/materials';
import { groundHeight } from '../world/ground';
import { SKILL_KEYS } from '../loot/loadout';
import { cooldownText, makeSkillSlot } from './hud';
import { holdWithoutMenu } from './longPress';
import { useOffered } from '../game/keyTakers';
import { hideTooltip } from './tooltip';
import { uiScales } from './scale';
import { fullScreenChosen, leaveFullScreen } from './autoFullScreen';
import { copyPerfReportAt, perfHudAt } from './perfHud';
import { dragOverlays, dropOverlays, grabOverlays } from './overlayPlace';
import { cachedId } from './domCache';
import type { SkillDef, SkillKey } from '../types';
import type { VillageObject } from '../data/village';

const $ = (s: string): HTMLElement => document.querySelector<HTMLElement>(s)!;

/** stick travel in px of the stick as drawn (on the screen, that times the touch controls' scale), and how far a skill
 *  drag must go before it aims by hand */
/** which way the camera turns for a twist: the world turning with the fingers, as a map under them would */
const TWIST_WAY = -1;
const STICK_R = 56, DRAG_MIN = 16;
/** px of skill drag per metre of aim distance, and the aim range */
const DRAG_PX_PER_M = 9, AIM_MIN = 2, AIM_MAX = 14;
/** foes this close are aimed at automatically, and how far ahead a tap aims with none (m) */
const AUTO_RANGE = 22, AHEAD = 6;
/** a released cast keeps its key down this long, in case the character is still busy */
const RELEASE_HOLD = 0.35;

/** a finger on the stick's pad: where and when it went down, whether it went far, whether it went down on the
 *  performance overlay, and whether it holds the overlays now (it moves them, not the hero) */
interface Stick { id: number; x0: number; y0: number; t0: number; far: boolean; onPerf: boolean; holds: boolean }
/** a touch on the stick's pad that stayed this near (css px) and was let go this soon (ms) is a tap: over the
 *  performance overlay, which lets touches through to the pad, it copies a report */
const TAP_NEAR = 12;
const TAP_MS = 350;
/** a touch on the performance overlay held this near this long (ms) lifts the overlays, to be moved with the finger
 *  (#245): no tap's, and a finger that walks the hero from the panel moves before then */
const HOLD_MS = 450;
interface Press {
  id: number; key: SkillKey; x0: number; y0: number; dx: number; dy: number; dragged: boolean; release: boolean;
  /** held as its key is, the hero showing its own preview (`SkillDef.aimed`) */
  aimed: boolean;
  /** a drag shows where it aims with the plain ring */
  ring: boolean;
  /** the aim the last frame showed, which letting go casts at */
  shown: Vec3 | null;
}
/** a press let go: its aim, kept until the hero takes the cast up, and whether its key is held down meanwhile (a cast on release) */
interface Released { key: SkillKey; aim: Vec3; t: number; held: boolean }

let stick: Stick | null = null;
const presses = new Map<number, Press>();
let released: Released | null = null;
/** two fingers down: their spread at the last zoom notch, their angle on the screen at the last frame's turn and the
 *  twist since they came down, which turns nothing under `TWIST_START` (a pinch's own wobble) */
let pinch: { d: number; a: number; twist: number } | null = null;
/** how far two fingers twist before the camera turns with them (rad) */
const TWIST_START = 0.14;
let buttons: { key: SkillKey; el: HTMLElement; cd: HTMLElement; cdt: HTMLElement }[] = [];
let ring: Mesh;
const _aim = new Vec3();
const listeners: ((touch: boolean) => void)[] = [];

/** whether `#touch-skills` was skipped on desktop weapon-style swaps and needs rebuilding if touch activates */
let touchSkillsStale = false;

/** Touch mode on/off (a body class that the stylesheet keys off). */
function setTouchMode(on: boolean): void {
  if (input.touchMode === on) return;
  input.touchMode = on;
  document.body.classList.toggle('touch', on);
  if (on) {
    hideTooltip();
    if (touchSkillsStale) buildTouchSkills();
  }
  for (const f of listeners) f(on);
}
export const isTouch = (): boolean => input.touchMode;
export function onTouchMode(f: (touch: boolean) => void): void { listeners.push(f); }

/** The village's touch buttons (the lobby's alone): what the hero can use, the inventory, the map. */
export interface TouchVillage {
  /** whether the village takes the hero's input now */
  active(): boolean;
  /** the object the hero is near, if any: Use's */
  near(): VillageObject | null;
  use(o: VillageObject): void;
  /** whether `o` is used by holding Use (a house's door), and Use held (`on`) or let go; how far a hold has come */
  holds(o: VillageObject): boolean;
  hold(on: boolean): void;
  held(): number;
  inventory(): void;
  map(): void;
}

let village: TouchVillage;
/** what the village's row last showed: shown at all, and Use's verb ('' hidden) */
let villageShown = false, useSays = '';

export function initTouch(v: TouchVillage): void {
  village = v;
  // (a finger held on a control is play: never the browser's menu)
  holdWithoutMenu();
  const use = $('#touch-village .tv-use');
  use.addEventListener('click', () => {
    // (a use offered in the object's place: a partner inspected, game/keyTakers.ts)
    const offered = useOffered();
    if (offered) {
      offered.use();
      return;
    }
    const o = village.near();
    // (a house's door is held, not tapped: game/village.ts `holdAt`)
    if (o && !village.holds(o)) village.use(o);
  });
  // (held on its own pointer, as the hold buttons are: a finger drifting off it doesn't let go)
  use.addEventListener('pointerdown', (e) => {
    use.setPointerCapture(e.pointerId);
    village.hold(true);
  });
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) use.addEventListener(end, () => village.hold(false));
  use.addEventListener('contextmenu', (e) => e.preventDefault());
  $('#touch-village .tv-bag').addEventListener('click', () => village.inventory());
  $('#touch-village .tv-map').addEventListener('click', () => village.map());
  // start in touch mode on a device whose main pointer is a finger
  setTouchMode(matchMedia('(pointer: coarse)').matches);
  window.addEventListener('pointerdown', (e) => setTouchMode(e.pointerType !== 'mouse'), true);
  window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) setTouchMode(false); }, true);

  // move stick: anywhere on the left pad
  const pad = $('#touch-pad'), base = $('#touch-stick'), knob = base.querySelector<HTMLElement>('.knob')!;
  // (the kit's panels drawn over it take the taps there: the lobby's on a short screen, the village's card)
  seeThrough(pad);
  pad.addEventListener('pointerdown', (e) => {
    // (a finger on a panel drawn over the pad presses it, never the stick: ui/kit/press.ts)
    if (overPanels.at(e.clientX, e.clientY)) return;
    e.preventDefault();
    if (stick) return;
    pad.setPointerCapture(e.pointerId);
    const onPerf = perfHudAt(e.clientX, e.clientY);
    stick = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), far: false, onPerf, holds: false };
    base.style.left = `${e.clientX}px`; base.style.top = `${e.clientY}px`;
    base.classList.add('on');
    knob.style.transform = '';
  });
  pad.addEventListener('pointermove', (e) => {
    if (stick?.id !== e.pointerId) return;
    if (stick.holds) { dragOverlays(e.clientX, e.clientY); return; }
    const dx = e.clientX - stick.x0, dy = e.clientY - stick.y0;
    const d = Math.hypot(dx, dy);
    if (d > TAP_NEAR) stick.far = true;
    // (the way the finger points, before the knob is held to the stick's travel: divided by the finger's distance once
    // held, a finger far past the edge pushed less the further it went, half a screen out a slow walk)
    const ux = d ? dx / d : 0, uy = d ? dy / d : 0;
    // (the stick is drawn at the touch controls' scale, its knob moved in the stick's own px: in the finger's, the knob
    // ran 20% ahead of the finger on a large screen and fell behind it on a phone)
    const k = Math.min(1, d / (STICK_R * uiScales.touch));
    knob.style.transform = `translate(${ux * k * STICK_R}px, ${uy * k * STICK_R}px)`;
    // a small dead zone, then full speed from 0.6 of the travel
    const m = k < 0.15 ? 0 : Math.min(1, (k - 0.15) / 0.45);
    input.stick.x = ux * m;
    input.stick.y = uy * m;
  });
  const endStick = (e: PointerEvent) => {
    if (stick?.id !== e.pointerId) return;
    stick = null;
    input.stick.x = input.stick.y = 0;
    base.classList.remove('on');
    dropOverlays();
  };
  pad.addEventListener('pointerup', (e) => {
    // (a tap over the performance overlay copies its report: the panel lets touches through to the stick, its frame
    // rate alone a button, and the owner tapped the panel as before and copied nothing)
    const tapped = stick?.id === e.pointerId && !stick.far && !stick.holds && performance.now() - stick.t0 < TAP_MS;
    if (tapped) copyPerfReportAt(stick!.x0, stick!.y0);
    endStick(e);
  });
  pad.addEventListener('pointercancel', endStick);
  // the pad hides when the hero falls: the finger's release never reaches it, only the capture is lost
  pad.addEventListener('lostpointercapture', endStick);

  // pinch to zoom and twist to turn, with two fingers anywhere but the buttons
  const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const angle = (t: TouchList) => Math.atan2(t[1].clientY - t[0].clientY, t[1].clientX - t[0].clientX);
  window.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2 || presses.size) return;
    // (in the close views a finger beside the stick's thumb looks round, `lookByDrag`: taken as a pinch, it stopped
    // the hero and turned nothing, the two thumbs a player moves and looks with. From play on a phone: "cannot use
    // right finger to turn the camera... otherwise 3rd and 1st person pretty much unplayable", #812)
    if (stick && viewMode() !== 'top') return;
    pinch = { d: dist(e.touches), a: angle(e.touches), twist: 0 };
    // (a second finger makes it a gesture: the first, on the stick's pad, walks the hero no further)
    if (stick) { stick = null; input.stick.x = input.stick.y = 0; base.classList.remove('on'); dropOverlays(); }
  }, { passive: true });
  window.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    const d = dist(e.touches);
    // one zoom notch per 12% change in finger spread
    const n = Math.log(pinch.d / d) / Math.log(1.12);
    if (Math.abs(n) >= 1) { zoomBy(Math.trunc(n)); pinch.d = d; completeStep('zoom'); }
    // the world turns with the fingers, a radian of theirs a radian of the camera's (`input.orbit` is in the middle
    // drag's px)
    const a = angle(e.touches);
    const by = Math.atan2(Math.sin(a - pinch.a), Math.cos(a - pinch.a));
    pinch.a = a;
    const before = pinch.twist;
    pinch.twist += by;
    if (Math.abs(pinch.twist) >= TWIST_START) {
      const past = Math.abs(before) >= TWIST_START ? by : pinch.twist - Math.sign(pinch.twist) * TWIST_START;
      input.orbit += (TWIST_WAY * past) / CAMERA.orbitSpeed;
    }
  }, { passive: true });
  window.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; }, { passive: true });

  $('#btn-pause').addEventListener('click', () => input.pressed.add('escape'));
  // (the view as V changes it: top-down, over the shoulder, through the eyes)
  $('#btn-view').addEventListener('click', () => input.pressed.add('v'));
  lookByDrag();
  initFullScreen();

  ring = new Mesh(shapes.ring(0.62, 0.8, 40).rotateX(-Math.PI / 2), additive(0xffe0a0, 1.6, 0.9));
  ring.name = 'touch-aim-ring';
  ring.visible = false;
  ring.renderOrder = 5;
  G.scene.add(ring);
}

/**
 * The full screen icon beside the pause button, as the pause menu's Fullscreen: the browser's bars take a lot of a
 * phone's screen (from play, "lets also add full screen button near bag, just the icon"). Its arrows say which way it
 * goes, and it's left out where the page can't go full screen (an iPhone's).
 */
function initFullScreen(): void {
  const full = $('#btn-full');
  full.classList.toggle('cant', !document.fullscreenEnabled);
  const syncFull = (): void => { full.classList.toggle('on', !!document.fullscreenElement); };
  full.addEventListener('click', () => {
    if (!document.fullscreenElement) fullScreenChosen();
    if (document.fullscreenElement) leaveFullScreen();
    else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  });
  document.addEventListener('fullscreenchange', syncFull);
  syncFull();
}

/** Rebuild the skill buttons from the player's loadout (and gear, which can change a key's skill). */
export function buildTouchSkills(): void {
  const box = $('#touch-skills');
  for (const press of presses.values()) { giveUp(press); input.touch.delete(press.key); }
  presses.clear();
  if (released?.held) input.touch.delete(released.key);
  released = null;
  if (!input.touchMode && box.childElementCount > 0) {
    touchSkillsStale = true;
    return;
  }
  touchSkillsStale = false;
  box.innerHTML = '';
  buttons = SKILL_KEYS.map((key) => {
    // (no tooltip: a tap is a cast, and its click opened the skill's card pinned over the buttons, the next tap there
    // landing on the card)
    const el = makeSkillSlot(G.player.skillAt(key)?.def ?? null, key, 'none');
    el.classList.add(`tk-${key}`);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const def = G.player.skillAt(key)?.def;
      if (!def) return;
      // A shield finger can stay down while another skill is aimed or held; other skill presses stay exclusive.
      if ([...presses.values()].some((p) => !!G.player.skillAt(p.key)?.def.block === !!def.block)) return;
      el.setPointerCapture(e.pointerId);
      // the basic attack, channels, drawn bows and skills aimed by holding act while held; the rest wait for the release
      const aimed = !!def.aimed && !def.channel, release = key !== 'mouse0' && !def.channel && !def.draw && !aimed;
      presses.set(e.pointerId, { id: e.pointerId, key, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, dragged: false, release, aimed, ring: release || !!def.draw, shown: null });
      // (a press while the hero is busy queues a drawn shot, as a click does)
      if (!release) { input.touch.add(key); input.pressed.add(key); }
      el.classList.add('pressed');
    });
    el.addEventListener('pointermove', (e) => {
      const press = presses.get(e.pointerId);
      if (!press) return;
      press.dx = e.clientX - press.x0; press.dy = e.clientY - press.y0;
      if (!press.dragged && Math.hypot(press.dx, press.dy) > DRAG_MIN) press.dragged = true;
    });
    const end = (e: PointerEvent) => {
      const p = presses.get(e.pointerId), lifted = e.type === 'pointerup';
      if (!p) return;
      presses.delete(e.pointerId);
      el.classList.remove('pressed');
      // (cancelled, a skill aimed by holding is given up: its key going up alone casts it)
      if (!lifted) giveUp(p);
      input.touch.delete(p.key);
      if (!lifted || !(p.release || p.aimed)) return;
      // cast where the aim last showed (a tap between two frames: as the press aims now); a cast on release keeps its
      // key down a moment, in case the hero is busy, and an aimed skill's goes up, which casts it
      released = { key: p.key, aim: (p.shown ?? aimFor(p, _aim)).clone(), t: 0, held: p.release };
      if (p.release) input.touch.add(p.key);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    box.appendChild(el);
    return { key, el, cd: el.querySelector<HTMLElement>('.cd')!, cdt: el.querySelector<HTMLElement>('.cdt')! };
  });
}

/** how far the view turns for a finger's css px, against the mouse's (a finger crosses fewer px for a turn) */
const LOOK_TOUCH = 1.6;

/**
 * In the close views a finger dragged over the world turns the view, as the mouse looks (from play, "a camera icon...
 * it will toggle top down, third and 1st person": touch play had stayed top-down, with no mouse to look round). One
 * finger at a time, never while two pinch.
 */
function lookByDrag(): void {
  let look: { id: number; x: number; y: number } | null = null;
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || look || viewMode() === 'top' || !(e.target instanceof HTMLCanvasElement)) return;
    // (a finger on a panel drawn by the engine presses it: ui/kit/press.ts)
    if (overPanels.at(e.clientX, e.clientY)) return;
    look = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  window.addEventListener('pointermove', (e) => {
    if (look?.id !== e.pointerId) return;
    if (!pinch) lookBy((e.clientX - look.x) * LOOK_TOUCH, (e.clientY - look.y) * LOOK_TOUCH);
    look.x = e.clientX;
    look.y = e.clientY;
  });
  const end = (e: PointerEvent) => { if (look?.id === e.pointerId) look = null; };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

/** The nearest foe in reach, or a spot a few metres ahead. */
function autoAim(out: Vec3): Vec3 {
  const p = G.player.pos;
  let best = AUTO_RANGE;
  let found = false;
  for (const e of G.enemies) {
    if (!e.alive || e.spawning > 0 || e.ally) continue;
    const d = Math.hypot(e.pos.x - p.x, e.pos.z - p.z);
    if (d < best) { best = d; out.set(e.pos.x, 0, e.pos.z); found = true; }
  }
  if (!found) out.set(p.x + Math.sin(G.player.facing) * AHEAD, 0, p.z + Math.cos(G.player.facing) * AHEAD);
  return out;
}

/** The way on the ground a way across the screen points (`x` right, `y` down, of unit length), as the move keys map it. */
function screenWay(x: number, y: number, out: Vec3): Vec3 {
  const yaw = cameraYaw(), cy = Math.cos(yaw), sy = Math.sin(yaw);
  return out.set(x * cy + y * sy, 0, y * cy - x * sy);
}

/**
 * A movement skill's tap (Veilstep): as far as it reaches the way the move stick points, or the way the hero faces
 * with the stick let go. (At the nearest foe, a tapped blink landed the mage among the foes.)
 */
function moveAim(def: SkillDef, out: Vec3): Vec3 {
  const pl = G.player, reach = def.range ?? AHEAD, s = input.stick, len = Math.hypot(s.x, s.y);
  if (len) screenWay(s.x / len, s.y / len, out);
  else out.set(Math.sin(pl.facing), 0, Math.cos(pl.facing));
  return out.set(pl.pos.x + out.x * reach, 0, pl.pos.z + out.z * reach);
}

/** Where a press aims: dragged by hand (screen direction turned into the camera's frame), or as a tap aims its skill. */
function aimFor(p: Press, out: Vec3): Vec3 {
  if (!p.dragged) {
    const def = G.player.skillAt(p.key)?.def;
    return def?.tags.includes('movement') ? moveAim(def, out) : autoAim(out);
  }
  const d = Math.hypot(p.dx, p.dy), m = Math.min(AIM_MAX, Math.max(AIM_MIN, d / DRAG_PX_PER_M));
  screenWay(p.dx / d, p.dy / d, out);
  const pl = G.player.pos;
  return out.set(pl.x + out.x * m, 0, pl.z + out.z * m);
}

/** A press of a skill aimed by holding given up (cancelled, the controls hidden): not cast, its preview gone. */
function giveUp(p: Press): void {
  if (p.aimed && G.player.aiming?.key === p.key) G.player.endAim();
}

/** Per frame, before the player updates: the aim point, and whether the controls show at all. */
/** The village's row shown (`on`), Use naming what it would do, or hidden with nothing near; the page touched only
 *  when either changes. */
function updateVillageRow(on: boolean): void {
  if (!on && !villageShown && !useSays) return;
  if (on !== villageShown) {
    villageShown = on;
    cachedId('touch-village')?.classList.toggle('hidden', !on);
  }
  const offered = on ? useOffered() : null;
  const near = on && !offered ? village.near() : null;
  const holds = !!near && village.holds(near);
  // (its fill, a layer of its own moved by its transform alone: the hold's share)
  if (holds) $('#touch-village .tv-fill').style.transform = `scaleX(${village.held().toFixed(3)})`;
  const says = offered ? offered.verb : near ? (holds ? `Hold · ${near.verb}` : near.verb) : '';
  if (says === useSays) return;
  useSays = says;
  const use = $('#touch-village .tv-use');
  use.querySelector('.tv-says')!.textContent = says;
  use.classList.toggle('holds', holds);
  use.classList.toggle('hidden', !says);
}

/** A finger held still on the performance overlay `HOLD_MS` lifts the overlays: from then on it moves them, and the
 *  stick it started lets the hero stand (a finger held still makes no event, so it's seen from the frame). */
function holdOverlays(): void {
  if (!stick?.onPerf || stick.far || stick.holds || performance.now() - stick.t0 < HOLD_MS) return;
  stick.holds = true;
  input.stick.x = input.stick.y = 0;
  cachedId('touch-stick')?.classList.remove('on');
  grabOverlays(stick.x0, stick.y0);
}

let touchShown: boolean | null = null;

export function updateTouch(dt: number): void {
  const menu = cachedId('menu')!;
  const show = input.touchMode && !G.menuOpen && (G.mode === 'run'
    ? !!G.run && G.player.active
    : menu.classList.contains('stowed'));

  if (show !== touchShown) {
    touchShown = show;
    cachedId('touch')!.classList.toggle('hidden', !show);
  }
  updateVillageRow(show && G.mode === 'menu' && village.active());
  if (!show && (presses.size || stick || released)) {
    for (const press of presses.values()) giveUp(press);
    presses.clear();
    for (const button of buttons) button.el.classList.remove('pressed');
    released = null; stick = null; input.stick.x = input.stick.y = 0; input.touch.clear();
    dropOverlays();
  }
  if (show) holdOverlays();

  input.aim = null;
  ring.visible = false;
  if (released) {
    released.t += dt;
    const sk = G.player.skillAt(released.key);
    // held until the character takes it up (or gives up)
    const started = !sk || G.player.casting?.skill === sk || G.player.cooldownLeft(sk.def.impl) > 0;
    if (started || released.t > RELEASE_HOLD) {
      if (released.held) input.touch.delete(released.key);
      released = null;
    } else input.aim = released.aim;
  }
  // The attacking finger owns the aim; a lone shield finger can still turn or drag its guard.
  const press = [...presses.values()].find((p) => !G.player.skillAt(p.key)?.def.block)
    ?? presses.values().next().value;
  if (press && (!released || !G.player.skillAt(press.key)?.def.block)) {
    input.aim = aimFor(press, _aim);
    (press.shown ??= new Vec3()).copy(_aim);
    if (press.dragged && press.ring) {
      ring.visible = true;
      ring.position.set(_aim.x, groundHeight(_aim.x, _aim.z) + 0.06, _aim.z);
    }
  }
  if (!show) return;

  // cooldowns and energy on the buttons, as the hotbar shows them
  const pl = G.player;
  for (const b of buttons) {
    const sk = pl.skillAt(b.key);
    if (!sk) continue;
    const left = pl.cooldownLeft(sk.def.impl), full = pl.cooldownOf(sk.def);
    b.cd.style.setProperty('--p', `${full > 0 ? (left / full) * 100 : 0}%`);
    b.cdt.textContent = cooldownText(left, pl.costOf(sk.def) / sk.def.cost);
    b.el.classList.toggle('nomana', !pl.sandbox && pl.energy < (sk.def.channel ? sk.def.cost * 0.2 : pl.costOf(sk.def)));
    b.el.classList.toggle('active', pl.channel?.key === b.key || pl.casting?.skill === sk);
    b.el.classList.toggle('busy', pl.heldUp(sk));
  }
}
