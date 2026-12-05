// Items on the lobby floor. Gear thrown out of the stash lands here instead of vanishing, so it can be
// picked up again (click its name) or, in co-op, by a partner. Whatever is left there is lost when a run
// starts. In co-op every game shows every drop, and the host says who got one first (net/session).
import {
  Color, DynamicDrawUsage, Euler, Geometry, InstancedMesh, Mat4, mergeGeometries, Node, Quat, Raycaster,
  UnlitMaterial, Vec2, Vec3,
} from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { G } from '../state';
import { additive } from '../core/materials';
import { radialDecal } from '../core/textures';
import { sfx } from '../core/audio';
import { ARENA, RUN } from '../data/balance';
import { CLASSES } from '../data/classes/index';
import { basesFor, itemPower, newItemId, rarityIndex, rarityOf } from '../loot/items';
import { groundHeight } from '../world/ground';
import { resolveWorld } from '../world/collision';
import { project, floatText, onLayout } from '../ui/floaters';
import { hideTooltip, itemTooltip, itemTooltipHTML, showTooltipAt, showTooltipClear, type TooltipContent } from '../ui/tooltip';
import { input, overPanels } from '../core/input';
import { pointOf } from '../ui/altCursor';
import { readCookie, writeCookie } from '../core/cookies';
import { itemIconImage } from '../ui/itemIcons';
import { Label, ORDER, labelAt, type LabelArt } from '../ui/overlay/layer';
import { drawText, measure, OUTLINE, roundRect, svgImage, type Measured, type TextStyle } from '../ui/overlay/paint';
import { uiScales } from '../ui/scale';
import type { Item, RarityId } from '../types';
import { hallOpen } from './hall';
import { emit } from '../events';

/** The floor is on show: in the lobby, and not while the hall of heroes stands in its place (a Greataxe thrown there
 *  showed its shaft and name among the heroes). */
const floorShown = (): boolean => G.mode === 'menu' && !hallOpen();

/** A drop as the games tell each other about it: the item, where it lies and where it was thrown from. */
export interface GroundDrop {
  id: string; item: Item; x: number; z: number; fx: number; fz: number;
  /** seconds left before it's lost (`LASTS` as it's thrown): told with it, so a game joining counts what's left */
  left?: number;
}

/** How a drop reaches the other games (set by net/session while in a room). */
export interface GroundNet {
  /** tell the others about a drop */
  dropped(d: GroundDrop): void;
  /** a guest asks the host for a drop (true); solo or on the host there's nobody to ask (false) */
  ask(id: string): boolean;
  /** the local player took a drop: the others remove it */
  taken(id: string): void;
}

/** metres: the farthest an item is thrown (dragged farther, it lands this far out that way) */
const THROW_MAX = 9;
/** seconds in the air */
const TOSS = 0.55;
/** a guest's request to the host: tried again after this long without an answer */
const ASK_AGAIN = 2;
/** drops the floor's meshes have room for at first (they double when it fills) */
const ROOM = 32;
/** seconds a drop lies on the floor before it's lost, its time left shown on its name (#736: "Any items that remain
 *  uncollected for 2 minutes should automatically despawn. A small countdown timer should be displayed") */
export const LASTS = 120;
/** the lab's canary (`lab ui --states floorDespawn --canary`): the drops' time held, none ever lost */
let clockHeld = false;
export function holdFloorClock(held: boolean): void { clockHeld = held; }

/** Ground item tags: shown over each drop, or hidden until hovered (pause menu's Settings, kept in a cookie). */
const TAGS_COOKIE = 'last-stand-floor-tags';
const tagsKept = typeof document === 'undefined' ? null : readCookie(TAGS_COOKIE);
let tagsOn = tagsKept !== 'off';
export const floorTags = (): boolean => tagsOn;
export function setFloorTags(on: boolean, persist = true): void {
  tagsOn = on;
  if (persist && typeof document !== 'undefined') writeCookie(TAGS_COOKIE, on ? 'on' : 'off');
}

/** more than this many drops on show at once: one `N items` plate instead, expanded by a click (#997) */
const COLLAPSE_AT = 5;
/** an expanded pile folds back up past this far from it (m) */
const COLLAPSE_AWAY_M = 5;
/** the pile: collapsed (its plate alone), or expanded whole (`all`: every tag, the plate gone), and the rarities
 *  opened from its plate while collapsed (their tags over it, the plate kept; from review, "If it was expanded for a
 *  rarity, then it stays, but no overlap. And possible to open two rarities at the same time") */
let expanded: null | 'all' = null;
const opened = new Set<RarityId>();
/** how near the pointer a drop's spot counts as hovering it when its tag isn't drawn (css px) */
const HOVER_PX = 30;
/** each candidate's place on the screen as last laid out (css px), for hovering what isn't drawn */
const screenAt = new Map<string, { x: number; y: number }>();
/** the pile's plate (`N items`, its rarities, its best power), and its last paint (repainted as they change) */
let plateLabel: Label | null = null;
let plateKey = '';
/** the plate's clickable rarity counts, each in px of its art from its top left */
let plateSpans: PlateSpan[] = [];
/** the lab's canaries (`lab ui --states floorCrowd --canary`): an opened rarity's tags laid with no heed of the plate,
 *  and a folded pile's unshown items hovered (their cards over the plate), as #1022's earlier rounds had them */
export const FLOOR_PLANTS = { tagsOnPlate: false, hoverFolded: false };

interface Drop extends GroundDrop {
  /** its name over it, with its icon, in its rarity's colour (pickable: a click, or a tap and another) */
  label: Label;
  /** age (s): the toss, then the beam growing */
  t: number;
  /** when a guest last asked the host for it */
  asked: number;
  /** the canvas's pixels per px of its label its icon was made for (`iconRatio`) */
  ratio: number;
  /** seconds left before it's lost, and the whole second its label last showed */
  left: number;
  shownSecond: number;
}

const drops = new Map<string, Drop>();
let net: GroundNet | null = null;
let picked: (item: Item) => boolean = () => false;
/** drop ids: unique between games (a page tag) and within one */
const TAG = Math.random().toString(36).slice(2, 7);
let seq = 0;

/** A drop's pieces: the shard, the glow on the floor under it, the soft shaft of light (two crossed cards), and the
 *  landing ring shown while dragging an item onto the floor. */
type Part = 'shard' | 'glow' | 'beam' | 'ring';
const PARTS: Part[] = ['shard', 'glow', 'beam', 'ring'];
/** warm-up samples: `ring` shares `shard`'s material and vertex layout, so no extra pipeline is compiled */
const SAMPLE_PARTS: Part[] = ['shard', 'glow', 'beam'];
/** beads tracing the throw arc while dragging an item over the floor */
const ARC_DOTS = 5;

/** World-space landing preview shown while dragging an item over the open game field. */
interface DropPreview {
  item: Item;
  rawX: number;
  rawZ: number;
  x: number;
  z: number;
  t: number;
}
let preview: DropPreview | null = null;

/**
 * Every drop on the floor is drawn at once, one instanced mesh a piece, each drop coloured by its rarity. As meshes
 * of its own, each drop cost 8 draw calls (additive and double-sided, each piece was drawn twice), and 120 drops
 * added 10 to 14 ms to a frame; their light adds up in any order, so one pass a piece draws the same picture.
 */
let looks: { geo: Record<Part, Geometry>; mat: Record<Part, UnlitMaterial> } | null = null;
let meshes: Record<Part, InstancedMesh> | null = null;
/** the drops' colours are written again (one came or went, or the drag preview changed) */
let recolour = false;

/** `pick` puts a picked-up item in the stash; false when there's no room. */
export function initGround(pick: (item: Item) => boolean): void {
  picked = pick;
  bindPicking();
  onLayout(placeLabels);
}
export function setGroundNet(n: GroundNet | null): void { net = n; }

// the pieces' shapes and materials (white, all additive: the effects' own shader programs, coloured per drop)
function looksFor() {
  if (looks) return looks;
  const card = shapes.plane(1, 1);
  const geo = {
    shard: shapes.octahedron(0.09, 0).scale(1, 1.8, 1),
    glow: shapes.plane(1, 1).rotateX(-Math.PI / 2),
    beam: mergeGeometries([card, card.clone().rotateY(Math.PI / 2)])!,
    ring: shapes.ring(0.34, 0.44, 28).rotateX(-Math.PI / 2),
  };
  const soft = radialDecal('rgba(255,255,255,1)', 'rgba(255,255,255,0)', false);
  const shardMat = additive(0xffffff, 2.2);
  const mat = { shard: shardMat, glow: additive(0xffffff, 1, 0.55), beam: additive(0xffffff, 0.9, 0.5), ring: shardMat };
  mat.beam.map = mat.glow.map = soft;
  for (const m of [mat.shard, mat.glow, mat.beam]) m.forceSinglePass = true;
  looks = { geo, mat };
  return looks;
}

/** A piece's instanced mesh with room for `room` drops, each coloured on its own. */
function instanced(part: Part, room: number): InstancedMesh {
  const { geo, mat } = looksFor();
  const mesh = new InstancedMesh(geo[part], mat[part], room);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.setColorAt(0, new Color());
  // (the drops move every frame: drawn whatever the view rather than bounded afresh each time)
  mesh.frustumCulled = false;
  return mesh;
}

/** The pieces' meshes, with room for `count` drops (made afresh, twice as roomy, when they run out of it). */
function meshesFor(count: number): Record<Part, InstancedMesh> {
  if (meshes && count <= meshes.shard.instanceMatrix.count) return meshes;
  let room = meshes?.shard.instanceMatrix.count ?? ROOM;
  while (room < count) room *= 2;
  for (const part of PARTS) {
    if (!meshes) break;
    G.scene.remove(meshes[part]);
    meshes[part].dispose();
  }
  meshes = {
    shard: instanced('shard', room),
    glow: instanced('glow', room),
    beam: instanced('beam', room),
    ring: instanced('ring', 1),
  };
  for (const part of PARTS) G.scene.add(meshes[part]);
  recolour = true;
  return meshes;
}

/** Sample meshes for the load-time shader warm-up. */
export function groundSamples(): Node[] {
  return SAMPLE_PARTS.map((part) => instanced(part, 1));
}

/** The classes that can use an item (its base is one of theirs). */
const usersOf = (it: Item) => Object.values(CLASSES).filter((c) => basesFor(it.slot, c).includes(it.base));

const wallFrom = new Vec3(), wallTo = new Vec3();
const wallHit = { point: new Vec3(), normal: new Vec3(), t: 0, stone: false, name: '' };
const DROP_CLEAR = 0.35;
const DROP_RING = 0.75;

/** Keep a throw landing clear of walls between the hero and the target, static obstacles, and arena bounds. */
function clampDrop(px: number, pz: number, x: number, z: number): { x: number; z: number } {
  const r = Math.hypot(x, z), max = ARENA.radius - 1;
  if (r > max) { x *= max / r; z *= max / r; }
  if (G.arena && !G.arena.hallShown) {
    wallFrom.set(px, groundHeight(px, pz) + 0.9, pz);
    wallTo.set(x, groundHeight(x, z) + 0.5, z);
    if (G.arena.wall.cast(wallFrom, wallTo, wallHit)) {
      const dist = Math.hypot(x - px, z - pz);
      const stop = Math.max(0.8, wallHit.t * dist - 0.45);
      if (dist > 1e-4) {
        x = px + ((x - px) / dist) * stop;
        z = pz + ((z - pz) / dist) * stop;
      }
    }
    const pt = { x, z };
    resolveWorld(pt, DROP_CLEAR);
    x = pt.x; z = pt.z;
  }
  return { x, z };
}

const dropFree = (x: number, z: number): boolean => ![...drops.values()].some((d) => Math.hypot(d.x - x, d.z - z) < 0.7);

/** Deterministic landing spot for a dragged throw toward `at` (shared by `previewDrop` and `throwItem` so the
 *  preview ghost marks the exact spot where releasing the mouse lands the item). */
function dropSpot(at: { x: number; z: number }): { x: number; z: number } {
  const p = G.player;
  const dx = at.x - p.pos.x, dz = at.z - p.pos.z, dist = Math.hypot(dx, dz);
  const f = dist > 1e-4 ? Math.atan2(dx, dz) : p.facing;
  const reach = Math.min(THROW_MAX, Math.max(1.5, dist));
  const base = clampDrop(p.pos.x, p.pos.z, p.pos.x + Math.sin(f) * reach, p.pos.z + Math.cos(f) * reach);
  if (dropFree(base.x, base.z)) return base;
  for (let i = 0; i < 8; i++) {
    const a = f + (i * Math.PI) / 4;
    const cand = clampDrop(p.pos.x, p.pos.z, base.x + Math.sin(a) * DROP_RING, base.z + Math.cos(a) * DROP_RING);
    if (dropFree(cand.x, cand.z)) return cand;
  }
  return base;
}

/** Throw an item from the local player's stash onto the floor, towards `at` (dragged) or a couple of metres ahead. */
export function throwItem(item: Item, at?: { x: number; z: number }): void {
  const p = G.player;
  let spot: { x: number; z: number };
  if (at) {
    spot = dropSpot(at);
  } else {
    const sx = Math.sin(p.facing), sz = Math.cos(p.facing);
    spot = clampDrop(p.pos.x, p.pos.z, p.pos.x + sx * 2.4, p.pos.z + sz * 2.4);
    for (let i = 0; i < 8; i++) {
      const ahead = 2.4 + Math.random() * 0.8;
      const side = (Math.random() - 0.5) * 1.6;
      spot = clampDrop(p.pos.x, p.pos.z, p.pos.x + sx * ahead + sz * side, p.pos.z + sz * ahead - sx * side);
      if (dropFree(spot.x, spot.z)) break;
    }
  }
  const d: GroundDrop = { id: `${TAG}.${seq++}`, item, x: spot.x, z: spot.z, fx: p.pos.x, fz: p.pos.z, left: LASTS };
  addDrop(d);
  net?.dropped(d);
  emit('itemThrown', item);
}

/** Show or clear the world-space drop landing preview ghost while dragging an item over the game field. */
export function previewDrop(item: Item | null, at?: { x: number; z: number } | null): void {
  if (!item || !at || !floorShown()) {
    if (!preview) return;
    preview = null;
    recolour = true;
    drawDrops();
    return;
  }
  const spot = dropSpot(at);
  const same = preview?.item === item;
  if (!same) recolour = true;
  preview = { item, rawX: at.x, rawZ: at.z, x: spot.x, z: spot.z, t: same ? preview!.t : 0 };
  drawDrops();
}

/** Current drop preview landing spot (read by lab checks). */
export const dropPreview = (): { x: number; z: number; rarity: Item['rarity'] } | null => (
  preview && floorShown() ? { x: preview.x, z: preview.z, rarity: preview.item.rarity } : null
);

const ray = new Raycaster(), ndc = new Vec2();
const FLOOR_STEPS = 24;
/** The floor under a point of the screen (client px), meeting its actual height (the village terrace, stairs,
 *  dais), or null when it points above the horizon. */
export function floorAt(cx: number, cy: number): { x: number; z: number } | null {
  ndc.set((cx / window.innerWidth) * 2 - 1, -(cy / window.innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, G.camera);
  const { origin: o, direction: d } = ray.ray;
  if (d.y >= -1e-4) return null;
  const tBot = -o.y / d.y;
  if (tBot <= 0) return null;
  const top = Math.max(2.5, groundHeight(G.player.pos.x, G.player.pos.z) + 0.5);
  const tTop = Math.max(0, (top - o.y) / d.y);
  const hitAt = (t: number): boolean => o.y + d.y * t <= groundHeight(o.x + d.x * t, o.z + d.z * t);
  if (hitAt(tTop)) return { x: o.x + d.x * tTop, z: o.z + d.z * tTop };
  let lo = tTop, hi = tBot;
  for (let i = 1; i <= FLOOR_STEPS; i++) {
    const t = tTop + ((tBot - tTop) * i) / FLOOR_STEPS;
    if (hitAt(t)) { hi = t; break; }
    lo = t;
  }
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) * 0.5;
    if (hitAt(mid)) hi = mid;
    else lo = mid;
  }
  return { x: o.x + d.x * hi, z: o.z + d.z * hi };
}

/** The canvas's pixels per px of a drop's label (the labels are drawn at the lobby's UI scale): its icon is made for
 *  it, so it's drawn at its own size. */
const iconRatio = (): number => G.renderer.getPixelRatio() * uiScales.ui;

/** how a drop's time left is written after its name: small, dim, lining digits */
const CLOCK_STYLE: TextStyle = { face: 'body', size: 11, color: '#b8b0a2', shadows: OUTLINE };
/** whole seconds as the label shows them: 1:59, 0:07 */
const clockOf = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
/** the room a label keeps for its time left: the widest it can be, so a tag never changes its width as the seconds go
 *  (laid beside each other, a tag that grew from 1:59 to 2:00 lay on its neighbour a frame later) */
let clockRoom = 0;
function clockWidth(): number {
  if (clockRoom) return clockRoom;
  for (let digit = 0; digit <= 9; digit++) clockRoom = Math.max(clockRoom, measure(`${digit}:${digit}${digit}`, CLOCK_STYLE).w);
  return clockRoom;
}

/** A drop's label, its icon made for `ratio` canvas pixels per px: its icon and name in its rarity's colour on a dark
 *  plate edged in it. */
function dropArt(d: Drop, ratio: number): LabelArt {
  const color = rarityOf(d.item.rarity).color;
  const style: TextStyle = { face: 'display', size: 13, color, shadows: OUTLINE };
  const name = measure(d.item.name, style), icon = 20, gap = 5;
  // (the time left after the name, small and dim, in whole seconds: 1:59)
  const clock = measure(clockOf(d.shownSecond), CLOCK_STYLE);
  const pad = { top: 2, right: 8, bottom: 2, left: 4 };
  const inner = Math.max(icon, name.h);
  const w = 2 + pad.left + icon + gap + name.w + gap + clockWidth() + pad.right, h = 2 + pad.top + inner + pad.bottom;
  const img = svgImage(itemIconImage(d.item, Math.ceil(icon * ratio)), () => d.label.show(dropArt(d, d.ratio)));
  return {
    w, h,
    paint(c, s) {
      roundRect(c, 0.5, 0.5, w - 1, h - 1, 3);
      c.fillStyle = 'rgba(12,11,14,.8)';
      c.fill();
      c.globalAlpha = 0.55;
      c.strokeStyle = color;
      c.lineWidth = 1;
      c.stroke();
      c.globalAlpha = 1;
      const x = 1 + pad.left, y = 1 + pad.top;
      if (img) c.drawImage(img, x, y + (inner - icon) / 2, icon, icon);
      drawText(c, name, x + icon + gap, y + (inner - name.h) / 2, style, s);
      // (to the right of its room: the digits stand still as the seconds go)
      const cx = x + icon + gap + name.w + gap + clockWidth() - clock.w;
      drawText(c, clock, cx, y + (inner - clock.h) / 2, CLOCK_STYLE, s);
    },
  };
}

/** A drop appears: thrown from where it was thrown from, or already lying there (`toss` false). */
export function addDrop(g: GroundDrop, toss = true): void {
  if (drops.has(g.id)) return;
  const label = new Label(ORDER.floor);
  label.pickable = true;
  label.ax = label.ay = 0;
  label.sizedBy = 'ui';
  label.shown = false;
  const left = Math.max(0, Math.min(LASTS, g.left ?? LASTS));
  const d: Drop = { ...g, label, t: toss ? 0 : TOSS + 1, asked: -Infinity, ratio: iconRatio(), left, shownSecond: Math.ceil(left) };
  label.show(dropArt(d, d.ratio));
  drops.set(d.id, d);
  recolour = true;
  drawDrops();
}

/** A drop's card: the item, and what picking it up does (or who can). */
function cardOf(d: Drop): TooltipContent {
  const own = usersOf(d.item).some((c) => c.id === G.player.cls.id);
  const how = own ? (input.touchMode ? 'Tap again to pick it up' : 'Click to pick it up') : `Only a ${usersOf(d.item).map((c) => c.name).join(' or ') || 'nobody'} can use it`;
  return { ...(own ? itemTooltip(d.item)() : itemTooltipHTML(d.item)), foot: `${how}<br>Left on the floor, it's lost in ${clockOf(Math.ceil(d.left))} or when a run starts` };
}

/** Whether a drop's name is under a point of the page: a press there is the floor's (game/village.ts lets it by). */
export const dropNameAt = (x: number, y: number): boolean => !!dropAt(x, y) || !!plateHit(x, y);

/** The drop whose label is under a point of the page, in the lobby; else, with the tags off in Settings, the drop
 *  whose spot is nearest to it, so hovering a shard shows its name and card. A folded pile's items are hovered by
 *  none of it: the pile opens on a click alone, and a card that came up over it hid its plate (from review on
 *  #1022, "Should expand on click, not on hover"). */
function dropAt(x: number, y: number): Drop | null {
  if (G.mode !== 'menu') return null;
  const l = labelAt(x, y);
  if (l) for (const d of drops.values()) if (d.label === l) return d;
  if (tagsOn && !FLOOR_PLANTS.hoverFolded) return null;
  let best: Drop | null = null, near = HOVER_PX * HOVER_PX;
  for (const [id, s] of screenAt) {
    const dx = x - s.x, dy = y - s.y, q = dx * dx + dy * dy;
    if (q > near) continue;
    const d = drops.get(id);
    if (!d) continue;
    best = d;
    near = q;
  }
  return best;
}

/** the drop the mouse is over (its card shows), and the one a press began on */
let hovered: Drop | null = null, pressed: Drop | null = null;
/** whether a mouse press began on the pile's plate (its release there expands or filters it) */
let pressedPlate = false;

/** The pointer over the floor's names: the mouse's card and cursor, a click to pick one up, a tap to show its card and
 *  another to take it. Their labels are drawn on the canvas, so they take the pointer before the game does (a press
 *  on one doesn't attack). */
function bindPicking(): void {
  const canvas = G.renderer.domElement;
  // (only where the game field itself is under the pointer: a panel or the touch controls over a name keep it; under
  // mouse look, at the crosshair or the cursor Alt holds, `pointOf`; a press on a panel the engine draws over the
  // world is the panel's: core/input.ts's overPanels)
  const over = (e: MouseEvent): Drop | null => {
    if (e.target !== canvas) return null;
    const at = pointOf(e);
    return overPanels.at(at.clientX, at.clientY) ? null : dropAt(at.clientX, at.clientY);
  };
  /** whether the hand cursor is ours now, over a name or the plate */
  let handShown = false;
  window.addEventListener('mousemove', (e) => {
    if (input.touchMode) return;
    const d = over(e);
    const at = pointOf(e);
    const onPlate = e.target === canvas && !!plateHit(at.clientX, at.clientY);
    // (over a name or the plate the hero doesn't aim there, as over the page's own)
    if (d || onPlate) input.mouse.overUI = true;
    // (set as it changes alone: cleared on every move, the stash's divider never kept its resize cursor)
    if (d || onPlate) { if (!handShown) { handShown = true; canvas.style.cursor = 'var(--cursor-hand)'; } }
    else if (handShown) { handShown = false; canvas.style.cursor = ''; }
    if (d !== hovered) {
      hovered = d;
      if (d) showCard(d, pointOf(e), false);
      else hideTooltip();
    }
  });
  window.addEventListener('pointerdown', (e) => {
    // (a pick is the left button's or a finger's: the middle button's drag turns the camera from anywhere, and taken
    // here, a press on a name the camera's drag began on turned nothing)
    if (e.button !== 0) return;
    // (a press that begins on the pile's plate: its release there expands or filters it, never a pick)
    // (read where the player sees the pointer, `pointOf`: under mouse look the event's own place is stale)
    const at = pointOf(e);
    pressedPlate = e.target === canvas && !!plateHit(at.clientX, at.clientY);
    // (the press is the plate's alone: heard by the village too, it walked him where it was clicked, and the plate
    // with him, from one click on a rarity to the next; in the yard it struck)
    if (pressedPlate && e.pointerType === 'mouse') {
      e.preventDefault();
      e.stopPropagation();
      pressed = null;
      return;
    }
    // (a tap on the pile's plate expands or filters it instead of taking anything)
    if (e.pointerType !== 'mouse' && e.target === canvas) {
      const hit = plateHit(at.clientX, at.clientY);
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        tapped = null;
        pressed = null;
        hideTooltip();
        applyPlateHit(hit);
        return;
      }
    }
    const d = over(e);
    pressed = d;
    if (!d) return;
    // (the game never sees it: no attack, no move stick, no closing of the card it shows)
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType === 'mouse') return;
    if (tapped !== d.id) {
      tapped = d.id;
      showCard(d, { clientX: d.label.box.x + d.label.box.w - 6, clientY: d.label.box.y }, true);
      return;
    }
    tapped = null;
    pickUp(d);
  }, true);
  window.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const was = pressed, wasPlate = pressedPlate;
    pressed = null;
    pressedPlate = false;
    // (a click on the pile's plate expands or filters it instead of taking anything)
    const at = pointOf(e);
    const hit = wasPlate && e.target === canvas ? plateHit(at.clientX, at.clientY) : null;
    if (hit) { hideTooltip(); applyPlateHit(hit); return; }
    if (!was) return;
    const d = over(e);
    if (d === was) pickUp(d);
  }, true);
}

/** A drop's card shown clear of the floor's names and the plate drawn, the nearest its own such spot (from review on
 *  #1022, "Should not overlap"); `pin`: a tap's, till the next. */
function showCard(d: Drop, at: { clientX: number; clientY: number }, pin: boolean): void {
  const own = d.label.shown ? { ...d.label.box } : { x: at.clientX - 4, y: at.clientY - 4, w: 8, h: 8 };
  const card = cardOf(d);
  if (FLOOR_PLANTS.hoverFolded) { showTooltipAt(card, at, pin); return; }
  const clear = [own, ...[...drops.values()].filter((o) => o.label.shown).map((o) => ({ ...o.label.box }))];
  if (plateLabel?.shown) clear.push({ ...plateLabel.box });
  showTooltipClear(card, clear, { x: own.x + own.w / 2, y: own.y + own.h / 2 }, pin);
}

/** Take a drop off the floor (it's gone, or someone took it). Returns it, if it was there. */
export function removeDrop(id: string): GroundDrop | null {
  const d = drops.get(id);
  if (!d) return null;
  drops.delete(id);
  recolour = true;
  drawDrops();
  d.label.remove();
  if (hovered === d) hovered = null;
  hideTooltip();
  return { id: d.id, item: d.item, x: d.x, z: d.z, fx: d.fx, fz: d.fz, left: d.left };
}

/** The host gave us a drop: into the stash, or back on the floor at our feet if it has filled up meanwhile. */
export function receiveItem(item: Item): void {
  const it = { ...item, id: newItemId() };
  if (picked(it)) { sfx.pickup(); emit('itemTaken', it); return; }
  floatText(G.player.pos.x, 2.6, G.player.pos.z, 'Stash full', 'info', '#ffcf70');
  throwItem(it);
}

/** Everything on the floor, as the games tell each other about it (for a guest joining). */
export const groundDrops = (): GroundDrop[] => [...drops.values()].map((d) => ({ id: d.id, item: d.item, x: d.x, z: d.z, fx: d.fx, fz: d.fz, left: d.left }));

/** Whatever is left on the floor is lost (a run starts, or a guest leaves the host's lobby). */
export function clearGround(): void {
  if (preview) { preview = null; recolour = true; }
  for (const id of [...drops.keys()]) removeDrop(id);
  drawDrops();
}

const at = new Vec3(), turn = new Quat(), spin = new Euler(), size = new Vec3();
const placed = new Mat4(), unturned = new Quat();
/** a piece not shown yet: drawn as nothing */
const NONE = new Mat4().makeScale(0, 0, 0);
const tint = new Color(), ghostTint = new Color();

/** Puts drop `i`'s piece where it is now (`turn` as `spin`, or not turned without it). */
function place(mesh: InstancedMesh, i: number, sx: number, sy: number, sz: number, by?: Euler): void {
  mesh.setMatrixAt(i, placed.compose(at, by ? turn.setFromEuler(by) : unturned, size.set(sx, sy, sz)));
}

/** Drop `i`'s pieces: tossed through the air, then lying with its light growing over it. */
function pose(d: Drop, i: number, m: Record<Part, InstancedMesh>): void {
  const t = d.t, y0 = groundHeight(d.x, d.z);
  if (t < TOSS) {
    // an arc from the thrower's hand to the floor, the shard tumbling
    const k = t / TOSS;
    const y = (groundHeight(d.fx, d.fz) + 1.2) * (1 - k) + y0 * k + 1.6 * k * (1 - k) + 0.18;
    at.set(d.fx + (d.x - d.fx) * k, y, d.fz + (d.z - d.fz) * k);
    place(m.shard, i, 1, 1, 1, spin.set(t * 11, t * 7, 0));
    m.glow.setMatrixAt(i, NONE);
    m.beam.setMatrixAt(i, NONE);
    return;
  }
  const s = Math.min(1, (t - TOSS) / 0.4);   // the light grows once it lands
  at.set(d.x, y0 + 1.1 * s, d.z);
  place(m.beam, i, 0.45, 2.2 * s, 1);
  at.set(d.x, y0 + 0.04, d.z);   // clear of the floor: level with it, the two flicker in and out
  place(m.glow, i, 0.9 * s, 0.9 * s, 0.9 * s);
  at.set(d.x, y0 + 0.3 + Math.sin(t * 2.2) * 0.04, d.z);
  place(m.shard, i, 1, 1, 1, spin.set(0, t * 1.4, 0));
}

/** Every drop's pieces where they are now (and in its colour, once one came or went), plus the drag landing preview,
 *  shown in the lobby only. */
function drawDrops(): void {
  const showPreview = Boolean(preview && floorShown());
  if (!meshes && drops.size === 0 && !showPreview) return;
  const m = meshesFor(Math.max(1, drops.size + (showPreview ? 1 + ARC_DOTS : 0)));
  let i = 0;
  for (const d of drops.values()) {
    pose(d, i, m);
    if (recolour) {
      tint.set(rarityOf(d.item.rarity).color);
      m.shard.setColorAt(i, tint);
      m.glow.setColorAt(i, tint);
      m.beam.setColorAt(i, tint);
    }
    i++;
  }
  if (showPreview) {
    const pv = preview!;
    const y0 = groundHeight(pv.x, pv.z);
    const p = G.player;
    const yHand = groundHeight(p.pos.x, p.pos.z) + 1.2;
    const pulse = 1 + Math.sin(pv.t * 4.2) * 0.06;
    at.set(pv.x, y0 + 0.05, pv.z);
    place(m.ring, 0, pulse, 1, pulse);
    at.set(pv.x, y0 + 0.34 + Math.sin(pv.t * 3.0) * 0.04, pv.z);
    place(m.shard, i, 0.85, 0.85, 0.85, spin.set(0, pv.t * 1.8, 0));
    at.set(pv.x, y0 + 0.04, pv.z);
    place(m.glow, i, 0.9 * pulse, 0.9 * pulse, 0.9 * pulse);
    at.set(pv.x, y0 + 0.7, pv.z);
    place(m.beam, i, 0.34, 1.4, 1);
    const phase = (pv.t * 1.1) % 1;
    for (let b = 0; b < ARC_DOTS; b++) {
      const k = (b + phase) / ARC_DOTS;
      const fade = Math.sin(k * Math.PI);
      const s = 0.35 * (0.45 + 0.55 * fade);
      at.set(
        p.pos.x + (pv.x - p.pos.x) * k,
        yHand * (1 - k) + y0 * k + 1.6 * k * (1 - k) + 0.18,
        p.pos.z + (pv.z - p.pos.z) * k,
      );
      place(m.shard, i + 1 + b, s, s, s, spin.set(pv.t * 4 + b, pv.t * 3, 0));
    }
    if (recolour) {
      tint.set(rarityOf(pv.item.rarity).color);
      m.ring.setColorAt(0, ghostTint.copy(tint).multiplyScalar(0.65));
      m.shard.setColorAt(i, ghostTint.copy(tint).multiplyScalar(0.7));
      m.glow.setColorAt(i, ghostTint.copy(tint).multiplyScalar(0.65));
      m.beam.setColorAt(i, ghostTint.copy(tint).multiplyScalar(0.5));
      ghostTint.copy(tint).multiplyScalar(0.5);
      for (let b = 0; b < ARC_DOTS; b++) m.shard.setColorAt(i + 1 + b, ghostTint);
    }
  }
  const visible = floorShown();
  m.shard.count = drops.size + (showPreview ? 1 + ARC_DOTS : 0);
  m.glow.count = drops.size + (showPreview ? 1 : 0);
  m.beam.count = drops.size + (showPreview ? 1 : 0);
  m.ring.count = showPreview ? 1 : 0;
  for (const part of PARTS) {
    const mesh = m[part];
    mesh.visible = visible && mesh.count > 0;
    if (mesh.count > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      if (recolour) mesh.instanceColor!.needsUpdate = true;
    }
  }
  recolour = false;
}

/** A crowded pile's plate: `N items · best P +` (a click there expands the pile whole), and the rarities it holds
 *  with their counts, each a click that opens or closes that rarity's tags (underlined while open). `spans` are
 *  clickable in px of the plate's art from its left; the counts' line band is `line` (same units). */
const COUNT_STYLE: TextStyle = { face: 'body', size: 11, color: '#b8b0a2', shadows: OUTLINE };
const TITLE_STYLE: TextStyle = { face: 'display', size: 13, color: '#e8ddc4', shadows: OUTLINE };
/** most rarities on one line of the plate: the rest go on the next, so every rarity it holds can be opened (an
 *  ellipsis past four left common, magic and rare with no count to click) */
const PLATE_RARITIES = 4;
/** a rarity's count on the plate, where a click opens it (px of the plate's art from its top left) */
interface PlateSpan { rarity: RarityId; x: number; y: number; w: number; h: number }
function plateArt(total: number, entries: { rarity: RarityId; n: number }[], best: number): LabelArt {
  const title = `${total} items · best ${best} +`;
  const head = measure(title, TITLE_STYLE);
  // (each count its own span: the lab clicks one to open that rarity; the dots between are none)
  type Part = { text: Measured; style: TextStyle; rarity: RarityId | null };
  const lines: Part[][] = [];
  entries.forEach(({ rarity, n }, i) => {
    if (i % PLATE_RARITIES === 0) lines.push([]);
    const line = lines[lines.length - 1];
    if (line.length > 0) line.push({ text: measure(' · ', COUNT_STYLE), style: COUNT_STYLE, rarity: null });
    const style = { ...COUNT_STYLE, color: rarityOf(rarity).color };
    line.push({ text: measure(`${n} ${rarity}`, style), style, rarity });
  });
  const widthOf = (line: Part[]): number => line.reduce((w, p) => w + p.text.w, 0);
  const lineH = measure('Ag', COUNT_STYLE).h;
  const pad = { top: 3, right: 10, bottom: 3, left: 10 };
  const inner = Math.max(head.w, ...lines.map(widthOf));
  const w = 2 + pad.left + inner + pad.right, h = 2 + pad.top + head.h + 2 + lineH * lines.length + pad.bottom;
  // (kept for the pointer, in the art's px from the plate's top left: hit-tested against the drawn box)
  plateSpans = [];
  const laid: { part: Part; x: number; y: number }[] = [];
  lines.forEach((line, row) => {
    let x = 1 + pad.left;
    const y = 1 + pad.top + head.h + 2 + row * lineH;
    for (const part of line) {
      if (part.rarity) plateSpans.push({ rarity: part.rarity, x, y, w: part.text.w, h: lineH });
      laid.push({ part, x, y });
      x += part.text.w;
    }
  });
  const tx = 1 + pad.left + (inner - head.w) / 2;
  return {
    w, h,
    paint(c, s) {
      roundRect(c, 0.5, 0.5, w - 1, h - 1, 3);
      c.fillStyle = 'rgba(12,11,14,.8)';
      c.fill();
      c.globalAlpha = 0.55;
      c.strokeStyle = '#b8b0a2';
      c.lineWidth = 1;
      c.stroke();
      c.globalAlpha = 1;
      drawText(c, head, tx, 1 + pad.top, TITLE_STYLE, s);
      for (const { part, x, y } of laid) {
        drawText(c, part.text, x, y, part.style, s);
        // (a rarity opened is underlined: its tags are the ones shown over the plate)
        if (part.rarity && opened.has(part.rarity)) {
          c.fillStyle = part.style.color;
          c.fillRect(x, y + lineH - 1, part.text.w, 1);
        }
      }
    },
  };
}

/** What a click on the plate at (x, y, css px) means: its counts open or close that rarity, anywhere else expands
 *  the pile whole (`toggle`), and nothing off it. */
export function plateHit(x: number, y: number): 'toggle' | RarityId | null {
  const el = plateLabel;
  if (!el || !el.shown) return null;
  const b = el.box;
  if (x < b.x || x >= b.x + b.w || y < b.y || y >= b.y + b.h) return null;
  const u = uiScales.ui, ax = (x - b.x) / u, ay = (y - b.y) / u;
  for (const s of plateSpans) if (ax >= s.x && ax < s.x + s.w && ay >= s.y && ay < s.y + s.h) return s.rarity;
  return 'toggle';
}

/** Each tag drawn: its box and the place of its drop on the page (css px), for the lab. */
export function floorTagsShown(): { box: Box; at: { x: number; y: number } }[] {
  const out: { box: Box; at: { x: number; y: number } }[] = [];
  for (const d of drops.values()) {
    const at = screenAt.get(d.id);
    if (d.label.shown && at) out.push({ box: { ...d.label.box }, at: { ...at } });
  }
  return out;
}

/** The plate's box, the foot of its title and its clickable counts (css px) for the lab, or null while it's hidden. */
export function floorPlate(): { x: number; y: number; w: number; h: number; titleH: number; spans: PlateSpan[] } | null {
  const el = plateLabel;
  if (!el || !el.shown) return null;
  const u = uiScales.ui, b = el.box;
  const spans = plateSpans.map((s) => ({ rarity: s.rarity, x: b.x + s.x * u, y: b.y + s.y * u, w: s.w * u, h: s.h * u }));
  const titleH = spans.length ? Math.min(...spans.map((s) => s.y)) - b.y : b.h;
  return { x: b.x, y: b.y, w: b.w, h: b.h, titleH, spans };
}

/** A plate click: its counts open or close that rarity's tags, anywhere else on it expands the pile whole (the
 *  plate goes with it: from review, "When expanded, should hide the button"). */
function applyPlateHit(hit: 'toggle' | RarityId): void {
  if (hit === 'toggle') {
    expanded = 'all';
    opened.clear();
  } else if (opened.has(hit)) {
    opened.delete(hit);
  } else {
    opened.add(hit);
  }
}

/** The pile folded back up: its plate alone. */
function collapse(): void {
  expanded = null;
  opened.clear();
}

/** The tags of `shown` laid from the lowest up, each clear of whatever was laid before it (`placed`, the plate among
 *  them when it shows) and inside the window: moved up past what it would lie on, or where that leaves the window,
 *  to the nearest free place in a row above or below (a phone held sideways stacked 25 tags up off its screen's
 *  top). Where the window has no room left, it's moved up as before. Css px boxes, each tag placed where it ends up. */
function stackTags(shown: { d: Drop; s: { x: number; y: number } }[], placed: Box[], ratio: number): void {
  const u = uiScales.ui;
  for (const { d, s } of [...shown].sort((a, b) => b.s.y - a.s.y)) {
    const el = setDropArt(d, ratio);
    el.shown = true;
    // (laid on the page, css px: the art's px at the lobby's scale)
    const w = el.size.w * u, h = el.size.h * u;
    // (a drop on the screen keeps its tag whole inside the window: by a narrow window's edge it hung half off it)
    const onScreen = s.x >= 0 && s.x <= innerWidth && s.y >= 0 && s.y <= innerHeight;
    const x = onScreen ? Math.max(STACK_EDGE, Math.min(s.x - w / 2, innerWidth - STACK_EDGE - w)) : s.x - w / 2;
    const at = { x, y: onScreen ? Math.max(STACK_EDGE, s.y - h) : s.y - h, w, h };
    const gap = Math.max(2 * u, STACK_GAP);
    const r = clearOf(at, 'up', placed, gap) ?? nearestInRows(at, placed, gap) ?? movedUp(at, placed, gap);
    placed.push(r);
    el.x = r.x;
    el.y = r.y;
  }
}

/** a box on the page (css px) */
interface Box { x: number; y: number; w: number; h: number }
/** how many times a tag is moved past what it lies on before that way is given up */
const STACK_TRIES = 40;
/** the least gap between two tags (css px): at a phone's small scale 2 px of the art were one, and the drawn boxes,
 *  snapped to the screen's pixels, met */
const STACK_GAP = 3;
/** how near the window's edges a tag is laid (css px) */
const STACK_EDGE = 4;
/** the ways a tag is moved past what it lies on */
type StackWay = 'up' | 'right' | 'left' | 'down';

/** What of `placed` `r` lies on or comes nearer than `gap` to, if anything (slid along a row, a tag that only cleared
 *  the one over it met it edge to edge, and the boxes drawn, snapped to the screen's pixels, overlapped). */
function lyingOn(r: Box, placed: Box[], gap: number): Box | undefined {
  const near = gap - 0.5;
  return placed.find((o) => r.x < o.x + o.w + near && o.x < r.x + r.w + near
    && r.y < o.y + o.h + near && o.y < r.y + r.h + near);
}

/** Whether `r` has left the window by `way` (a tag already past an edge where it lies is left there). */
function leftWindow(r: Box, way: StackWay): boolean {
  if (way === 'up') return r.y < STACK_EDGE;
  if (way === 'down') return r.y + r.h > innerHeight - STACK_EDGE;
  if (way === 'right') return r.x + r.w > innerWidth - STACK_EDGE;
  return r.x < STACK_EDGE;
}

/** `at` moved `way` past each of `placed` it lies on, `gap` apart, until it lies on none: null where it leaves the
 *  window first, or runs out of tries. */
function clearOf(at: Box, way: StackWay, placed: Box[], gap: number): Box | null {
  const r = { ...at };
  for (let i = 0; i < STACK_TRIES; i++) {
    const hit = lyingOn(r, placed, gap);
    if (!hit) return r;
    if (way === 'up') r.y = hit.y - r.h - gap;
    else if (way === 'down') r.y = hit.y + hit.h + gap;
    else if (way === 'right') r.x = hit.x + hit.w + gap;
    else r.x = hit.x - r.w - gap;
    if (leftWindow(r, way)) return null;
  }
  return null;
}

/** `at` in the nearest place it lies on none of `placed`, inside the window: slid right or left along its own row
 *  or a row a tag's height above or below it, rows tried outwards until one is further than the best found. */
function nearestInRows(at: Box, placed: Box[], gap: number): Box | null {
  let best: Box | null = null;
  let bestAway = Infinity;
  const step = at.h + gap;
  for (let k = 0; k * step < innerHeight && k * step < bestAway; k++) {
    for (const sign of k === 0 ? [1] : [-1, 1]) {
      const y = at.y + sign * k * step;
      if (y < STACK_EDGE || y + at.h > innerHeight - STACK_EDGE) continue;
      for (const way of ['right', 'left'] as const) {
        const r = clearOf({ ...at, y }, way, placed, gap);
        const away = r ? Math.hypot(r.x - at.x, r.y - at.y) : Infinity;
        if (r && away < bestAway) { best = r; bestAway = away; }
      }
    }
  }
  return best;
}

/** `at` moved up past what it lies on, as far as the tries go (where the window has no room left). */
function movedUp(at: Box, placed: Box[], gap: number): Box {
  const r = { ...at };
  for (let i = 0; i < STACK_TRIES; i++) {
    const hit = lyingOn(r, placed, gap);
    if (!hit) break;
    r.y = hit.y - r.h - gap;
  }
  return r;
}

/** The labels over the drops (#997): five or fewer stack where they would overlap, as before; past that a crowded
 *  pile shows one plate (`N items · best P`, its rarities), expanded by a click alone, never a hover (from review:
 *  "Should expand on click, not on hover"). A click on a rarity's count opens its tags over the plate, which stays,
 *  several rarities at once; anywhere else on it shows every tag and hides the plate. A hovered item shows its card,
 *  never its tag over the plate, and an expanded pile folds back up past 5 m from it. With tags off in Settings, none
 *  show until hovered. */
function placeLabels(): void {
  screenAt.clear();
  const candidates = [...drops.values()].filter((d) => {
    const on = d.t >= TOSS && floorShown();
    if (!on) d.label.shown = false;
    return on;
  }).map((d) => ({ d, s: project(d.x, groundHeight(d.x, d.z) + 0.5, d.z) })).filter(({ d, s }) => {
    if (s.behind) d.label.shown = false;
    else screenAt.set(d.id, { x: s.x, y: s.y });
    return !s.behind;
  });
  const ratio = iconRatio();
  // tags off: the hovered drop alone shows, at its anchor
  if (!tagsOn) {
    hidePlate();
    for (const { d, s } of candidates) showDrop(d, s, d === hovered);
    return;
  }
  // five or fewer: every tag, stacked, and no plate
  if (candidates.length <= COLLAPSE_AT) {
    collapse();
    hidePlate();
    stackTags(candidates, [], ratio);
    return;
  }
  // an expanded pile folds back up walked past 5 m from
  if (expanded || opened.size) {
    let cx = 0, cz = 0;
    for (const { d } of candidates) { cx += d.x; cz += d.z; }
    const p = G.player?.pos;
    if (p && Math.hypot(p.x - cx / candidates.length, p.z - cz / candidates.length) > COLLAPSE_AWAY_M) collapse();
  }
  const counts = new Map<RarityId, number>();
  for (const { d } of candidates) counts.set(d.item.rarity, (counts.get(d.item.rarity) ?? 0) + 1);
  // (a rarity opened that the pile no longer holds is closed)
  for (const rarity of [...opened]) if (!counts.has(rarity)) opened.delete(rarity);
  const entries = [...counts].map(([rarity, n]) => ({ rarity, n })).sort((a, b) => rarityIndex(b.rarity) - rarityIndex(a.rarity));
  const best = candidates.reduce((m, { d }) => Math.max(m, itemPower(d.item)), 0);
  // expanded whole: every tag, stacked, the plate gone
  if (expanded === 'all') {
    hidePlate();
    stackTags(candidates, [], ratio);
    return;
  }
  // collapsed, its rarities opened or not: the plate where it always stands, and the opened rarities' tags stacked
  // clear of it (laid first, so a tag that would lie on it goes up past it)
  const plate = showPlate(candidates, entries, best);
  const shown = candidates.filter(({ d }) => opened.has(d.item.rarity));
  for (const { d } of candidates) if (!opened.has(d.item.rarity)) d.label.shown = false;
  stackTags(shown, plate && !FLOOR_PLANTS.tagsOnPlate ? [plate] : [], ratio);
}

/** A drop's tag shown (`on`) at its anchor, or hidden. */
function showDrop(d: Drop, s: { x: number; y: number }, on: boolean): void {
  const el = d.label;
  if (!on) { el.shown = false; return; }
  if (d.ratio !== iconRatio()) { d.ratio = iconRatio(); el.show(dropArt(d, d.ratio)); }
  const u = uiScales.ui, w = el.size.w * u, h = el.size.h * u;
  el.shown = true;
  el.x = s.x - w / 2;
  el.y = s.y - h;
}

/** A drop's art brought up to date for the canvas's new pixels (its icon is made for them). */
function setDropArt(d: Drop, ratio: number): Label {
  // (its icon made again for the canvas's new pixels: another screen, or the lobby's new scale)
  if (d.ratio !== ratio) { d.ratio = ratio; d.label.show(dropArt(d, ratio)); }
  return d.label;
}

/** The pile's plate hidden, its paint forgotten. */
function hidePlate(): void {
  if (!plateLabel) { plateLabel = new Label(ORDER.floor); plateLabel.sizedBy = 'ui'; plateLabel.ax = plateLabel.ay = 0; }
  plateLabel.shown = false;
  plateKey = '';
}

/** The pile's plate shown over its lowest drop, kept on the screen: its box (css px), or null with no pile. It
 *  stands there whatever rarities are open, so a click on one never moves it. */
function showPlate(candidates: { d: Drop; s: { x: number; y: number } }[], entries: { rarity: RarityId; n: number }[], best: number): Box | null {
  if (candidates.length === 0) { hidePlate(); return null; }
  const open = [...opened].sort().join(',');
  const u = uiScales.ui, key = `${candidates.length}|${entries.map((e) => `${e.rarity}:${e.n}`).join(',')}|${best}|${open}`;
  if (!plateLabel) { plateLabel = new Label(ORDER.floor); plateLabel.sizedBy = 'ui'; plateLabel.ax = plateLabel.ay = 0; }
  if (key !== plateKey) { plateLabel.show(plateArt(candidates.length, entries, best)); plateKey = key; }
  const el = plateLabel, w = el.size.w * u, h = el.size.h * u;
  const low = candidates.reduce((a, b) => (b.s.y > a.s.y ? b : a));
  const margin = 8;
  el.shown = true;
  el.x = Math.max(margin, Math.min(window.innerWidth - w - margin, low.s.x - w / 2));
  el.y = Math.max(margin, Math.min(window.innerHeight - h - margin, low.s.y - h));
  return { x: el.x, y: el.y, w, h };
}

/** the label a touch tapped last: the next tap on it picks the item up */
let tapped: string | null = null;

/** The local player picks a drop up: into the inventory, if the class can use it and there's room. */
function pickUp(d: Drop): void {
  const p = G.player;
  if (G.mode !== 'menu' || d.t < TOSS || G.time - d.asked < ASK_AGAIN) return;
  const own = usersOf(d.item).some((c) => c.id === p.cls.id);
  if (!own || G.profile.inventory.length >= RUN.stores.inventory) {
    floatText(d.x, 1.6, d.z, own ? 'Inventory full' : `Not for a ${p.cls.name}`, 'info', '#ffcf70');
    return;
  }
  hideTooltip();
  // a guest asks the host, who may have given it to someone else already
  if (net?.ask(d.id)) { d.asked = G.time; return; }
  const g = removeDrop(d.id);
  if (!g) return;
  net?.taken(g.id);
  const it = { ...g.item, id: newItemId() };
  if (picked(it)) { sfx.pickup(); emit('itemTaken', it); }
}

/** Every frame: the drops' motion, drag preview animation, and labels. */
export function updateGround(dt: number): void {
  for (const d of [...drops.values()]) {
    d.t += dt;
    // (its time running out, its label painted again as each whole second goes; at none it's lost, on every game by
    // its own clock: what's lost was nobody's to keep)
    if (!clockHeld) d.left = Math.max(0, d.left - dt);
    if (d.left <= 0) {
      removeDrop(d.id);
      continue;
    }
    const second = Math.ceil(d.left);
    if (second !== d.shownSecond) {
      d.shownSecond = second;
      d.label.show(dropArt(d, d.ratio));
    }
    // the class on show can change (a class or save slot switch in the lobby): another class's drop dimmed
    d.label.alpha = usersOf(d.item).some((c) => c.id === G.player.cls.id) ? 1 : 0.6;
  }
  if (preview) {
    if (!floorShown()) {
      preview = null;
      recolour = true;
    } else {
      preview.t += dt;
      const spot = dropSpot({ x: preview.rawX, z: preview.rawZ });
      preview.x = spot.x;
      preview.z = spot.z;
    }
  }
  drawDrops();
}
