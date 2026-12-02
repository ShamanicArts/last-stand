// The engine's panels as the page writes them (Bulwark's ui.rs, gpu/panels.rs; #973: the game's UI moved off the
// page): a panel's layout and look written as the fixed numbers Bulwark reads (`ui/style.rs`, `ui/look.rs`), and
// the calls that make, change and take away panels by the page's ids, lay them out and find the one under a point.
// What the game builds on them is `ui/kit/`.
import { RUST } from './index';
import { overChanged } from './frameChanged';

/** A length: px of the UI's reference layout, a percent of the container, or auto. */
export type Length = number | `${number}%` | 'auto';
/** Four sides as CSS gives them: one for all, top and bottom then the sides, or top, right, bottom, left. */
export type Sides<T> = T | [T, T] | [T, T, T, T];
type Align = 'start' | 'end' | 'center' | 'stretch' | 'baseline';
type Spread = 'start' | 'end' | 'center' | 'between' | 'around' | 'evenly';

/** A panel's layout, as CSS's flexbox lays it out (grid and block are laid out as flex rows and columns). */
export interface PanelStyle {
  display?: 'flex' | 'none';
  position?: 'relative' | 'absolute';
  direction?: 'row' | 'column' | 'row-reverse' | 'column-reverse';
  wrap?: boolean;
  alignItems?: Align;
  alignSelf?: Align;
  justify?: Spread;
  alignContent?: Spread;
  grow?: number;
  shrink?: number;
  basis?: Length;
  width?: Length;
  height?: Length;
  minWidth?: Length;
  minHeight?: Length;
  maxWidth?: Length;
  maxHeight?: Length;
  margin?: Sides<Length>;
  padding?: Sides<Length>;
  /** each side's border width (px) */
  border?: Sides<number>;
  inset?: Sides<Length>;
  /** between items: one for both, or across and down (px) */
  gap?: number | [number, number];
  overflow?: 'visible' | 'hidden' | 'scroll';
  aspect?: number;
}

/** A shadow under a box: its blur and how far down it falls (px), its colour. */
export interface PanelShadow { blur: number; y?: number; color: string }

/** A panel's look. Colours are CSS's (`#rgb`, `#rrggbb`, `rgb()`, `rgba()`). */
export interface PanelLook {
  /** its fill, or its fill from top to bottom (or round a centre: `radial`) */
  fill?: string | [string, string];
  /** its two fills round a centre across its middle, `y` of the way down, the second reached `stop` of the way to
   *  its farthest corner (CSS's `radial-gradient(circle at 50% y, a, b stop)`) */
  radial?: { y: number; stop: number };
  border?: string;
  /** its corners' radii: one for all, or top left, top right, bottom right, bottom left (px) */
  radius?: Sides<number>;
  /** how much of it, and of all inside it, shows */
  opacity?: number;
  /** faded to nothing, its texts and all inside it are still painted, as if seen (the page's alone, never the
   *  engine's): a tab's page faded out keeps its texts, so shown again it's whole from its first frame */
  keepsTexts?: boolean;
  /** whether it takes the pointer */
  hits?: boolean;
  shadow?: PanelShadow;
  /** how far round from the top, clockwise, its fill reaches, 0 to 1 (CSS's `conic-gradient(fill p, transparent 0)`:
   *  a cooldown's shade) */
  sweep?: number;
  /** how far what's inside it is scrolled up (px) */
  scroll?: number;
  /** its border dashed, each dash this long (px) and its gap as long (CSS's `border-style: dashed`); none: solid */
  dash?: number;
  /** its picture: the overlay's atlas's corners (u, v of the top left, then of the bottom right), a tint, and how far
   *  it reaches past its box each side (px); with none, it's rounded by the panel's corners */
  picture?: { uv: [number, number, number, number]; tint?: string; bleed?: number };
}

/** floats a panel's layout and look take (Bulwark's `STYLE_FLOATS`, `LOOK_FLOATS`) */
export const STYLE_FLOATS = 56;
export const LOOK_FLOATS = 38;

const PX = 1;
const PERCENT = 2;
const ALIGN: Record<Align, number> = { start: 0, end: 1, center: 2, stretch: 3, baseline: 4 };
const SPREAD: Record<Spread, number> = { start: 0, end: 1, center: 2, between: 3, around: 4, evenly: 5 };
const DIRECTION = { row: 0, column: 1, 'row-reverse': 2, 'column-reverse': 3 } as const;
const OVERFLOW = { visible: 0, hidden: 1, scroll: 2 } as const;

/** Four sides of `sides`, top first. */
export function four<T>(sides: Sides<T>): [T, T, T, T] {
  if (!Array.isArray(sides)) return [sides, sides, sides, sides];
  return sides.length === 2 ? [sides[0], sides[1], sides[0], sides[1]] : sides;
}

/** Writes a length's value and unit into `f[at..at+1]`, avoiding temporary 2-element arrays. */
function putLength(f: Float32Array, at: number, length: Length | undefined, scale: number, fallback: Length = 'auto'): void {
  const given = length ?? fallback;
  if (given === 'auto') { f[at] = 0; f[at + 1] = 0; }
  else if (typeof given === 'number') { f[at] = given * scale; f[at + 1] = PX; }
  else { f[at] = parseFloat(given); f[at + 1] = PERCENT; }
}

/** Writes four-sided lengths into `f[at..at+7]`. */
function putSides(f: Float32Array, at: number, sides: Sides<Length>, scale: number): void {
  if (!Array.isArray(sides)) {
    putLength(f, at, sides, scale);
    f[at + 2] = f[at]; f[at + 3] = f[at + 1];
    f[at + 4] = f[at]; f[at + 5] = f[at + 1];
    f[at + 6] = f[at]; f[at + 7] = f[at + 1];
  } else if (sides.length === 2) {
    putLength(f, at, sides[0], scale);
    putLength(f, at + 2, sides[1], scale);
    f[at + 4] = f[at]; f[at + 5] = f[at + 1];
    f[at + 6] = f[at + 2]; f[at + 7] = f[at + 3];
  } else {
    putLength(f, at, sides[0], scale);
    putLength(f, at + 2, sides[1], scale);
    putLength(f, at + 4, sides[2], scale);
    putLength(f, at + 6, sides[3], scale);
  }
}

/** Writes four-sided numeric values scaled by `scale` into `f[at..at+3]`. */
function putNumSides(f: Float32Array, at: number, sides: Sides<number>, scale: number): void {
  if (!Array.isArray(sides)) {
    const v = sides * scale;
    f[at] = v; f[at + 1] = v; f[at + 2] = v; f[at + 3] = v;
  } else if (sides.length === 2) {
    const a = sides[0] * scale, b = sides[1] * scale;
    f[at] = a; f[at + 1] = b; f[at + 2] = a; f[at + 3] = b;
  } else {
    f[at] = sides[0] * scale; f[at + 1] = sides[1] * scale;
    f[at + 2] = sides[2] * scale; f[at + 3] = sides[3] * scale;
  }
}

/** Reusable scratch buffers for `styleFloats` / `lookFloats` (all callers hand the slice synchronously to WASM). */
const styleScratch = new Float32Array(STYLE_FLOATS);
const lookScratch = new Float32Array(LOOK_FLOATS);

/** A layout as Bulwark reads it, every px of the reference layout `scale` of the UI's own. */
export function styleFloats(s: PanelStyle, scale: number): Float32Array {
  const f = styleScratch.fill(NaN);
  f[0] = s.display === 'none' ? 3 : 0;
  f[1] = s.position === 'absolute' ? 1 : 0;
  f[2] = DIRECTION[s.direction ?? 'row'];
  f[3] = s.wrap ? 1 : 0;
  if (s.alignItems) f[4] = ALIGN[s.alignItems];
  if (s.alignSelf) f[5] = ALIGN[s.alignSelf];
  if (s.justify) f[6] = SPREAD[s.justify];
  if (s.alignContent) f[7] = SPREAD[s.alignContent];
  f[8] = s.grow ?? 0;
  f[9] = s.shrink ?? 1;
  putLength(f, 10, s.basis, scale);
  putLength(f, 12, s.width, scale);
  putLength(f, 14, s.height, scale);
  putLength(f, 16, s.minWidth, scale);
  putLength(f, 18, s.minHeight, scale);
  putLength(f, 20, s.maxWidth, scale);
  putLength(f, 22, s.maxHeight, scale);
  putSides(f, 24, s.margin ?? 0, scale);
  putSides(f, 32, s.padding ?? 0, scale);
  putNumSides(f, 40, s.border ?? 0, scale);
  putSides(f, 44, s.inset ?? 'auto', scale);
  const gap = s.gap ?? 0;
  if (Array.isArray(gap)) {
    f[52] = gap[0] * scale;
    f[53] = gap[1] * scale;
  } else {
    f[52] = gap * scale;
    f[53] = gap * scale;
  }
  f[54] = OVERFLOW[s.overflow ?? 'visible'];
  if (s.aspect) f[55] = s.aspect;
  return f;
}

/** A look as Bulwark reads it, every px of the reference layout `scale` of the UI's own. */
export function lookFloats(l: PanelLook, scale: number): Float32Array {
  const f = lookScratch.fill(NaN);
  const top = Array.isArray(l.fill) ? l.fill[0] : l.fill;
  const bottom = Array.isArray(l.fill) ? l.fill[1] : undefined;
  const tc = rgba(top ?? 'transparent');
  f[0] = tc[0]; f[1] = tc[1]; f[2] = tc[2]; f[3] = tc[3];
  if (bottom) {
    const bc = rgba(bottom);
    f[4] = bc[0]; f[5] = bc[1]; f[6] = bc[2]; f[7] = bc[3];
  }
  const bdc = rgba(l.border ?? 'transparent');
  f[8] = bdc[0]; f[9] = bdc[1]; f[10] = bdc[2]; f[11] = bdc[3];
  putNumSides(f, 12, l.radius ?? 0, scale);
  f[16] = l.opacity ?? 1;
  f[17] = l.hits ? 1 : 0;
  if (l.picture) {
    const uv = l.picture.uv;
    f[18] = uv[0]; f[19] = uv[1]; f[20] = uv[2]; f[21] = uv[3];
    if (l.picture.tint) {
      const tint = rgba(l.picture.tint);
      f[22] = tint[0]; f[23] = tint[1]; f[24] = tint[2]; f[25] = tint[3];
    }
    f[33] = (l.picture.bleed ?? 0) * scale;
  }
  if (l.radial) {
    f[34] = l.radial.stop;
    f[35] = l.radial.y;
  }
  if (l.sweep !== undefined) f[36] = l.sweep;
  if (l.dash) f[37] = l.dash * scale;
  f[26] = (l.scroll ?? 0) * scale;
  if (l.shadow) {
    f[27] = l.shadow.blur * scale;
    f[28] = (l.shadow.y ?? 0) * scale;
    const sc = rgba(l.shadow.color);
    f[29] = sc[0]; f[30] = sc[1]; f[31] = sc[2]; f[32] = sc[3];
  }
  return f;
}

const parsed = new Map<string, [number, number, number, number]>();
/** A CSS colour as red, green, blue and alpha, each 0 to 1 (as the page's canvas reads it). */
export function rgba(color: string): [number, number, number, number] {
  const known = parsed.get(color);
  if (known) return known;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color)?.[1];
  let out: [number, number, number, number] = [0, 0, 0, 0];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((d) => d + d).join('') : hex;
    const at = (i: number) => parseInt(full.slice(i * 2, i * 2 + 2), 16) / 255;
    out = [at(0), at(1), at(2), full.length === 8 ? at(3) : 1];
  } else {
    const parts = /^rgba?\(([^)]*)\)$/i.exec(color.trim())?.[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts && parts.length >= 3) out = [parts[0] / 255, parts[1] / 255, parts[2] / 255, parts[3] ?? 1];
  }
  parsed.set(color, out);
  return out;
}

/** The engine's handle, none before it has started. */
const engine = () => RUST.bridge?.handle ?? null;

/** the panels' screen as last sent (`uiScreen`) */
let screenSent = '';

/** The panels' screen: `width` by `height` css px, `scale` of the engine's canvas's pixels each. */
export function uiScreen(width: number, height: number, scale: number): void {
  const screen = `${width} ${height} ${scale}`;
  if (screen !== screenSent) overChanged('the panels\' screen');
  screenSent = screen;
  engine()?.ui_screen(width, height, scale);
}

/** A panel made by the page's id inside `parent` (none: the screen), before its child `before` (none: at its end). */
export function uiMake(id: number, parent: number | null, before: number | null, style: Float32Array,
  look: Float32Array): void {
  overChanged(`panel ${id} made`);
  engine()?.ui_make(id, parent ?? -1, before ?? -1, style, look);
}

/** A panel's layout written again (`fields`: which changed, as a harness says it). */
export function uiRestyle(id: number, style: Float32Array, fields: () => string = () => ''): void {
  overChanged(() => `panel ${id} restyled (${fields()})`);
  engine()?.ui_restyle(id, style);
}

export function uiRelook(id: number, look: Float32Array): void {
  overChanged(`panel ${id} relooked`);
  engine()?.ui_relook(id, look);
}

/** A panel's picture `width` by `height` css px (none: it has none). */
export function uiContent(id: number, size: { w: number; h: number } | null): void {
  overChanged(`panel ${id}'s picture`);
  engine()?.ui_content(id, size ? size.w : -1, size ? size.h : 0);
}

/** A panel moved among its parent's children: before its sibling `before` (none: to the end). */
export function uiMove(id: number, before: number | null): void {
  overChanged(`panel ${id} moved`);
  engine()?.ui_move(id, before ?? -1);
}

export function uiRemove(id: number): void {
  overChanged(`panel ${id} taken away`);
  engine()?.ui_remove(id);
}

/** The topmost panel that takes the pointer at `x`, `y` (css px), if any. */
export function uiHit(x: number, y: number): number | null {
  const id = engine()?.ui_hit(x, y) ?? -1;
  return id < 0 ? null : id;
}

/** how many holds of the layout are open (`holdLayout`) */
let layoutHeld = 0;

/** Whether layout reads are currently held to the last laid-out pass (`holdLayout`). */
export const isLayoutHeld = (): boolean => layoutHeld > 0;

/** `work` done with the layout held: a box read in it is as last laid out, never laid out again for it. A sheet
 *  following its page reads its boxes so (a width a child's share is made from): each read after a change laid the
 *  whole tree out again, a guide page's first frame 143 ms of layouts (`lab guide`, #973), and the tree follows again
 *  the frame after one that changed anything, reading them laid out. */
export function holdLayout<T>(work: () => T): T {
  layoutHeld++;
  try {
    return work();
  } finally {
    layoutHeld--;
  }
}

/** The panels laid out now, if anything changed since they last were. */
export function uiLayout(): void {
  engine()?.ui_update();
}

/** A panel's box (css px) as it will be drawn next, if it's shown (as last laid out, inside `holdLayout`). */
export function uiRect(id: number): { x: number; y: number; w: number; h: number } | null {
  const handle = engine();
  if (!handle) return null;
  if (!layoutHeld) handle.ui_update();
  const r = handle.ui_rect(id);
  return r.length === 4 ? { x: r[0], y: r[1], w: r[2], h: r[3] } : null;
}

/** How many rows the panels' pass draws (the lab's count). */
export const uiRows = (): number => engine()?.ui_rows() ?? 0;
