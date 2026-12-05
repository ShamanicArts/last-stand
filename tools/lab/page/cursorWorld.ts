// `lab cursor --parts world`: the cursor Alt holds over mouse look, on the village's objects as the mouse is from above
// (from play, in Odo's shop over the shoulder: "holding Alt should work and possible to click on nearby items...
// currently does not work (3rd or 1st person)"). In each close view the hero stands in Odo's shop a few strides from
// his counter, the pointer locked for mouse look; Alt held, the mouse moved onto the counter must name it (the object
// pointed, the drawn cursor lit as the page's hand is over what takes a click), and its click must not attack and must
// walk him there and open the trade, as a click from above does. Then, Alt held over the bare floor: nothing named,
// the cursor not lit, and its click walks him nowhere, opens nothing and doesn't attack. With the canary Ctrl is held
// instead, a key that frees nothing: the counter never named, its click an attack.
import { Vec3 } from './sceneApi.ts';
import type { Lab, PagePoint, Pictured, Report } from './lab';
import type { ViewMode } from '../../../src/core/renderer';
import { G } from '../../../src/state';
import { input } from '../../../src/core/input';
import { viewMode } from '../../../src/core/renderer';
import { groundHeight } from '../../../src/world/ground';
import * as village from '../../../src/game/village';
import { closedFrom, villageObject } from '../../../src/game/village';
import { enterRoom } from '../../../src/game/rooms';
import { merchantOpen, showMerchant } from '../../../src/ui/screens/merchant/merchant';
import { pressHeld } from './holdPress';
import { hopsTo, takeLock } from './cursor';

/** A key held for the cursor: its code as the keyboard sends it, the game's name for it, and the player's. */
export interface WorldHeld {
  code: string;
  name: string;
  label: string;
}

/** the frames a stand or a press settles for */
const SETTLE = 10;
/** the most frames his walk to the counter and its use may take */
const WALK_FRAMES = 600;
/** the frames watched after the floor's click for anything it began */
const AFTER_FLOOR = 60;
/** the V presses that may reach a view, and the frames after each */
const VIEW_PRESSES = 4;
/** the most frames the camera's glide into a view may take, and the move a frame (m) under which it has settled */
const GLIDE_FRAMES = 300;
const GLIDE_STILL = 0.001;
/** where he stands in the shop, off the counter by more than its reach (m: x, and z past the counter's stand) */
const STAND_ASIDE = -1.2;
const STAND_BACK = 2.8;
/** how high on the counter's column the cursor points (m over its floor), and the floor's spot: how far ahead of him
 *  and to his side (m) */
const COUNTER_HIGH = 0.6;
const FLOOR_AHEAD = 3.2;
const FLOOR_SIDE = 1.6;

/** One close view's round in the shop. */
interface WorldRound {
  /** over the counter: what's pointed, and whether the drawn cursor is lit */
  counterPointed: string;
  counterLit: boolean;
  /** its click: an attack, the trade opened (after his walk there) and how many frames it took */
  counterAttacked: boolean;
  traded: boolean;
  tradeFrames: number;
  /** over the bare floor: what's pointed, the cursor lit; its click: an attack, a walk, the trade opened */
  floorPointed: string;
  floorLit: boolean;
  floorAttacked: boolean;
  floorWalked: boolean;
  floorTraded: boolean;
  moments: Pictured[];
}

const yes = (value: boolean): string => (value ? 'yes' : 'no');

/** the village's read of what the pointer is on, where the commit has it (an A/B's older side has none: nothing is
 *  named under Alt there) */
type Pointing = { objectPointedNow?: () => { id: string } | null };
const pointedId = (): string => (village as Pointing).objectPointedNow?.()?.id ?? 'none';

/** The page point of a world point as the game's camera shows it. */
function onScreen(point: Vec3, what: string): PagePoint {
  const ndc = point.clone().project(G.camera);
  const at = { x: Math.round((ndc.x + 1) / 2 * innerWidth), y: Math.round((1 - ndc.y) / 2 * innerHeight) };
  const inside = ndc.z < 1 && at.x > 0 && at.y > 0 && at.x < innerWidth - 1 && at.y < innerHeight - 1;
  if (!inside) throw new Error(`lab: cursor: ${what} is off the screen (${at.x}, ${at.y}), ${viewMode()} view`);
  return at;
}

/** Whether the cursor the game draws is shown lit (its art the hand's). */
function cursorLit(): boolean {
  const cursor = document.getElementById('alt-cursor');
  return !!cursor?.checkVisibility() && cursor.classList.contains('lit');
}

/** The run left for the village by the pause menu's Abandon run, if a run is under way. */
export async function intoVillage(lab: Lab): Promise<void> {
  if (G.mode === 'menu') return;
  await lab.step(1, () => ({ keys: ['escape'] }));
  const abandon = document.getElementById('btn-abandon');
  if (!abandon) throw new Error('lab: cursor: no pause menu to leave the run by');
  await pressHeld(abandon);
  await lab.until(() => G.mode === 'menu' && G.arena.place === 'village', 600, 'the run never gave way to the village');
  await lab.step(SETTLE, () => ({ keys: [] }));
}

/** `view` reached by V, as the player reaches it. */
export async function toView(lab: Lab, view: ViewMode): Promise<void> {
  for (let press = 0; press < VIEW_PRESSES && viewMode() !== view; press++) {
    await lab.step(1, () => ({ keys: ['v'] }));
    await lab.step(2, () => ({ keys: [] }));
  }
  if (viewMode() !== view) throw new Error(`lab: cursor: the shop never took the ${view} view`);
  await cameraSettled(lab, view);
}

/** The camera's glide into `view` waited out: V eases it there over many frames, and what's on screen till then is
 *  neither view (a picture of "first" showed his back from 2.6 m). */
async function cameraSettled(lab: Lab, view: ViewMode): Promise<void> {
  const last = G.camera.position.clone();
  const settled = (): boolean => {
    const moved = G.camera.position.distanceTo(last);
    last.copy(G.camera.position);
    return moved < GLIDE_STILL;
  };
  await lab.until(settled, GLIDE_FRAMES, `the camera never settled in the ${view} view`, () => ({ keys: [] }));
}

/** The hero stood in Odo's shop off his counter, facing it, still. */
async function standInShop(lab: Lab): Promise<void> {
  if (G.arena.room !== 'merchant') {
    enterRoom('merchant');
    await lab.until(() => G.arena.room === 'merchant', 600, 'the shop never opened');
  }
  const counter = villageObject('shopCounter')!;
  const x = counter.stand[0] + STAND_ASIDE;
  const z = counter.stand[1] + STAND_BACK;
  const facing = Math.atan2(counter.at[0] - x, counter.at[1] - z);
  G.player.walkTo = null;
  G.player.place(new Vec3(x, groundHeight(x, z), z), facing);
  await lab.step(SETTLE, () => ({ keys: [] }));
}

/** A spot of the shop's bare floor in front of him, beside the way to the counter. */
function floorSpot(): Vec3 {
  const p = G.player.pos;
  const facing = Math.atan2(G.camera.getWorldDirection(new Vec3()).x, G.camera.getWorldDirection(new Vec3()).z);
  const x = p.x + Math.sin(facing) * FLOOR_AHEAD - Math.cos(facing) * FLOOR_SIDE;
  const z = p.z + Math.cos(facing) * FLOOR_AHEAD + Math.sin(facing) * FLOOR_SIDE;
  return new Vec3(x, groundHeight(x, z) + 0.02, z);
}

/** The window's middle, where the crosshair is and the drawn cursor starts (whole px, as the mouse moves). */
export const middleOfWindow = (): PagePoint => ({ x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) });

/** `held` pressed and kept down through every frame, a picture's too (a picture's own frames hold no keys: the game
 *  read Alt let go, and the cursor came back at the crosshair). */
export async function holdDown(lab: Lab, held: WorldHeld): Promise<void> {
  await lab.keyDown(held.code);
  lab.keysHeld.add(held.name);
  await lab.step(1, () => ({ keys: [held.name] }));
}

/** `held` let go. */
export async function letGo(lab: Lab, held: WorldHeld): Promise<void> {
  lab.keysHeld.delete(held.name);
  await lab.keyUp(held.code);
}

/** The cursor moved with `held` down from the window's middle onto `to`, in hops, a frame after each. */
export async function moveHeld(lab: Lab, held: WorldHeld, to: PagePoint, from = middleOfWindow()): Promise<void> {
  for (const hop of hopsTo(from, to)) {
    await lab.mouseTo(hop);
    await lab.step(1, () => ({ keys: [held.name] }));
  }
  await lab.step(2, () => ({ keys: [held.name] }));
}

/** One close view's round in the shop, `held` held for the cursor. */
async function shopRound(lab: Lab, view: ViewMode, held: WorldHeld): Promise<WorldRound> {
  const counter = villageObject('shopCounter')!;
  const moments: Pictured[] = [];
  // (the counter: named, lit, clicked)
  await standInShop(lab);
  await toView(lab, view);
  await takeLock(lab);
  await holdDown(lab, held);
  const counterAt = onScreen(new Vec3(counter.at[0], groundHeight(counter.at[0], counter.at[1]) + COUNTER_HIGH,
    counter.at[1]), "Odo's counter");
  await moveHeld(lab, held, counterAt);
  const counterPointed = pointedId();
  const counterLit = cursorLit();
  moments.push(await lab.screen(`${view}: ${held.label} held over Odo's counter`));
  await lab.click(counterAt);
  const counterAttacked = input.pressed.has('mouse0');
  // (back to the middle, held, so the next hold's cursor starts where the mouse is)
  await moveHeld(lab, held, middleOfWindow(), counterAt);
  await letGo(lab, held);
  let tradeFrames = 0;
  while (!merchantOpen() && tradeFrames < WALK_FRAMES) {
    await lab.step(1, () => ({ keys: [] }));
    tradeFrames++;
  }
  const traded = merchantOpen();
  if (traded) {
    showMerchant(false);
    closedFrom(counter);
  }
  // (the bare floor: nothing named, its click nothing)
  await standInShop(lab);
  await takeLock(lab);
  await holdDown(lab, held);
  const floorAt = onScreen(floorSpot(), "the shop's floor");
  await moveHeld(lab, held, floorAt);
  const floorPointed = pointedId();
  const floorLit = cursorLit();
  moments.push(await lab.screen(`${view}: ${held.label} held over the shop's floor`));
  await lab.click(floorAt);
  const floorAttacked = input.pressed.has('mouse0');
  const floorWalked = G.player.walkTo !== null;
  await moveHeld(lab, held, middleOfWindow(), floorAt);
  await letGo(lab, held);
  await lab.step(AFTER_FLOOR, () => ({ keys: [] }));
  const floorTraded = merchantOpen();
  if (floorTraded) showMerchant(false);
  return {
    counterPointed, counterLit, counterAttacked, traded, tradeFrames, floorPointed, floorLit, floorAttacked,
    floorWalked, floorTraded, moments,
  };
}

/** A round's lines for the report, and its problems. */
function judged(view: ViewMode, held: WorldHeld, found: WorldRound): { lines: string[]; problems: string[] } {
  const problems: string[] = [];
  const problem = (wrong: boolean, what: string) => {
    if (wrong) problems.push(`${view}: ${what}`);
  };
  problem(found.counterPointed !== 'shopCounter', `${held.label} held over Odo's counter named `
    + `${found.counterPointed}, not his counter`);
  problem(!found.counterLit, `the cursor over Odo's counter isn't lit`);
  problem(found.counterAttacked, 'the click on Odo\'s counter attacked');
  problem(!found.traded, `the click on Odo's counter never opened the trade (${WALK_FRAMES} frames)`);
  problem(found.floorPointed !== 'none', `the cursor over the bare floor named ${found.floorPointed}`);
  problem(found.floorLit, 'the cursor over the bare floor is lit');
  problem(found.floorAttacked, 'the click on the bare floor attacked');
  problem(found.floorWalked, 'the click on the bare floor walked him');
  problem(found.floorTraded, 'the click on the bare floor opened the trade');
  const lines = [
    `shop, ${view}`,
    `  over Odo's counter: named ${found.counterPointed}, the cursor lit ${yes(found.counterLit)}`,
    `  its click: attacked ${yes(found.counterAttacked)}, the trade opened ${yes(found.traded)}`
      + `${found.traded ? ` after ${found.tradeFrames} frames` : ''}`,
    `  over the bare floor: named ${found.floorPointed}, the cursor lit ${yes(found.floorLit)}`,
    `  its click: attacked ${yes(found.floorAttacked)}, walked ${yes(found.floorWalked)}, `
      + `the trade opened ${yes(found.floorTraded)}`,
  ];
  return { lines, problems };
}

/** The world part's report: each close view's round in Odo's shop, `held` held for the cursor. */
export async function worldPart(lab: Lab, views: ViewMode[], held: WorldHeld): Promise<Report> {
  const lines: string[] = [];
  const problems: string[] = [];
  const moments: Pictured[] = [];
  await intoVillage(lab);
  for (const view of views) {
    const played = await shopRound(lab, view, held);
    const found = judged(view, held, played);
    lines.push(...found.lines);
    moments.push(...played.moments);
    problems.push(...found.problems);
  }
  // (out of the lock, top-down: the game lets go of it itself)
  await toView(lab, 'top');
  lab.pointerLock(false);
  return { text: lines.join('\n'), problems, moments };
}
