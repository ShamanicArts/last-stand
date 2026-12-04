// Keyboard + mouse state. `pressed` holds keys that went down this frame. Touch controls
// (ui/touch.ts) feed the same state: a move stick, held skill keys and an aim point.
import { Hit, Plane, Ray, Raycaster, Vec2, Vec3 } from '../engine/api/index.ts';
import { DUMMY_SACK_BOTTOM } from '../data/foes/dummy';
import { keyDeliveryDelay } from './keyDelivery';
import { G } from '../state';
import { CAMERA } from '../data/balance';
import { tunable } from './tuning';
import { GROUND_LEVELS, groundHeight } from '../world/ground';
import { queryFoeRay } from '../world/foeGrid';
import { castSolid } from '../fx/stuckArrows';
import { onHead } from '../combat/strikes';
import type { Enemy } from '../entities/enemy';

export const input = {
  down: new Set<string>(),
  pressed: new Set<string>(),
  // (overUI: the pointer is on a part of the page a left press belongs to; overUIRight: a right press)
  mouse: { x: 0, y: 0, left: false, right: false, middle: false, overUI: false, overUIRight: false },
  wheel: 0,
  orbit: 0,                      // horizontal middle-drag this frame, px (rotates the camera)
  look: { x: 0, y: 0 },          // mouse movement this frame while the pointer is locked, px
  /** the close views aim at the screen centre (the crosshair), not the cursor */
  centerAim: false,
  ground: new Vec3(),   // cursor projected onto the arena floor (y 0, under the dais's top)
  /** the foe whose body the aim is on, the eye's ray met it there (none on the floor or a prop, or aimed by touch) */
  foe: null as Enemy | null,
  /** touch is the active input: the browser's emulated mouse events are ignored */
  touchMode: false,
  /** touch move stick: screen space, x right / y down, length 0..1 */
  stick: { x: 0, y: 0 },
  /** skill keys held down on the touch buttons */
  touch: new Set<string>(),
  /** touch aim point on the floor, replacing the cursor while set */
  aim: null as Vec3 | null,
};

/**
 * Let go of everything held: keys, mouse buttons, the touch stick and buttons. On leaving a run,
 * a release the page never saw (the hero died mid-stride, the touch controls hid under the finger)
 * mustn't keep the hero walking in the lobby.
 */
export function releaseInput(): void {
  input.down.clear(); input.pressed.clear(); input.touch.clear();
  input.mouse.left = input.mouse.right = input.mouse.middle = false;
  input.stick.x = input.stick.y = 0;
  input.aim = null;
}

let canvasEl: HTMLCanvasElement;
/** the close views lock the pointer for mouse look while a wave is on */
let lockWanted = false, lockTried = 0;
/** how long after Esc is let go no lock is asked for (ms), and when it last was; a lab's switch */
const AFTER_ESC = 400;
let escapeLetGo = -Infinity, lockHeldOffByEsc = true;
/** when the pointer lock was lost without the game letting go of it (Esc), and whether that Esc has been let go since:
 *  that same Esc mustn't also unpause (`escapeSpentOnLock`) */
let lockLostAt = -Infinity, lostEscLetGo = true;
/** how long after a lost lock an Esc's keydown may still be the one that lost it (ms): a browser that hands the page
 *  that keydown too sends it within a frame or two */
const LOST_ESC_MS = 300;
/** the game let go of the lock itself (`wantPointerLock(false)`): the browser's answer, however late, is no Esc */
let letGo = false;
/** the lock held as the browser last told the page (`pointerlockchange`): a browser clears `pointerLockElement` as it
 *  lets the lock go and tells the page in an event after it, and a frame between the two that asked for the lock again
 *  took it back unheard, the Esc that let it go never pausing (#554) */
let heldAsHeard = false;
/** For a harness (tools/lab `cursor`'s Esc): a lost lock and its Esc read as they were before #554, the canary's
 *  double toggle. */
let escAsBefore = false;
export function readEscAsBefore(on: boolean): void { escAsBefore = on; }
let onLockLost: () => void = () => {};
export const pointerLocked = (): boolean => !!canvasEl && document.pointerLockElement === canvasEl;
/** A move under the lock this large (css px) and this many times the one before it is the browser's own, not the hand's:
 *  Chrome on Windows sends one now and then, about half the window across, as it puts its hidden cursor back, and a
 *  long spin turned the view by about 180 degrees at once, back again spun the other way (#318; `lab spin`). A hand's
 *  move grows over a few events. */
const LOOK_JUMP = { least: 200, times: 6 };
/** the size of the last move under the lock (css px) */
let lastLook = 0;
/** A move under the lock taken as mouse look, unless it's the browser's own jump. */
function lookMove(e: MouseEvent): void {
  const size = Math.hypot(e.movementX, e.movementY);
  const jump = size > LOOK_JUMP.least && size > lastLook * LOOK_JUMP.times;
  // (kept whether taken or not: a flick begun fast loses its first move at the most)
  lastLook = size;
  if (jump) return;
  input.look.x += e.movementX;
  input.look.y += e.movementY;
}
function requestLock(): void {
  lockTried = performance.now();
  try { Promise.resolve(canvasEl.requestPointerLock()).catch(() => {}); } catch { /* not allowed right now */ }
}
/**
 * Called every frame: whether mouse look should hold the pointer. It's taken while the browser
 * still counts a recent key press or click as the player's (else the player clicks for it).
 */
export function wantPointerLock(on: boolean): void {
  lockWanted = on;
  if (!on) {
    if (pointerLocked()) { letGo = true; document.exitPointerLock(); }
    return;
  }
  // (not on the Esc that put a panel away: taken with it still down, the browser let the lock go again for that Esc, as
  // a player's letting go of it, and the pause menu opened over what he had just closed: from play, "exiting from how
  // to play should be possible with escape, it should not reopen another escape menu")
  if (lockHeldOffByEsc && (input.down.has('escape') || performance.now() - escapeLetGo < AFTER_ESC)) return;
  // (lost, and not yet heard: the loss is the player's Esc, to be heard first)
  if (heldAsHeard && !escAsBefore) return;
  if (!pointerLocked() && navigator.userActivation?.isActive && performance.now() - lockTried > 600) requestLock();
}
/** For a harness (tools/lab): the lock asked for even as Esc is down, as it was. */
export function holdLockOffByEsc(on: boolean): void { lockHeldOffByEsc = on; }
/** whether mouse look wants the pointer this frame (`lab village` reads it: headless, the lock itself may not come) */
export const pointerWanted = (): boolean => lockWanted;
export function onPointerLockLost(fn: () => void): void { onLockLost = fn; }

const ray = new Raycaster();
const plane = new Plane(new Vec3(0, 1, 0), 0);
const ndc = new Vec2();
const hit = new Vec3();

/**
 * Where a ray meets the floor as it's seen: the first of its levels, from the top, standing at least that high where the
 * ray crosses it (the dais and its step stand above the floor). Met on the plane under them, the cursor over the dais
 * pointed 35 cm past what it showed: near the feet the hero turned away from it, and zoomed in, round the other way.
 */
function floorHit(r: Ray, out: Vec3): boolean {
  for (const y of GROUND_LEVELS) {
    plane.constant = -y;
    if (r.intersectPlane(plane, hit) && groundHeight(hit.x, hit.z) >= y) { out.set(hit.x, 0, hit.z); return true; }
  }
  return false;
}

/** Where a ray first enters an upright cylinder (round (x, z), radius `r`, from y0 up to y1): the distance along it, 0 if
 *  it starts inside, Infinity if it never does. A cheap test before what the cylinder stands for is met as it's drawn. */
export function cylinder(r: Ray, x: number, z: number, rad: number, y0: number, y1: number): number {
  const o = r.origin, d = r.direction, fx = o.x - x, fz = o.z - z, a = d.x * d.x + d.z * d.z, c = fx * fx + fz * fz - rad * rad;
  // (the stretch of the ray inside the round, then inside the heights)
  let t0 = -Infinity, t1 = Infinity;
  if (a < 1e-12) { if (c > 0) return Infinity; } else {
    const b = 2 * (fx * d.x + fz * d.z), disc = b * b - 4 * a * c;
    if (disc < 0) return Infinity;
    const q = Math.sqrt(disc); t0 = (-b - q) / (2 * a); t1 = (-b + q) / (2 * a);
  }
  if (Math.abs(d.y) < 1e-12) { if (o.y < y0 || o.y > y1) return Infinity; } else {
    const u0 = (y0 - o.y) / d.y, u1 = (y1 - o.y) / d.y;
    t0 = Math.max(t0, Math.min(u0, u1)); t1 = Math.min(t1, Math.max(u0, u1));
  }
  return t1 < Math.max(t0, 0) ? Infinity : Math.max(t0, 0);
}

const _best = new Vec3(), _hits: Hit[] = [];
/** the crosshair's aim on a body is no nearer the hero than this (m, across the floor): nearer, it goes on along the
 *  crosshair's ray to there. The hero aims from his own place at the point, and the camera stands behind and beside
 *  him: a point on a foe hugging him is beside him, and his aim wheeled 75 degrees to it and back as its paw crossed
 *  the crosshair, Void Lance's whole beam with it (3 to 4 flashes a second, #482). From this far the two lines are
 *  a few degrees apart, and what's under the crosshair that near is still in his aim's way. */
const AIM = tunable('aim', { near: 5 });

/**
 * How far along `r` (from `from` on, `most` at the most) it is `AIM.near` from the hero across the floor: `from`
 * where it's that far already.
 */
function clearOfHero(r: Ray, from: number, most: number): number {
  const hero = G.player?.pos;
  if (!hero) return from;
  const o = r.origin, d = r.direction, fx = o.x - hero.x, fz = o.z - hero.z;
  const a = d.x * d.x + d.z * d.z, b = 2 * (fx * d.x + fz * d.z), c = fx * fx + fz * fz - AIM.near * AIM.near;
  const disc = b * b - 4 * a * c;
  // (a ray straight down, or one that never comes that near)
  if (a < 1e-12 || disc <= 0) return from;
  return Math.min(most, Math.max(from, (-b + Math.sqrt(disc)) / (2 * a)));
}
/** a foe's or a prop's cylinder round it, for the cheap test: a little wider than its circle, its arms and its edges out of
 *  it (a foe's: as far as its body reaches, drawn, if that's further) */
const ROUND = 1.3;
/** how far in from a foe's surface, towards its middle, its point is aimed (m): within any foe's body, deeper than an
 *  arrow's flight strays from the point */
const AIM_INTO = 0.15;
const _middle = new Vec3();
/** how far nearer the camera than the hero, along the crosshair's ray, what it meets is still aimed at (m): about his
 *  own half breadth, what stands at his side */
const BEHIND_HIM = 0.5;

/**
 * How far along `r` the crosshair's aim begins: where it passes the hero's upright (across the floor), less
 * `BEHIND_HIM`; 0 with no hero. Over the shoulder the camera stands behind him, and what's between (a prop the
 * see-through dissolves for the eye, core/seeThrough.ts) took the aim: by a crypt's beacon 1.4 m behind him the aim
 * went on to `AIM.near` along the crosshair's ray, the boss beyond never met, and his arrow at its head flew under it
 * (#1010, `lab headshots`). Nothing he can shoot stands behind him.
 */
function pastHero(r: Ray): number {
  const hero = G.player?.pos;
  if (!hero) return 0;
  const d = r.direction, across = d.x * d.x + d.z * d.z;
  if (across < 1e-12) return 0;
  const along = ((hero.x - r.origin.x) * d.x + (hero.z - r.origin.z) * d.z) / across;
  return Math.max(0, along - BEHIND_HIM);
}

/**
 * The aim along a ray from the eye: the first thing it meets, as it's drawn, whatever it is: a foe's body, a prop, the
 * floor (and with nothing within `far`, the point `far` along it). Its point goes into `input.ground`, `y` how high it is
 * over the floor under it. A shot goes there and nowhere else: aimed at a man's chest over the floor, it flew over a
 * log, and on a foe the aim snapped to its feet. `offHero`: a body's point kept `AIM.near` off the hero (the crosshair's).
 */
const _rayFoes: Enemy[] = [];

function aimAlong(far: number, offHero = false): void {
  const r = ray.ray;
  let best = far, what = 'none', floor = far;
  if (floorHit(r, hit)) {
    const t = r.origin.distanceTo(hit.setY(groundHeight(hit.x, hit.z)));
    if (t < best) { best = floor = t; _best.copy(hit); what = 'floor'; }
  }
  // the foes and props whose cylinders the ray enters before that, nearest first, met as they're drawn
  const near: [number, () => void, Enemy | null][] = [];
  const foePool: readonly Enemy[] = Number.isFinite(best)
    ? (queryFoeRay(r.origin.x, r.origin.z, r.direction.x * best, r.direction.z * best, 0.5, _rayFoes), _rayFoes)
    : G.enemies;
  for (let i = 0; i < foePool.length; i++) {
    const e = foePool[i];
    if (!e.alive || e.ally) continue;
    const y0 = e.worldY, out = Math.max(e.radius * ROUND, e.reach.out), t = cylinder(r, e.pos.x, e.pos.z, out, y0, y0 + Math.max(e.height * 1.1, e.reach.top));
    if (t < best) {
      if (e.hasRig) {
        near.push([t, () => { const h = castSolid(e.obj, ray); if (h) _hits.push(h); }, e]);
      } else {
        const hitR = Math.max(e.radius, e.reach.out * 0.72), topY = y0 + Math.max(e.height, e.reach.crown);
        near.push([t, () => {
          const hitT = cylinder(r, e.pos.x, e.pos.z, hitR, y0, topY);
          if (hitT < ray.far && hitT >= ray.near) _hits.push({ distance: hitT, point: r.at(hitT, new Vec3()), object: e.obj } as Hit);
        }, e]);
      }
    }
  }
  _rayFoes.length = 0;
  for (const o of G.arena.obstacles) {
    const base = groundHeight(o.x, o.z), t = cylinder(r, o.x, o.z, o.r * ROUND, base, base + o.h * ROUND);
    if (t < best) near.push([t, () => o.prop?.raycast(ray, _hits), null]);
  }
  near.sort((a, b) => a[0] - b[0]);
  let on: Enemy | null = null, met: Hit | null = null;
  // (the crosshair's: what's between the camera and him isn't aimed at)
  const from = offHero ? pastHero(r) : 0;
  for (const [t, meet, foe] of near) {
    if (t >= best) break;
    ray.far = best; ray.near = from; _hits.length = 0;
    meet();
    for (const h of _hits) if (h.distance < best && h.distance >= from) { best = h.distance; _best.copy(h.point); what = 'body'; on = foe; met = h; }
  }
  ray.near = 0;
  // (a foe's point taken a little inside it, towards its middle: its surface alone, a crown seen from above, lay on the
  // top of the dome, and a shot flying near level to it grazed over it and struck nothing, `lab shots`; taken along the
  // eye's ray, a ray from above meeting a foe's side took it further aside, and the arrow passed it, `lab death`)
  // Through the crosshair a point on its head is taken in along the eye's ray, into the head: towards the body's
  // middle, a small head's point went down to its neck, and a shot at the Rift Witch's head struck her hood or went by
  // (no headshot, #750; `lab headshots`)
  if (what === 'body' && on && offHero && met && onHead(on, met)) _best.addScaledVector(r.direction, AIM_INTO);
  else if (what === 'body' && on) {
    const onY = on.worldY;
    _middle.set(on.pos.x, onY + on.height / 2, on.pos.z);
    if (on.def.dummy && _best.y - onY < DUMMY_SACK_BOTTOM) {
      // Keep the cursor's height on the narrow wooden post, even while the dummy rocks.
      const axis = on.model.head?.parent?.matrixWorld.elements;
      if (axis && Math.abs(axis[5]) > 1e-6) {
        const along = (_best.y - axis[13]) / axis[5];
        _middle.set(axis[12] + axis[4] * along, _best.y, axis[14] + axis[6] * along);
      }
    }
    _middle.sub(_best);
    _best.addScaledVector(_middle, Math.min(1, AIM_INTO / Math.max(_middle.length(), 1e-6)));
  }
  ray.far = Infinity;
  input.foe = what === 'body' ? on : null;
  // (the foe met is still the one aimed at; the point alone goes on, to the floor or the aim's range at the most)
  if (offHero && what === 'body' && floor < Infinity) r.at(clearOfHero(r, best, floor), _best);
  if (what === 'none') { if (far === Infinity) return; _best.copy(r.origin).addScaledVector(r.direction, far); }
  input.ground.set(_best.x, _best.y - groundHeight(_best.x, _best.z), _best.z);
}

/** what of the page's UI shows a tip under the pointer and does nothing of its own on a press: the skill bar's
 *  slots. A press there is the world's, as on the game's view (from play: "mouse clicks should go through an
 *  action panel, if it does not have any special action for it... perf action is copy on click for example, so
 *  that click should not go through", #816). What does act on a press is left out, and takes it. */
const TIP_ONLY = '#hotbar .slot';

/** what of the page's UI acts on a left press at most (a button, the performance panel's copy on click): a right
 *  press there is the world's (from play: "if panel only takes left click, then right click should go through
 *  and cast skill"). The lobby's panels, where a right click equips or clears a key, and the chat stay out. */
const LEFT_ONLY = '#hud, #diag';

/** Whether the engine's canvas has a panel of the UI's that takes the pointer at (`x`, `y`) css px (the UI drawn
 *  by the engine, ui/kit/press.ts sets it): a press there is the panel's, as one on a button of the page's is. */
export const overPanels = {
  at: (_x: number, _y: number): boolean => false,
  /** the page's element a panel at that place stands for, if any (ui/kit/forward.ts sets it): a press there is
   *  judged as one on that element */
  element: (_x: number, _y: number): Element | null => null,
};

/** Whether a press of `button` on the page's `element` is the world's: a part of the UI that only shows a tip, or
 *  for the right button a part that acts on the left alone. */
function elementsPressIsWorlds(element: Element, button: number): boolean {
  if (element.closest('input, textarea, select')) return false;
  return element.closest(button === 2 ? `${TIP_ONLY}, ${LEFT_ONLY}` : TIP_ONLY) !== null;
}

/** Whether a press of `button` (0 the left, 2 the right) on `target` at `e`'s place is the world's: the game's view
 *  (but a panel on it, which acts on the left alone), a part of the UI that only shows a tip, or for the right button
 *  a part that acts on the left alone. */
const worldsPress = (target: EventTarget | null, canvas: HTMLElement, button: number, e: MouseEvent): boolean => {
  if (target === canvas) {
    if (pointerLocked()) return true;
    // (on a panel the engine draws for an element of the page's, as on that element: the lobby's panels take a
    // right click, which equips and takes off, and with every right press on the canvas the world's each one also
    // told the hero where skills are cast, from play "when using right click to remove/add, it says can only cast
    // skills in training yard")
    const stood = overPanels.element(e.clientX, e.clientY);
    if (stood) return elementsPressIsWorlds(stood, button);
    return button === 2 || !overPanels.at(e.clientX, e.clientY);
  }
  if (!(target instanceof Element)) return false;
  return elementsPressIsWorlds(target, button);
};

function keyName(e: KeyboardEvent): string {
  if (e.code.startsWith('Key')) return e.code.slice(3).toLowerCase();
  if (e.code.startsWith('Digit')) return e.code.slice(5);
  return e.code.toLowerCase(); // space, escape, shiftleft, ...
}

/** Alt, held in the close views for the cursor drawn over mouse look (ui/altCursor.ts) */
const alt = (k: string): boolean => k === 'altleft' || k === 'altright';

/** Editing a field or choosing a select option isn't playing: its keys mustn't walk the hero. */
const typing = (e: KeyboardEvent): boolean => e.target instanceof HTMLElement
  && (e.target.matches('select, textarea, input:not([type=checkbox], [type=radio], [type=range])') || e.target.isContentEditable);

export function initInput(canvas: HTMLCanvasElement, keyboardTarget: (target: string, delay: number) => void = () => {}): void {
  canvasEl = canvas;
  document.addEventListener('pointerlockchange', () => {
    heldAsHeard = pointerLocked();
    if (heldAsHeard) { letGo = false; return; }
    // (the game's own letting go, answered by the browser's process a frame or more later: by then an Esc may have
    // closed the pause menu it let go for, the lock wanted again, and read as lost then it opened the menu once more,
    // #554)
    const ours = letGo && !escAsBefore;
    letGo = false;
    if (ours || !lockWanted) return;
    lockLostAt = performance.now();
    // (the Esc that lost it is down still, its keydown kept by the browser or not: its keyup is still to come)
    lostEscLetGo = false;
    onLockLost();
  });
  window.addEventListener('keydown', (e) => {
    // (typing, the game's keys aren't the player's, but Alt still shows the cursor over mouse look: from play, "when
    // typing, holding alt has mouse cursor appearing", ui/altCursor.ts; it types nothing)
    const editing = typing(e) && !alt(keyName(e));
    keyboardTarget(editing ? `editing ${(e.target as HTMLElement).tagName.toLowerCase()}` : 'game', keyDeliveryDelay(e.timeStamp, performance.now()));
    if (editing) return;
    const k = keyName(e);
    // (a key held is pressed once: the keyboard's repeats aren't presses, though the first keydown never came, as a
    // browser keeps the Esc that let the lock go and hands the page its repeats, #554)
    if (!input.down.has(k) && (!e.repeat || escAsBefore)) input.pressed.add(k);
    input.down.add(k);
    if (k === 'space' || k === 'tab' || alt(k)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => {
    const k = keyName(e);
    input.down.delete(k);
    if (k === 'escape') { escapeLetGo = performance.now(); lostEscLetGo = true; }
    // (let go alone, Alt would take the keys to the browser's menu: typing in the chat too, where it shows the cursor)
    if (alt(k)) e.preventDefault();
  });
  window.addEventListener('blur', releaseInput);
  window.addEventListener('mousemove', (e) => {
    if (input.touchMode) return;
    if (pointerLocked()) { lookMove(e); input.mouse.overUI = input.mouse.overUIRight = false; return; }
    input.mouse.x = e.clientX; input.mouse.y = e.clientY;
    input.mouse.overUI = !worldsPress(e.target, canvas, 0, e);
    input.mouse.overUIRight = !worldsPress(e.target, canvas, 2, e);
    // the drag keeps rotating over the UI; `buttons` catches a release outside the window
    if (input.mouse.middle) { if (e.buttons & 4) input.orbit += e.movementX; else input.mouse.middle = false; }
  });
  window.addEventListener('mousedown', (e) => {
    if (input.touchMode || !worldsPress(e.target, canvas, e.button, e)) return;
    // the click that takes the pointer for mouse look doesn't also attack
    if (lockWanted && !pointerLocked()) { requestLock(); return; }
    if (e.button === 0) { input.mouse.left = true; input.pressed.add('mouse0'); }
    if (e.button === 2) { input.mouse.right = true; input.pressed.add('mouse2'); }
    if (e.button === 1) { input.mouse.middle = true; e.preventDefault(); } // no autoscroll
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) input.mouse.left = false;
    if (e.button === 2) input.mouse.right = false;
    if (e.button === 1) input.mouse.middle = false;
  });
  window.addEventListener('contextmenu', (e) => { if (worldsPress(e.target, canvas, 2, e)) e.preventDefault(); });
  canvas.addEventListener('wheel', (e) => { input.wheel += Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
}

/** The cursor's ray into the world this frame (the crosshair's in the close views), or none on touch. */
export const cursorRay = (): Ray | null => (input.touchMode || input.aim ? null : ray.ray);

export function updateInputRay(): void {
  if (input.aim || input.touchMode) input.foe = null;
  if (input.aim) { input.ground.copy(input.aim); return; }
  if (input.touchMode) return;
  if (input.centerAim) { aimAtCenter(); return; }
  ndc.set((input.mouse.x / window.innerWidth) * 2 - 1, -(input.mouse.y / window.innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, G.camera);
  aimAlong(Infinity);
}

/** The crosshair's aim: what's under it (`aimAlong`), or the point aim range along it. */
function aimAtCenter(): void {
  ndc.set(0, 0);
  ray.setFromCamera(ndc, G.camera);
  aimAlong(CAMERA.aimRange, true);
}

export function endInputFrame(): void {
  input.pressed.clear();
  input.wheel = 0;
  input.orbit = 0;
  input.look.x = input.look.y = 0;
}

export const isDown = (k: string): boolean =>
  input.down.has(k) || input.touch.has(k) || (k === 'mouse0' && input.mouse.left) || (k === 'mouse2' && input.mouse.right);
export const wasPressed = (k: string): boolean => input.pressed.has(k);
/** A press taken by what it did: nothing later in the frame hears it too (the E that left the hall of heroes' screen
 *  was heard by the village's update in the same frame, which opened the hall again). */
export function spendPress(k: string): void { input.pressed.delete(k); }

/**
 * Whether an Esc pressed now is the one that lost the pointer lock, which already did what Esc does (paused): a
 * browser that hands the page that keydown too sends it within `LOST_ESC_MS`, before the key is let go. A second Esc,
 * pressed after the first was let go, is the player's own however soon it comes: dropped for 300 ms after any lost
 * lock, a quick second Esc left the pause menu open (#554).
 */
export function escapeSpentOnLock(): boolean {
  if (performance.now() - lockLostAt >= LOST_ESC_MS) return false;
  return escAsBefore || !lostEscLetGo;
}

/** Whether the player lost the pointer lock (an Esc, as the game hadn't let go of it) within the last `ms`. */
export const lockLostWithin = (ms: number): boolean => !escAsBefore && performance.now() - lockLostAt < ms;
