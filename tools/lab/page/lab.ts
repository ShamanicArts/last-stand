// tools/lab in the game's page: the clock, the input, the set-ups and the pictures, so a measure is a few lines run on
// the game's own modules. They are imported as the game imports them (one copy of each module, never a stale one)
// and typechecked with the game, so a renamed joint breaks the build rather than a probe's numbers.
//
// The game's frames run on the lab's clock: each a hair over a 60th of a second, run as fast as the page can, nothing
// drawn unless asked (measures need no pixels; the scene's matrices are still updated, as a draw would). A set-up is
// checked once it's made and throws if it didn't take. A measure of a state that never happened reads as clean: a
// probe that scripted the game before its run began twice reported no clips at full draw, because it never drew.
import { Camera, Maths, Mesh, Node, PerspectiveCamera, Vec3 } from './sceneApi.ts';
import { G } from '../../../src/state';
import { input } from '../../../src/core/input';
import { CAMERA } from '../../../src/data/balance';
import { spawnEnemy } from '../../../src/entities/spawner';
import type { Enemy, EnemyOpts } from '../../../src/entities/enemy';
import type { EnemyId } from '../../../src/data/enemies';
import * as renderer from '../../../src/core/renderer';
import { updateSeeThrough } from '../../../src/core/seeThrough';
import { CLASSES } from '../../../src/data/classes';
import type { Joints } from '../../../src/entities/models/rig';
import type { ClassDef, Gear, GlowSlot, HeldStyle, RarityId, School } from '../../../src/types';
import { basesFor } from '../../../src/loot/items';
import { weaponStyle, type WeaponStyle } from '../../../src/loot/loadout';
import { Player } from '../../../src/entities/player';
import { clearProjectiles } from '../../../src/combat/projectiles';
import { clearEffects } from '../../../src/fx/effects';
import { clearLights } from '../../../src/fx/lights';
import { particles } from '../../../src/fx/particles';
import { groundHeight } from '../../../src/world/ground';
type RunPhaseModule = typeof import('../../../src/world/runPhase');
import { buildHotbar } from '../../../src/ui/hud';
import * as culling from '../../../src/world/culling';
import * as said from '../../../src/engine/said';
import { loadProfile } from '../../../src/loot/profile';
import { isReadying, readyingLabel } from '../../../src/game/warm';
import { pressHeld } from './holdPress';
import * as textures from '../../../src/core/textures';
import * as anatomy from '../../../src/entities/models/anatomy';
import * as shadowDetail from '../../../src/entities/models/shadowDetail';
import { drawLook, jointsByObject, partName, withBones, type Look, type PartOnScreen } from './looks';
import { canvasOf, readOpaque, type Area } from './pixels';

/** three's renderer as a tree before #973 has it (an A/B's other commit): its render, which this tree hasn't got */
type ThreesRender = { render?: (scene: Node, camera: Camera) => unknown };

/**
 * The clock the session installs before the page's own scripts (`tools/lab/node/browser.mjs`). While its mode is
 * `manual`, the game's animation frames are queued for the lab to run instead of the browser.
 */
interface LabClock {
  mode: 'real' | 'manual';
  /** the time handed to the frames, ms (on the clock's grid, so the game's frame time is exact) */
  t: number;
  /** a frame's length, ms: a hair over a 60th of a second, a whole number of the grid's steps */
  frame: number;
  queue: FrameRequestCallback[];
  /** the browser's own clock, ms: the page's `performance.now` is the lab's, which stands still within a frame */
  realNow: () => number;
  /** resolves after a frame the browser draws, the game's own frames left queued */
  realFrame: () => Promise<void>;
  /** the page's time let pass between frames, from the last frame's, as the browser's does (`true`), or held at the
   *  last frame's again (`false`): for the game's own tasks between frames, which time their slices by it */
  flow: (on: boolean) => void;
}

declare global {
  interface Window {
    __labClock: LabClock;
    /** starts the page's seeded `Math.random` again (`tools/lab/node/browser.mjs`) */
    __labSeed: (seed: number) => void;
    /** starts it again for the next frame, from the last seed and the frames since */
    __labFrame: () => void;
    __lab?: Lab;
    /** the page pictured by the browser as it shows, within `clip` (`tools/lab/node/side.mjs`), as a PNG data URL */
    __labScreenshot?: (clip?: Clip) => Promise<string>;
    /** The current check shown in the command line's progress report. */
    __labProgress?: (message: string) => Promise<void>;
    /** a finger's touch sent by the browser as a touch screen's (`tools/lab/node/side.mjs`) */
    __labTouch?: (type: TouchType, points: Finger[]) => Promise<void>;
    /** the mouse sent by the browser as a mouse's (`tools/lab/node/side.mjs`), at css px (its wheel `deltaY` px) */
    __labMouse?: (type: MouseType, x: number, y: number, deltaY?: number, button?: MouseButton, buttons?: number) =>
      Promise<void>;
    /** the input's events told to the lab before the page's own listeners (`tools/lab/node/inputScripts.mjs`) */
    __labHeardFirst?: Set<(event: Event) => void>;
    /** the pointer lock the page plays in the lab's browser, while `on` (`tools/lab/node/browser.mjs` `noCapture`) */
    __labLock?: { on: boolean; late: boolean; held: number };
    /** a key sent by the browser as a keyboard's (`tools/lab/node/side.mjs`), by its code */
    __labKey?: (type: KeyType, code: string) => Promise<void>;
    /** text put in the focused field by the browser, as a paste or a phone's keyboard commits it (`tools/lab/node/side.mjs`) */
    __labText?: (text: string) => Promise<void>;
    /** a word a phone's keyboard is making in the focused field, not yet committed (`tools/lab/node/side.mjs`) */
    __labCompose?: (text: string) => Promise<void>;
    /** the page's `prefers-reduced-motion` as the browser emulates it (`tools/lab/node/side.mjs`) */
    __labMotion?: (reduced: boolean) => Promise<void>;
    /** the page's CPU slowed `rate` times, as the browser emulates a slower device's (`tools/lab/node/side.mjs`) */
    __labThrottle?: (rate: number) => Promise<void>;
    __labMemory?: () => Promise<PageMemory>;
    __labHeapSnapshot?: (name: string) => Promise<string>;
    /** the page put on another screen, as the browser emulates one (`tools/lab/node/side.mjs`) */
    __labScreen?: (screen: Screen) => Promise<void>;
  }
}

/** A touch as the browser gets one from a touch screen: a finger put down, moved, or lifted. */
type TouchType = 'touchStart' | 'touchMove' | 'touchEnd';

/** The mouse as the browser gets it: moved, its left button pressed or let go, or its wheel turned. */
type MouseType = 'mouseMoved' | 'mousePressed' | 'mouseReleased' | 'mouseWheel';

/** A mouse button, as the DevTools protocol names it. */
export type MouseButton = 'left' | 'middle' | 'right';
/** each button's bit in the mask of those held (the DOM's `buttons`) */
const BUTTON_BITS: Record<MouseButton, number> = { left: 1, right: 2, middle: 4 };

/** A key as the browser gets it: pressed, repeated by the keyboard as it's held, or let go. */
type KeyType = 'keyDown' | 'keyRepeat' | 'keyUp';

/** A finger on the screen as the DevTools protocol takes it: where it is (css px) and which finger. */
interface Finger {
  x: number;
  y: number;
  id: number;
}

/** A point on the page, css px. */
export interface PagePoint {
  x: number;
  y: number;
}

/** the longest a pressed control may wait under the fight's loading bar, of the browser's own time (ms): a cold
 *  first visit's fight warmed in 6 to 8 s on the lent 4080 (`stalls --scenario boot`) */
const READYING_MOST_MS = 120_000;

/** Resolves after `ms` of the browser's own time (the lab's clock stands still meanwhile: no frame runs). The page's
 *  timers run on it, a debounce's among them. */
export function realWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether `animation` runs on the browser's clock: one driven by a scroll is at rest while its scroll is, and
 *  brought to its end it was held there (the stash's fade, shown while a row is cut, held hidden). */
export const onTheClock = (animation: Animation): boolean => animation.timeline === document.timeline;

/** The middle of `element`'s box, css px: where a measure puts the mouse or a finger to point at it. */
export function middleOf(element: Element): PagePoint {
  // (a page's button the engine draws in its place, out of sight on the page: pressed where the engine draws it)
  const box = boxOf(element);
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/** `element`'s box on the screen: where the engine draws it, for a page's element it draws in its place (out of
 *  sight on the page, `.kit-mirror`: none where it draws none), else the page's own. */
export function boxOf(element: Element): DOMRect {
  if (!KIT_PRESS || !element.closest('.kit-mirror')) return element.getBoundingClientRect();
  const drawn = KIT_PRESS.drawnAt(element);
  return drawn ? new DOMRect(drawn.x, drawn.y, drawn.w, drawn.h) : new DOMRect(0, 0, 0, 0);
}

/** Whether the UI kit draws a panel in `element`'s own place (`#hotbar` in the bottom bar's), not only round it. */
export function kitDrawsItself(element: Element): boolean {
  return !!KIT_PRESS?.drawsItself?.(element);
}

/** How far `element` scrolls past what it shows (css px): where the UI kit draws it, its panel's; else the page's. */
export function scrollMoreOf(element: Element): number {
  return KIT_DRAWN ? KIT_DRAWN.scrollMore(element) : element.scrollHeight - element.clientHeight;
}

/** `element` scrolled into view (centred, or at the top: `block`) where the UI kit draws it, else on the page. */
export function revealOf(element: Element, block: 'center' | 'start' = 'center'): void {
  if (KIT_DRAWN) KIT_DRAWN.reveal(element, block);
  else element.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' });
}

/** The page's element under (`x`, `y`) css px taking the pointer: one the UI kit draws there, else the page's own. */
export function elementUnder(x: number, y: number): Element | null {
  return KIT_DRAWN ? KIT_DRAWN.elementUnder(x, y) : document.elementFromPoint(x, y);
}

/** Whether `element` can be seen: where the UI kit draws it, its panel's opacity; else the page's own. */
export function seenOf(element: Element): boolean {
  if (!KIT_PRESS || !element.closest('.kit-mirror')) {
    return element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  }
  return KIT_PRESS.drawnSeen(element);
}

/** the pointer events a touch makes, any of which says the page has handled it */
const TOUCH_POINTER_EVENTS: Record<TouchType, string[]> = {
  touchStart: ['pointerdown'],
  // (or cancelled: a touch where the page lets the browser pan, `touch-action` other than none, is taken by the
  // browser as it moves, and makes no pointer event after)
  touchMove: ['pointermove', 'pointercancel'],
  touchEnd: ['pointerup', 'pointercancel'],
};
/** the events the mouse makes, which say the page has handled it: its pointer events, and the wheel's own */
const MOUSE_EVENTS: Record<MouseType, string[]> = {
  mouseMoved: ['pointermove'],
  mousePressed: ['pointerdown'],
  mouseReleased: ['pointerup'],
  mouseWheel: ['wheel'],
};
/** the key events a key makes, which say the page has handled it */
const KEY_EVENTS: Record<KeyType, string[]> = {
  keyDown: ['keydown'],
  keyRepeat: ['keydown'],
  keyUp: ['keyup'],
};
/** how long an input's event may take to reach the page, ms of the browser's own clock (2 s failed a click now and
 *  then as a check's eight sessions booted at once, the machine at full load) */
const INPUT_WAIT_MS = 10000;
/** frames for what the kit draws to be laid out where it's drawn before it's clicked (`clickOn`) */
const KIT_FRAMES = 3;
/** rounds of waiting for the kit's pictures before a screen: a font, then the picture made with it */
const PICTURE_ROUNDS = 4;
/** the most frames waited for the kit to make what it shows (a hero's page of the guide takes some 8) */
const MOST_MAKING_FRAMES = 60;

/** An input's events as the page gets them: their names, which of them are this input's, and what it is (`touch`). */
interface InputEvents {
  names: string[];
  ours(event: Event): boolean;
  what: string;
}

/**
 * Waits for `handled` once `sending` has gone (its wait given up quietly if the input never went); resolves with the
 * event that said it was handled.
 */
async function sent(handled: Promise<Event>, sending: Promise<void>): Promise<Event> {
  try {
    await sending;
  } catch (error) {
    handled.catch(() => {});
    throw error;
  }
  return handled;
}

/** Resolves once the page has handled one of the pointer events `names` from a touch (`inputHandled`). */
function touchHandled(names: string[]): Promise<Event> {
  const ours = (event: Event) => (event as PointerEvent).pointerType === 'touch';
  return inputHandled({ names, ours, what: 'touch' });
}

/**
 * Resolves once the page has handled one of an input's events, with it: once the whole dispatch is over (heard
 * first, before the page's own listeners where the page script that hears it is there (`__labHeardFirst`), else on
 * the window as it captures, and resolved in the task after it, so every listener has run, whatever one stopped).
 * Rejects after `INPUT_WAIT_MS`.
 */
function inputHandled({ names, ours, what }: InputEvents): Promise<Event> {
  const first = window.__labHeardFirst;
  return new Promise((resolve, reject) => {
    const heard = (event: Event) => {
      if (!names.includes(event.type) || !ours(event)) return;
      done();
      setTimeout(() => resolve(event), 0);
    };
    const timeout = setTimeout(() => {
      done();
      reject(new Error(`lab: ${what}: the page never got its ${names.join(' or ')}`));
    }, INPUT_WAIT_MS);
    const done = () => {
      clearTimeout(timeout);
      if (first) first.delete(heard);
      else for (const name of names) window.removeEventListener(name, heard, true);
    };
    if (first) first.add(heard);
    else for (const name of names) window.addEventListener(name, heard, true);
  });
}

/** Holds the game's pacing of its step while `on` (`src/core/framePace.ts`'s hook; a tree from before it has none). */
function holdGamePace(on: boolean): void {
  window.__holdFramePace?.(on);
}

/** Every frame the lab runs is run, the GPU behind or not (`src/core/frameLoop.ts`'s hook; a tree from before it has
 *  none, and needs none: its synced frames waited for nothing). */
function runEveryFrame(): void {
  window.__holdFrameFence?.(true);
}

/** the seed each set-up starts the page's random numbers from */
const SETUP_SEED = 0x2545f491;
/** the seed each command starts them from */
const COMMAND_SEED = 0x1b873593;
/** the game's clock at a set-up on a page booted for it, s (the idle's sway runs on it): past any moment the run's
 *  start reaches (at 5 s it never applied: the start had taken the clock past it, by as many frames as it took); a
 *  later set-up takes it on to the next whole multiple of it, so the idle is at the same moment whatever ran before
 *  (taken to it only once, a gait scenario's numbers moved with the scenarios before it) */
const SETUP_TIME = 60;
/** the frames a set-up stands still once the hero is on his spot */
const SETTLE_FRAMES = 90;

/** the game's emitters' phases (src/world/runPhase.ts), where the tree has them: an A/B's older commit has none */
/** the UI kit's presses (src/ui/kit/press.ts), where the tree has them (main's had none: `--ab`) */
interface KitPress {
  drawnAt(element: Element): { x: number; y: number; w: number; h: number } | null;
  drawnSeen(element: Element): boolean;
  drawsItself?(element: Element): boolean;
}
const KIT_PRESS = Object.values(import.meta.glob<KitPress>('../../../src/ui/kit/press.ts', { eager: true }))[0];
/** what the UI kit draws read as the page's (src/ui/kit/drawn.ts), where the tree has it */
interface KitDrawn {
  scrollMore(element: Element): number;
  reveal(element: Element, block?: 'center' | 'start'): void;
  elementUnder(x: number, y: number): Element | null;
  /** once the kit's pictures asked for have loaded; whether any was loading (a tree from before it has none) */
  picturesLoaded?(): Promise<boolean>;
  /** whether it's still making what it shows a few frames' worth at a time (a tree from before it makes it whole) */
  stillMaking?(): boolean;
}
const KIT_DRAWN = Object.values(import.meta.glob<KitDrawn>('../../../src/ui/kit/drawn.ts', { eager: true }))[0];
const RUN_PHASES = Object.values(import.meta.glob<RunPhaseModule>('../../../src/world/runPhase.ts', { eager: true }));

/**
 * The biomes' emitters started again at a set-up, their particles cleared: kept from the commands before, they
 * spawned on other frames, and the random numbers the foes drew after them in each frame were others (a cast on a page
 * a check kept walked its foes a fraction of a millimetre elsewhere from their first step).
 */
function restartEmitters(): void {
  particles.clear();
  for (const phases of RUN_PHASES) phases.restartPhases();
}
/** the most presses of V a view takes (it cycles top-down, over the shoulder, through the eyes) */
const VIEW_PRESSES = 3;

/** The way the close views' camera turns (rad) to look along `ahead`: about the upright (0 looks to -z), and down. */
function turnOf(ahead: Vec3): { yaw: number; down: number } {
  return { yaw: Math.atan2(-ahead.x, -ahead.z), down: -Math.asin(Maths.clamp(ahead.y, -1, 1)) };
}

/**
 * The mouse-look move that turns the close views' camera to look at `point`, made: the crosshair in the screen's
 * middle comes over it, in a frame or two (over the shoulder, the camera swings round the hero as it turns, and
 * through the eyes the hero turns with it). Nothing in the top-down view, which aims with the mouse.
 */
function lookToward(point: Vec3): void {
  const now = turnOf(G.camera.getWorldDirection(new Vec3()));
  const wanted = turnOf(point.clone().sub(G.camera.position).normalize());
  const yaw = Math.atan2(Math.sin(now.yaw - wanted.yaw), Math.cos(now.yaw - wanted.yaw));
  renderer.lookBy(yaw / CAMERA.lookSpeed, (wanted.down - now.down) / CAMERA.lookSpeed);
}

/**
 * The close views' camera turned about the upright to look along `facing` (rad, as the hero's: 0 along +z), its tilt
 * kept, as a mouse-look move turns it: through the eyes the hero faces where it looks, so a set-up's facing holds
 * there too (left as the last view had it, he turned to it as he settled: a charge set up at 120° went at 180°; the
 * light's, the haze's and the trail's measures each turned it after the set-up, `lookAlong` in `page/light.ts`).
 * Nothing in the top-down view.
 */
function lookAlong(facing: number): void {
  // (the camera looks along its yaw and a half turn)
  const yaw = facing - Math.PI;
  const turn = Math.atan2(Math.sin(yaw - renderer.cameraYaw()), Math.cos(yaw - renderer.cameraYaw()));
  renderer.lookBy(-turn / CAMERA.lookSpeed, 0);
}

/** The top-down camera turned at once to `yaw` (rad), on `focus`: brought to rest first, so the turn is from where it
 *  is drawn, not from a glide's way there (a commit from before `settleCamera` turns it as it glides). */
function turnTopDown(yaw: number, focus: Vec3): void {
  renderer.settleCamera?.(focus);
  renderer.turnBy(wrapAngle(yaw - renderer.cameraYaw()));
  renderer.settleCamera?.(focus);
}

/** An angle brought within a half turn either way (rad). */
const wrapAngle = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

/** One frame's input, as a player would give it. */
export interface Frame {
  /** keys held down this frame (`w`, `1`...) */
  keys?: string[];
  /** the left and right mouse buttons held */
  m0?: boolean;
  m2?: boolean;
  /** a mouse-look move, px */
  look?: [number, number];
  /** the point in the world the mouse is over (the lab's `aim` when not given) */
  aim?: Vec3;
  /** the point in the world the crosshair of the close views is turned towards, by a mouse-look move (`lookToward`) */
  sight?: Vec3;
  /** the touch stick pushed this far (x right, y down the screen, its length up to 1); left as it was when not given */
  stick?: [number, number];
  /** the pointer resting on the page's UI this frame, not on the world (a slot of the skill bar, a panel) */
  overUI?: boolean;
}

/** The state a measure or a picture starts from. */
export interface Fixture {
  /** where the hero stands, x and z (12, 22 by default: off the dais, clear of props) */
  at?: [number, number];
  /** the way he faces, rad (0 is +z) */
  facing?: number;
  /** the game's view: top-down (the default), over the shoulder, or through the eyes */
  view?: renderer.ViewMode;
  /** a bow's hero with an arrow on the string: he shoots one and waits out its reload, as he walks between shots */
  nocked?: boolean;
  /** the hero holding his weapons this way (his class's first weapons of it, his armour as it is), for a class with
   *  more than one; as the boot rolled them by default */
  gear?: HeldStyle;
  /** with `gear`, the weapon he holds that way, by its base (Maul: a two-hander's grips are its own); the class's first
   *  of the style by default */
  weapon?: string;
  /** the hero built afresh first, as the lobby's class switch builds him, so the run comes out the same whatever ran
   *  before it on the page (set up again over the same hero, a gait scenario's every line moved with the scenarios
   *  run before it: his walk cycle, his leg IK's smoothed speed, turn and twist, his aim's hold all carried over).
   *  Unsaid, afresh; `false`: the boot's hero, or the one the set-up before left (#852). */
  fresh?: boolean;
  /** tunable values set before the run, by their paths (`name.field`: src/core/tuning.ts) */
  tune?: Record<string, number[]>;
  /** the armour he wears, every piece not named left off (none: bare hands and head, his clothes); as the boot rolled
   *  it by default */
  wear?: Armour[];
  /** every item he wears of this rarity, as its look shows it (Rare and up glow: models/itemGlow.ts); as the boot
   *  rolled them by default */
  rarity?: RarityId;
  /** the top-down camera turned to this yaw (rad: 0 the battleground's own, screen-up -z, so `d` runs +x), for a run
   *  whose keys must go one way in the world; as the boot left it by default, which is the village's opening spot's
   *  and differs by class (the warrior's boot faced it a half turn round: `d` ran -x, `page/straightRun.ts`) */
  yaw?: number;
}

/** The page's memory after a full garbage collection (`Lab.memory`): the JavaScript heap in use and in all (bytes),
 *  and the DOM's documents, nodes and event listeners. */
export interface PageMemory {
  heapUsed: number;
  heapTotal: number;
  documents: number;
  nodes: number;
  listeners: number;
}

/** the armour a hero can be seen wearing (`Gear`'s flags) */
const ARMOUR = ['helm', 'chest', 'hands'] as const;
type Armour = (typeof ARMOUR)[number];

/** The pictures the lab can take: the game's own views, or a close-up from round the hero. */
export const VIEW_NAMES = ['lobby', 'top', 'third', 'eyes', 'front', 'left', 'right', 'back', 'above', 'below', 'plan', 'leftHigh', 'rightHigh'] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

/** A moment pictured (`Lab.picture`): its label, its pictures, and notes to read beside them. */
export interface Pictured {
  label: string;
  tiles: Tile[];
  notes: string[];
}

/**
 * What a command or a probe may return to say what it found: its text, the problems that fail the command (a canary
 * the measure missed, a state that never came), and moments pictured, which the lab writes as a sheet
 * (`tools/lab/out/probes/<probe>/sheet.png`) and compares in an A/B, and what it counted by name (a check adds a
 * hero's up over its jobs). A probe may return plain text or JSON instead.
 */
export interface Report {
  text: string;
  problems: string[];
  moments?: Pictured[];
  counts?: Record<string, number>;
}

/** A close-up's camera: how far round from the hero's front (rad, positive to his left), and how high (m). */
interface CloseUp {
  turn: number;
  rise: number;
  /** straight down from `distance` over what it's framed on, north up the picture, a square, unfogged: a map */
  down?: boolean;
  /** cropped wider than tall (`WIDE_CROP`), for what lies across the frame beside the body: in the body's tall crop, a
   *  keeper's feet, the bench and the table's edge from 45 degrees up left only his shirt in it */
  wide?: boolean;
}

/** a wide close-up's crop, its width to its height */
const WIDE_CROP = 1.3;

const CLOSE_UPS: Partial<Record<ViewName, CloseUp>> = {
  front: { turn: 0, rise: 0.25 },
  left: { turn: Math.PI / 2, rise: 0.25 },
  right: { turn: -Math.PI / 2, rise: 0.25 },
  back: { turn: Math.PI, rise: 0.25 },
  above: { turn: Math.PI + 0.35, rise: 1.6 },
  // (from below his chin, a little round to his left: as a player beside a seated man sees under a beard)
  below: { turn: 1.1, rise: -2.6 },
  plan: { turn: 0, rise: 0, down: true },
  // (from his side, 45 degrees down: his feet, what stands before them and what he reaches across in one frame; the
  // rise as high as the body's distance, `BODY_DISTANCE`)
  leftHigh: { turn: Math.PI / 2, rise: 4.3, wide: true },
  rightHigh: { turn: -Math.PI / 2, rise: 4.3, wide: true },
};

/** a close-up's distance from the whole body, and from a joint it's focused on (m) */
const BODY_DISTANCE = 4.3;
const JOINT_DISTANCE = 1.7;
const CLOSE_UP_FOV = 30;
/** the top of the hat over the head joint, for the hero's height on screen (m) */
const ABOVE_HEAD = new Vec3(0, 0.3, 0);
/** px: how far round the element a screen picture is clipped round (`Lab.screen`'s `around`) reaches */
const SCREEN_MARGIN = 24;

/** An area of the page, css px. */
export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
  /** the area pictured this many times its pixels on the screen (a close-up of one small thing; 1 by default) */
  magnify?: number;
}

/** A screen: its size (css px) and its pixel ratio, as `--screen` names one. */
export interface Screen {
  width: number;
  height: number;
  ratio: number;
}

/** One picture, as a PNG data URL: of a view of the game, or of the screen with the page's UI (`Lab.screen`). */
export interface Tile {
  /** the view: the game's, the screen, or a command's own (`lab weapons`' studio) */
  view: ViewName | 'screen' | (string & {});
  png: string;
  width: number;
  height: number;
  /** in the `parts` look, the hero's parts in it, the most first */
  parts?: PartOnScreen[];
}

/** A picture as `Lab.drawn` gives it: its view, drawn on a canvas, and in the `parts` look the hero's parts in it. */
export interface Drawn {
  view: ViewName;
  canvas: HTMLCanvasElement;
  parts?: PartOnScreen[];
}

export interface CaptureOptions {
  /** the joint a close-up is framed on (the whole body by default) */
  focus?: keyof Joints;
  /** a place in the world a close-up is framed on instead of the hero (a foe's body fallen there), from `distance` m
   *  (its turn still the hero's facing's) */
  at?: Vec3;
  distance?: number;
  /** Keep a ground-level close-up's camera at least this far above the terrain (m). */
  aboveGround?: number;
  /** how the frame is drawn (looks.ts): as the player sees it (`lit`, the default), or the hero's wireframe, his
   *  faces' orientation, his parts each a colour, or his skeleton over the frame */
  look?: Look;
}

const SPOT: [number, number] = [12, 22];
/** the mouse is put this far ahead of the hero: a shot goes off into the distance, out of the pictures */
const AIM_AHEAD = 20;

/** The lab's hold on the game in this page. */
/** The game's steps between frames as a dev build hands them (`window.__dev`, main.ts), where the tree has them: the
 *  step itself and its page timer's hold. */
export function devSteps(): { stepBetweenFrames?: (now: number) => void; holdTicks?: (on: boolean) => void } | undefined {
  return (window as unknown as { __dev?: ReturnType<typeof devSteps> }).__dev;
}

export class Lab {
  /** the anatomy warnings the page logged, since the session last read them (its errors the session sees itself) */
  readonly warnings: string[] = [];
  /** draw each frame as the game does (off: only the scene's matrices are updated) */
  drawing = false;
  /** Whether a report's screen shots are encoded after the scene has settled. */
  captureScreens = true;
  /**
   * Whether the browser gives the game the frame about to run (none: every frame): where it says no, the page's time
   * goes on with no frame, as on a device whose GPU draws a frame a second, and the game's own tick steps it
   * (`stepBetweenFrames` in main.ts, `lab coop --scenarios slow`).
   */
  framed: (() => boolean) | null = null;
  /** whether the game's tick steps it between the frames `framed` leaves out (off: a canary's, its frames alone) */
  ticksBetween = true;
  /** every set-up of this command builds the hero afresh (`Fixture.fresh`): a check's, on a page its jobs before ran on */
  afresh = false;
  /** the page's cookies and storage as the boot left them, put back as a command that builds its heroes afresh begins
   *  (`storeAgain`) */
  private booted: Stored = { cookies: [], storage: [] };
  /** whether a set-up has run on this page */
  private setUpBefore = false;
  /** the game's clock as the page's first run started (`runAfresh` starts its own at the same moment) */
  private firstRunAt: number | null = null;
  /** the point the mouse is over unless a frame says otherwise */
  aim = new Vec3();
  /** the share of his most Health the hero is kept at every frame, until the next set-up (whole: 1) */
  lifeShare = 1;
  /** what every frame of the current set-up needs before its input (the foes kept away, the hero unhurt) */
  private keepUp: (() => void)[] = [];
  /** the foes a measure spawned (`spawnFoe`), which the set-up's hold of the wave keeps */
  private readonly foes = new Set<Enemy>();
  /** what a command runs before every frame, ahead of the set-up's (co-op: the messages that arrived by then) */
  readonly beforeFrame: (() => void)[] = [];
  /** keys (the game's names) held through every frame until taken out, a picture's (`screen`) too, as a player holds
   *  Alt while the game is looked at */
  readonly keysHeld = new Set<string>();
  /** the fingers on the page, by their id, where each is (css px): every touch sent says where all of them are */
  private readonly fingers = new Map<number, PagePoint>();
  /** each finger's pointer id, as its pointerdown gave it */
  private readonly pointerOf = new Map<number, number>();
  /** the touches' pointers the browser cancelled (it took them as a pan, `touchPanned`), by id: heard at any time, as
   *  a cancel may come after the move that started the pan was handled */
  private readonly cancelled = new Set<number>();
  /** whether the pointer cancels are listened for yet */
  private hearingCancels = false;
  /** where the mouse is on the page (css px), once the lab has moved it */
  private mouseAt: PagePoint | null = null;
  /** the mouse's buttons held (the DOM's `buttons` mask), as `mouseDown` and `mouseUp` leave them */
  private buttonsHeld = 0;

  get player() {
    return G.player;
  }

  get model() {
    return G.player.model;
  }

  get joints(): Joints {
    return G.player.model.joints!;
  }

  /**
   * Readies the page for a command: the random numbers started again. A booted page waits for its command while the
   * textures made in workers land, and every three.js object made draws a random number for its id, so one command
   * in four started at another point of the sequence, and the haze and pollen spawned before its set-up (alive up to
   * 10 s) lay elsewhere in its pictures. And every joint past its range told of again, as on a page booted for the
   * command (a check's page runs one command after another; an older commit has no `forgetReported`).
   */
  begin(afresh = false): void {
    this.afresh = afresh;
    if (afresh) storeAgain(this.booted);
    window.__labSeed(COMMAND_SEED);
    (anatomy as { forgetReported?: () => void }).forgetReported?.();
  }

  /** The hero the page booted, and the heroes the game has: the session checks it booted the one it asked for. */
  heroes(): { hero: string; heroes: string[] } {
    return { hero: this.player.cls.id, heroes: Object.keys(CLASSES) };
  }

  /** Takes the game's clock over, makes its draws skippable, and starts keeping its anatomy warnings. */
  install(): void {
    this.booted = storedNow();
    // (no hero goes off to sit as he stands for a measure, the boot's or one built after: `sit` lets him; an older
    // commit has no sit)
    (Player as { sitsAtFirst?: boolean }).sitsAtFirst = false;
    (G.player as { sits?: boolean }).sits = false;
    // (the engine's checks of its frame after the load held: each a read back from the GPU, they fell in a command's
    // first measure; an older commit has no `holdFrameChecks`)
    (said as { holdFrameChecks?: (held: boolean) => void }).holdFrameChecks?.(true);
    // (three's render, where the tree has a renderer of three's: an A/B's older commit)
    const gl = G.renderer as unknown as ThreesRender;
    const draw = gl.render?.bind(gl);
    if (draw) gl.render = (scene, camera) => {
      // (a biome's still shadows are drawn once, as it's shown: skipped, the first frame drawn drew them of everything,
      // the hero's shadow with them, and compiled a program then)
      // (an older commit has no `isDrawingStill`)
      const still = (culling as { isDrawingStill?: () => boolean }).isDrawingStill?.() ?? false;
      if (this.drawing || still) return draw(scene, camera);
      // (what a draw would have done that the game reads back: the world matrices)
      if (scene === G.scene) {
        scene.updateMatrixWorld();
        camera.updateMatrixWorld();
      }
    };
    const warn = console.warn.bind(console);
    console.warn = (...args: unknown[]) => {
      if (String(args[0]).includes('anatomy')) this.warnings.push(String(args[0]));
      warn(...args);
    };
    window.__labClock.mode = 'manual';
    // (the heroes' fewer triangles made on the page, a frame's slice at a time: in the game's worker they'd come in the
    // browser's time, at another frame on each run; `lab lobbystart` hands them to the worker as a player's page does)
    detailOnPage(true);
    // (every frame drawn, a paused one that changed in nothing too: a measure reads the engine's canvas in the task
    // that drew it, src/core/stillFrame.ts; `ui --cost` lets it be left as drawn while it times a screen)
    drawEveryFrame(true);
    // (one frame with the game held still, so its timer counts from a lab frame: the first frame after the reveal
    // was measured from the game's last frame in real time, a browser frame earlier on some boots, and each emitter's
    // accumulated time started that much apart, its bursts a frame early or late)
    const paused = G.paused;
    G.paused = true;
    // (and with the game's pacing of its step held for it, so the pacing starts again at the lab's first frame:
    // what the browser's frames before it left owed, a boot's own few hundredths of a millisecond, was paid back
    // over the lab's frames, a tenth a frame, and the game's clock stood that far apart from boot to boot. The
    // frame's grain, seeded by that clock, then differed in 6 to 14% of a picture's pixels between two boots)
    runEveryFrame();
    holdGamePace(true);
    this.runGameFrame();
    holdGamePace(false);
    G.paused = paused;
    // (the game's clock from 0: the idle's sway runs on it, so a boot's first set-up is always at the same moment)
    G.time = 0;
    window.__lab = this;
  }

  /**
   * A foe of `type` spawned at `at` for a measure that needs one (a mark, a lure), kept by the set-up while every other
   * is cleared (no wave comes) until the next set-up. It rises as a spawned foe does first (`Enemy.spawning`), and
   * thinks as one does: a training dummy (`dummy`) stands still. `options` as a wave's spawns take them (a hero foe,
   * its name).
   */
  spawnFoe(type: EnemyId, at: Vec3, options: Omit<EnemyOpts, 'pos'> = {}): Enemy {
    const foe = spawnEnemy(type, at, { wave: 1, ...options });
    this.foes.add(foe);
    return foe;
  }

  /**
   * The foes the fight raises itself kept from here on, until the next set-up (a boss's summons, a guard's dead: the
   * set-up's hold of the wave cleared them as they rose), the run's waves still held back.
   */
  keepRisen(): void {
    const keepAll = (): void => {
      for (const foe of G.enemies) this.foes.add(foe);
    };
    this.keepUp = [keepAll, () => holdTheWave(this.foes), this.keepHeroUp];
  }

  /**
   * The run held at the choice after a wave (`on`), its foes cleared and none coming, until the next set-up; let go
   * (`on` false), held in its countdown again as a set-up holds it (`lab ui`'s `gearBetween`: the inventory opened
   * between waves).
   */
  holdChoice(on: boolean): void {
    const hold = on ? (): void => holdTheChoice(this.foes) : (): void => holdTheWave(this.foes);
    this.keepUp = [hold, this.keepHeroUp];
  }

  /**
   * The run's waves let come from here on, until the next set-up: its countdown, its spawns and its foes as the game
   * plays them, the hero still kept whole. A measure of a wave sets one off itself (the run's wave and its timer).
   */
  letWavesCome(): void {
    this.keepUp = [this.keepHeroUp];
  }

  /** Puts the mouse over a point in the world, as the player would. */
  pointAt(point: Vec3): void {
    const ndc = point.clone().project(G.camera);
    input.mouse.x = (ndc.x + 1) / 2 * innerWidth;
    input.mouse.y = (1 - ndc.y) / 2 * innerHeight;
    input.mouse.overUI = input.mouse.overUIRight = false;
  }

  /**
   * Runs `count` frames: each frame's input from `frame`, then the game's frame, then `measure` on the frame as it
   * would be drawn. Returns what `measure` returned, a row a frame.
   */
  async step<T = void>(count: number, frame?: (f: number) => Frame, measure?: (f: number) => T): Promise<T[]> {
    const rows: T[] = [];
    for (let f = 0; f < count; f++) {
      for (const before of this.beforeFrame) before();
      for (const keep of this.keepUp) keep();
      this.applyInput(frame?.(f) ?? {});
      if (!this.framed || this.framed()) this.runGameFrame();
      else this.runWithoutFrame();
      if (measure) rows.push(measure(f));
    }
    return rows;
  }

  /**
   * Runs frames until `done` is true (checked after each frame), at most `limit` of them. Throws, saying `what` failed,
   * if it never is. Returns how many frames it took.
   */
  async until(done: () => boolean, limit: number, what: string, frame?: (f: number) => Frame): Promise<number> {
    for (let f = 0; f < limit; f++) {
      await this.step(1, frame && (() => frame(f)));
      if (done()) return f + 1;
    }
    throw new Error(`lab: ${what} (not within ${limit} frames)`);
  }

  /** The hero's Health held at `lifeShare` of his most: no blow a measure lets land changes it. */
  private readonly keepHeroUp = (): void => {
    G.player.life = G.player.stats.maxLife * this.lifeShare;
  };

  private runGameFrame(): void {
    window.__labFrame();
    const clock = window.__labClock;
    const callbacks = clock.queue;
    clock.queue = [];
    clock.t += clock.frame;
    for (const callback of callbacks) callback(clock.t);
  }

  /** The page's time on by a frame's length with no frame given the game, which ticks itself (`framed`). */
  private runWithoutFrame(): void {
    window.__labFrame();
    const clock = window.__labClock;
    clock.t += clock.frame;
    if (this.ticksBetween) devSteps()?.stepBetweenFrames?.(clock.t);
  }

  private applyInput(frame: Frame): void {
    this.pointAt(frame.aim ?? this.aim);
    if (frame.overUI) input.mouse.overUI = input.mouse.overUIRight = true;
    if (frame.look) renderer.lookBy(frame.look[0], frame.look[1]);
    if (frame.sight) lookToward(frame.sight);
    const keys = [...(frame.keys ?? []), ...this.keysHeld];
    for (const key of [...input.down]) {
      if (!keys.includes(key)) input.down.delete(key);
    }
    for (const key of keys) {
      if (!input.down.has(key)) input.pressed.add(key);
      input.down.add(key);
    }
    if (frame.m0 && !input.mouse.left) input.pressed.add('mouse0');
    if (frame.m2 && !input.mouse.right) input.pressed.add('mouse2');
    input.mouse.left = !!frame.m0;
    input.mouse.right = !!frame.m2;
    if (frame.stick) [input.stick.x, input.stick.y] = frame.stick;
  }

  /** Sets the run up as `fixture` says and checks that it took (throws if not). Returns what it is, for the report. */
  async setup(given: Fixture = {}): Promise<Record<string, unknown>> {
    // (the hero built afresh unless the command asks for the boot's own (`compiles`): the boot steps the lobby by the
    // browser's time while its warm-ups run, and the boot's hero came to each command in a state of its own, `lab
    // poses` giving other digests run to run, #852)
    const fixture = this.afresh ? { ...given, fresh: true } : { fresh: true, ...given };
    // (a page's first set-up starts its run from the lobby the boot showed; afresh, a later one starts its own)
    if (this.afresh && this.setUpBefore) await this.runAfresh();
    else await this.enterRun();
    this.setUpBefore = true;
    this.foes.clear();
    this.lifeShare = 1;
    this.keepUp = [() => holdTheWave(this.foes), this.keepHeroUp];
    await this.until(() => !this.player.casting && !this.player.channel, 400, 'the hero is still busy with a cast');
    if (fixture.fresh) {
      // (the view taken from the top down, as a booted page's first set-up takes it: a view kept from before held
      // what it had followed, and a two-hander's cleaves through the eyes came out otherwise on a page a check kept;
      // taken before the hero is built, as the frames that take it would run his legs before he's placed, and a gait
      // after a job through the eyes started its settle from another drop of the hips)
      await this.useView('top');
      this.buildHeroAgain();
    }
    setTunes(fixture.tune ?? {});
    await this.useView(fixture.view ?? 'top');
    const [x, z] = fixture.at ?? SPOT;
    const facing = fixture.facing ?? 0;
    const spot = new Vec3(x, 0, z);
    this.wield(fixture);
    // (never off to sit on a log nearby as he stands for a measure: `sit` lets him once set up)
    this.player.sits = false;
    this.player.place(spot, facing);
    // (the camera too, for a hero built afresh: a commit from before it has none, and its camera glides)
    if (fixture.fresh) renderer.settleCamera?.(spot);
    // (from above, turned to 0 where the fixture names no turn: the village opens at one of
    // its starts, at random, its camera turned to face it, and a run's view kept that turn; once the rooms took random
    // numbers at boot, W walked `sheet`'s hero into the wall and `tap`'s drags pointed out at it)
    if (fixture.yaw !== undefined) turnTopDown(fixture.yaw, spot);
    else if ((fixture.view ?? 'top') === 'top') turnTopDown(0, spot);
    // (standing still: an older tree's `place` kept the velocity, and the hero glided on from his spot)
    this.player.vel.set(0, 0, 0);
    this.player.facing = facing;
    lookAlong(facing);
    this.model.reset?.();
    this.aim = new Vec3(x + Math.sin(facing) * AIM_AHEAD, 0, z + Math.cos(facing) * AIM_AHEAD);
    // (the same moment and the same random numbers from here on, however long the run took to start: the clock is
    // only ever moved forward, so nothing the game stamped with it is left in the future; but a hero built afresh
    // has stamped nothing, and starts at the same moment exactly: at the next multiple, the idle's sway came out a
    // fraction of a millimetre elsewhere, and a run's every number in its last decimal)
    const later = Math.max(SETUP_TIME, Math.ceil(G.time / SETUP_TIME) * SETUP_TIME);
    G.time = fixture.fresh ? SETUP_TIME : later;
    window.__labSeed(SETUP_SEED);
    restartEmitters();
    // (standing a moment: what was still moving as the run started, the camera gliding in and the hero settling on
    // his spot, comes to rest, so it reaches the measure the same however many frames the start took)
    await this.step(SETTLE_FRAMES);
    if (fixture.nocked) await this.nockAnArrow();
    // (across the ground alone: placed at 0, he stands up onto what lies there, a root's top)
    const strayed = Math.hypot(this.player.pos.x - spot.x, this.player.pos.z - spot.z);
    if (strayed > 0.3) throw new Error('lab: the hero moved off his spot during the set-up');
    return {
      class: this.player.cls.id,
      view: renderer.viewMode(),
      at: [x, z],
      facing,
      nocked: this.player.nocked,
      wears: ARMOUR.filter((piece) => this.player.gear[piece]),
      time: Number(G.time.toFixed(2)),
    };
  }

  /**
   * The hero built again in the old one's place, as the lobby's class switch builds him (`swapHero` in main.ts): the
   * old one taken out of the scene, his skills' visuals with him, and a new one of his class in his gear as the
   * profile has it.
   */
  private buildHeroAgain(): void {
    const old = G.player;
    const at = old.pos.clone();
    const facing = old.facing;
    old.dispose();
    clearProjectiles();
    clearEffects();
    clearLights();
    particles.clear();
    const hero = new Player(old.cls.id, G.profile.equipped);
    hero.slot = old.slot;
    hero.spawn.copy(old.spawn);
    G.players[G.players.indexOf(old)] = hero;
    G.player = hero;
    hero.sandbox = false;
    hero.place(at, facing);
    buildHotbar(hero);
  }

  /** The fixture's gear, armour and rarity on him (none asked: as he is). Called by `setup`, and again by a measure
   *  that takes him to the lobby after it, which dresses him in his profile's gear as it shows (`sit`'s village). */
  wield(fixture: Fixture): void {
    if (fixture.gear) this.hold(fixture.gear, fixture.weapon);
    if (fixture.wear) this.dress(fixture.wear);
    if (fixture.rarity) this.glowAs(fixture.rarity);
  }

  /** The hero holding his weapons `style`'s way (`weapon` the base in hand), as equipping them from the stash would
   *  show it. */
  private hold(style: HeldStyle, weapon?: string): void {
    const gear = schooled(style)
      ? schoolGear(this.player.cls, this.player.gear, style, weapon)
      : gearFor(this.player.cls, this.player.gear, style, weapon);
    this.player.gear = gear;
    // (its loadout and its skills tuned to the style too: set by the gear alone, a two-hander swung at a one-hander's
    // pace; an older commit's hero has none of that)
    this.player.fitToGear?.();
    this.model.setGear?.(gear);
    // (the hotbar shows the bar the gear brought: left as it was, a fire staff's showed the arcane bolt)
    buildHotbar(this.player);
  }

  /** The hero wearing `armour` and nothing else of it, as the player sees him dressed. */
  private dress(armour: Armour[]): void {
    const worn = (piece: Armour) => armour.includes(piece);
    const gear = { ...this.player.gear, helm: worn('helm'), chest: worn('chest'), hands: worn('hands') };
    this.player.gear = gear;
    this.model.setGear?.(gear);
  }

  /** Every item the hero wears of `rarity`, as its look shows it (`Gear.rarity`: Rare and up glow in its colour). */
  glowAs(rarity: RarityId): void {
    const slots: GlowSlot[] = ['weapon', 'offhand', 'head', 'chest', 'hands'];
    const gear = { ...this.player.gear, rarity: Object.fromEntries(slots.map((slot) => [slot, rarity])) };
    this.player.gear = gear;
    this.model.setGear?.(gear);
  }

  /**
   * The run left for the lobby by the pause menu's Abandon run, opened with Esc, its button held as it acts only once
   * held (`pressHeld`): clicked, every set-up afresh on a kept page waited 600 frames for the lobby and failed, and
   * with it every job of a check.
   */
  async abandonRun(): Promise<void> {
    await this.step(1, () => ({ keys: ['escape'] }));
    const abandon = document.getElementById('btn-abandon');
    if (!abandon) throw new Error('lab: no pause menu to leave the run by');
    // (pressed as the run is started, by the element: clicked by the mouse, a set-up waited for the menu's slide in
    // by the browser's clock, 60 ms of its 300; held, as it acts only once held)
    await pressHeld(abandon);
    await this.until(() => G.mode === 'menu', 600, 'the run never gave way to the lobby');
  }

  /**
   * A run started anew from the lobby, as a booted page's first set-up starts one, for a set-up afresh on a page kept
   * from a command before (`begin`): the run left by the pause menu, the profile read again as the boot read it, and
   * the random numbers started again for the run's start. Kept, a run carried the commands' leavings into the next:
   * the game's timers still pending, the wave's state, the props broken and the run's rolled columns.
   */
  private async runAfresh(): Promise<void> {
    if (G.mode === 'run') await this.abandonRun();
    G.profile = loadProfile(G.profile.classId);
    window.__labSeed(COMMAND_SEED);
    // (the run stamps what it starts with the game's clock, before a set-up moves it: at the moment the boot's own
    // started, as a fresh page's first set-up starts it)
    if (this.firstRunAt !== null) G.time = this.firstRunAt;
    await this.enterRun();
  }

  private async enterRun(): Promise<void> {
    if (G.mode === 'run') return;
    this.firstRunAt ??= G.time;
    document.getElementById('btn-start')?.click();
    await this.whileReadying();
    await this.until(() => G.mode === 'run' && !this.player.sandbox, 600, 'the run never started');
  }

  /**
   * The frames a pressed control waits through while the fight's loading bar is up (a cold boot's Start: the fight's
   * programs warmed under it, `src/game/warm.ts`), drawn as the game draws them and the browser let go to a frame of
   * its own after each: the warm-up waits for its links and its workers in the browser's time, which `step` never
   * yields to, and its draws compile nothing undrawn. Stepped alone, a cold boot's Start never started its run
   * (`compiles --cold`). An error past `READYING_MOST_MS` of the browser's own time, saying what still waited.
   */
  private async whileReadying(): Promise<void> {
    const start = window.__labClock.realNow();
    // (none when nothing waits: the press counts as waiting at once, `whenWarm`, and a warm boot's frames stay as they
    // were)
    while (isReadying()) {
      if (window.__labClock.realNow() - start > READYING_MOST_MS) {
        throw new Error(`lab: "${readyingLabel()}" still readying after ${READYING_MOST_MS / 1000} s`);
      }
      await this.step(1);
      await window.__labClock.realFrame();
    }
  }

  /**
   * The run's view made `view` as the player makes it, pressing V until it is (the game sets the camera's view from its
   * own every frame: set on the camera alone, it was back top-down a frame later).
   */
  private async useView(view: renderer.ViewMode): Promise<void> {
    // (the glide between views cut to a frame: it isn't what's measured)
    const camera = CAMERA as { switchTime: number };
    const glide = camera.switchTime;
    camera.switchTime = 1e-4;
    try {
      for (let press = 0; press < VIEW_PRESSES && renderer.viewMode() !== view; press++) {
        await this.step(1, () => ({ keys: ['v'] }));
        await this.step(2);
      }
      // (in the view already, still gliding into it: from the hero selection screen's shot, as it closed)
      if (!renderer.viewSettled()) await this.step(2);
    } finally {
      camera.switchTime = glide;
    }
    if (renderer.viewMode() !== view || !renderer.viewSettled()) {
      throw new Error(`lab: the view is ${renderer.viewMode()}, not ${view}`);
    }
  }

  private async nockAnArrow(): Promise<void> {
    if (!this.player.cls.quiver) throw new Error(`lab: nocked: the ${this.player.cls.id} carries no quiver`);
    await this.step(6, () => ({ m0: true }));
    await this.until(() => !this.player.casting, 300, "the shot's reload never ended");
    if (this.player.nocked < 1) throw new Error('lab: nocked: no arrow on the string after a shot and its reload');
    await this.step(20);
    if (this.player.nocked < 1) throw new Error('lab: nocked: the arrow went back in the quiver at once');
  }

  /**
   * Throws, saying why, unless `capture` can take each of `views` (framed on `focus`) in the game's view `mode`: so a
   * command can check its pictures before it sets anything up.
   */
  checkCapture(views: string[], mode: renderer.ViewMode, focus?: string): asserts views is ViewName[] {
    const throughEyes = mode === 'first';
    for (const view of views) {
      if (!(VIEW_NAMES as readonly string[]).includes(view)) {
        throw new Error(`lab: no view ${view} (the views: ${VIEW_NAMES.join(', ')})`);
      }
      if (throughEyes && view !== 'eyes' && !CLOSE_UPS[view as ViewName]) {
        throw new Error(`lab: ${view}: through the eyes the eyes' view and the close-ups of the arms alone are shown`);
      }
      if (!throughEyes && view === 'eyes') throw new Error('lab: eyes: needs the view through the eyes (--view first)');
    }
    if (focus !== undefined && !this.jointNames().includes(focus)) {
      throw new Error(`lab: --focus ${focus}: no such joint (the joints: ${this.jointNames().join(', ')})`);
    }
  }

  /** The names of the hero's joints (`hips`, `handL`...). */
  jointNames(): string[] {
    const joints = this.joints as unknown as Record<string, unknown>;
    return Object.keys(joints).filter((name) => joints[name] instanceof Node);
  }

  /** This moment pictured from `views`, under `label`, with `notes` beside it: for a report's `moments`. */
  picture(label: string, views: ViewName[], notes: string[] = [], options: CaptureOptions = {}): Pictured {
    this.model.root.updateMatrixWorld(true);
    return { label, tiles: this.capture(views, options), notes };
  }

  /** The frames stepped till the kit has made what it shows whole (a page's first build and its texts' paints go a
   *  few frames' worth at a time), `MOST_MAKING_FRAMES` at most. */
  async madeWhole(): Promise<void> {
    // (a frame first: a screen opened this frame is begun by the kit's next)
    await this.step(1);
    for (let frame = 0; frame < MOST_MAKING_FRAMES && KIT_DRAWN?.stillMaking?.(); frame++) await this.step(1);
  }

  /**
   * This moment as the player sees it, under `label` with `notes` beside it: the frame drawn by the game's own camera
   * with the page's UI over it (the HUD, a menu, a tooltip), pictured by the browser, whole or clipped round the
   * element `around` names (a CSS selector) or to an area of the page (`around` a `Clip`, as `screenArea` makes one
   * round points of the world). For a report's `moments`, as `picture`'s, whose views show the game alone. The
   * page's running animations are settled first (`settleRunning`), the browser drawing a frame after, for their
   * ends to reach the page and its layers to fall as they do with none running.
   */
  async screen(label: string, notes: string[] = [], around?: string | Clip): Promise<Pictured> {
    const screenshot = this.captureScreens ? window.__labScreenshot : undefined;
    if (this.captureScreens && !screenshot) throw new Error('lab: screen: this page has no screenshots');
    const clip = around === undefined ? undefined : clipOf(around);
    // (the kit's pictures load on the browser's time: drawn once they have; a text's picture waits for its font
    // first, and is asked for in the frames after it came, so asked again)
    for (let round = 0; round < PICTURE_ROUNDS && await KIT_DRAWN?.picturesLoaded?.(); round++) {
      await this.step(KIT_FRAMES);
    }
    await this.madeWhole();
    const drawing = this.drawing;
    this.drawing = true;
    try {
      renderer.render();
    } finally {
      this.drawing = drawing;
    }
    // (after the frame: it may start one; and after each round of them ended, a frame of the browser's own, which
    // sends their ends to the page and lays its layers out without them: the wave's banner, taken off the page by a
    // timer of its own then, was on it one boot in two, the HUD's layers laid out another way and the hotbar's frame
    // lines rastered 20% brighter or dimmer)
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      const ran = settleRunning();
      await window.__labClock.realFrame();
      if (!ran) break;
    }
    if (!screenshot) return { label, tiles: [], notes };
    const png = await screenshot(clip);
    const size = clip ?? { width: innerWidth, height: innerHeight };
    return { label, tiles: [{ view: 'screen', png, width: size.width, height: size.height }], notes };
  }

  /**
   * A finger put down on the page at `at` as a touch screen has it, its pointer events and all, handled by the page as
   * a player's (no frame runs). The game's first touch puts it in touch mode (`ui/touch.ts`), as a player's does: its
   * controls show from the next frame, and a touch before then lands on whatever lies under them. `finger` tells two
   * fingers down at once apart (a thumb on the move stick, the other on a skill), each moved and lifted by its own.
   */
  touchDown(at: PagePoint, finger = 0): Promise<void> {
    if (this.fingers.has(finger)) throw new Error(`lab: touch: finger ${finger} is already down`);
    this.fingers.set(finger, at);
    return this.sendTouch('touchStart', finger);
  }

  /** The finger `finger` moved to `at` (somewhere new: a touch that doesn't move makes no pointer event). */
  touchMove(at: PagePoint, finger = 0): Promise<void> {
    this.fingerDown(finger);
    this.fingers.set(finger, at);
    return this.sendTouch('touchMove', finger);
  }

  /** The finger `finger` lifted, where it was. */
  touchUp(finger = 0): Promise<void> {
    this.fingerDown(finger);
    const done = this.sendTouch('touchEnd', finger);
    this.fingers.delete(finger);
    return done;
  }

  /**
   * A finger's tap at `at` as a touch screen has it: put down, lifted where it was, and the click the browser makes of
   * it handled (it comes in a task after the lift, which `touchUp` returns before: a button tapped hadn't heard it
   * yet). No frame runs.
   */
  async tap(at: PagePoint, finger = 0): Promise<void> {
    const clicked = touchHandled(['click']);
    await this.touchDown(at, finger);
    await this.touchUp(finger);
    await clicked;
  }

  /** An error unless `finger` is down. */
  private fingerDown(finger: number): void {
    if (!this.fingers.has(finger)) throw new Error(`lab: touch: finger ${finger} isn't down`);
  }

  /**
   * A click of the mouse's left button at `at` (css px) as a mouse gives it: moved there, pressed and let go, sent
   * through the DevTools protocol, so the browser handles it as a player's click (its mouse and pointer events, the
   * focus it moves to what was clicked). No frame runs; it returns once the page has handled the release.
   */
  async click(at: PagePoint): Promise<void> {
    await this.mouseTo(at);
    await this.sendMouse('mousePressed', at);
    await this.sendMouse('mouseReleased', at);
  }

  /**
   * `element` clicked at its middle as a mouse clicks it (`click`), scrolled to first as the player scrolls to it (a
   * phone's pause menu has its Abandon below the screen's edge) and once the page's transitions are over: the lab's
   * frames outrun the browser's clock, which they run on, and a lobby's panel was still sliding back in from the
   * stowed lobby, its tab 31 px off. Throws if its middle is off the screen even so. No frame runs, but for an
   * element the kit draws in its place (`.kit-mirror`): it's laid out on the kit's frames, so a few run first (opened
   * and clicked in one frame, the lobby's slot had no panel yet and the click went to the world).
   */
  async clickOn(element: Element): Promise<void> {
    if (element.closest('.kit-mirror')) {
      // (scrolled into view where the kit draws it: the page's scroll moves nothing there, and Odo's stash's pieces
      // lay below its fold)
      await this.step(KIT_FRAMES);
      revealOf(element);
      await this.step(KIT_FRAMES);
    } else {
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const sliding = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
    await Promise.all(sliding.map((animation) => animation.finished.catch(() => undefined)));
    const at = middleOf(element);
    if (at.x < 0 || at.y < 0 || at.x > innerWidth || at.y > innerHeight) {
      const name = element.id ? `#${element.id}` : element.tagName.toLowerCase();
      throw new Error(`lab: clickOn: ${name} lies off the screen, at ${Math.round(at.x)}, ${Math.round(at.y)}`);
    }
    await this.click(at);
  }

  /**
   * The mouse's `button` (the left by default) pressed at `at` (css px) and held there until `mouseUp`, as a mouse
   * holds it (a button held to act: the pause menu's Abandon run; the middle one dragged: `mouseTo` moves it held).
   * No frame runs.
   */
  async mouseDown(at: PagePoint, button: MouseButton = 'left'): Promise<void> {
    await this.mouseTo(at);
    this.buttonsHeld |= BUTTON_BITS[button];
    await this.sendMouse('mousePressed', at, 0, button);
  }

  /** The mouse's `button` (the left by default) let go at `at` (css px). No frame runs. */
  async mouseUp(at: PagePoint, button: MouseButton = 'left'): Promise<void> {
    this.buttonsHeld &= ~BUTTON_BITS[button];
    await this.sendMouse('mouseReleased', at, 0, button);
  }

  /** A click of the mouse's `button` at `at` (css px), as `click` gives the left one's. No frame runs. */
  async clickWith(at: PagePoint, button: MouseButton): Promise<void> {
    await this.mouseDown(at, button);
    await this.mouseUp(at, button);
  }

  /** The mouse moved to `at` (css px) as a mouse moves, its events and all. No frame runs. */
  async mouseTo(at: PagePoint): Promise<void> {
    // (the browser makes no pointer move of a move to where the mouse is: a second click there waited for one)
    if (this.mouseAt?.x === at.x && this.mouseAt.y === at.y) return;
    await this.sendMouse('mouseMoved', at);
  }

  /** The mouse's wheel turned `deltaY` px down (up when less than 0) with the mouse at `at`. No frame runs. */
  async wheel(at: PagePoint, deltaY: number): Promise<void> {
    await this.sendMouse('mouseWheel', at, deltaY);
  }

  /**
   * The key whose code is `code` (`KeyW`, `Space`) pressed and let go as a keyboard gives it, so the browser handles
   * it as a player's key, what it does to the focused element with it (a focus ring shown, a button pressed). No
   * frame runs; it returns once the page has handled the key's release.
   */
  async press(code: string): Promise<void> {
    await this.keyDown(code);
    await this.keyUp(code);
  }

  /**
   * `text` put in the focused field as a paste, or a phone's keyboard, puts it: by the browser, so the field hears the
   * input events a player's typing makes. No frame runs; it returns once the browser has put it there.
   */
  async type(text: string): Promise<void> {
    if (!window.__labText) throw new Error('lab: type: this page has no keyboard text (opened by an older lab)');
    await window.__labText(text);
  }

  /**
   * `text` as the word a phone's keyboard (an IME) is still making in the focused field: shown in it and heard as
   * its input, but not committed, as Android's keyboards build a word letter by letter. `type` commits it, the text
   * it's given taking the word's place. No frame runs.
   */
  async compose(text: string): Promise<void> {
    if (!window.__labCompose) throw new Error('lab: compose: this page has no keyboard composing (opened by an older lab)');
    await window.__labCompose(text);
  }

  /**
   * The key whose code is `code` held down as a keyboard holds it, until `keyUp`. No frame runs. The game holds it
   * through the frames the lab runs only if their input holds it too (`Frame.keys`, by the game's name for it,
   * `altleft`): a frame's keys are all the game has down.
   */
  async keyDown(code: string): Promise<void> {
    await this.sendKey('keyDown', code);
  }

  /** The key whose code is `code`, held, repeated as a keyboard repeats it (a keydown with `repeat` set). No frame
   *  runs. */
  async keyRepeat(code: string): Promise<void> {
    await this.sendKey('keyRepeat', code);
  }

  /** The key whose code is `code` let go, as a keyboard lets it go. No frame runs. */
  async keyUp(code: string): Promise<void> {
    await this.sendKey('keyUp', code);
  }

  /**
   * The pointer lock played by the page from here on, while `on`, as the browser takes and holds it (the lab never
   * takes the real one): asked for after a click or a key it's taken, and while it's held the mouse's every event
   * goes to the locked element. Off, it's let go; the game hears that as a lock lost, and a run's is paused, so a
   * measure lets the game let go of it first (the top-down view).
   */
  pointerLock(on: boolean): void {
    const lock = window.__labLock;
    if (!lock) throw new Error('lab: pointerLock: this page has no lock of its own (opened by an older lab)');
    lock.on = on;
    if (!on) document.exitPointerLock();
  }

  /**
   * The pointer lock let go by the browser on the player's say (Esc), not the game's: the page hears it lost. The
   * lab's lock is the page's own, so this is the same call the game makes; the game tells the two apart by what it
   * asked for itself.
   */
  browserLetsGoOfLock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /**
   * The browser's answers about the lock held back while `late`, and given at once as it's set back (a real one's
   * come from its own process, a frame or more after the page asked): what the game heard late.
   */
  lockAnswersLate(late: boolean): void {
    const lock = window.__labLock;
    if (!lock) throw new Error('lab: lockAnswersLate: this page has no lock of its own (opened by an older lab)');
    lock.late = late;
    if (late) return;
    const held = lock.held;
    lock.held = 0;
    for (let answer = 0; answer < held; answer++) document.dispatchEvent(new Event('pointerlockchange'));
  }

  /**
   * The page's `prefers-reduced-motion` as the browser emulates it. The lab opens every page with it reduced (the
   * page's decorative animation left out, the loading screen's exit with it); a measure of such an animation lets it
   * run, and puts it back as it ends.
   */
  async reduceMotion(reduced: boolean): Promise<void> {
    if (!window.__labMotion) throw new Error('lab: reduceMotion: this page can\'t change it (opened by an older lab)');
    await window.__labMotion(reduced);
  }

  /**
   * The page's CPU slowed `rate` times (1: as it is), as the browser emulates a slower device's: what the page's work
   * costs a low-end phone's or laptop's (DevTools' presets: 4 a mid-range phone's, 6 a low-end one's). Times read by
   * the browser's own clock (`__labClock.realNow`) take that much longer; the lab's frames stay as long as ever.
   */
  async throttle(rate: number): Promise<void> {
    if (!window.__labThrottle) throw new Error('lab: throttle: this page can\'t slow its CPU (opened by an older lab)');
    await window.__labThrottle(rate);
  }

  /** The page's memory after a full garbage collection, the browser's own (`PageMemory`: its heap, the DOM's
   *  counters), read through the DevTools protocol: what a leak grows. */
  async memory(): Promise<PageMemory> {
    if (!window.__labMemory) throw new Error('lab: memory: this page can\'t read its memory (opened by an older lab)');
    return window.__labMemory();
  }

  /** The page's heap written down as a V8 heap snapshot after a garbage collection (`out/memory/<name>.heapsnapshot`,
   *  `node/pageHeap.mjs`); its file's path, for the command's Node side to read (`node/fightHeap.mjs`). */
  async heapSnapshot(name: string): Promise<string> {
    if (!window.__labHeapSnapshot) throw new Error('lab: heapSnapshot: this page can\'t (opened by an older lab)');
    return window.__labHeapSnapshot(name);
  }

  /**
   * The page put on a screen of `screen`'s size (css px) and pixel ratio as the command runs, as the player's window is
   * taken to full screen or onto another monitor (`--screen`'s, sent through the DevTools protocol): the page lays
   * itself out again and hears a resize, and the browser draws a frame of its own after it, the game's left queued.
   */
  async showOn(screen: Screen): Promise<void> {
    if (!window.__labScreen) throw new Error('lab: showOn: this page can\'t change screens (opened by an older lab)');
    await window.__labScreen(screen);
    await window.__labClock.realFrame();
  }

  private async sendMouse(type: MouseType, at: PagePoint, deltaY = 0, button: MouseButton = 'left'): Promise<void> {
    if (!window.__labMouse) throw new Error('lab: click: this page has no mouse (opened by an older lab)');
    const ours = (event: Event) => event instanceof WheelEvent || (event as PointerEvent).pointerType === 'mouse';
    const handled = inputHandled({ names: MOUSE_EVENTS[type], ours, what: 'click' });
    await sent(handled, window.__labMouse(type, at.x, at.y, deltaY, button, this.buttonsHeld));
    this.mouseAt = { x: at.x, y: at.y };
  }

  private async sendKey(type: KeyType, code: string): Promise<void> {
    if (!window.__labKey) throw new Error('lab: press: this page has no keyboard (opened by an older lab)');
    const ours = (event: Event) => (event as KeyboardEvent).code === code;
    const handled = inputHandled({ names: KEY_EVENTS[type], ours, what: 'press' });
    await sent(handled, window.__labKey(type, code));
  }

  /**
   * A touch of the finger `finger` alone, by its id, as Puppeteer sends one: the browser puts it down, moves it or
   * lifts it, and leaves the other fingers where they are. (Sent as the protocol's docs say, every finger down in each
   * touch and the one lifted left out, the finger left out was never lifted.)
   */
  private async sendTouch(type: TouchType, finger: number): Promise<void> {
    if (!window.__labTouch) throw new Error('lab: touch: this page has no touches (opened by an older lab)');
    const at = this.fingers.get(finger)!;
    const touch: Finger = { x: at.x, y: at.y, id: finger };
    this.hearCancels();
    if (type !== 'touchStart' && this.touchPanned(finger)) {
      // (the browser took it as a pan: the page hears nothing more of it)
      await window.__labTouch(type, [touch]);
      if (type === 'touchEnd') this.forgetPointer(finger);
      return;
    }
    const heard = await sent(touchHandled(TOUCH_POINTER_EVENTS[type]), window.__labTouch(type, [touch]));
    if (type === 'touchStart') this.pointerOf.set(finger, (heard as PointerEvent).pointerId);
    if (type === 'touchEnd') this.forgetPointer(finger);
  }

  /** The touches' pointer cancels listened for, from the first touch on. */
  private hearCancels(): void {
    if (this.hearingCancels) return;
    this.hearingCancels = true;
    window.addEventListener('pointercancel', (event) => {
      if (event.pointerType === 'touch') this.cancelled.add(event.pointerId);
    }, true);
  }

  /** The finger `finger`'s pointer forgotten, as it's lifted. */
  private forgetPointer(finger: number): void {
    const pointer = this.pointerOf.get(finger);
    if (pointer !== undefined) this.cancelled.delete(pointer);
    this.pointerOf.delete(finger);
  }

  /** Whether the browser took the finger `finger`'s touch as a pan (its pointer cancelled): the page hears no more. */
  touchPanned(finger = 0): boolean {
    const pointer = this.pointerOf.get(finger);
    return pointer !== undefined && this.cancelled.has(pointer);
  }

  /** Pictures of the game as it is now, nothing advanced; the game's camera is put back as it was. */
  capture(views: ViewName[], options: CaptureOptions = {}): Tile[] {
    return this.drawn(views, options).map(({ view, canvas, parts }) => ({
      ...tileOf(canvas, view),
      ...(parts ? { parts } : {}),
    }));
  }

  /**
   * `capture`'s pictures as canvases, for page code that draws them on (a film's frames, shown small): encoded as a
   * tile's picture and decoded again, a frame took a quarter of a second.
   */
  drawn(views: ViewName[], options: CaptureOptions = {}): Drawn[] {
    this.checkCapture(views, renderer.viewMode(), options.focus);
    const restore = this.saveCamera();
    const drawing = this.drawing;
    this.drawing = true;
    try {
      return views.map((view) => {
        const drawn = this.drawOne(view, options);
        restore();
        return drawn;
      });
    } finally {
      this.drawing = drawing;
      restore();
      cutRoomFor(G.camera);
    }
  }

  private drawOne(view: ViewName, options: CaptureOptions): Drawn {
    const closeUp = CLOSE_UPS[view];
    let crop: Crop;
    if (closeUp) crop = this.aimCloseUp(closeUp, options);
    else if (view === 'eyes') crop = wholeFrame();
    else crop = this.aimGameView(view);
    const area = areaOf(crop);
    const look = options.look ?? 'lit';
    cutRoomFor(G.camera);
    if (look === 'lit' || look === 'bones') {
      // (a plan is a map: the fog would hide what's far below the camera)
      const fog = G.scene.fog;
      if (closeUp?.down) G.scene.fog = null;
      try {
        if (closeUp && renderer.viewMode() === 'first') this.renderArmsFromOutside();
        else renderer.render();
      } finally {
        G.scene.fog = fog;
      }
      const canvas = shownIn(area);
      return { view, canvas: look === 'bones' ? withBones(canvas, this.joints, area) : canvas };
    }
    const joints = jointsByObject(this.joints);
    const named = (mesh: Mesh) => partName(mesh, joints);
    const { image, parts } = drawLook(look, this.model.root, area, named);
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')!.putImageData(image, 0, 0);
    return { view, canvas, ...(look === 'parts' ? { parts } : {}) };
  }

  /**
   * Through the eyes, the frame drawn from the game's camera where a close-up put it, the arms and what they hold drawn
   * by it too (not by their own camera from the eyes: renderer.ts `drawArms`): the arms as the eyes place them, seen
   * from outside, their shoulders under the camera and the rest of the body unseen (a wrist seen bent from the eyes
   * alone was read three ways).
   */
  private renderArmsFromOutside(): void {
    // (a model's arms at the world's lens are still drawn by their own camera: null from it is that lens)
    const ownLens = this.model.armsFov?.();
    const fov = ownLens === undefined ? null : ownLens ?? (G.camera as PerspectiveCamera).fov;
    const layers = G.camera.layers.mask;
    // (the arms' layer, as their own camera draws it)
    const arms = renderer.armsCamera().layers.mask;
    renderer.drawArms(null);
    G.camera.layers.mask = layers | arms;
    try {
      renderer.render();
    } finally {
      G.camera.layers.mask = layers;
      renderer.drawArms(fov);
    }
  }

  /** the game's camera set for a close-up; the crop is the frame's middle */
  private aimCloseUp(closeUp: CloseUp, options: CaptureOptions): Crop {
    const camera = G.camera;
    const focus = options.focus;
    const target = (focus ? this.joints[focus] : this.joints.hips) as Node;
    const centre = options.at?.clone() ?? target.getWorldPosition(new Vec3());
    const distance = options.distance ?? (focus ? JOINT_DISTANCE : BODY_DISTANCE);
    if (closeUp.down) return this.aimDown(centre, distance);
    const angle = this.player.facing + closeUp.turn;
    camera.position.set(
      centre.x + Math.sin(angle) * distance,
      centre.y + closeUp.rise * distance / BODY_DISTANCE,
      centre.z + Math.cos(angle) * distance,
    );
    if (options.aboveGround !== undefined) {
      camera.position.y = Math.max(camera.position.y,
        groundHeight(camera.position.x, camera.position.z) + options.aboveGround);
    }
    camera.fov = CLOSE_UP_FOV;
    camera.near = 0.05;
    camera.updateProjectionMatrix();
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    // (the props stand whole: their dissolve round the hero is the game views')
    updateSeeThrough(centre.x, centre.y, centre.z, 0, 0);
    return { centreX: innerWidth / 2, centreY: innerHeight / 2, width: innerHeight * (closeUp.wide ? WIDE_CROP : 0.6), height: innerHeight };
  }

  /** the game's camera straight down onto `centre` from `distance`, north (-z) up the picture; the crop a square */
  private aimDown(centre: Vec3, distance: number): Crop {
    const camera = G.camera;
    const up = camera.up.clone();
    camera.position.set(centre.x, centre.y + distance, centre.z);
    camera.up.set(0, 0, -1);
    camera.fov = CLOSE_UP_FOV;
    camera.near = 0.5;
    camera.far = Math.max(camera.far, distance * 2);
    camera.updateProjectionMatrix();
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    camera.up.copy(up);
    updateSeeThrough(centre.x, centre.y, centre.z, 0, 0);
    return { centreX: innerWidth / 2, centreY: innerHeight / 2, width: innerHeight, height: innerHeight };
  }

  /** the game's camera in one of its own views; the crop is round the hero, as large as the player sees him */
  private aimGameView(view: ViewName): Crop {
    renderer.setView(view === 'third' ? 'third' : 'top');
    if (view !== 'third') renderer.setZoom(view === 'lobby' ? CAMERA.lobbyZoom : 1);
    // (a long step: every glide and ease of the camera at its end)
    for (let i = 0; i < 3; i++) renderer.updateCamera(10, this.player.pos, this.framedHeight());
    const camera = G.camera;
    camera.updateMatrixWorld();
    const hips = this.joints.hips.getWorldPosition(new Vec3()).project(camera);
    const headTop = this.joints.head.getWorldPosition(new Vec3()).add(ABOVE_HEAD);
    const top = headTop.project(camera);
    const foot = this.player.pos.clone().project(camera);
    const heroHeight = Math.abs(top.y - foot.y) / 2 * innerHeight;
    const height = Maths.clamp(heroHeight * 1.5, 160, innerHeight);
    return {
      centreX: (hips.x + 1) / 2 * innerWidth,
      centreY: (1 - hips.y) / 2 * innerHeight,
      width: height * 0.6,
      height,
    };
  }

  /** The height the game's camera frames the hero by (`Player.framedHeight`: lowered as he sits), or his own in a
   *  commit from before it. */
  framedHeight(): number {
    const player = this.player as { framedHeight?: () => number };
    return player.framedHeight?.() ?? this.model.height;
  }

  /** The game's camera and its rig as they are now, and a function that puts them back. */
  private saveCamera(): () => void {
    const camera = G.camera;
    const position = camera.position.clone();
    const quaternion = camera.quaternion.clone();
    const { fov, near, far } = camera;
    const view = renderer.viewMode();
    // (`saveCamera` restores the rig exactly; a tree without it goes back to its view at zoom 1, as a run starts)
    const restoreRig = (renderer as { saveCamera?: () => () => void }).saveCamera?.();
    return () => {
      if (restoreRig) {
        restoreRig();
      } else {
        renderer.setView(view);
        renderer.setZoom(1);
        for (let i = 0; i < 3; i++) renderer.updateCamera(10, this.player.pos, this.model.height);
      }
      // (an update with no time passing: the camera and the props' dissolve back as the rig has them)
      renderer.updateCamera(0, this.player.pos, this.model.height);
      camera.position.copy(position);
      camera.quaternion.copy(quaternion);
      camera.fov = fov;
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    };
  }
}

/** a region of the frame to keep, px */
interface Crop {
  centreX: number;
  centreY: number;
  width: number;
  height: number;
}

/** The page `around` names: round the element a CSS selector names, or an area of it. */
/** the most rounds a picture ends the page's animations in, a frame of the browser's after each (`screen`) */
const SETTLE_ROUNDS = 4;

/**
 * The page's running animations brought to their end (an endless one held at its start): they run on the browser's
 * clock, not the lab's, so a picture caught each at another moment (the wave's banner fading, in one side of an A/B
 * and not the other). One a command holds paused, at the moment it pictures, is left as it is, and so is one driven by
 * a scroll (`onTheClock`). Whether any ran.
 */
function settleRunning(): boolean {
  let settled = false;
  for (const animation of document.getAnimations()) {
    if (animation.playState !== 'running' || !onTheClock(animation)) continue;
    settled = true;
    if (animation.effect?.getComputedTiming().iterations !== Infinity) {
      animation.finish();
      continue;
    }
    animation.pause();
    animation.currentTime = 0;
  }
  return settled;
}

function clipOf(around: string | Clip): Clip {
  return typeof around === 'string' ? clipRound(around) : withinWindow(around);
}

/** The page round the element `selector` names, `SCREEN_MARGIN` out from it on every side, within the window. */
function clipRound(selector: string): Clip {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`lab: screen: nothing on the page is ${selector}`);
  const box = boxOf(element);
  if (box.width === 0 || box.height === 0) throw new Error(`lab: screen: ${selector} isn't shown`);
  return withinWindow({ x: box.left, y: box.top, width: box.width, height: box.height }, SCREEN_MARGIN);
}

/** `area` grown by `margin` on every side, in whole pixels within the window. */
function withinWindow(area: Clip, margin = 0): Clip {
  const x = Math.max(0, Math.floor(area.x - margin));
  const y = Math.max(0, Math.floor(area.y - margin));
  const right = Math.min(innerWidth, Math.ceil(area.x + area.width + margin));
  const bottom = Math.min(innerHeight, Math.ceil(area.y + area.height + margin));
  if (right <= x || bottom <= y) throw new Error('lab: screen: the area is off the window');
  const kept = { x, y, width: right - x, height: bottom - y };
  return area.magnify ? { ...kept, magnify: area.magnify } : kept;
}

/**
 * The gear of a hero of `cls` holding his weapons `style`'s way, his armour as `worn` has it: `base` in hand, or the
 * class's first one-hander (or two-hander), with a shield or a second one-hander (of the same base) as the style
 * says. Throws for a style the class can't hold, or a base that isn't of it.
 */
/** Whether `style` is a weapon's school, or none held, and not a way of holding weapons. */
const schooled = (style: HeldStyle): style is School | 'bare' =>
  style === 'bare' || style === 'arcane' || style === 'fire' || style === 'lightning' || style === 'healing';

/** nothing in either hand: no weapon, no shield */
const EMPTY_HANDS = { weapon: null, twoHanded: false, shield: false, offWeapon: null } as Gear;

/** What a hero of `cls` wearing `worn` holds with a weapon of `school` in hand (`base`, his first by default), or
 *  with none (`bare`). */
function schoolGear(cls: ClassDef, worn: Gear, school: School | 'bare', base?: string): Gear {
  // (a class whose skills go by the gear held has a style of its own for both hands empty)
  if (!cls.schools && school === 'bare' && weaponStyle(cls, EMPTY_HANDS) === 'bare') return { ...worn, ...EMPTY_HANDS };
  if (!cls.schools) throw new Error(`lab: --gear ${school}: the ${cls.id}'s weapons have no schools`);
  const held = school === 'bare' ? null : base ?? basesFor('weapon', cls)[0];
  return { ...worn, weapon: held, school: school === 'bare' ? null : school };
}

export function gearFor(cls: ClassDef, worn: Gear, style: WeaponStyle, base?: string): Gear {
  const { twoHanders, oneHanders } = handedBases(cls);
  const ofStyle = style === 'twoHanded' ? twoHanders : oneHanders;
  if (base && !ofStyle.includes(base)) {
    throw new Error(`lab: --weapon ${base}: not a ${style} weapon of the ${cls.id}'s (${ofStyle.join(', ')})`);
  }
  const oneHander = oneHanders[0] ?? null;
  const weapon = base ?? ofStyle[0] ?? null;
  const gear: Gear = {
    ...worn,
    weapon,
    twoHanded: style === 'twoHanded',
    shield: style === 'shield',
    offWeapon: style === 'dual' ? (base ?? oneHander) : null,
  };
  const holdsOff = style !== 'shield' || Boolean(cls.bases?.offhand?.length);
  const can = weapon !== null && (style !== 'dual' || cls.dualWield) && holdsOff;
  // (a class of one loadout has no style, whatever it holds: the ranger's bows are two-handers, and `lab weapons
  // --class ranger` stopped at its first bow)
  const held = weaponStyle(cls, gear);
  const holds = held === null || held === style;
  if (!can || !holds) throw new Error(`lab: --gear ${style}: the ${cls.id} can't hold that`);
  return gear;
}

/** A class's weapon bases, its two-handers and the rest. */
function handedBases(cls: ClassDef): { twoHanders: string[]; oneHanders: string[] } {
  const twoHanders = cls.twoHanded ?? [];
  const oneHanders = cls.bases?.weapon?.filter((each) => !twoHanders.includes(each)) ?? [];
  return { twoHanders, oneHanders };
}

/** The bases a hero of `cls` holds his weapons `style`'s way with (as `gearFor` gives them): none for a way he can't
 *  hold them. */
export function basesHeld(cls: ClassDef, style: WeaponStyle): string[] {
  if (style === 'dual' && !cls.dualWield) return [];
  if (style === 'shield' && !cls.bases?.offhand?.length) return [];
  const { twoHanders, oneHanders } = handedBases(cls);
  return style === 'twoHanded' ? twoHanders : oneHanders;
}

/**
 * The area of the page the game's camera shows `points` of the world in, `margin` px out from them on every side: a
 * screen picture (`Lab.screen`) of what's round them, the UI over it included.
 */
export function screenArea(points: Vec3[], margin = SCREEN_MARGIN): Clip {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const point of points) {
    const ndc = point.clone().project(G.camera);
    xs.push((ndc.x + 1) / 2 * innerWidth);
    ys.push((1 - ndc.y) / 2 * innerHeight);
  }
  const x = Math.min(...xs) - margin;
  const y = Math.min(...ys) - margin;
  return { x, y, width: Math.max(...xs) + margin - x, height: Math.max(...ys) + margin - y };
}

function wholeFrame(): Crop {
  return { centreX: innerWidth / 2, centreY: innerHeight / 2, width: innerWidth, height: innerHeight };
}

/** The region of the canvas just drawn, as a PNG (read in the same task as the draw, before the browser shows it). */
/** The area of the window `crop` keeps, in whole px within it. */
function areaOf(crop: Crop): Area {
  const width = Math.round(Math.min(crop.width, innerWidth));
  const height = Math.round(Math.min(crop.height, innerHeight));
  const left = Math.round(Maths.clamp(crop.centreX - width / 2, 0, innerWidth - width));
  const top = Math.round(Maths.clamp(crop.centreY - height / 2, 0, innerHeight - height));
  return { left, top, width, height };
}

/** `area` of the game's canvas (as its own chain drew it) on a canvas of its own. */
/**
 * `area` of the frame just drawn, as an opaque picture `area`'s size (css px): read off the engine's canvas in the task
 * that drew it (`readOpaque`). Read off three's canvas, which stays blank under the engine, every lit close-up was
 * empty: `lab glow` read no glow on any item, and its every reading passed over nothing.
 */
function shownIn(area: Area): HTMLCanvasElement {
  const shown = canvasOf(readOpaque(area));
  const canvas = document.createElement('canvas');
  canvas.width = area.width;
  canvas.height = area.height;
  canvas.getContext('2d')!.drawImage(shown, 0, 0, shown.width, shown.height, 0, 0, area.width, area.height);
  return canvas;
}

/** `canvas` as a picture of `view`. */
function tileOf(canvas: HTMLCanvasElement, view: ViewName): Tile {
  return { view, png: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
}

/**
 * The run held in its countdown before the first wave: no foes and none coming, so a set-up's state is the hero's
 * alone. (Foes parked far off still thought, drew random numbers and turned the hero's head towards them.)
 */
function holdTheWave(kept: Set<Enemy>): void {
  const run = G.run;
  if (!run) return;
  const others = G.enemies.filter((enemy) => !kept.has(enemy));
  for (const enemy of others) enemy.dispose();
  if (others.length) G.enemies.splice(0, G.enemies.length, ...G.enemies.filter((enemy) => kept.has(enemy)));
  run.queue = [];
  run.phase = 'countdown';
  run.timer = Infinity;
}

/** The run held at the choice after a wave: its foes cleared as the countdown's hold clears them, its phase `cleared`. */
function holdTheChoice(kept: Set<Enemy>): void {
  holdTheWave(kept);
  if (G.run) G.run.phase = 'cleared';
}

/** Sets the game's tunable values (`Fixture.tune`; src/core/tuning.ts), each by its path: whole lists first, then
 *  some of a list's numbers (`path[i,j]`, each to its one value) over what's set then. A path led by `?` is set
 *  only where the game has it, and passed by where it hasn't: what the lab itself says of a device's own screen
 *  (`screenTunes` in node/devices.mjs), which an A/B's other commit may be from before. */
export function setTunes(tunes: Record<string, number[]>): void {
  const paths = Object.keys(tunes);
  if (!paths.length) return;
  if (!window.__tune) throw new Error('lab: --tune: this game has no tunable values');
  const some = paths.filter((path) => path.endsWith(']'));
  for (const path of paths.filter((path) => !path.endsWith(']'))) {
    if (!path.startsWith('?')) window.__tune(path, tunes[path]);
    else if (hasTunable(path.slice(1))) window.__tune(path.slice(1), tunes[path]);
  }
  for (const path of some) setSomeOf(path, tunes[path][0]);
}

/** Whether the game has the tunable value `path` names (reading one it hasn't throws). */
function hasTunable(path: string): boolean {
  try {
    window.__tuned?.(path);
    return Boolean(window.__tuned);
  } catch {
    return false;
  }
}

/** Some of a tunable list's numbers set to `value` (`path[i,j]`: the list's path and the numbers' places). */
function setSomeOf(path: string, value: number): void {
  const [, list, places] = /^(.+)\[([\d,]+)\]$/.exec(path)!;
  if (!window.__tuned) throw new Error('lab: --tune: this game reads no tunable value back to set some of one');
  const numbers = [...window.__tuned(list)];
  for (const place of places.split(',').map(Number)) {
    if (place >= numbers.length) throw new Error(`lab: --tune: ${list} has ${numbers.length} numbers, no ${place}`);
    numbers[place] = value;
  }
  window.__tune!(list, numbers);
}

/**
 * Resolved once every map the loading workers make has come, before the lab installs (`everyMapCome` in
 * src/core/textures.ts; an older commit has none): landing mid-command, later as the machine was loaded, a map drew
 * the crypt's foes otherwise in some of a check's casts. No frame runs meanwhile: the clock is the lab's from the
 * reveal.
 */
export async function mapsCome(): Promise<void> {
  await (textures as { everyMapCome?: () => Promise<void> }).everyMapCome?.();
  const fire = await import('../../../src/world/fire');
  await (fire as { flamesCome?: () => Promise<void> }).flamesCome?.();
}

/** The heroes' fewer triangles made on the page (`onPage`) or in the game's worker (src/entities/models/shadowDetail.ts
 *  `detailOnPage`), where the tree has it: an A/B's other commit may make them on the page alone, which is the same. */
/** A paused solo game's frame that changed in nothing: drawn every frame where `every`, else left as drawn as the
 *  game leaves it, where the tree has it (src/core/stillFrame.ts; an A/B's older commit draws every frame). */
export function drawEveryFrame(every: boolean): void {
  if (STILL_FRAME) STILL_FRAME.STILL.on = !every;
}
const STILL_FRAME = Object.values(
  import.meta.glob<{ STILL: { on: boolean } }>('../../../src/core/stillFrame.ts', { eager: true }),
)[0];

export function detailOnPage(onPage: boolean): void {
  (shadowDetail as { detailOnPage?: (onPage: boolean) => void }).detailOnPage?.(onPage);
}

/** The session's entry: the lab installed on this page. */
export function install(): Lab {
  const lab = new Lab();
  lab.install();
  return lab;
}

/** The page's cookies and local storage, by name. */
interface Stored {
  cookies: [string, string][];
  storage: [string, string][];
}

/** The page's cookies and local storage as they are now. */
function storedNow(): Stored {
  const cookies = document.cookie
    .split('; ')
    .filter(Boolean)
    .map((pair): [string, string] => {
      const at = pair.indexOf('=');
      return [pair.slice(0, at), pair.slice(at + 1)];
    });
  const storage = Object.keys(localStorage).map((name): [string, string] => [name, localStorage.getItem(name) ?? '']);
  return { cookies, storage };
}

/**
 * The page's cookies and local storage put back as `stored` had them, as a command begins whose heroes are built
 * afresh, for them to read what the boot's read (a skill bound to a key by a command before, `bindKnown`, saved its
 * loadout, which the next command's heroes loaded). Not at each set-up: a command's own bindings hold for its own
 * set-ups after them, as on a page booted for it (put back at each, the eyes' canaries cast another skill).
 */
function storeAgain(stored: Stored): void {
  for (const [name] of storedNow().cookies) document.cookie = `${name}=; max-age=0; path=/`;
  for (const [name, value] of stored.cookies) document.cookie = `${name}=${value}; path=/; SameSite=Lax`;
  localStorage.clear();
  for (const [name, value] of stored.storage) localStorage.setItem(name, value);
}

/** A house's room shown: its walls and ceiling that `camera` stands outside of left out, as the game leaves them out
 *  for its own (`Room.cutAway`): from a close-up's camera outside the room, its wall stood between it and the hero,
 *  and the picture was black. */
function cutRoomFor(camera: Camera): void {
  const room = G.arena.room;
  if (!room) return;
  // (where it was just put: its world matrix is made only as it's drawn)
  camera.updateMatrixWorld();
  G.arena.rooms?.[room]?.cutAway(camera.getWorldPosition(new Vec3()));
}
