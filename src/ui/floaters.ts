// World-anchored overlays: damage numbers and floating words, and labels over a point of the world (foes' bars, the
// props' gauges, the dummies' meters, the partners' tags), drawn over the frame by the renderer (ui/overlay).
import { Color, Maths, PerspectiveCamera, Vec3 } from '../engine/api/index.ts';
import { G } from '../state';
import { Label, ORDER, layoutLabels } from './overlay/layer';
import { headshotFloatParts, isNumericFloater, numericFloatParts } from './overlay/glyphs';
import { drawText, measure, roundRect, type Shadow, type TextStyle } from './overlay/paint';
import { uiScales } from './scale';
import { groundHeight } from '../world/ground';
import type { Player } from '../entities/player';

type WorldPos = { x: number; y: number; z: number };
export type FloatKind = 'dmg' | 'crit' | 'head' | 'heal' | 'player' | 'info';

interface Floater { label: Label; x: number; y: number; z: number; t: number; life: number; vx: number; active: boolean }
interface Anchored { label: Label; at: () => WorldPos | null; clamp: boolean; hides: boolean; underHeroes: boolean }

const floats: Floater[] = [];
/** Circular write cursor into `floats` once at `MAX_FLOATS` (O(1) slot reuse, zero `shift()`/`splice()`/`Label` churn). */
let floatCursor = 0;
let floatActiveCount = 0;
/** the most floating texts shown at once: past it, the oldest slot is overwritten in place */
const MAX_FLOATS = 250;
const anchored = new Map<Label, Anchored>();
const v = new Vec3();
const _proj = { x: 0, y: 0, behind: false };
const hexCache = new Map<number, string>();
const styleCache = new Map<string, TextStyle>();

function hexOf(color: number | string): string {
  if (typeof color === 'string') return color;
  let s = hexCache.get(color);
  if (s === undefined) {
    s = '#' + new Color(color).getHexString();
    hexCache.set(color, s);
  }
  return s;
}

function floatStyleOf(kind: FloatKind, col: string): TextStyle {
  const key = `${kind}:${col}`;
  let s = styleCache.get(key);
  if (!s) {
    s = { ...FLOAT_STYLE[kind], color: col };
    styleCache.set(key, s);
  }
  return s;
}

function projectInto(x: number, y: number, z: number, out: { x: number; y: number; behind: boolean }): void {
  v.set(x, y, z).project(G.camera);
  out.x = (v.x * 0.5 + 0.5) * window.innerWidth;
  out.y = (-v.y * 0.5 + 0.5) * window.innerHeight;
  out.behind = v.z > 1;
}

export function project(x: number, y: number, z: number): { x: number; y: number; behind: boolean } {
  v.set(x, y, z).project(G.camera);
  return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight, behind: v.z > 1 };
}

/** A margin kept from the screen's sides (px of the UI's reference layout, at the HUD's scale). */
export interface ScreenEdge { side: number; top: number; bottom: number }

/**
 * Where a marker for a point of the world goes (css px): over the point where the view shows it within `edge` of the
 * screen's sides, else on that margin on the way from the screen's middle to it, `turn` the way there (rad, as
 * `atan2` of the screen's down and right); `top` and `bottom` are the margin's lines. (A downed partner's marker, a ping.)
 */
export function onScreenOrEdge(x: number, y: number, z: number, edge: ScreenEdge): { x: number; y: number; inView: boolean; turn: number; top: number; bottom: number } {
  const ui = uiScales.hud, w = window.innerWidth, h = window.innerHeight;
  const p = project(x, y, z);
  const left = edge.side * ui, right = w - edge.side * ui, top = edge.top * ui, bottom = h - edge.bottom * ui;
  const inView = !p.behind && p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
  if (inView) return { x: p.x, y: p.y, inView, turn: 0, top, bottom };
  // (behind the camera, the projection points the other way)
  const cx = w / 2, cy = (top + bottom) / 2;
  const dx = (p.x - cx) * (p.behind ? -1 : 1);
  let dy = (p.y - cy) * (p.behind ? -1 : 1);
  if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) dy = 1;
  const reach = Math.min(Math.abs(dx) > 1e-3 ? (right - cx) / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-3 ? (bottom - cy) / Math.abs(dy) : Infinity);
  return { x: cx + dx * reach, y: cy + dy * reach, inView, turn: Math.atan2(dy, dx), top, bottom };
}

/** a damage number's shadows: a dark rim and a soft glow round it */
const FLOAT_SHADOWS: Shadow[] = [
  { x: 0, y: 0, blur: 3, color: '#000' }, { x: 0, y: 2, blur: 3, color: '#000' }, { x: 0, y: 0, blur: 8, color: 'rgba(0,0,0,.8)' },
];
/** each kind of floating text's look (its colour is the caller's: a crit's its damage's, as a plain hit's) */
const FLOAT_STYLE: Record<FloatKind, Omit<TextStyle, 'color'>> = {
  dmg: { face: 'display', weight: 700, size: 17, shadows: FLOAT_SHADOWS },
  crit: { face: 'display', weight: 700, size: 26, shadows: FLOAT_SHADOWS },
  head: { face: 'display', weight: 700, size: 32, shadows: FLOAT_SHADOWS },
  player: { face: 'display', weight: 700, size: 20, shadows: FLOAT_SHADOWS },
  heal: { face: 'display', weight: 700, size: 18, shadows: FLOAT_SHADOWS },
  info: { face: 'body', weight: 500, size: 16, shadows: FLOAT_SHADOWS },
};

/** Art for a line of text in style `s`, with room round it for its shadows. */
export function textArt(text: string, s: TextStyle): { w: number; h: number; paint(c: CanvasRenderingContext2D, scale: number): void } {
  const t = measure(text, s), pad = Math.ceil(Math.max(...(s.shadows ?? []).map((sh) => sh.blur + Math.abs(sh.y)), 0));
  return { w: t.w + pad * 2, h: t.h + pad * 2, paint: (c, scale) => drawText(c, t, pad, pad, s, scale) };
}

/** a headshot's label over its number: small capitals in a pale gold, whatever the damage's colour, with the
 *  numbers' weight and shadows (#750); about half the number's digits' height, so it reads on a phone too */
const HEADSHOT_LABEL: TextStyle = { face: 'display', weight: 700, size: 17, shadows: FLOAT_SHADOWS, color: '#ffe08a' };
/** the display face's capitals' and digits' height, as a share of its size: the label's ink is set on the number's */
const CAPS = 0.7;
/** the clear space between the label's ink and the number's, as a share of the label's size */
const HEADSHOT_GAP = 0.35;

/** Art for a headshot's number in style `s` (a crit's, larger) with HEADSHOT over it, both centred, the label's ink
 *  set a little over the number's (each line's box holds the font's whole ascent, and boxes stacked left a gap
 *  larger than the label: an adversarial review's FAIL). Drawn once as the number appears, as every number is:
 *  nothing flashes. The canvas is already scaled to its ratio, so every place here is px of the art. */
function headshotArt(text: string, s: TextStyle): { w: number; h: number; paint(c: CanvasRenderingContext2D, scale: number): void } {
  const top = measure('HEADSHOT', HEADSHOT_LABEL), number = measure(text, s);
  const pad = Math.ceil(Math.max(...FLOAT_SHADOWS.map((sh) => sh.blur + Math.abs(sh.y))));
  const w = Math.max(top.w, number.w) + pad * 2;
  const labelBase = pad + 2 + HEADSHOT_LABEL.size * CAPS;
  const numberBase = labelBase + HEADSHOT_LABEL.size * HEADSHOT_GAP + s.size * CAPS;
  const h = numberBase + (number.h - number.ascent) + pad;
  const paint = (c: CanvasRenderingContext2D, scale: number): void => {
    drawText(c, top, (w - top.w) / 2, labelBase - top.ascent, HEADSHOT_LABEL, scale);
    drawText(c, number, (w - number.w) / 2, numberBase - number.ascent, s, scale);
  };
  return { w, h, paint };
}

/** a prompt's plate (px): round its words, its key's square, and the room left round it for its drop shadow */
const PROMPT = { side: 7, high: 3, key: 19, gap: 6, shade: 9, corner: 5, track: 4 };

/**
 * Art for what using a thing takes: `key`'s square and `text` on a dark plate with a drop shadow, to read over whatever
 * lies behind it (from play, "need to make hint more stand out": bare words read as part of a notice board's papers).
 */
export function promptArt(key: string, text: string, s: TextStyle, fill?: number): { w: number; h: number; paint(c: CanvasRenderingContext2D, scale: number): void } {
  const plain = { ...s, shadows: [] };
  const words = measure(text, plain), letter = measure(key, plain);
  const inside = Math.max(PROMPT.key, words.h);
  // (room under its words for the hold's track)
  const under = fill === undefined ? 0 : PROMPT.track + 2;
  const w = PROMPT.side * 2 + PROMPT.key + PROMPT.gap + words.w, h = inside + PROMPT.high * 2 + under;
  const paint = (c: CanvasRenderingContext2D, scale: number): void => {
    const x = PROMPT.shade, y = PROMPT.shade;
    roundRect(c, x, y, w, h, PROMPT.corner);
    c.fillStyle = 'rgba(14,10,7,.88)';
    c.shadowColor = 'rgba(0,0,0,.9)';
    c.shadowBlur = 7 * scale;
    c.shadowOffsetY = 2 * scale;
    c.fill();
    c.shadowColor = 'transparent';
    c.shadowBlur = c.shadowOffsetY = 0;
    c.strokeStyle = 'rgba(214,170,92,.8)';
    c.lineWidth = 1;
    c.stroke();
    const keyX = x + PROMPT.side, keyY = y + (h - under - PROMPT.key) / 2;
    roundRect(c, keyX, keyY, PROMPT.key, PROMPT.key, 3);
    c.fillStyle = '#e6c06a';
    c.fill();
    drawText(c, letter, keyX + (PROMPT.key - letter.w) / 2, keyY + (PROMPT.key - letter.h) / 2, { ...plain, color: '#20140a' }, scale);
    drawText(c, words, keyX + PROMPT.key + PROMPT.gap, y + (h - under - words.h) / 2, plain, scale);
    // (held to use, a door: a track along its foot, filling as the key is held)
    if (fill === undefined) return;
    const trackX = x + PROMPT.side, trackW = w - PROMPT.side * 2, trackY = y + h - PROMPT.track - 2;
    c.fillStyle = 'rgba(214,170,92,.25)';
    c.fillRect(trackX, trackY, trackW, PROMPT.track);
    c.fillStyle = '#ffd36a';
    c.fillRect(trackX, trackY, trackW * Math.max(0, Math.min(1, fill)), PROMPT.track);
  };
  return { w: w + PROMPT.shade * 2, h: h + PROMPT.shade * 2, paint };
}

export function floatText(x: number, y: number, z: number, text: string | number, kind: FloatKind = 'dmg', color: number | string = 0xffffff): void {
  const col = hexOf(color);
  const style = floatStyleOf(kind, col);
  const formatted = kind === 'head' || kind === 'crit' ? `${text}!` : String(text);
  const life = kind === 'head' ? 1.3 : kind === 'crit' ? 1.1 : 0.85;
  const fx = x + (Math.random() - 0.5) * 0.6;
  const fz = z + (Math.random() - 0.5) * 0.6;
  const vx = (Math.random() - 0.5) * 40;

  let slot: Floater;
  if (floats.length < MAX_FLOATS) {
    const label = new Label(ORDER.float);
    label.ax = label.ay = 0.5;
    slot = { label, x: fx, y, z: fz, t: 0, life, vx, active: true };
    floats.push(slot);
    floatActiveCount++;
  } else {
    slot = floats[floatCursor];
    floatCursor = (floatCursor + 1) % MAX_FLOATS;
    if (!slot.active) floatActiveCount++;
    slot.x = fx;
    slot.y = y;
    slot.z = fz;
    slot.t = 0;
    slot.life = life;
    slot.vx = vx;
    slot.active = true;
  }

  if (isNumericFloater(formatted)) {
    slot.label.showParts(kind === 'head'
      ? headshotFloatParts(formatted, style, HEADSHOT_LABEL, CAPS, HEADSHOT_GAP)
      : numericFloatParts(formatted, style));
  } else {
    slot.label.show(kind === 'head' ? headshotArt(formatted, style) : textArt(formatted, style));
  }
  slot.label.shown = true;
}

/** how far a clamped label keeps from the screen's edges (px of the UI's reference layout, at the HUD's scale) */
const CLAMP = { side: 40, top: 40, bottom: 110 };

/** A label over a point of the world (`at` gives it each frame; null hides it): `clamp` keeps it on screen, above the
 *  hotbar and below the top (a tall prop seen from close by reaches past the frame); `hides` hides it behind a prop
 *  (`behindProp`: a foe's bar, a dummy's name; a partner's tag shows through, to find them by); `underHeroes` hides
 *  it where a hero nearer the camera covers it on the screen (`behindHero`: a dummy's meter; not a foe's bar, which a
 *  foe ahead of him would lose over his head in a fight). */
export function anchorLabel(order: number, at: () => WorldPos | null, clamp = false, hides = false, underHeroes = false): Label {
  const label = new Label(order);
  anchored.set(label, { label, at, clamp, hides, underHeroes });
  return label;
}

/** how far round a thing a prop is taken as its own (its stand, the dummy's own post), past the prop's circle (m) */
export const OWN_PROP = 0.4;

/**
 * Whether a prop stands between the camera and `to`: the line to it passes through a prop's column (its circle, from
 * the floor under it up its height). The props round `to` (its own) and round the camera (dissolved round the hero,
 * `seeThrough`) don't hide it. Labels are drawn over the frame, so nothing in the scene hides them by itself.
 */
export function behindProp(to: WorldPos): boolean {
  const from = G.camera.position;
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, a = dx * dx + dz * dz;
  if (a < 1e-6) return false;
  for (const o of G.arena.obstacles) {
    if (Math.hypot(to.x - o.x, to.z - o.z) < o.r + OWN_PROP || Math.hypot(from.x - o.x, from.z - o.z) < o.r) continue;
    const ox = from.x - o.x, oz = from.z - o.z, b = ox * dx + oz * dz, c = ox * ox + oz * oz - o.r * o.r;
    const disc = b * b - a * c;
    if (disc <= 0) continue;
    const t0 = Math.max(0, (-b - Math.sqrt(disc)) / a), t1 = Math.min(1, (-b + Math.sqrt(disc)) / a);
    if (t0 >= t1) continue;
    const top = groundHeight(o.x, o.z) + o.h;
    if (Math.min(from.y + dy * t0, from.y + dy * t1) < top) return true;
  }
  return false;
}

/** a hero's body on the screen as a label hides behind it: his joints' outline (`BODY_JOINTS`), each this far round
 *  (m: a sleeve, a robe, the flesh round a bone), and the top of his head this far over its joint (a hood, a helm) */
const BODY_ROUND = 0.15;
const HEAD_TOP = 0.3;
/** the joints his outline is taken from */
const BODY_JOINTS = ['head', 'neck', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'handL', 'handR', 'hips', 'kneeL',
  'kneeR', 'ankleL', 'ankleR'] as const;
const jointAt = new Vec3();

/** A box on the screen (css px). */
interface ScreenBox { left: number; top: number; right: number; bottom: number }

/** A label's box on the screen were it placed at `x`, `y` (css px), as the overlay draws it (`layoutLabels`). */
function labelBox(label: Label, x: number, y: number): ScreenBox {
  const k = uiScales[label.sizedBy] * label.scale, { w, h } = label.size, a = label.anchorAt;
  const left = x - a.x * k, top = y - a.y * k;
  return { left, top, right: left + w * k, bottom: top + h * k };
}

/** `hero`'s outline on the screen from his joints, each `BODY_ROUND` round and his head's top over it (null: none
 *  of it before the camera). What he holds, a staff's crystal over his head, isn't him. */
function heroOutline(hero: Player, camera: PerspectiveCamera): ScreenBox | null {
  const joints = hero.model.joints;
  if (!joints) return null;
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const tan = Math.tan(Maths.degToRad(camera.fov) / 2);
  const add = (point: Vec3, round: number) => {
    const distance = point.distanceTo(camera.position);
    const p = project(point.x, point.y, point.z);
    if (p.behind || distance < 1e-3) return;
    const r = round * window.innerHeight / (2 * distance * tan);
    box.left = Math.min(box.left, p.x - r);
    box.right = Math.max(box.right, p.x + r);
    box.top = Math.min(box.top, p.y - r);
    box.bottom = Math.max(box.bottom, p.y + r);
  };
  for (const name of BODY_JOINTS) add(joints[name].getWorldPosition(jointAt), BODY_ROUND);
  add(joints.head.getWorldPosition(jointAt).setY(jointAt.y + HEAD_TOP), BODY_ROUND);
  return Number.isFinite(box.top) ? box : null;
}

/**
 * Whether a hero nearer the camera than `to` covers `label` on the screen there: its box over his outline (his
 * joints'). From play: "dummy labels appear on top of the character, they should hide" (a dummy's meter hung down
 * over the mage's hood). A hero hidden, fallen or round the camera (his own eyes) doesn't.
 */
export function behindHero(label: Label, to: WorldPos, x: number, y: number): boolean {
  const camera = G.camera as PerspectiveCamera, from = camera.position;
  const far = Math.hypot(to.x - from.x, to.z - from.z);
  const box = labelBox(label, x, y);
  for (const hero of G.players) {
    if (!hero.alive || !hero.obj.visible) continue;
    const near = Math.hypot(hero.pos.x - from.x, hero.pos.z - from.z);
    if (near < BODY_ROUND * 3 || near >= far) continue;
    const outline = heroOutline(hero, camera);
    if (!outline) continue;
    const covered = box.right > outline.left && box.left < outline.right
      && box.bottom > outline.top && box.top < outline.bottom;
    if (covered) return true;
  }
  return false;
}

/** The labels anchored to the world, each with where it's anchored now and whether it's held on the screen
 *  (tools/lab measures them against the camera). */
export function anchoredLabels(): { label: Label; at: WorldPos | null; clamp: boolean }[] {
  return [...anchored.values()].map((a) => ({ label: a.label, at: a.at(), clamp: a.clamp }));
}

/** Takes an anchored label off the screen for good. */
export function removeLabel(label: Label | null | undefined): void {
  if (!label) return;
  anchored.delete(label);
  label.remove();
}

/** Every label where it shows now (run after the camera has moved), and the frame's draw of them laid out. */
export function updateFloaters(dt: number): void {
  // (a float's rise and drift are px of the UI's reference layout, as its text is)
  const u = uiScales.hud;
  const winW = window.innerWidth, winH = window.innerHeight;
  for (let i = 0; i < floats.length; i++) {
    const f = floats[i];
    if (!f.active) continue;
    f.t += dt;
    const k = f.t / f.life;
    if (k >= 1) {
      f.active = false;
      f.label.shown = false;
      f.label.release();
      floatActiveCount--;
      continue;
    }
    projectInto(f.x, f.y, f.z, _proj);
    const rise = 60 * (1 - (1 - k) ** 2);
    f.label.shown = !_proj.behind;
    f.label.x = _proj.x + f.vx * k * u;
    f.label.y = _proj.y - rise * u;
    f.label.scale = f.t < 0.12 ? 1 + (0.12 - f.t) * 6 : 1;
    f.label.alpha = k > 0.6 ? 1 - (k - 0.6) / 0.4 : 1;
  }
  for (const a of anchored.values()) {
    const w = a.at();
    if (!w) { a.label.shown = false; continue; }
    projectInto(w.x, w.y, w.z, _proj);
    a.label.shown = !_proj.behind && !(a.hides && behindProp(w));
    if (!a.label.shown) continue;
    a.label.x = a.clamp ? Math.min(winW - CLAMP.side * u, Math.max(CLAMP.side * u, _proj.x)) : _proj.x;
    a.label.y = a.clamp ? Math.min(winH - CLAMP.bottom * u, Math.max(CLAMP.top * u, _proj.y)) : _proj.y;
    if (a.underHeroes && behindHero(a.label, w, a.label.x, a.label.y)) a.label.shown = false;
  }
  layoutHooks.forEach((hook) => hook());
  layoutLabels();
}

/** what places labels of its own each frame (the floor's names, stacked; a downed partner's marker), after the camera */
const layoutHooks: (() => void)[] = [];
/** Runs `hook` every frame where the labels are placed: after the camera, before they're drawn. */
export function onLayout(hook: () => void): void { layoutHooks.push(hook); }

/** For a harness (tools/lab): how many numbers and words float now. */
export const floatersShown = (): number => floatActiveCount;

export function clearFloaters(): void {
  for (const f of floats) f.label.remove();
  floats.length = 0;
  floatCursor = 0;
  floatActiveCount = 0;
}
