// The village's objects at work (data/village.ts says where each stands and what it does; world/village.ts builds them):
// the one the hero is near, its name over it and what using it does; using it (E, or the touch Use button, near it; a
// click or a tap on it from anywhere, which walks him there first); the panel or card a use opened put away as he walks
// off; and his skills cast in the training yard alone. In the top view the pointer picks an object; in the close views
// the one he's near, E using it.
import { Box3, Color, Frustum, Mat4, Maths, Node, Ray, Raycaster, Vec2, Vec3 } from '../engine/api/index.ts';
import { seeFrom, seenShareAt, sightWalls } from '../core/sight';
import {
  columnsKeepAllDepth, fadeHallDoor, fadeWhole, HALL_WALL_KINDS, type HallWallKind, columnsSeen, hallSightCone,
  propsLeftWhole, ROOF_GHOST_ABOVE,
} from '../core/seeThrough';
import { G } from '../state';
import { RUN } from '../data/balance';
import { VILLAGE_OBJECTS, YARD, inYard, worldToYard, type VillageObject } from '../data/village';
import { HOUSE_OBJECTS } from '../data/houses';
import { parchmentObjects, parchmentShown } from './hollisQuest';
import { input, isDown, overPanels, wasPressed, cylinder } from '../core/input';
import { setLens, viewMode } from '../core/renderer';
import { groundHeight } from '../world/ground';
import { anchorLabel, promptArt, textArt } from '../ui/floaters';
import { ORDER, type Label } from '../ui/overlay/layer';
import { OUTLINE } from '../ui/overlay/paint';
import { altCursorAt, altCursorOn, pointOf } from '../ui/altCursor';
import { approach, want } from './warm';
import { stands, walkLength } from '../world/walkPath';
import { completeStep } from './training';
import { HALL, TERRACE, inHall } from '../data/village';
import { PORTICO_COLUMNS, ROOM_COLUMNS, hallWindows, inHallsBulk } from '../world/village';
import { meadowFromAbove } from '../world/meadow';
import { onWholeView, wholeView } from '../core/wholeView';
import { CLASS_IDS } from '../data/classes/index';
import { LAMP_SOFT } from '../core/lamps';
import { showStanding, standHeroes } from './hall';
import { dropNameAt } from './groundItems';
import { leaveSeatsTo, useWhileSatBy } from '../entities/sitting';
import { clickTaken, keyTaken, objectsAimedBy, objectsNearBy, objectsPointedBy, pointClaimed } from './keyTakers';
import { aimScore, type Upright } from './useAim';
import type { Seat } from '../world/seats';
import { isWarm } from './warm';
import { flash, release, type LightSlot } from '../fx/lights';
import { glowDoors } from './doorGlow';
import { lampReachBy, lampsOut, lightLamp, placeLamps, type LampPlace } from '../core/lamps';
import { bakeLampShadows } from '../world/lampAtlas';

export interface VillageHooks {
  /** `object` used: its panel, its card or its screen opened */
  use(object: VillageObject): void;
  /** the hero walked off from `object`, whose panel or card is open: put it away */
  leave(object: VillageObject): void;
  /** whether the village takes the hero's input now (the lobby up, nothing over it) */
  active(): boolean;
  /** whether what `object` opened is still up (its panel, card or dialog) */
  shows(object: VillageObject): boolean;
}

/** how near the chest or the chronicle the hero comes before its lid opens or its candle lights, and how far he goes
 *  before it shuts or goes out (m): inside
 *  its reach, or it opened for everyone going through the middle of the hall's door beside it */
const WAKES = { near: 2.0, far: 2.15 };
/** how far past an object's reach the hero may walk before what it opened is put away (m) */
const LEAVE = 1.5;
/** how far apart in height the hero and an object may stand for him to use it (m: the terrace's chest from under it) */
const LEVEL = 0.9;
/** how near the hall the hero comes before its heroes are readied, if they aren't yet (m) */
const HALL_NEAR = 22;
/** how far out from the hall's door (m) its door's cone opens from above (`DOOR_CONE`), and the dais's heroes are
 *  posed: further off they stand still wherever a plinth is seen (`hallInside`, `standHeroes`) */
const HALL_SEEN = 12;
/** how far before the hall's door its portico reaches (m), where a camera looking in sees no grass but through it */
const PORTICO_DEEP = 3;
/** an object's column for the pointer: as wide as its reach's share, and up to its name */
const PICK_SHARE = 0.55, PICK_MOST = 2.6;

/** the street lamps' light (`lightLamps`): its colour, intensity (a point light's, in candela), reach (m) and how far
 *  under the lantern's middle it burns. From play: "lights are lame": pools drawn on the ground lit nothing round them */
const LAMPLIGHT = { color: 0xffb46a, intensity: 85, distance: 18, below: 0 };
/** the hall's torches as the pool lights them: brighter and nearer than a street lamp (lit like one, the hall stood
 *  dark round its heroes) */
const TORCHLIGHT = { intensity: 6, distance: 9, dais: 2, daisIntensity: 16, daisDistance: 8, door: 6, porchIntensity: 10 };
/** how many of the lamps lit, the brightest, cast shadows (from play, "need shadow from lights too"): the village's
 *  two casting lights, the hall's braziers', handed to them while they're lit, so the count every lit program is made
 *  for stays two and nothing compiles */
const LAMP_SHADOWS = 2;

let hooks: VillageHooks;
/** every object to use: the village's, its houses' doors and what stands in their rooms (each used only where it
 *  stands: `here`) */
const OBJECTS: readonly VillageObject[] = [...VILLAGE_OBJECTS, ...HOUSE_OBJECTS, ...parchmentObjects()];
/** the houses' doors, outside and in (lit and glowing as he comes near: game/doorGlow.ts) */
const DOORS = HOUSE_OBJECTS.filter((o) => o.use === 'enter' || o.use === 'leave');
/** Whether `o` stands where the hero is: in the room he's in, or in the village with him. */
const here = (o: VillageObject): boolean => (o.room ?? null) === (G.arena?.room ?? null);
/** the object the hero is near (the one E uses), the pointer's (top view), the one he's walking to use, and the one
 *  whose panel or card is open */
let near: VillageObject | null = null, pointed: VillageObject | null = null, going: VillageObject | null = null;
let opened: VillageObject | null = null;
/** each object's name over it, and what it last said */
const labels = new Map<string, { label: Label; says: string }>();

/** how long E, or the touch Use button, is held at a house's door to go through it (s): a press alone, meant for
 *  the notice board beside the house of records, took him in (from play, "hold E to enter, so we dont enter by
 *  accident") */
export const HOLD_TO_USE = 0.9;
/** the hold's time now (s): `HOLD_TO_USE`, or another a lab's canary sets (`setHoldToUse`) */
let holdToUse = HOLD_TO_USE;
/** The hold's time set (s): the lab's canary makes it a press. */
export function setHoldToUse(seconds: number): void {
  holdToUse = seconds;
}
/** the steps the prompt's fill is painted in (painted again only as it passes one: ui/overlay) */
const HOLD_STEPS = 24;
/** Whether `o` is used by holding (a house's door, in or out), not a press. */
export const usedByHolding = (o: VillageObject): boolean => o.use === 'enter' || o.use === 'leave';
/** the door being held (E or the touch Use button) and for how long (s); whether the touch Use button is held */
let heldOn: VillageObject | null = null, held = 0, touchHeld = false;
/** The touch Use button pressed (`on`) or let go: held at a door, it's held as E is. */
export function holdUse(on: boolean): void {
  touchHeld = on;
}
/** How far the hold at the door near him has come (of 1), and the door; none held: 0. */
export const holdShare = (): number => (heldOn ? Math.min(1, held / Math.max(holdToUse, 1e-6)) : 0);

const ray = new Raycaster(), ndc = new Vec2();
const _to = new Vec3();

/** the most light a highlight on a hero reflects here (`Player.shine`): a lamp over his steel, a glint on an axe's head
 *  and a shield's rim burned white and bloomed */
const VILLAGE_SHINE = 0.55;
/** how fast what he can't see blacks as the view comes down from above (the whole of it a second) */
const SIGHT_EASES = 3;
/** whether the place's walls were told to what he can see */
let sightTold = false;
/** how far before a plinth's hero the hall's hint stands (m) */
const HERO_HINT_BEFORE = 0.8;

/** The plinth of the hero standing nearest the way the camera looks from the hero, or from above, where it looks the
 *  same way wherever he stands and picked the one hero from every spot, nearest the hero himself (his own class's
 *  stands empty; "in top down, the hero selection is not based on proximity"; `lab village --only heroPickedNear`). */
export function heroLookedAt(): number {
  const p = G.player.pos;
  const sight = G.camera.getWorldDirection(_to);
  const fromAbove = viewMode() === 'top';
  let best = 0;
  let bestAim = -Infinity;
  HALL.plinths.forEach((x, i) => {
    if (CLASS_IDS[i] === G.player.cls.id) return;
    const dx = TERRACE.x + x - p.x, dz = HALL.plinthZ - p.z;
    const aim = fromAbove ? -Math.hypot(dx, dz)
      : (dx * sight.x + dz * sight.z) / Math.max(1e-3, Math.hypot(dx, dz) * Math.hypot(sight.x, sight.z));
    if (aim > bestAim) {
      bestAim = aim;
      best = i;
    }
  });
  return best;
}

/** The village's objects set going: their names over them, the pointer's picks. */
export function initVillage(h: VillageHooks): void {
  hooks = h;
  leaveSeatsTo(fireLeftToItsObject);
  useWhileSatBy(usedWhileSat);
  objectsPointedBy((x, y) => !!objectAt(x, y));
  objectsNearBy(() => {
    const o = hooks.active() ? nearest() : null;
    return o ? distanceTo(o) : Infinity;
  });
  objectsAimedBy(() => {
    const o = hooks.active() ? nearest() : null;
    return o ? aimScore(columnOf(o)) : Infinity;
  });
  for (const o of OBJECTS) {
    const at = (): { x: number; y: number; z: number } | null => {
      if (!named(o)) return null;
      // (on the hero he looks at, not the dais's middle, his own empty plinth there as often as not)
      if (o.use !== 'heroes') return { x: o.at[0], y: floorAt(o) + o.label, z: o.at[1] };
      return { x: TERRACE.x + HALL.plinths[heroLookedAt()], y: floorAt(o) + o.label, z: HALL.plinthZ + HERO_HINT_BEFORE };
    };
    const label = anchorLabel(ORDER.tag, at, true);
    // (its middle on the point: standing on it, the plate rose off a lectern's post over the book it named)
    label.ay = 0.5;
    labels.set(o.id, { label, says: '' });
  }
  bindPointer();
}

/** the floor's height under an object */
const floorAt = (o: VillageObject): number => groundHeight(o.at[0], o.at[1]);

/** Whether `o`'s name shows: the hero is near it or walking to it, or the pointer is on it. On touch the Use button
 *  names the one near, and its name over it stood under the button in the screen's corner. */
const named = (o: VillageObject): boolean => {
  if (!hooks.active() || opened === o || !here(o)) return false;
  // (a lost parchment names itself only while its hunt shows it: unstarted or taken, it's not there)
  if (o.use === 'parchment' && !parchmentShown(o.id)) return false;
  if (o === near) return !input.touchMode;
  return o === pointed || o === going;
};

/** whether the chest stands open and the chronicle's candle lit for the hero (`wakeByHero`) */
let chestOpen = false, candleLit = false;

/** How far the hero is from `o` (m, across the floor), or Infinity where he stands on another level. */
function distanceTo(o: VillageObject): number {
  const p = G.player.pos;
  if (Math.abs(groundHeight(p.x, p.z) - floorAt(o)) > LEVEL) return Infinity;
  return Math.hypot(p.x - o.at[0], p.z - o.at[1]);
}

/** Whether what `id` is stands awake as the hero comes and goes, from whether it was (`on`: he walks the village). */
function awake(id: string, was: boolean, on: boolean): boolean {
  const o = villageObject(id);
  const off = on && o ? distanceTo(o) : Infinity;
  return off < WAKES.near || (was && off <= WAKES.far);
}

/** The chest's lid opened and the chronicle's candle lit as the hero comes to them, shut and out as he leaves. */
function wakeByHero(on: boolean): void {
  chestOpen = awake('chest', chestOpen, on);
  candleLit = awake('chronicle', candleLit, on);
  G.arena.village.setChestNear(chestOpen);
  G.arena.village.setCandleNear(candleLit);
  G.arena.village.setChestFull(Math.min(1, G.profile.stash.length / RUN.stores.stash));
}

/** How near a fire's middle an object stands to be the one used at that fire (m). */
const AT_FIRE = 1;

/** Whether a seat is a fire something is used at (from play: "you hover over campfire and it
 *  says sit instead of being able to interact with play together", #902: "Campfire should only show E
 *  for play together, never to sit, no matter the distance"): the crosshair or cursor rests on the fire as he
 *  faces it, the fire's floor is a seat (`fireSeat`), and a seat outlined takes E (`Sitting.takesKey`), so the
 *  campfire by him was never named and Play together never opened. A fire with an object used at it is never sat
 *  on: E there is the object's, or nothing. Its logs still seat him, as any fire with nothing used at it does. */
export function fireLeftToItsObject(seat: Seat): boolean {
  if (!seat.ground || !hooks.active()) return false;
  for (const o of OBJECTS) {
    if (here(o) && Math.hypot(o.at[0] - seat.ax, o.at[1] - seat.az) < AT_FIRE) return true;
  }
  return false;
}

/** Whether the hero, sat, is within reach of an object he can use from where he sits (#721: the campfire's Play
 *  together from its logs): not a door, held to use, which would take him in sat. */
export function usedWhileSat(): boolean {
  if (!hooks.active()) return false;
  // (the tavern's mug taken up from a bar stool, and his ale chosen there: he stays sat)
  if (keyTaken()) return true;
  const o = nearest();
  return !!o && !usedByHolding(o);
}

/** The object the hero is near enough to use (the nearest), or null. */
function nearest(): VillageObject | null {
  let best: VillageObject | null = null, bestD = Infinity;
  for (const o of OBJECTS) {
    if (!here(o)) continue;
    if (o.use === 'parchment' && !parchmentShown(o.id)) continue;
    const d = distanceTo(o);
    if (d < o.reach && d < bestD) { best = o; bestD = d; }
  }
  return best;
}

/** `o`'s pick column: round its middle, from its floor to over its top. */
function columnOf(o: VillageObject): Upright {
  const y0 = floorAt(o);
  return { x: o.at[0], z: o.at[1], y0, y1: y0 + o.tall + 0.3, rad: Math.min(PICK_MOST, o.reach * PICK_SHARE) };
}

/** The object whose column a ray from the eye enters first, or null. A column the eye stands in is passed by: in the
 *  close views the camera stood in the shop's way out's, which every ray met first at no distance, and Alt's cursor
 *  named the door over Odo's counter. */
function objectAlong(r: Ray): VillageObject | null {
  let best: VillageObject | null = null, bestT = Infinity;
  for (const o of OBJECTS) {
    if (!here(o)) continue;
    if (o.use === 'parchment' && !parchmentShown(o.id)) continue;
    const y0 = floorAt(o), rad = Math.min(PICK_MOST, o.reach * PICK_SHARE);
    const y1 = y0 + o.tall + 0.3;
    if (r.origin.y < y1 && Math.hypot(r.origin.x - o.at[0], r.origin.z - o.at[1]) < rad) continue;
    const t = cylinder(r, o.at[0], o.at[1], rad, y0, y1);
    if (t < bestT) { best = o; bestT = t; }
  }
  return best;
}

/** The object under a point of the screen (client px), in the top view or under the cursor Alt holds in the close
 *  views, or null. */
function objectAt(x: number, y: number): VillageObject | null {
  if (!hooks.active() || (viewMode() !== 'top' && !altCursorOn())) return null;
  ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, G.camera);
  return objectAlong(ray.ray);
}

/** `o` used now if the hero is near it, else walked to and used as he gets there. */
export function goUse(o: VillageObject): void {
  if (distanceTo(o) < o.reach) { useNow(o); return; }
  going = o;
  const [x, z] = spotToUse(o);
  G.player.walkTo = new Vec3(x, 0, z);
}

/** the places round an object's reach looked at for the nearest to walk to, and how far in from its edge they are (m) */
const REACH_SPOTS = 24;
const REACH_IN = 0.15;

/** The nearest place by his way there from which `o` can be used: its reach's edge wherever a body stands on its level.
 *  Walked to `stand`, a place on one side of it, he went round the campfire and its logs to get there, from play, "when I
 *  click on campfire, hero moves in from the left side, it should be the shortest path". */
export function spotToUse(o: VillageObject): [number, number] {
  const p = G.player;
  let best: [number, number] = [o.stand[0], o.stand[1]];
  let bestWay = walkLength(p.pos.x, p.pos.z, best[0], best[1], p.radius);
  for (let spot = 0; spot < REACH_SPOTS; spot++) {
    const round = (spot / REACH_SPOTS) * Math.PI * 2;
    const x = o.at[0] + Math.sin(round) * (o.reach - REACH_IN);
    const z = o.at[1] + Math.cos(round) * (o.reach - REACH_IN);
    if (Math.abs(groundHeight(x, z) - floorAt(o)) > LEVEL || !stands(x, z, p.radius)) continue;
    const way = walkLength(p.pos.x, p.pos.z, x, z, p.radius);
    if (way < bestWay) {
      best = [x, z];
      bestWay = way;
    }
  }
  return best;
}

/** The hero walked to (x, z), using nothing there (a place picked on the map: the training yard). */
export function goTo(x: number, z: number): void {
  going = null;
  G.player.walkTo = new Vec3(x, 0, z);
}

function useNow(o: VillageObject): void {
  going = null;
  G.player.walkTo = null;
  opened = o;
  hooks.use(o);
}

/** how far he moves from where the chest's panels were first seen before they're judged left behind (m): standing
 *  still they stay wherever they were shown (the lab shows them where it stands him) */
const STASH_MOVED = 0.5;
/** where he stood as the chest's panels were first seen up (x, z), null while they aren't */
let stashSeenAt: [number, number] | null = null;

/** The stash put away as he moves off the chest, however it was opened (from play, the chest's panels shown with the
 *  hero across the village: "stash should autoclose when moving away from chest"): a use's own leave is kept only
 *  while it's `opened`, and the panels shown some other way were never put away. */
function stashLeftBehind(): void {
  const chest = villageObject('chest');
  const shown = !!chest && hooks.shows(chest);
  const p = G.player.pos;
  if (!shown) stashSeenAt = null;
  else stashSeenAt ??= [p.x, p.z];
  if (!chest || !stashSeenAt || opened === chest || going === chest) return;
  const moved = Math.hypot(p.x - stashSeenAt[0], p.z - stashSeenAt[1]);
  if (moved > STASH_MOVED && distanceTo(chest) > chest.reach + LEAVE) hooks.leave(chest);
}

/** The panel or card `o` opened was put away (closed by its own button, Esc or I). */
export function closedFrom(o?: VillageObject): void { if (!o || opened === o) opened = null; }

/** The object the hero can use now (the touch Use button's, E's). */
export const objectNear = (): VillageObject | null => (hooks?.active() ? near : null);

/** The object the pointer is on (the mouse from above, the cursor Alt holds in the close views), named as it is
 *  (the lab). */
export const objectPointedNow = (): VillageObject | null => (hooks?.active() ? pointed : null);

/** The village's object of `id` (the lab, a panel naming where it was opened from). */
export const villageObject = (id: string): VillageObject | undefined => OBJECTS.find((o) => o.id === id);

let armedAnywhere = false;
/** The hero armed wherever he stands (`lab village --only fountainStopsArrows`: there's no fountain in the yard). */
export function armedEverywhere(on: boolean): void {
  armedAnywhere = on;
}

/** (`inYard` is the yard's data's: the foes ask it, with nothing of the village's to load) */
export { inYard };

/** The pointer on the village's objects: over one, the hand cursor and its name; a click or a tap on one walks the hero
 *  to it and uses it (the press never reaches the game: no attack, no move stick). */
function bindPointer(): void {
  const canvas = G.renderer.domElement;
  // (a press on a panel the engine draws over the world is the panel's: the ale's Put down over Bertram opened his
  // talk as it put the mug down)
  const over = (e: MouseEvent): VillageObject | null =>
    (e.target === canvas && !overPanels.at(e.clientX, e.clientY) ? objectAt(e.clientX, e.clientY) : null);
  window.addEventListener('mousemove', (e) => {
    if (input.touchMode) return;
    const o = over(e);
    if (o === pointed) return;
    pointed = o;
    canvas.style.cursor = o ? 'var(--cursor-hand)' : '';
  });
  window.addEventListener('pointerdown', (e) => {
    // (in the close views, under the cursor Alt holds over the world, as the mouse from above: from play, "holding Alt
    // should work and possible to click on nearby items"; the cursor's own listener took the press first, cancelled so
    // the game never hears it, and over the page it's the page's)
    const alt = viewMode() !== 'top' && altCursorOn();
    if (e.button !== 0 || (e.defaultPrevented && !alt) || (alt && !altCursorAt())) return;
    // (a thrown item's name over an object is the floor's to take: both hear the press, and the object, used, opened
    // over the name before the press lifted, so the item was never picked up)
    // (nor a tavern mug in front of Bertram. Its listener may already have taken the mug and consumed the press)
    const at = pointOf(e);
    const o = dropNameAt(at.clientX, at.clientY) || pointClaimed(at.clientX, at.clientY) ? null
      : alt ? objectAt(at.clientX, at.clientY) : over(e);
    if (!o) return;
    e.preventDefault();
    e.stopPropagation();
    goUse(o);
  }, true);
}

/** The street lamps lit for the hour as it stands, with the game frozen (photo mode's time of day, ui/photo.ts). */
export function lightLampsNow(dt: number): void { lightLamps(dt); }

let clickWalksHeld = false;
let steeringHeld = false;
/** A left click walking him nowhere, as before, or (`drag`) a held one's walk not following the pointer (`lab village
 *  --only leftClickWalks`'s canaries). */
export function holdClickWalks(on: boolean, drag = false): void {
  clickWalksHeld = on && !drag;
  steeringHeld = on && drag;
}

/** Whether the left button pressed now walks him to where the pointer meets the ground: from above, outside the yard
 *  (in it the press casts), the mouse's alone (a finger's tap is left as it was). A press an object, a floor item's
 *  name or the tavern's mug took never reaches here, nor one on the page's panels. From play: "in village it used to be
 *  possible to navigate in top down view using left click. now it says cannot cast skills outside of training yard". */
function clickWalks(): boolean {
  if (clickWalksHeld || viewMode() !== 'top' || G.player.armed || input.touchMode) return false;
  return wasPressed('mouse0') && !input.mouse.overUI && !clickTaken();
}

/** how far the pointer's ground moves (m), and how long since the last (s), before a held button's walk is turned
 *  there: a way found again every frame of a drag would be a path search a frame */
const STEER = { moved: 0.3, every: 0.1 };
/** whether the left button is held from a press that walked him (`clickWalks`), and where and when it last aimed */
let steering = false;
let steeredAt = -Infinity;
const steeredTo = new Vec3();

/** The walk aimed where the pointer meets the ground now. */
function walkToPointer(): void {
  goTo(input.ground.x, input.ground.z);
  steeredTo.set(input.ground.x, 0, input.ground.z);
  steeredAt = G.time;
}

/** A left click on the ground walks him there, and held, its walk follows the pointer as it's dragged (from play:
 *  "it should be possible to drag to another location while holding LMB... and the character should move there
 *  instead... so this way I dont need to release LMB to control movement direction"). Let go, a walking key, the
 *  close views, the yard or the pointer on a panel ends it; he walks on to where it last aimed. */
function steerByClick(): void {
  if (clickWalks()) {
    steering = true;
    walkToPointer();
    return;
  }
  if (!steering || steeringHeld) return;
  const p = G.player;
  if (!input.mouse.left || !p.walkTo || viewMode() !== 'top' || p.armed || input.touchMode) {
    steering = false;
    return;
  }
  if (input.mouse.overUI || G.time - steeredAt < STEER.every) return;
  if (Math.hypot(input.ground.x - steeredTo.x, input.ground.z - steeredTo.z) < STEER.moved) return;
  walkToPointer();
}

/** The village's frame: what the hero is near and may use, his walk to an object, his casting (the yard alone), the
 *  names over the objects; nothing while the lobby isn't up. */
export function updateVillage(dt = 0): void {
  lightLamps(dt);
  // (from above alone: there the camera sees what he can't, and in any other view it stands where he does)
  const lobby = G.mode === 'menu' && G.arena.place === 'village' && !G.arena.hallShown && !G.arena.room;
  if (!sightTold) {
    sightTold = true;
    const sight = G.arena.village.sight;
    sightWalls(sight.walls, sight.hall, sight.roofs, sight.doors);
  }
  const eyeZ = sightEyeZ(G.player.pos.x, G.player.pos.z);
  seeFrom(G.player.pos.x, eyeZ, lobby && viewMode() === 'top', Math.min(1, dt * SIGHT_EASES), dt);
  hallInside(dt);
  const on = hooks.active();
  const p = G.player;
  for (const hero of G.players) hero.shine = on ? VILLAGE_SHINE : 0;
  wakeByHero(on && !G.arena.room);
  glowDoors(DOORS.filter(here), on, dt);
  p.armed = !on || armedAnywhere || inYard(p.pos.x, p.pos.z);
  // (outside the yard the right mouse button casts nothing: held, it zooms the close views' lens, #811)
  setLens(on && !p.armed && !G.menuOpen, input.mouse.right && !input.touchMode);
  // (the touch skills shown where he can cast alone: on the square they showed and did nothing, from play)
  document.body.classList.toggle('unarmed', !p.armed);
  if (on && inYard(p.pos.x, p.pos.z)) completeStep('yard');
  if (!on) {
    near = null;
    heldOn = null;
    held = 0;
    if (going) { going = null; p.walkTo = null; }
    if (G.mode !== 'menu') opened = null;
    syncLabels();
    return;
  }
  steerByClick();
  if (!p.walkTo) going = null;
  // (none named or used while E is the sit's: sat on the campfire's logs, it offered Play together over him)
  // (nor while E is another's, the tavern's mug the pointer is on: `keyTaken`)
  near = p.sitting.takesKey || keyTaken() ? null : nearest();
  // (what it opened put away by its own button: E opens it again where he stands, as he hadn't walked off it, "when I
  // press got it, I cannot press E again until I move away")
  if (opened && !hooks.shows(opened)) opened = null;
  if (going && distanceTo(going) < going.reach) useNow(going);
  else if (near && usedByHolding(near)) holdAt(near, dt);
  else if (near && wasPressed('e')) {
    // (E again puts it away, from play, "lets add option to dismiss with E as well"; the hall's screen has a place of its own)
    if (opened !== near) useNow(near);
    else if (near.use !== 'heroes') {
      opened = null;
      hooks.leave(near);
    }
  }
  if (opened && distanceTo(opened) > opened.reach + LEAVE) {
    const left = opened;
    opened = null;
    hooks.leave(left);
  }
  stashLeftBehind();
  if (!near || !usedByHolding(near)) {
    heldOn = null;
    held = 0;
  }
  // (in the close views the pointer is the crosshair's, and picks nothing: the object near is named; the cursor Alt
  // holds over the world picks as the mouse does from above, asked every frame as he walks under it)
  if (viewMode() !== 'top') {
    const cursor = altCursorAt();
    pointed = cursor && !overPanels.at(cursor.x, cursor.y) ? objectAt(cursor.x, cursor.y) : null;
  }
  // (the other heroes readied as he nears their hall, where the warm-up behind the lobby hasn't yet: behind the
  // lobby still, given up at a held frame, `approach`)
  if (Math.hypot(p.pos.x - TERRACE.x, p.pos.z - HALL.door) < HALL_NEAR) {
    approach('heroes');
    // (under the Rust engine nothing of three's is compiled for them, and its own pipelines compile aside: asked for
    // outright. On WebGPU the warm-up behind the lobby is left out, and waited for something to ask: on a return
    // visit nothing did, and the hall's plinths stood empty, from play "forgot to render other heroes in hall")
    want('heroes');
  }
  syncLabels();
}

/** The door `o` held at, a frame: a hold begun by a press of E or the touch Use button there, let go before it's
 *  full, nothing; held `HOLD_TO_USE` through. */
function holdAt(o: VillageObject, dt: number): void {
  const down = isDown('e') || touchHeld;
  if (!down) {
    heldOn = null;
    held = 0;
    return;
  }
  // (begun at this door: a key held down from before he came to it, walking up to the house, takes him in at no press)
  if (heldOn !== o) {
    held = 0;
    heldOn = wasPressed('e') || touchHeld ? o : null;
    if (!heldOn) return;
  }
  held += dt;
  if (held < holdToUse) return;
  heldOn = null;
  held = 0;
  useNow(o);
}

/** The hall of heroes as the hero walks into it: its roof, ceiling and front wall cut away over him (but through his eyes, which
 *  see them from under), and the other classes' heroes standing on its plinths while he's near and their programs
 *  are warm (readied as he nears it). */
function hallInside(dt: number): void {
  const village = G.arena.village, p = G.player;
  const lobby = G.mode === 'menu' && G.arena.place === 'village' && !G.arena.hallShown && !G.arena.room;
  const inside = lobby && inHall(p.pos.x, p.pos.z) && p.obj.position.y > TERRACE.high - 0.1;
  // (from above alone, in the hall and on its portico: over the shoulder the camera stands on his side of them, which
  // shows the room and a wall as a wall, from play "still seeing through walls from inside"; on the portico a hole round
  // him showed him alone, "need to show around him more")
  const view = viewMode();
  meadowFromAbove(view === 'top', lobby ? p.pos : undefined);
  const under = lobby && p.obj.position.y > TERRACE.high - 0.1 && Math.abs(p.pos.x - TERRACE.x) < HALL.half
    && p.pos.z < HALL.door + PORTICO_DEEP;
  // (and wherever the hall stands between the camera and him: from behind it, a hole his own size showed him alone in
  // its roof, "it needs to match the previous screenshot, logically")
  const roofAway = (inside || under || (lobby && view === 'top' && hallHidesHim())) && view === 'top';
  // (thinned to a ghost over a moment: gone at a stroke, walls and door vanished as he stepped in, from play "why here
  // geometry disappears ... it should fade to semi transparent")
  // (further the deeper he is in: the front wall then lies over half the frame, a dark veil with hard edges, a review)
  const deep = Maths.clamp((HALL.door - p.pos.z) / WALL_DEEP, 0, 1);
  const wallGhost = WALL_GHOST + (DEEP_GHOST - WALL_GHOST) * deep;
  propsLeftWhole(roofAway);
  const outsideInFront = !inside && G.camera.position.z > HALL.door;
  // (looking in through the open doorway from outside: thin only the middle bay over the doorway while wings stay solid)
  const offDoor = p.pos.z - HALL.inFront;
  const atDoor = lobby && view === 'top' && !wallsNoneHeld && !seenFloorHeld
    && Math.abs(p.pos.x - TERRACE.x) < HALL.half && G.camera.position.z > HALL.door
    ? (1 - Maths.smoothstep(offDoor, DOOR_CONE.near, DOOR_CONE.far)) * Maths.smoothstep(offDoor, DOOR_CONE.inFrom, DOOR_CONE.in)
      * seesThroughDoor()
    : 0;
  // (a ghost from above whatever it hides, as every roof is: `ROOF_GHOST_ABOVE`; away while he sits inside or sees in through the door)
  const seesIn = !seenFloorHeld && atDoor > AT_DOOR_CONE;
  const roofWanted = roofAway || seesIn ? ROOF_GHOST : lobby && view === 'top' ? ROOF_GHOST_ABOVE : 0;
  roofFade = Maths.damp(roofFade, roofWanted, CUT_AWAY_FADE, dt);
  // (each wall by itself, and each whole or not at all: while it hides him or the floor round him, or any floor he
  // sees, from above, except `hallFront` while he stands outside the hall with the camera out front)
  const fromAbove = lobby && view === 'top' && !wallsNoneHeld;
  for (const wall of HALL_WALL_SIDES) {
    const hidesHim = roofAway && wallHidesNearHim(wall);
    // (asked from above alone, where it counts: asked every frame wherever he was, a fight in the crypt read the fog's
    // rays for every wall of the village's hall, `seenShareAt`, a fifth of the village's stage)
    const canSeePast = fromAbove && (!(wall.kind === 'hallFront' && outsideInFront) || frontOutsideThinsHeld);
    let hidesFloor = false;
    if (canSeePast) hidesFloor = hidesSeenFloor(wall.kind, wallSpan(wall));
    else {
      hidingSeen.delete(wall.kind);
      hiddenSeen.set(wall.kind, '0 ()');
    }
    const wanted = fromAbove && (wallsAllThinHeld || hidesHim || hidesFloor);
    const was = wallFades.get(wall.kind) ?? 0;
    const fade = Maths.damp(was, !wanted ? 0 : hidesHim ? wallGhost : SIGHT_GHOST, CUT_AWAY_FADE, dt);
    wallFades.set(wall.kind, fade);
    fadeWhole(wall.kind, fade < CUT_AWAY_NONE ? 0 : fade);
  }
  // (the columns alone still thin by the floor each hides inside; outside, portico columns stay solid unless hiding the hero)
  const coneWanted = fromAbove && (inside || porticoConeOutsideHeld) ? SIGHT_GHOST : 0;
  sightCone = Maths.damp(sightCone, coneWanted, CUT_AWAY_FADE, dt);
  hallSightCone(sightCone < CUT_AWAY_NONE ? 0 : sightCone, inside, under && !inside);
  columnsFade(dt);
  // (the portico's beam as a wall: solid while he is outside with the front wall whole, unless it directly hides him)
  const beamHides = roofAway && beamHidesHim();
  const beamSeen = fromAbove && (!outsideInFront || frontOutsideThinsHeld) && hidesSeenFloor('hallBeam', BEAM_SPAN);
  if (!fromAbove) hidingSeen.delete('hallBeam');
  const beamThins = fromAbove && (beamHides || (frontOutsideThinsHeld && seesIn) || beamSeen);
  beamFade = Maths.damp(beamFade, !beamThins ? 0 : beamHides || seesIn ? WALL_GHOST : SIGHT_GHOST, CUT_AWAY_FADE, dt);
  fadeWhole('hallBeam', beamFade < CUT_AWAY_NONE ? 0 : beamFade);
  const doorWanted = fromAbove && outsideInFront && seesIn && !doorMiddleOffHeld ? WALL_GHOST : 0;
  doorFade = Maths.damp(doorFade, doorWanted, CUT_AWAY_FADE, dt);
  fadeHallDoor(doorFade < CUT_AWAY_NONE ? 0 : doorFade);
  lightHim(lobby && view === 'top' && inside ? 1 : 0, dt);
  fadeWhole('hallRoof', roofFade < CUT_AWAY_NONE ? 0 : roofFade > 1 - CUT_AWAY_NONE ? 1 : roofFade);
  // (what stands free before him further: through a hole his own size in a column he showed alone, from play "need to
  // show around him more, to give scene context, not just hero by itself")
  // (and wherever a column of the portico hides him: thinned with the hall alone, one stood over him solid from the
  // square, `porticoHidesHim`)
  // (with him outside, the hall's own ghost left a column under the camera as a dark slab over him, from play)
  // (on the portico, its columns are what hides him: at the room's ghost one before him by the chest stood half solid
  // over him, from play "this column thins less than others somehow")
  // (a column of the room over the shoulder at the room's own ghost: at the portico's, with the hole round him, it was
  // gone whole in the hall's dim light, from play "column is completely hidden", which breaks the rule that what's
  // thinned still reads as what it was)
  const columnGhost = roofAway && inside ? (porticoHidesHim() ? OUTSIDE_GHOST : COLUMN_GHOST)
    : (lobby && view === 'top' && hallHidesHim() && !under) || (lobby && view !== 'first' && porticoHidesHim())
      || (roofAway && porticoConeOutsideHeld) ? OUTSIDE_GHOST
      : lobby && view !== 'first' && inside && roomColumnHidesHim() ? ROOM_COLUMN_GHOST : 0;
  columnFade = Maths.damp(columnFade, columnGhost, CUT_AWAY_FADE, dt);
  // (the porch torches' fires go with their baskets as the front wall opens over him from above inside: shown, they
  // hung in the air past the room, from play)
  G.arena.village.porchFires.visible = !(roofAway && inside);
  // (all their depth kept in the hall alone: outside it, the fog read a ghost's place in the hall, unseen, as a slab)
  // (on the portico too: there the fog read a portico column's back, which he can't see, by its depth kept, and stood it
  // black over the floor he sees, thinned or not, from play "black column should partially thin here too, right?")
  columnsKeepAllDepth(inside);
  fadeWhole('hallColumn', columnFade < CUT_AWAY_NONE ? 0 : columnFade);
  // (from inside, the grass is seen through the doorway alone: walls and roof hid its 750k triangles, drawn all the
  // same; from above the roof is away, and all of it shows)
  meadowSeen = !(inside && view !== 'top' && cameraInHall() && !doorInView());
  // (and all of both in a whole view, which isn't drawn from the game's camera: `core/wholeView.ts`)
  village.meadow.visible = meadowSeen || wholeView();
  // (nor what stands loose in its room from outside it, in the close views with its doorway out of sight: its
  // walls hide the room, whose torches, plinths, banners and columns were drawn all the same)
  roomSeen = !lobby || view === 'top' || inside || cameraInHall() || (doorwayOnScreen() && roomThroughDoor())
    || windowOnScreen();
  showRoom(roomSeen || wholeView());
  // (from above, the camera sees past the walls: while he can see a plinth, from play, "pedestals are empty from this
  // position, they should display heroes if character can see them from their cone of view")
  // (from however far: within 12 m of the door alone, the plinths stood empty through it from the fountain and the
  // heroes came as he stepped in, from play "why heroes disappear at this distance, then appear when I step in, should
  // always be there"; they cost what's seen of them now: posed in turns, casting nothing, coarse from afar)
  const seen = inside || (view === 'top' ? aPlinthSeen() : doorwayOnScreen() && aPlinthThroughDoor());
  // (still from the square: too far to read a glance, and posed there they cost as much as inside)
  const byDoor = Math.hypot(p.pos.x - TERRACE.x, p.pos.z - HALL.door) < HALL_SEEN;
  standHeroes(lobby && seen && isWarm('heroes'), dt, !inside && !byDoor);
  // (from above each is shown while his own plinth is seen, not while any is: the close views have no fog)
  showStanding((x, z) => view !== 'top' || seenShareAt(x, z) > 0);
}

/** whether the hall's room's loose parts are shown (`hallInside`), and whether the game's own view sees them and the
 *  meadow */
let roomShown = true;
let roomSeen = true;
let meadowSeen = true;

/** The hall's room's loose parts shown or left out of the frame. */
function showRoom(shown: boolean): void {
  if (shown === roomShown) return;
  for (const part of G.arena.village.hallRoom) part.visible = shown;
  roomShown = shown;
}

// (at once, as a whole view is taken or let go: a frozen game has no frame of its own to show them in)
onWholeView((whole) => {
  if (!G.arena?.village) return;
  G.arena.village.meadow.visible = meadowSeen || whole;
  showRoom(roomSeen || whole);
});

/** How much of the hall's floor just past its door he sees, by the rays round him (0 to 1). */
function seesThroughDoor(): number {
  return Math.max(...DOOR_CONE.floorIn.map((inside) => seenShareAt(TERRACE.x, HALL.inFront - inside)));
}

/** the heights over the dais a hero on a plinth is sighted at (m), and how much wider and taller than the doorway
 *  the sight may pass (m: the camera's matrices are the last frame's) */
const PLINTH_SIGHTS = [0.4, 1.2, 2.1];
const DOOR_SPARE = 0.4;

/**
 * Whether the camera sees a hero on any plinth through the hall's doorway, in the close views: the sight to him
 * passes through the door's opening, and over the terrace's edge from below it. By the doorway on screen alone, the
 * two heroes stood (270k triangles on High, each posed in turn) whenever he was within 12 m with the door's place in
 * the frame, behind the terrace's wall or the hall's own (from play, 1.28M triangles facing the terrace's wall).
 */
function aPlinthThroughDoor(): boolean {
  // (from beside or behind the hall, only with the camera within its walls)
  if (G.camera.position.z <= HALL.door) return cameraInHall();
  return HALL.plinths.some((across) => PLINTH_SIGHTS.some((up) =>
    throughDoor(TERRACE.x + across, groundHeight(TERRACE.x + across, HALL.plinthZ) + up, HALL.plinthZ)));
}

/** Whether the camera, before the hall's front, sees the point (x, y, z) of its room through the doorway: the sight
 *  crosses the door's plane within its opening, and passes over the terrace's edge from below it. */
function throughDoor(x: number, y: number, z: number): boolean {
  const eye = G.camera.position, y0 = TERRACE.high;
  const atDoor = (HALL.door - eye.z) / (z - eye.z);
  const doorX = eye.x + (x - eye.x) * atDoor, doorY = eye.y + (y - eye.y) * atDoor;
  if (Math.abs(doorX - TERRACE.x) > HALL.doorHalf + DOOR_SPARE) return false;
  if (doorY < y0 - DOOR_SPARE || doorY > y0 + HALL.doorHigh + DOOR_SPARE) return false;
  if (eye.z <= TERRACE.front || eye.y >= y0) return true;
  const atEdge = (TERRACE.front - eye.z) / (z - eye.z);
  return eye.y + (y - eye.y) * atEdge > y0 - DOOR_SPARE;
}

/** the room's places a sight through the doorway is tried to: across it, along it, up it (m) */
const ROOM_ACROSS = [-0.9, -0.45, 0, 0.45, 0.9];
const ROOM_ALONG = [0.03, 0.2, 0.5, 0.97];
const ROOM_UP = [0.2, 2, 4.5];

/** Whether the camera sees into the hall's room through its doorway from before its front (from beside it, its
 *  windows do: `windowOnScreen`). */
function roomThroughDoor(): boolean {
  if (G.camera.position.z <= HALL.door) return false;
  return ROOM_ACROSS.some((across) => ROOM_ALONG.some((along) => ROOM_UP.some((up) => throughDoor(
    TERRACE.x + across * HALL.inHalf, TERRACE.high + up, HALL.inFront + (HALL.wall - HALL.inFront) * along))));
}

/** the hall's windows, and how far out from a window's glass the camera must be to see in through it (m) */
const HALL_WINDOWS = hallWindows();
const OUT_OF_WALL = 0.3;
const _window = new Box3();

/** Whether the camera, outside the hall's wall, has one of its windows in view: its room shows through their glass
 *  (from play, "should be able to see hall from outside too, so both ways"), and was left out of the frame wherever
 *  the doorway wasn't on screen. */
function windowOnScreen(): boolean {
  const cam = G.camera;
  _frustum.setFromProjectionMatrix(_viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  return HALL_WINDOWS.some((window) => {
    if (_sightTo.copy(cam.position).sub(window.sill).dot(window.out) < OUT_OF_WALL) return false;
    _window.min.set(window.sill.x - 0.2, window.sill.y, window.sill.z - window.half);
    _window.max.set(window.sill.x + 0.2, window.sill.y + window.high, window.sill.z + window.half);
    return _frustum.intersectsBox(_window);
  });
}

/** Whether he sees any plinth of the hall's, by the rays round him. */
function aPlinthSeen(): boolean {
  return HALL.plinths.some((across) => seenShareAt(TERRACE.x + across, HALL.plinthZ) > 0);
}

/** A wall of the hall on the floor: what thins it, which way it runs, its outer and inner faces, and how far along. */
interface HallWallSide {
  kind: HallWallKind;
  acrossX: boolean;
  outer: number;
  inner: number;
  from: number;
  to: number;
}

const HALL_THICK = HALL.half - HALL.inHalf;
/** The hall's walls, in `HALL_WALL_KINDS`' order. */
const HALL_WALL_SIDES: HallWallSide[] = (['hallFront', 'hallBack', 'hallEast', 'hallWest'] as const).map((kind) => {
  const alongX = { from: TERRACE.x - HALL.half, to: TERRACE.x + HALL.half };
  const alongZ = { from: HALL.wall - HALL_THICK, to: HALL.door };
  if (kind === 'hallFront') return { kind, acrossX: true, outer: HALL.door, inner: HALL.inFront, ...alongX };
  if (kind === 'hallBack') return { kind, acrossX: true, outer: HALL.wall - HALL_THICK, inner: HALL.wall, ...alongX };
  const side = kind === 'hallEast' ? 1 : -1;
  return { kind, acrossX: false, outer: TERRACE.x + side * HALL.half, inner: TERRACE.x + side * HALL.inHalf, ...alongZ };
});

/** the portico's beam as a box, and the heights of him a sight to him is read at (m over his floor) */
const BEAM = new Box3(
  new Vec3(TERRACE.x - HALL.half, TERRACE.high + HALL.beamFoot, HALL.beamZ - HALL.beamDeep / 2),
  new Vec3(TERRACE.x + HALL.half, TERRACE.high + HALL.wallHigh, HALL.beamZ + HALL.beamDeep / 2),
);
const HIS_HEIGHTS = [0.3, 1.1, 1.8];
const _sight = new Ray(), _sightTo = new Vec3(), _sightHit = new Vec3();

/** Whether the portico's beam stands between the camera and him: from along it, it lay over him whole, a review. */
function beamHidesHim(): boolean {
  const eye = G.camera.position, p = G.player;
  for (const up of HIS_HEIGHTS) {
    _sightTo.set(p.pos.x, p.obj.position.y + up, p.pos.z).sub(eye);
    const away = _sightTo.length();
    _sight.set(eye, _sightTo.divideScalar(away));
    if (_sight.intersectBox(BEAM, _sightHit) && _sightHit.distanceTo(eye) < away) return true;
  }
  return false;
}

/** Whether a column of the portico stands between the camera and him. They thin whole with the hall alone (no hole
 *  round him, `hallColumn`), so from the square below and over the shoulder on the terrace one stood over him solid,
 *  from play, "why this not becoming transparent ?" (`lab village --only heroBehindProps`). */
function porticoHidesHim(): boolean {
  return columnHidesHim(PORTICO_COLUMNS);
}

/** Whether a column of the hall's room stands between the camera and him: over the shoulder in the hall one stood
 *  whole and dark over him, filling half the screen (from play, "it should thin so I can see the character"; the
 *  room's columns thinned from above alone, `lab village --only roomColumnThinsOverShoulder`). */
function roomColumnHidesHim(): boolean {
  return columnHidesHim(ROOM_COLUMNS);
}

/** Whether one of `columns` stands between the camera and him, at his feet, waist or head. */
function columnHidesHim(columns: readonly Box3[]): boolean {
  const eye = G.camera.position, p = G.player;
  for (const up of HIS_HEIGHTS) {
    _sightTo.set(p.pos.x, p.obj.position.y + up, p.pos.z).sub(eye);
    const away = _sightTo.length();
    _sight.set(eye, _sightTo.divideScalar(away));
    for (const column of columns) {
      if (_sight.intersectBox(column, _sightHit) && _sightHit.distanceTo(eye) < away) return true;
    }
  }
  return false;
}

/** the light he's lit by in the hall from above: a share of what a lamp gives, warm, short, how high over him and how far toward the camera. The
 *  room's torches stand on its columns, and on its dark floor he stood as a dark figure, the thinning for nothing, a review */
const HERO_LIGHT = { color: 0xffd9a8, intensity: 38, distance: 8, over: 3.2, toward: 1.2, eases: 6 };
const _heroLightAt = new Vec3();
/** the pool's light he's lit by, how bright now, and whether a harness holds it off */
let heroLight: LightSlot | null = null;
let heroLightNow = 0;
let heroLightOffHeld = false;

/** For a harness (tools/lab): the light he's lit by in the hall held off. */
export function holdHeroLightOff(held: boolean): void {
  heroLightOffHeld = held;
}

/** His light in the hall eased to `wanted` (a share), taken from the pool while it burns. */
function lightHim(wanted: number, dt: number): void {
  heroLightNow = Maths.damp(heroLightNow, heroLightOffHeld ? 0 : wanted, HERO_LIGHT.eases, dt);
  const burning = heroLightNow > CUT_AWAY_NONE;
  if (burning && !heroLight) {
    heroLight = flash({
      color: HERO_LIGHT.color, intensity: 0, distance: HERO_LIGHT.distance, life: 1, hold: Infinity,
      follow: () => _heroLightAt,
    });
    // (soft close to, as a lamp is: by the square alone, a column a stride from him burned white, a review)
    heroLight.light.decay = 2 + LAMP_SOFT;
  }
  if (!heroLight) return;
  // (a little toward the camera: right over him it lit his crown and burned the column beside him white, and left what
  // the camera sees of him dark, 0.089 of white at the hall's east front corner)
  const toCamera = Math.atan2(G.camera.position.z - G.player.pos.z, G.camera.position.x - G.player.pos.x);
  _heroLightAt.set(
    G.player.pos.x + Math.cos(toCamera) * HERO_LIGHT.toward,
    G.player.obj.position.y + HERO_LIGHT.over,
    G.player.pos.z + Math.sin(toCamera) * HERO_LIGHT.toward,
  );
  heroLight.peak = HERO_LIGHT.intensity * heroLightNow;
  if (!burning) {
    release(heroLight);
    heroLight = null;
  }
}

/** the hall's columns and its portico's, each one's middle on the floor and how far he sees the floor it hides now */
const COLUMNS_FADING = [
  ...[-1, 1].flatMap((side) => HALL.columnZ.map((z) => ({ x: TERRACE.x + side * HALL.columnX, z, seen: 0 }))),
  ...PORTICO_COLUMNS.map((box) => ({ x: (box.min.x + box.max.x) / 2, z: (box.min.z + box.max.z) / 2, seen: 0 })),
];
/** how high over his floor a column's middle is read at (m: his chest's, as the shader placed it), and how far past
 *  the floor it hides the rays must still see (m: the shader read each ray short of where it stops, and by the place
 *  itself a column he stood behind on the portico thinned to 8% of itself, where it kept 24%) */
const COLUMN_READ_AT = 1.1;
const COLUMN_SEEN_PAST = 0.3;
/** the most a column counts as hiding floor he sees: at all of it, one he stood behind on the portico kept 7% of
 *  itself, all but gone (`lab village --only columnsStayGhosts`: 24% as the shader read the rays at each pixel) */
const COLUMN_SEEN_MOST = 0.8;

/** Each column's share of the floor it hides that he sees, eased to what the fog's rays say now, and told to what
 *  thins them (`columnsSeen`). */
function columnsFade(dt: number): void {
  const eye = G.camera.position, floor = G.player.obj.position.y;
  const down = eye.y - floor > COLUMN_READ_AT + 0.01 ? (eye.y - floor) / (eye.y - floor - COLUMN_READ_AT) : 0;
  for (const column of COLUMNS_FADING) {
    const x = eye.x + (column.x - eye.x) * down, z = eye.z + (column.z - eye.z) * down;
    const away = Math.hypot(x - G.player.pos.x, z - G.player.pos.z);
    const past = away > 0.3 ? 1 + COLUMN_SEEN_PAST / away : 1;
    const seen = down > 0
      ? seenShareAt(G.player.pos.x + (x - G.player.pos.x) * past, G.player.pos.z + (z - G.player.pos.z) * past) : 0;
    column.seen = Maths.damp(column.seen, seen * COLUMN_SEEN_MOST, CUT_AWAY_FADE, dt);
  }
  columnsSeen(COLUMNS_FADING);
}

/**
 * For a dev build (`window.__dev.village()`): where the hero and the camera stand and what the hall's thinning and the
 * fog are doing now, for a fault the owner stands at to be read off the running game (from the owner: "start last
 * stand locally for village, add instrumentation, so you can see where I am, and measure anything you want").
 * `__dev.seen(x, z)` reads the fog's rays at a place.
 */
export function villageReport(): Record<string, unknown> {
  const p = G.player, eye = G.camera.position;
  const round = (value: number): number => Math.round(value * 100) / 100;
  return {
    hero: { x: round(p.pos.x), z: round(p.pos.z), floor: round(p.obj.position.y), facing: round(p.obj.rotation.y) },
    camera: { x: round(eye.x), y: round(eye.y), z: round(eye.z), view: viewMode() },
    place: `${G.mode} ${G.arena.place}${G.arena.hallShown ? ', the hall shown' : ''}`,
    inHall: inHall(p.pos.x, p.pos.z),
    walls: Object.fromEntries([...wallFades].map(([kind, fade]) => [kind, round(fade)])),
    beam: round(beamFade),
    roof: round(roofFade),
    columns: { whole: round(columnFade), sight: round(sightCone), seen: COLUMNS_FADING.map((c) => round(c.seen)) },
    hidingSeenFloor: seenFloorHidden(),
    near: near ? near.use : null,
  };
}

/** A stretch of wall on the floor, its foot and its top (m): what `hidesSeenFloor` reads. */
interface WallSpan { fromX: number; fromZ: number; toX: number; toZ: number; foot: number; top: number }

/** `wall`'s middle line, from the terrace to its top. */
function wallSpan(wall: HallWallSide): WallSpan {
  const middle = (wall.outer + wall.inner) / 2;
  const heights = { foot: TERRACE.high, top: TERRACE.high + HALL.wallHigh };
  return wall.acrossX ? { fromX: wall.from, toX: wall.to, fromZ: middle, toZ: middle, ...heights }
    : { fromX: middle, toX: middle, fromZ: wall.from, toZ: wall.to, ...heights };
}

const BEAM_SPAN: WallSpan = {
  fromX: TERRACE.x - HALL.half, toX: TERRACE.x + HALL.half, fromZ: HALL.beamZ, toZ: HALL.beamZ,
  foot: TERRACE.high + HALL.beamFoot, top: TERRACE.high + HALL.wallHigh,
};

/** where up a wall (shares of its height) and at how many places along it the floor it hides is read; how far a place
 *  must be seen to count, and how far past the wall it must lie (m: the fog comes in over half a metre past a wall's
 *  outer face, and the ground at a side wall's own foot, read as seen, thinned it for hiding nothing); and how many
 *  must be for the wall to thin, and to stay thinned (fewer: on the edge of what he
 *  sees a wall would go in and out as he stepped). On the portico each side wall hides 6 places of the terrace he sees
 *  past the hall's front corners, and thins for them: held whole (from 9 places), it lay over that ground as a dark slab,
 *  from play, "the wall on left should thin, otherwise I cannot see ground under it... lets thin it fully in that case,
 *  so we dont mess up geometry in user's head"; the camera over a side wall, it hides 10 to 13 along its foot */
const HIDES = { up: [0.3, 0.6, 0.95], along: 14, seen: 0.9, clear: 1.2, on: 4, stay: 3 };
/** the walls thinned for the floor they hide now */
const hidingSeen = new Set<string>();
/** how many of each wall's places hid floor he sees at its last read, and where the first few lay (x, z) */
const hiddenSeen = new Map<string, string>();

/** For a harness (tools/lab): each wall's count of places that hid floor he sees, at its last read, and a few of them. */
export const seenFloorHidden = (): string => [...hiddenSeen].map(([name, said]) => `${name} ${said}`).join('; ');
/** whether a harness holds the walls whole over the floor he sees, as they stood */
let seenFloorHeld = false;
/** whether a harness lets `hallFront`, `hallBeam`, and `atDoor` thin while standing outside the hall, as they did */
let frontOutsideThinsHeld = false;
/** whether a harness thins portico columns via the sight cone while standing outside on the portico, as it did */
let porticoConeOutsideHeld = false;
/** whether a harness holds the middle doorway bay shut while standing outside in front of the hall */
let doorMiddleOffHeld = false;

/** For a harness (tools/lab): no wall of the hall thinned for the floor he sees behind it. */
export function holdSeenFloorWalls(held: boolean): void {
  seenFloorHeld = held;
}

/** For a harness (tools/lab): let the hall front wall/beam thin for seen floor while standing outside in front of it, as it did. */
export function holdFrontOutsideThins(held: boolean): void {
  frontOutsideThinsHeld = held;
}

/** For a harness (tools/lab): thin portico columns outside via the sight cone even when not hiding the hero, as it did. */
export function holdPorticoConeOutside(held: boolean): void {
  porticoConeOutsideHeld = held;
}

/** For a harness (tools/lab): keep the middle bay above the hall's door solid from outside, as it was. */
export function holdDoorMiddleOff(held: boolean): void {
  doorMiddleOffHeld = held;
}

/** Whether (x, z) lies on the terrace or in the hall, whose floor stands at the terrace's height. */
const onTerrace = (x: number, z: number): boolean =>
  Math.abs(x - TERRACE.x) < Math.max(TERRACE.half, HALL.half) && z < TERRACE.front && z > HALL.wall;

/** Whether `span`, a wall named `name`, hides floor he sees from the camera: the sight through places on it met with
 *  the floor behind (the terrace's, else the village's ground), read off the fog's rays. */
function hidesSeenFloor(name: string, span: WallSpan): boolean {
  const eye = G.camera.position;
  let seen = 0;
  const where: string[] = [];
  for (const up of seenFloorHeld ? [] : HIDES.up) {
    const y = span.foot + (span.top - span.foot) * up;
    if (eye.y <= y + 0.01) continue;
    for (let place = 0; place < HIDES.along; place++) {
      const along = (place + 0.5) / HIDES.along;
      const x = span.fromX + (span.toX - span.fromX) * along, z = span.fromZ + (span.toZ - span.fromZ) * along;
      if (name === 'hallFront' && !frontOutsideThinsHeld && Math.abs(x - TERRACE.x) < HALL.doorHalf
        && y < TERRACE.high + HALL.doorHigh) continue;
      // (on down to the terrace's floor, and where that's past the terrace, to the ground)
      let down = (eye.y - TERRACE.high) / (eye.y - y);
      if (!onTerrace(eye.x + (x - eye.x) * down, eye.z + (z - eye.z) * down)) down = eye.y / (eye.y - y);
      const floorX = eye.x + (x - eye.x) * down, floorZ = eye.z + (z - eye.z) * down;
      if (Math.hypot(floorX - x, floorZ - z) < HIDES.clear) continue;
      if (seenShareAt(floorX, floorZ) < HIDES.seen) continue;
      seen++;
      if (where.length < 4) where.push(`${floorX.toFixed(1)},${floorZ.toFixed(1)}`);
    }
  }
  hiddenSeen.set(name, `${seen} (${where.join(' ')})`);
  const hides = seen >= (hidingSeen.has(name) ? HIDES.stay : HIDES.on);
  if (hides) hidingSeen.add(name);
  else hidingSeen.delete(name);
  return hides;
}

/** how far round him the floor a wall hides counts (m), how many places on that round are read, and how open the cone
 *  through the door must be for it to stand in for the front wall */
const NEAR_HIM = 2.5;
const NEAR_PLACES = 12;
/** how far he must see in through the door for the roof and the beam over the room to go as from inside */
const AT_DOOR_CONE = 0.5;
/** how far each wall is thinned now */
const wallFades = new Map<HallWallKind, number>();

/** Whether the sight from the camera to a place on his floor at (x, z) meets `wall` under its top, the place on his side
 *  of it. */
function wallHidesPlace(wall: HallWallSide, x: number, z: number): boolean {
  const eye = G.camera.position, p = G.player;
  const middle = (wall.outer + wall.inner) / 2;
  const off = (wall.acrossX ? z : x) - middle;
  const eyeOff = (wall.acrossX ? eye.z : eye.x) - middle;
  const hisOff = (wall.acrossX ? p.pos.z : p.pos.x) - middle;
  if (off * eyeOff >= 0 || off * hisOff <= 0) return false;
  const near = Math.abs(eyeOff + middle - wall.outer) < Math.abs(eyeOff + middle - wall.inner) ? wall.outer : wall.inner;
  const along = (near - eyeOff - middle) / (off - eyeOff);
  const floor = p.obj.position.y;
  if (eye.y + (floor - eye.y) * along >= TERRACE.high + HALL.wallHigh) return false;
  const across = wall.acrossX ? eye.x + (x - eye.x) * along : eye.z + (z - eye.z) * along;
  return across > wall.from && across < wall.to;
}

/** Whether `wall` hides him or the floor round him: a wall the camera's past may hide nothing near him, its top under the
 *  sight (from play, "we should not try to make transparent the side which doesn't help see the hero"), and one that
 *  leaves him clear may hide all the floor beside him ("here both should be transparent, but only 1 is"). */
function wallHidesNearHim(wall: HallWallSide): boolean {
  const { x, z } = G.player.pos;
  if (wallHidesPlace(wall, x, z)) return true;
  for (let place = 0; place < NEAR_PLACES; place++) {
    const round = (place / NEAR_PLACES) * Math.PI * 2;
    if (wallHidesPlace(wall, x + Math.sin(round) * NEAR_HIM, z + Math.cos(round) * NEAR_HIM)) return true;
  }
  return false;
}

/** whether a harness has every wall of the hall thin while any does, as they did */
let wallsAllThinHeld = false;

/** For a harness (tools/lab): every wall of the hall thinned while any is, as they were. */
export function holdHallWallsAllThin(held: boolean): void {
  wallsAllThinHeld = held;
}

/** whether a harness holds every wall of the hall whole */
let wallsNoneHeld = false;

/** For a harness (tools/lab): every wall of the hall held whole. */
export function holdHallWallsNone(held: boolean): void {
  wallsNoneHeld = held;
}

/** how far the hall's front wall and roof are thinned now, how far over the hero inside (a share of their pixels), how
 *  fast they go, and the share under which they're whole */
let roofFade = 0, beamFade = 0, columnFade = 0, sightCone = 0, doorFade = 0;
// (over about a second, as an eye takes a change in: "it should fade in/out over 1 sec (all changes to it)"; at 8, a
// third of one, a wall went and came as he stepped across the edge of what it hides)
const CUT_AWAY_GHOST = 0.72, CUT_AWAY_FADE = 3, CUT_AWAY_NONE = 0.01;
/** whether a harness has the fog's eye cross the hall's door's line with him, as it did (`sightEyeZ`) */
let doorLineAtOnce = false;

/** For a harness (tools/lab): the fog's eye crossing the hall's door's line with him, as it did. */
export function holdDoorLineAtOnce(held: boolean): void {
  doorLineAtOnce = held;
}

/** How far either side of the hall's door's line the fog's eye stays on the side he came from (m). Crossing the line, a
 *  portico column's floor read off the ray toward it met the jamb from one side and the open portico from the other, and
 *  every column flipped whole from ghost to solid in one frame, back and forth as he stepped (from play, "moving back and
 *  forth here flickers the columns"; `lab village --only doorLineSteady`). */
const SIGHT_DOOR_HOLD = 0.3;
/** the side of the door's line the fog's eye last stood on */
let eyeInside = false;
function sightEyeZ(x: number, z: number): number {
  const inDoorway = Math.abs(x - TERRACE.x) <= HALL.doorHalf && Math.abs(z - HALL.door) < SIGHT_DOOR_HOLD;
  if (!inDoorway || doorLineAtOnce) {
    eyeInside = z < HALL.door;
    return z;
  }
  return HALL.door + (eyeInside ? -SIGHT_DOOR_HOLD : SIGHT_DOOR_HOLD);
}
/** how far a wall before him thins by the door: at 72% he stood dim behind it, a figure in the dark (the retired `hallWallsOneByOne`) */
const WALL_GHOST = 0.85;
/** how far the hall's walls and columns thin where they hide the floor he sees from above (`hallSightCone`): at the
 *  walls' own ghost the building was all but gone, from play, "I cannot see a corner here, bug ?" */
const SIGHT_GHOST = 0.65;
/** how far the walls thin with him deep in the hall, and how far in from the door that is (m) */
const DEEP_GHOST = 0.93;
const WALL_DEEP = 6;
/** how far the roof thins: all of it, as it lies over all the room before him: thinned as the walls are the room lay
 *  under a dark veil, and at 90% its beams were left as thin stray lines across the frame, a review */
const ROOF_GHOST = 1;
/** how far what stands free in the hall thins, before him and from above (a share of its pixels) */
const COLUMN_GHOST = 0.55;
/** how far the hall's columns thin with him outside it, where they hide him: at the hall's own ghost, a column of the
 *  portico before him from the square left him dim behind it, under half of him shown (`lab village --only
 *  heroBehindProps`), and from over the hall one under the camera stood over him as a dark slab */
const OUTSIDE_GHOST = 0.8;
/** how far the hall's columns thin over the shoulder where one of its room hides him: its near face is its unlit
 *  side, over the room's dark floor, and thinned as the portico's (or as what stands free from above, 0.55, its pale
 *  stone further) a ghost of it read as nothing, from play "column is completely hidden" (`lab village --only
 *  heroBehindProps` reads how much of it still shows) */
const ROOM_COLUMN_GHOST = 0.4;
/** the cone he sees through the hall's door: how far from the door's inner face it's open whole and shut (m, out from it),
 *  from how far in it's shut and open whole, what share of what hides it is thinned, and how far in from the door the
 *  floor he must see through it lies (m, down its middle). Open while he sees in, as far out as the dais's heroes stand
 *  for him: shut from 4 m out, a step down the stair saw nothing of the room from above, where over the shoulder he
 *  saw in, from play "when player is down even one stair, then in top down he cannot see into the hall" */
const DOOR_CONE = { near: HALL_SEEN - 1.5, far: HALL_SEEN, inFrom: -0.5, in: -0.1, floorIn: [0.5, 1.5, 3] };
const _door = new Box3(), _frustum = new Frustum(), _viewProj = new Mat4();
const _look = new Vec3();
/** the heights on him the camera's line runs to (m), and the points read along each */
const HIDDEN_AT = [0.3, 1.1, 1.8];
const HIDDEN_STEPS = 24;

/** Whether the hall stands between the camera and him. */
function hallHidesHim(): boolean {
  const cam = G.camera.position, p = G.player;
  const dx = p.pos.x - cam.x, dz = p.pos.z - cam.z;
  for (const up of HIDDEN_AT) {
    const y = p.obj.position.y + up;
    // (short of him: he isn't before himself, and stood in its bulk's edge beside it, it hides nothing)
    for (let step = 1; step < HIDDEN_STEPS; step++) {
      const along = step / HIDDEN_STEPS;
      if (inHallsBulk(cam.x + dx * along, cam.y + (y - cam.y) * along, cam.z + dz * along)) return true;
    }
  }
  return false;
}

/** Whether the camera stands inside the hall's walls, or over the portico before them looking in (over the shoulder
 *  its front wall is away, and before it lies the terrace, bare). */
function cameraInHall(): boolean {
  const { x, z } = G.camera.position;
  return Math.abs(x - TERRACE.x) < HALL.half && z > HALL.wall && z < HALL.door + PORTICO_DEEP;
}

/** Whether the hall's doorway is in the camera's view: from the portico, whether it looks out of the hall at all
 *  (looking in, all before it is the terrace's bare stone and the hall; the doorway's box lay before it, and the
 *  grass's 750k triangles were drawn for nothing). */
function doorInView(): boolean {
  const cam = G.camera;
  if (cam.position.z > HALL.door) return cam.getWorldDirection(_look).z > -0.3;
  return doorwayOnScreen();
}

/** Whether the camera's view takes in the hall's doorway. */
function doorwayOnScreen(): boolean {
  const cam = G.camera, y0 = TERRACE.high;
  // (wider and deeper than the doorway: the camera's matrices are the last frame's, and turning to it the grass came late)
  // (and reaching out of the doorway, not into the hall: reaching in, a camera within its depth always saw it)
  _door.min.set(TERRACE.x - HALL.doorHalf - 1, y0, HALL.door);
  _door.max.set(TERRACE.x + HALL.doorHalf + 1, y0 + HALL.doorHigh, HALL.door + 1);
  _frustum.setFromProjectionMatrix(_viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  return _frustum.intersectsBox(_door);
}

/** the pool's lights held for the lamps, the lamps' colour, and whether their places are set */
let lampLights: LightSlot[] = [];
const LAMP_COLOR = new Color(LAMPLIGHT.color);
let lampsPlaced = false;

/** Every lamp in the list's order: the street lamps, the hall's torches (its dais's two first), the torches either
 *  side of its door. */
function allLamps(): Vec3[] {
  const village = G.arena.village;
  return [...village.lanterns, ...village.hallTorches, ...village.porchTorches];
}

/** Whether lamp `i` lights the hall's inside (its torches) or all round it (the street lamps, the door's torches). */
function lampInside(i: number): boolean {
  const village = G.arena.village, n = village.lanterns.length;
  return i >= n && i < n + village.hallTorches.length;
}

/** how fast a torch's light follows its fire's flicker (a second), and its max relative step per second so a sudden
 *  flame puff never jumps a lamp past `lampsSteady`'s 1%/frame limit while still swinging ~20%+ over 2 s for
 *  `hallTorchesBurn` (from play, "lamps have high frequency flicker, I dont want that") */
const TORCH_EASE = 6;
const TORCH_MAX_RATE = 0.45; // 0.75% per 60 Hz frame
/** each torch's light now, as a share of it at rest, eased toward its fire's flicker */
const torchGlow: number[] = [];

/** Each torch's light eased toward its fire's flicker over `dt` (s). */
function easeTorches(dt: number): void {
  const flickers = G.arena.village.torchFlickers;
  const maxShare = TORCH_MAX_RATE * Math.max(dt, 1 / 60);
  for (let k = 0; k < flickers.length; k++) {
    const prev = torchGlow[k] ?? 1;
    const damped = Maths.damp(prev, flickers[k].intensity, TORCH_EASE, dt);
    const maxStep = prev * maxShare;
    torchGlow[k] = prev + Math.max(-maxStep, Math.min(maxStep, damped - prev));
  }
}

/** Lamp `i`'s light (in `allLamps`' order): its intensity now (a torch's at rest, `rest`) and its reach (m). */
function lampLight(i: number, rest = false): { intensity: number; reach: number } {
  const village = G.arena.village, n = village.lanterns.length;
  if (i < n) return { intensity: LAMPLIGHT.intensity * village.night, reach: LAMPLIGHT.distance };
  if (i < n + TORCHLIGHT.dais) return { intensity: TORCHLIGHT.daisIntensity, reach: TORCHLIGHT.daisDistance };
  // (a torch's light swells with its fire's puffs: steady, the hall's torches were "completely broken and static")
  const flicker = rest ? 1 : torchGlow[i - n - TORCHLIGHT.dais] ?? 1;
  if (lampInside(i)) return { intensity: TORCHLIGHT.intensity * flicker, reach: TORCHLIGHT.distance };
  return { intensity: TORCHLIGHT.porchIntensity * flicker, reach: TORCHLIGHT.distance };
}

/** Every lamp (the street lamps' and the hall's torches') placed in the lit shaders' list, the hall's inside its
 *  shelter: the torches light it alone, the street lamps all but it. Returns their places. */
function placeTheLamps(): LampPlace[] {
  const shelter: [number, number, number, number] = [TERRACE.x - HALL.inHalf, HALL.wall, TERRACE.x + HALL.inHalf, HALL.inFront];
  // (a street lamp's fullest is the night's, a torch's in the hall its own; the door's torches, steady among the
  // street lamps on their side of the hall's walls, say none)
  const street = G.arena.village.lanterns.length;
  const fullest = (i: number): [number, number, number] | undefined => {
    const by = i < street ? LAMPLIGHT.intensity : lampInside(i) ? lampLight(i, true).intensity : 0;
    return by > 0 ? [LAMP_COLOR.r * by, LAMP_COLOR.g * by, LAMP_COLOR.b * by] : undefined;
  };
  const places = allLamps().map((at, i) => ({
    at: at.clone().setY(at.y - LAMPLIGHT.below), reach: lampLight(i).reach, inside: lampInside(i), full: fullest(i),
  }));
  placeLamps(shelter, places);
  return places;
}

/** The village's lamps placed in the lit shaders' list and their shadows of what stands still drawn, as the boot
 *  builds the world (`world/lampAtlas.ts`: a program of its own, compiled there and not at the first frame). */
export function prepareLamps(renderer: unknown, village: Node): void {
  bakeLampShadows(renderer, village, placeTheLamps());
  lampsPlaced = true;
}

/**
 * Every lamp lit while the village is shown (none while the hall's room or a run is) by the lit shaders' lamps
 * (`core/lamps.ts`: its light at any distance, as a point light there lights): the street lamps by night, the hall's
 * torches always, each on its side of the hall's walls (switched over at its door, the street lamps went out as the
 * hero walked in, "lights turn off when I enter the hall"). Lit by the pool's lights at the three nearest the hero and
 * drawn as painted pools elsewhere, each lamp turned into lit ground as he walked up ("it looks lame"). No lamp's
 * shadow is cast by a pooled light: the lights held for that (`lampLights`) stay dark.
 */
function lightLamps(dt: number): void {
  if (!lampsPlaced) {
    placeTheLamps();
    lampsPlaced = true;
  }
  const shown = G.mode === 'menu' && G.arena.place === 'village' && !G.arena.hallShown && !G.arena.room;
  if (!shown) {
    for (const s of lampLights) release(s);
    lampLights = [];
    lampsOut();
    return;
  }
  if (!lampLights.length) {
    lampLights = Array.from({ length: LAMP_SHADOWS }, () => flash({ ...LAMPLIGHT, intensity: 0, life: 1, hold: Infinity }));
  }
  // (each lamp by the list: no lamp's shadow is cast by a pooled light, the engine draws the lamps' own)
  const all = allLamps();
  easeTorches(dt);
  for (let i = 0; i < all.length; i++) lightLamp(i, LAMP_COLOR, lampLight(i).intensity);
  for (const slot of lampLights) {
    slot.peak = 0;
    slot.light.distance = LAMPLIGHT.distance * lampReachBy();
    slot.light.decay = 2 + LAMP_SOFT;
  }
}

/**
 * The lamps' casting lights off for a draw of another place (a warm-up's), returning their undoing. By night, a biome
 * drawn to warm it with its own two beside these made every lit program for four inside that one draw, the page held up
 * 38 s on a cold cache ("when using a portal to the main game, it hangs"; `lab village --cold --only portalAtNight`).
 * Their shadows and shares are left as they are: this draw alone doesn't see them.
 */
export function lampsLetGo(): () => void {
  const casting = lampLights.map((slot) => slot.light).filter((light) => light.castShadow);
  for (const light of casting) light.castShadow = false;
  return () => {
    for (const light of casting) light.castShadow = true;
  };
}

/** Each object's name painted with what it says now: its name, or near it what using it does and how (E: on touch
 *  the one near has none, `named`). */
function syncLabels(): void {
  for (const o of OBJECTS) {
    const l = labels.get(o.id)!;
    // (a house's door says which house: from play, "the prompt should say the house's name")
    const verb = o.use === 'enter' ? `${o.verb}: ${o.name}` : o.verb;
    const holds = o === near && usedByHolding(o);
    const fill = holds ? Math.round((heldOn === o ? holdShare() : 0) * HOLD_STEPS) / HOLD_STEPS : -1;
    const says = o === near ? `${verb}|${fill}` : o.name;
    if (says === l.says) continue;
    l.says = says;
    const look = { face: 'display', size: 14, weight: 700, spacing: 0.5 } as const;
    l.label.show(o === near ? promptArt('E', verb, { ...look, color: '#ffe7b0' }, holds ? fill : undefined)
      : textArt(says, { ...look, color: '#e8dcc8', shadows: OUTLINE }));
  }
}

/** What `o`'s name over it says now, and whether it shows (the lab: a house's door names its house). */
export function labelSays(o: VillageObject): { says: string; shown: boolean } {
  const l = labels.get(o.id)!;
  return { says: l.says.split('|')[0], shown: l.label.shown };
}

/** The object `o`'s screen point of its name (the lab). */
export function labelPoint(o: VillageObject): Vec3 {
  return _to.set(o.at[0], floorAt(o) + o.label, o.at[1]);
}
