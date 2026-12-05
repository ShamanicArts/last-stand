// A panel of the game's UI drawn by the engine (#973: the UI moved off the page; engine/ui.ts writes it, Bulwark's
// ui.rs lays it out): a box laid out as CSS's flexbox lays one out, in px of the UI's reference layout at a scale
// (the HUD's, the lobby's or the touch controls', ui/scale.ts), painted by its look, holding other panels, a line of
// text or a picture painted with the canvas (a skill's icon). Either is a
// label of the overlay's (painted into its atlas with the canvas, as the world's labels are, and painted again when
// the atlas is emptied), laid out by its text's box, its shadows reaching past it as CSS's do.
import { G } from '../../state';
import { uiScales } from '../scale';
import { atlasSide, type Slot } from '../overlay/atlas';
import { Label, atlasRepacks, keepAtlas, onFontLoad } from '../overlay/layer';
import { drawText, measure, shadowReach, type TextStyle } from '../overlay/paint';
import { acquireLabel, drainIdleLabels, markPoolHidden, markPoolSeen, releaseLabel, textStyleKey } from './labelPool';
import { normalLine } from './lineHeight';
import { drawWrapped, wrapText, wrappedHeight, type TextAlign } from './wrap';
import { drawRuns, layRuns, runsReach, runsWidths } from './runLayout';
import { contentOf, type Text } from './panelText';
import type { Run } from './runs';
import { engineCanvas } from '../../engine/index';
import { scrolledOut } from './scrolledOut';
import { isScrolling } from './scroll';
import { overChanged } from '../../engine/frameChanged';
import { differs, sameStyle } from './panelCompare';
import { overFrame } from '../../core/renderer';
import { LAYERS, layer, makingScreen, placedBefore, screenNow } from './panelLayers';
export { LAYERS, everyLayer, layer } from './panelLayers';
import { beginFrame, beginPaints, countLayoutRead, countRemoved, countSent, kitFrame, mayPaint, paintMissed } from './kitCounts';
import { forgetWidth, readWidth } from './widthReads';
export { frameTicks, kitFrame, kitSent, labelsWaiting, onFrame, panelsRemoved } from './kitCounts';
import {
  four, holdLayout, isLayoutHeld, lookFloats, styleFloats, uiContent, uiLayout, uiMake, uiMove, uiRect, uiRelook, uiRemove,
  uiRestyle, uiScrolled, uiTakeChanged,
  uiScreen,
  type Length, type PanelLook, type PanelStyle,
} from '../../engine/ui';

/** The UI's scale a panel is drawn at. */
export type Scaled = 'hud' | 'ui' | 'touch' | 'panes';

/** How a picture is painted: its top left at the origin, `scale` the canvas's pixels per px of it. */
export type Paint = (c: CanvasRenderingContext2D, scale: number) => void;

/** Bounded LRU cache for short `sayRuns` measurements & layouts (`Stash (54/60)` <-> `Stash (55/60)`), avoiding
 *  redundant Canvas2D `measureText` calls when toggling back and forth between recently seen headings/counts. */
const runsLayoutCache = new Map<string, { most: number; least: number; reach: number; laid: ReturnType<typeof layRuns> }>();
const RUNS_CACHE_MOST = 64;

const panels = new Set<Panel>();
/** callbacks run each frame right after `keepAtlas()` / `beginPaints()`, before panels refresh or render */
const afterAtlasListeners = new Set<(ratio: number) => void>();
/** Runs `fn` each frame after atlas maintenance (`keepAtlas`), returning an unsubscribe handle. */
export function onAfterAtlas(fn: (ratio: number) => void): () => void {
  afterAtlasListeners.add(fn);
  return () => { afterAtlasListeners.delete(fn); };
}
/** the panels with no parent (the screens, the layers), kept as they're made and taken away: filtered out of every
 *  panel each frame, they were a walk of thousands */
const roots = new Set<Panel>();
/** the panels that scroll (`overflow: 'scroll'`), kept as their style says so: what `scrolledOut` looks into */
const scrollers = new Set<Panel>();
/** the panels far out of a scrolling panel's view this frame, their texts' slots given back (`scrolledOut.ts`) */
let outOfView: Set<Panel> = new Set();
let nextId = 0;
/** the ids given back, for the next panel made */
const freeIds: number[] = [];

/** How many panels are made and not taken away (a harness's: `lab memory` holds it across waves). */
export const livePanels = (): number => nextId - freeIds.length;

export class Panel {
  readonly id: number;
  private styleNow: PanelStyle;
  private lookNow: PanelLook;
  private text: Text | null = null;
  private readonly children = new Set<Panel>();
  /** the scale and canvas ratio its numbers were last written at, and its text painted at */
  private writtenAt = 0;
  private paintedAt = 0;
  /** The atlas slot last sent in this panel's look. A pooled label can be repainted by another panel. */
  private boundSlot: Slot | null = null;
  private removed = false;
  /** whether this panel currently holds a `seenRefs` increment on `this.text.pool` */
  private poolSeen = false;
  /** whether this panel was seen on the last `releaseTree` pass */
  private wasSeen = false;
  /** whether this panel currently has a text/picture waiting to be painted or bound */
  private unpainted = false;
  /** counts across this subtree (including `this`), for O(1) skips in `releaseTree` and `refreshTree` */
  private subtreeTexts = 0;
  private subtreeWrapped = 0;
  private subtreeUnpainted = 0;

  readonly parent: Panel | null;

  /** A panel made inside `parent` (none: on the screen), laid out by `style` and painted by `look`. */
  constructor(parent: Panel | null, style: PanelStyle = {}, look: PanelLook = {},
    readonly scaled: Scaled = parent?.scaled ?? 'hud') {
    this.id = freeIds.pop() ?? nextId++;
    // (a panel made is a change: a tree that made one follows again the next frame, its layout read back then. Not
    // counted, a page written afresh had its boxes sized off a layout not yet made, and the tree settled with the
    // guide's tiles 0 px wide)
    countSent();
    layoutGen++;
    this.parent = parent === null && !makingScreen() ? layer(LAYERS.hud) : parent;
    this.styleNow = style;
    this.noteScrolls();
    this.lookNow = look;
    this.parent?.children.add(this);
    panels.add(this);
    if (!this.parent) roots.add(this);
    const k = this.scale();
    const before = placedBefore()?.id ?? null;
    uiMake(this.id, this.parent?.id ?? null, before, styleFloats(style, k), lookFloats(this.fullLook(), k));
    this.writtenAt = k;
  }

  /** Its layout changed: `style`'s fields over those it had (nothing sent where none differs). */
  style(style: PanelStyle): this {
    // (taken away, its id may be another panel's now, which this would write over: `gone`)
    if (this.removed) return this;
    if (!differs(this.styleNow, style)) return this;
    countSent();
    layoutGen++;
    const was = this.styleNow;
    this.styleNow = { ...this.styleNow, ...style };
    this.noteScrolls();
    uiRestyle(this.id, this.styleFloats(), () => fieldsChanged(was, style));
    return this;
  }

  /** Kept among the panels that scroll while its style says it does. */
  private noteScrolls(): void {
    if (this.styleNow.overflow === 'scroll') scrollers.add(this);
    else scrollers.delete(this);
  }

  /** Its look changed: `look`'s fields over those it had (nothing sent where none differs). */
  look(look: PanelLook): this {
    // (taken away, its id may be another panel's now, which this would write over: `gone`)
    if (this.removed) return this;
    if (!differs(this.lookNow, look)) return this;
    countSent();
    const wasLit = (this.lookNow.opacity ?? 1) > 0 || !!this.lookNow.keepsTexts;
    const wasScroll = this.lookNow.scroll;
    this.lookNow = { ...this.lookNow, ...look };
    const nowLit = (this.lookNow.opacity ?? 1) > 0 || !!this.lookNow.keepsTexts;
    if (wasScroll !== this.lookNow.scroll) layoutGen++;
    else if (wasLit !== nowLit) seenGen++;
    uiRelook(this.id, lookFloats(this.fullLook(), this.scale()));
    return this;
  }

  /** Shown or not (`display: none`). */
  show(shown: boolean): this {
    const display = shown ? 'flex' : 'none';
    return this.styleNow.display === display ? this : this.style({ display });
  }

  /** Propagates `delta` to `subtreeTexts` up to the root. */
  private bumpTexts(delta: number): void {
    for (let p: Panel | null = this; p; p = p.parent) p.subtreeTexts += delta;
  }

  /** Propagates `delta` to `subtreeWrapped` up to the root. */
  private bumpWrapped(delta: number): void {
    for (let p: Panel | null = this; p; p = p.parent) p.subtreeWrapped += delta;
  }

  /** Updates this panel's `unpainted` flag and propagates the delta up to the root. */
  private setUnpainted(want: boolean): void {
    if (this.unpainted === want) return;
    this.unpainted = want;
    const delta = want ? 1 : -1;
    for (let p: Panel | null = this; p; p = p.parent) p.subtreeUnpainted += delta;
  }

  /** Releases this panel's current label (pooled or owned) without clearing `this.text`. */
  private dropTextLabel(): void {
    if (!this.text) return;
    if (this.text.pool) {
      releaseLabel(this.text.pool, this.poolSeen);
      this.poolSeen = false;
    } else {
      this.text.label.remove();
    }
  }

  /** Replaces `this.text`, keeping subtree text/wrap/unpainted counters balanced. */
  private setTextEntry(next: Text | null): void {
    const hadText = this.text !== null;
    const hadWrapped = !!this.text?.align;
    this.text = next;
    const hasText = next !== null;
    const hasWrapped = !!next?.align;
    if (hadText !== hasText) this.bumpTexts(hasText ? 1 : -1);
    if (hadWrapped !== hasWrapped) this.bumpWrapped(hasWrapped ? 1 : -1);
    this.paintedAt = 0;
    this.setUnpainted(hasText);
  }

  /** It says `text` in `style` from now on (painted again only when either changed); nothing at all for '', laid
   *  out as CSS lays out an empty box (no line: as high as its padding and border). With `wrap`, its lines are
   *  broken at its own width inside its padding, standing as `wrap` says: that width is its parent's to give (a
   *  width, a share of the row, or stretched across a column), as its text asks for none. */
  say(text: string, style: TextStyle, wrap: TextAlign | null = null): this {
    // (taken away, its id may be another panel's now, which this would write over: `gone`)
    if (this.removed) return this;
    if (text === '') return this.silence();
    // (by value: a sheet gives a new style each time it follows, and every text was measured and painted again)
    const same = this.text && this.text.text === text && sameStyle(this.text.style, style);
    if (same && this.text!.align === wrap) return this;
    countSent();
    if (wrap) return this.sayWrapped(text, style, wrap);
    const measured = measure(text, style);
    const reach = shadowReach(style);
    const w = Math.ceil(measured.w + reach * 2);
    const h = Math.ceil(measured.h + reach * 2);
    const paint: Paint = (c, s) => drawText(c, measured, reach, reach, style, s);
    // (its line's box as the page's: its line height, or the font's normal one)
    const line = style.line ? style.line * style.size : normalLine(style);
    const lead = line ? (line - measured.h) / 2 : 0;
    const restyle = (this.text?.lead ?? 0) !== lead;
    if (text.length <= 48) {
      const poolKey = `T|${this.scaled}|${text}|${textStyleKey(style)}`;
      const entry = acquireLabel(poolKey, this.scaled, { w, h, paint });
      this.dropTextLabel();
      this.setTextEntry({ text, style, label: entry.label, pool: entry, w: measured.w, h: measured.h, reach, lead, align: null, wrapped: null });
    } else {
      let label: Label;
      if (this.text && !this.text.pool) label = this.text.label;
      else { this.dropTextLabel(); label = new Label(0); }
      label.sizedBy = this.scaled;
      label.show({ w, h, paint });
      this.setTextEntry({ text, style, label, w: measured.w, h: measured.h, reach, lead, align: null, wrapped: null });
    }
    this.sized();
    if (restyle) uiRestyle(this.id, this.styleFloats());
    return this;
  }

  /** It says `runs`, each word in its run's style, laid out at its width as one picture (`runLayout.ts`): broken
   *  into lines there where it `wraps`, standing as `align` says. It asks its one line's width of its layout and
   *  shrinks to its widest word where it wraps and `holdsWords` (CSS's max- and min-content), as tall as its lines
   *  at its width. */
  sayRuns(runs: Run[], align: TextAlign, wraps: boolean, holdsWords = true): this {
    // (taken away, its id may be another panel's now, which this would write over: `gone`)
    if (this.removed) return this;
    if (!runs.length) return this.silence();
    const key = `${align} ${wraps} ${JSON.stringify(runs)}`;
    if (this.text?.runs && this.text.text === key) return this;
    countSent();
    const restyle = (this.text?.lead ?? 0) !== 0;
    const width = this.text?.wrapped?.width ?? 0;
    const shortKey = key.length <= 512;
    const cacheKey = shortKey ? `${Math.round(width * 2)}|${key}` : '';
    const cached = shortKey ? runsLayoutCache.get(cacheKey) : undefined;
    let most: number, least: number, reach: number, useWidth: number, laid: ReturnType<typeof layRuns>;
    if (cached) {
      ({ most, least, reach, laid } = cached);
      useWidth = width > 0 ? width : most;
    } else {
      ({ most, least } = runsWidths(runs));
      reach = runsReach(runs);
      useWidth = width > 0 ? width : most;
      laid = layRuns(runs, useWidth, align, wraps);
      if (shortKey) {
        runsLayoutCache.set(cacheKey, { most, least, reach, laid });
        if (runsLayoutCache.size > RUNS_CACHE_MOST) runsLayoutCache.delete(runsLayoutCache.keys().next().value!);
      }
    }
    const w = Math.ceil(useWidth + reach * 2);
    const h = Math.ceil(laid.height + reach * 2);
    const paint: Paint = (c, s) => drawRuns(c, laid, reach, reach, s);
    if (shortKey) {
      const poolKey = `R|${this.scaled}|${Math.round(useWidth * 2)}|${key}`;
      const entry = acquireLabel(poolKey, this.scaled, { w, h, paint });
      this.dropTextLabel();
      this.setTextEntry({ text: key, style: runs[0].style, label: entry.label, pool: entry, w: useWidth, h: laid.height,
        reach, lead: 0, align, wrapped: { width: useWidth }, runs: { list: runs, wraps, most, least: wraps ? least : most } });
    } else {
      let label: Label;
      if (this.text && !this.text.pool) label = this.text.label;
      else { this.dropTextLabel(); label = new Label(0); }
      label.sizedBy = this.scaled;
      label.show({ w, h, paint });
      this.setTextEntry({ text: key, style: runs[0].style, label, w: useWidth, h: laid.height,
        reach, lead: 0, align, wrapped: { width: useWidth }, runs: { list: runs, wraps, most, least: wraps ? least : most } });
    }
    this.sized();
    if (wraps && holdsWords && this.styleNow.minWidth !== least) this.style({ minWidth: least });
    // (no wider than its parent, as CSS fits a wrapping line to its box: its one line's width asked as a fixed size,
    // a column centring it never narrowed it, and the talk's name plate's "Brother Hollis" stood on one line past it)
    if (wraps && this.styleNow.maxWidth === undefined) this.style({ maxWidth: '100%' });
    if (restyle) uiRestyle(this.id, this.styleFloats());
    return this;
  }

  /** The least width its runs take (CSS's min-content: its widest word where it wraps, else all of it), px of the
   *  reference layout; 0 where it says none. */
  get leastWidth(): number {
    return this.text?.runs?.least ?? 0;
  }

  /** The width its wrapped text was last broken at (px of the reference layout; 0 before it's laid out). */
  get wrapWidth(): number {
    return this.text?.wrapped?.width ?? 0;
  }

  /** `say`'s text broken at its panel's width, as wide as that and as tall as its lines (`wrapAgain`). */
  private sayWrapped(text: string, style: TextStyle, align: TextAlign): this {
    let label: Label;
    if (this.text && !this.text.pool) label = this.text.label;
    else { this.dropTextLabel(); label = new Label(0); }
    label.sizedBy = this.scaled;
    const restyle = (this.text?.lead ?? 0) !== 0;
    const width = this.text?.wrapped?.width ?? 0;
    this.setTextEntry({ text, style, label, w: 0, h: 0, reach: shadowReach(style), lead: 0, align, wrapped: null });
    this.wrapAt(width);
    if (restyle) uiRestyle(this.id, this.styleFloats());
    return this;
  }

  /** Its wrapped text broken again at `width` (px of the reference layout), its picture and size with it. */
  private wrapAt(width: number): void {
    const text = this.text;
    if (!text?.style || !text.align) return;
    const style = text.style;
    const reach = text.reach;
    text.wrapped = { width };
    text.w = width;
    let paint: Paint;
    if (text.runs) {
      const laid = layRuns(text.runs.list, width, text.align, text.runs.wraps);
      text.h = laid.height;
      paint = (c, s) => drawRuns(c, laid, reach, reach, s);
    } else {
      const wrapped = wrapText(text.text, style, width, text.align);
      text.h = wrappedHeight(wrapped);
      paint = (c, s) => drawWrapped(c, wrapped, reach, reach, style, s);
    }
    const w = Math.ceil(width + reach * 2);
    const h = Math.ceil(text.h + reach * 2);
    if (text.runs && text.text.length <= 512) {
      const poolKey = `R|${this.scaled}|${Math.round(width * 2)}|${text.text}`;
      if (text.pool?.key !== poolKey) {
        const entry = acquireLabel(poolKey, this.scaled, { w, h, paint });
        this.dropTextLabel();
        text.label = entry.label;
        text.pool = entry;
      }
    } else {
      text.label.show({ w, h, paint });
    }
    this.paintedAt = 0;
    this.setUnpainted(true);
    this.sized();
  }

  /** Its wrapped text broken again where its panel's width inside its padding and border has changed. */
  private wrapAgain(k: number): void {
    const text = this.text;
    if (!text?.align) return;
    const box = uiRect(this.id);
    if (!box) return;
    const [, right, , left] = four(this.styleNow.padding ?? 0);
    const [, edgeRight, , edgeLeft] = four(this.styleNow.border ?? 0);
    const sides = [right, left].reduce<number>((sum, side) => sum + (typeof side === 'number' ? side : 0), 0);
    const width = Math.max(0, box.w / k - sides - edgeRight - edgeLeft);
    if (Math.abs(width - (text.wrapped?.width ?? -1)) < 0.5) return;
    this.wrapAt(width);
  }

  /** It shows a picture `w` by `h` px painted by `paint`, laid out as an image is, and painted again only when
   *  `key` changes (a skill's icon in a state: `key` names both). When `shared` is true, `key` uniquely identifies the
   *  picture globally across panels and may reuse a pooled atlas slot (`labelPool.ts`). */
  picture(key: string, w: number, h: number, paint: Paint, shared = false): this {
    // (taken away, its id may be another panel's now, which this would write over: `gone`)
    if (this.removed) return this;
    if (this.text && this.text.style === null && this.text.text === key) return this;
    countSent();
    const restyle = (this.text?.lead ?? 0) !== 0;
    if (shared) {
      const poolKey = `P|${this.scaled}|${w}x${h}|${key}`;
      const entry = acquireLabel(poolKey, this.scaled, { w, h, paint });
      this.dropTextLabel();
      this.setTextEntry({ text: key, style: null, label: entry.label, pool: entry, w, h, reach: 0, lead: 0, align: null, wrapped: null });
    } else {
      let label: Label;
      if (this.text && !this.text.pool) label = this.text.label;
      else { this.dropTextLabel(); label = new Label(0); }
      label.sizedBy = this.scaled;
      label.show({ w, h, paint });
      this.setTextEntry({ text: key, style: null, label, w, h, reach: 0, lead: 0, align: null, wrapped: null });
    }
    this.sized();
    if (restyle) uiRestyle(this.id, this.styleFloats());
    return this;
  }

  /** Its text's size handed to the engine's layout as it's said, measured already: sent only once its picture was
   *  painted (at most `PAINTS_A_FRAME` a frame), a new or changed text was laid out at the old one's size or none
   *  until then, and every screen drew squeezed and skewed frames as it opened or changed (from play: "every screen
   *  flickered initially... some screen briefly load skewed badly for like 0.25sec"). */
  private sized(): void {
    if (this.text) {
      layoutGen++;
      uiContent(this.id, contentOf(this.text, this.scale()));
    }
  }

  /** Its layout as the engine takes it: its text's line height laid out as margins round the face's box. */
  private styleFloats(): Float32Array {
    const lead = this.text?.lead ?? 0;
    if (!lead) return styleFloats(this.styleNow, this.scale());
    const [top, right, bottom, left] = four(this.styleNow.margin ?? 0);
    const led = (side: Length) => (typeof side === 'number' ? side + lead : side);
    return styleFloats({ ...this.styleNow, margin: [led(top), right, led(bottom), left] }, this.scale());
  }

  /** It says nothing: its text's picture and size let go. */
  private silence(): this {
    if (!this.text) return this;
    layoutGen++;
    const led = this.text.lead !== 0;
    this.dropTextLabel();
    this.setTextEntry(null);
    this.boundSlot = null;
    uiContent(this.id, null);
    if (led) uiRestyle(this.id, this.styleFloats());
    uiRelook(this.id, lookFloats(this.fullLook(), this.scale()));
    return this;
  }

  /** Its box as it will be drawn next (css px), if it's shown. */
  rect(): { x: number; y: number; w: number; h: number } | null {
    countLayoutRead();
    return uiRect(this.id);
  }

  /** cached laid-out width while `holdLayout` is active within a single frame (`kitFrame()`) */
  private widthAtFrame = -1;
  private widthCached: number | null = null;

  /** Its width as it will be drawn next (css px), if it's shown: a layout read only where it moved since it was last
   *  read (`widthReads.ts`), so what reads a width that stands still settles. */
  width(): number | null {
    let width: number | null;
    if (isLayoutHeld()) {
      const f = kitFrame();
      if (this.widthAtFrame === f) {
        width = this.widthCached;
      } else {
        width = uiRect(this.id)?.w ?? null;
        this.widthAtFrame = f;
        this.widthCached = width;
      }
    } else {
      width = uiRect(this.id)?.w ?? null;
    }
    readWidth(this, this.id, width);
    return width;
  }

  /** Whether it can be seen: it and every panel round it shown and with some opacity (`checkVisibility`'s). */
  /** Its opacity as drawn: its own times every panel's round it. */
  get opacity(): number {
    let opacity = 1;
    for (let panel: Panel | null = this; panel; panel = panel.parent) opacity *= panel.lookNow.opacity ?? 1;
    return opacity;
  }

  get seen(): boolean {
    for (let panel: Panel | null = this; panel; panel = panel.parent) {
      if ((panel.lookNow.opacity ?? 1) <= 0 || panel.styleNow.display === 'none') return false;
    }
    return true;
  }

  /** The panels inside it. */
  get inside(): readonly Panel[] {
    return [...this.children];
  }

  /** Direct read-only view of children (zero-allocation iteration for `scrolledOut`). */
  get childSet(): ReadonlySet<Panel> {
    return this.children;
  }

  /** Its layout as it was last given. */
  get styled(): Readonly<PanelStyle> {
    return this.styleNow;
  }

  /** Its look as set now. */
  get looked(): Readonly<PanelLook> {
    return this.lookNow;
  }

  /** How far what's inside it is scrolled up (px of the reference layout). */
  get scrolled(): number {
    if (!isScrolling(this)) return this.lookNow.scroll ?? 0;
    return (uiScrolled(this.id)?.at ?? 0) / this.scale();
  }

  /** What it says, if anything (the lab reads it). */
  get said(): string {
    return this.text?.text ?? '';
  }

  /** Its words' own width as written (px of its layout), where it says one line of one style; null otherwise.
   *  Words are drawn across their panel's box, so a box wider than this stretches them: the lab holds a panel's
   *  drawn width to it. */
  get wordsWide(): number | null {
    return this.text && !this.text.runs && !this.text.wrapped ? this.text.w : null;
  }

  /** Moved among its parent's panels: before `before` (none, or no panel of that parent's: to the end), all inside
   *  it with it. A list whose order changed keeps its panels so, where they were all made again (sheet.ts's
   *  `followKeyed`). */
  moveBefore(before: Panel | null): this {
    if (this.removed || !this.parent) return this;
    const siblings = this.parent.children;
    const target = before && siblings.has(before) ? before : null;
    const order = [...siblings];
    const cur = order.indexOf(this);
    const want = target ? order.indexOf(target) : order.length;
    if (cur >= 0 && (cur === want - 1 || cur === want)) return this;
    countSent();
    layoutGen++;
    siblings.delete(this);
    if (target) {
      siblings.clear();
      for (const one of order) {
        if (one === this) continue;
        if (one === target) siblings.add(this);
        siblings.add(one);
      }
    } else siblings.add(this);
    uiMove(this.id, target ? target.id : null);
    return this;
  }

  /** Taken away, with every panel inside it. */
  remove(): void {
    // (taken away already, with a panel round it: its id may be another panel's now, which this would take away)
    if (this.removed) return;
    this.forget(true);
    uiRemove(this.id);
  }

  /** Whether it was taken away (its id may be another panel's now): it sends the engine nothing from then on,
   *  whoever still holds it. A held rewrite of the guide's page (`sheetHold.ts`) kept panels a later rewrite had
   *  taken away, and letting go wrote their looks over the new page's texts that had their ids: clicked faster
   *  than frames, a foe's page settled with its words gone for good (`lab guidewalk`'s looks in the engine). */
  get gone(): boolean {
    return this.removed;
  }

  private forget(top: boolean): void {
    if (top) layoutGen++;
    if (top && this.parent) {
      if (this.subtreeTexts) this.parent.bumpTexts(-this.subtreeTexts);
      if (this.subtreeWrapped) this.parent.bumpWrapped(-this.subtreeWrapped);
      if (this.subtreeUnpainted) {
        for (let p: Panel | null = this.parent; p; p = p.parent) p.subtreeUnpainted -= this.subtreeUnpainted;
      }
    }
    this.removed = true;
    countRemoved();
    forgetWidth(this);
    for (const child of [...this.children]) child.forget(false);
    this.dropTextLabel();
    this.parent?.children.delete(this);
    panels.delete(this);
    roots.delete(this);
    scrollers.delete(this);
    freeIds.push(this.id);
  }

  private scale(): number {
    return uiScales[this.scaled];
  }

  /** Its look with its text's picture in it. */
  private fullLook(): PanelLook {
    const slot = this.text?.label.slot;
    if (!this.text || !slot || slot !== this.boundSlot || !this.paintedAt) return this.lookNow;
    const side = atlasSide();
    const pw = Math.ceil(this.text.label.size.w * this.paintedAt);
    const ph = Math.ceil(this.text.label.size.h * this.paintedAt);
    const uv: [number, number, number, number] = [slot.x / side, slot.y / side, (slot.x + pw) / side,
      (slot.y + ph) / side];
    return { ...this.lookNow, picture: { uv, bleed: this.text.reach } };
  }

  /** Written again at the scale now, its text painted again where the atlas let it go or the ratio changed. */
  /** It and every panel inside it brought up to date, `seenRound` whether what's round it is seen: a text not seen
   *  gives its slot of the atlas back (painted, the pause menu's hidden tabs and every screen put away held their
   *  texts' slots, and opening the bug report twice filled the atlas: #973). */
  refreshTree(ratio: number, seenRound: boolean, scalesChanged: boolean, layoutRan: boolean, repacked: boolean): void {
    if (!scalesChanged && this.subtreeTexts === 0) return;
    const seen = this.seenIn(seenRound);
    if (!scalesChanged && !seen) return;
    if (!scalesChanged && !repacked && this.subtreeUnpainted === 0 && (!layoutRan || this.subtreeWrapped === 0)) return;
    if (this.text || scalesChanged) this.refresh(ratio, seen, layoutRan || scalesChanged);
    for (const child of this.children) child.refreshTree(ratio, seen, scalesChanged, layoutRan, repacked);
  }

  /** Its texts not seen give their slots back, and those of every panel inside it: done for the whole screen before
   *  any is painted, so a page scrolled paints what came into view into the slots of what left it. */
  releaseTree(seenRound: boolean): void {
    if (this.subtreeTexts === 0) return;
    const seen = this.seenIn(seenRound);
    if (!seen && !this.wasSeen) return;
    this.wasSeen = seen;
    if (!seen && this.text && (this.boundSlot || this.poolSeen || (!this.text.pool && this.text.label.slot))) {
      this.letSlotGo();
    }
    for (const child of this.children) child.releaseTree(seen);
  }

  /** Its text's slot of the atlas given back, and its picture taken from its look in the engine: kept there, it
   *  pointed at a slot another text is painted into next, drawn as that text's words wherever it showed before
   *  it's painted again (a page scrolled back on a frame whose paints were spent; `lab guidewalk`'s looks). */
  private letSlotGo(): void {
    if (this.text?.pool) {
      if (this.poolSeen) {
        markPoolHidden(this.text.pool);
        this.poolSeen = false;
      }
    } else {
      this.text?.label.release();
    }
    this.paintedAt = 0;
    if (this.text) this.setUnpainted(true);
    if (this.boundSlot) {
      this.boundSlot = null;
      uiRelook(this.id, lookFloats(this.fullLook(), this.scale()));
    }
  }

  /** The texts seen in it and every panel inside it that hold no slot of the atlas, so draw nothing (`textsUnpainted`). */
  unpaintedTree(seenRound: boolean, out: string[]): void {
    if (this.subtreeTexts === 0) return;
    const seen = this.seenIn(seenRound);
    if (!seen) return;
    if (this.text && (this.unpainted || !this.text.label.slot) && this.text.w > 0) out.push(this.text.text);
    for (const child of this.children) child.unpaintedTree(seen, out);
  }

  /** Whether it's seen, `seenRound` whether what's round it is: shown, with some opacity (or faded but keeping its
   *  texts, `keepsTexts`), near its scroll's view. A tab's page faded out gave its texts back, and shown again it drew
   *  its first frame with them unmeasured, wrapped narrow and squeezed (from play: "when clicking between
   *  sections... there is noticeable flicker"; `lab ui --states pauseTabSwitch`). */
  private seenIn(seenRound: boolean): boolean {
    const lit = (this.lookNow.opacity ?? 1) > 0 || !!this.lookNow.keepsTexts;
    return seenRound && lit && this.styleNow.display !== 'none' && !outOfView.has(this);
  }

  private refresh(ratio: number, seen: boolean, mayWrap: boolean): void {
    const k = this.scale();
    if (this.text?.align && (mayWrap || this.text.wrapped === null)) this.wrapAgain(k);
    const text = this.text;
    let relook = false;
    if (text && !seen && (this.boundSlot || this.poolSeen || (!text.pool && text.label.slot))) this.letSlotGo();
    if (text && seen) {
      if (text.pool && !this.poolSeen) {
        markPoolSeen(text.pool);
        this.poolSeen = true;
      }
      const paint = ratio * k;
      const label = text.label;
      if ((!label.slot || label.painted !== paint) && mayPaint()) {
        label.paint(paint);
        if (label.refused) {
          // (free any warm idle slots and retry once before declaring the atlas full)
          drainIdleLabels();
          label.paint(paint);
        }
        if (label.refused) paintMissed();
      }
      // A repack can displace a settled picture after this frame's paints are spent. Keep it queued
      // for the next frame and stop the engine from sampling the slot's new contents.
      const slot = label.painted === paint ? label.slot : null;
      const paintedAt = slot ? paint : 0;
      this.setUnpainted(!slot);
      if (this.boundSlot !== slot || this.paintedAt !== paintedAt) {
        this.boundSlot = slot;
        this.paintedAt = paintedAt;
        if (slot) uiContent(this.id, contentOf(text, k));
        relook = true;
      }
    }
    if (this.writtenAt !== k) {
      this.writtenAt = k;
      uiRestyle(this.id, this.styleFloats());
      relook = true;
      if (text) uiContent(this.id, contentOf(text, k));
    }
    if (relook) uiRelook(this.id, lookFloats(this.fullLook(), k));
  }

  /** Updates single-line `normalLine` leading once web fonts finish loading so mounted panels do not keep fallback metrics. */
  refreshLineLead(): void {
    const text = this.text;
    if (!text || !text.style || text.align || text.runs || text.style.line) return;
    const line = normalLine(text.style);
    const lead = line ? (line - text.h) / 2 : 0;
    if (text.lead === lead) return;
    text.lead = lead;
    layoutGen++;
    uiRestyle(this.id, this.styleFloats());
  }
}

onFontLoad(() => {
  runsLayoutCache.clear();
  for (const panel of panels) panel.refreshLineLead();
});


export const panelCount = (): number => panels.size;

/** The scrolling panel shown under (`x`, `y`) css px, the innermost if one is inside another (the Alt cursor's wheel,
 *  `ui/altCursor.ts`: the engine takes the wheel where the browser's event says, and under the mouse's lock that's
 *  where the lock was taken, not where the cursor is drawn). */
export function scrollerAt(x: number, y: number): Panel | null {
  let found: Panel | null = null;
  for (const panel of scrollers) {
    const box = panel.seen ? panel.rect() : null;
    if (!box || x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h) continue;
    if (!found || within(panel, found)) found = panel;
  }
  return found;
}

/** Whether `inner` is inside `outer`. */
function within(inner: Panel, outer: Panel): boolean {
  for (let at = inner.parent; at; at = at.parent) if (at === outer) return true;
  return false;
}

/**
 * Every text seen now that holds no slot of the atlas, so is drawn as nothing (its key, its words): a full atlas
 * never repacked left the guide's words blank while the game was paused (`keepAtlas`; `lab guidewalk`). Read after
 * the kit has made what it shows (`stillMaking`): a text waiting for its turn to be painted has none yet either.
 */
export function textsUnpainted(): string[] {
  const out: string[] = [];
  for (const panel of roots) panel.unpaintedTree(true, out);
  return out;
}

/** The fields of `next` that differ from `now`'s, named (what a still frame's harness says changed). */
function fieldsChanged(now: object, next: object): string {
  const was = now as Record<string, unknown>;
  const given = next as Record<string, unknown>;
  return Object.keys(given).filter((key) => JSON.stringify(given[key]) !== JSON.stringify(was[key])).join(', ');
}

/** Incremented only on layout/scroll/structure changes (never on pure opacity/color look changes like the chevron glow). */
let layoutGen = 0;
/** Incremented each time `uiLayout()` runs, so `widthReads.ts` skips polling `uiRect` on idle frames. */
let laidGen = 0;
export const uiLaidGen = (): number => laidGen;
/** Incremented when a panel's visibility (`opacity > 0 || keepsTexts`) flips without changing layout. */
let seenGen = 0;
let lastLayoutGen = -1;
let lastSeenGen = -1;
let lastRepacks = -1;
let lastRatio = -1;
let lastScales = { hud: -1, ui: -1, touch: -1, panes: -1 };
let lastScreen = '';

/** Every panel brought up to date before the engine's frame (the screen's size and ratio, each text painted), all
 *  of them shown or not. */
function refreshPanels(shown: boolean): void {
  const canvas = engineCanvas();
  if (!canvas) return;
  // (an animation's step may make the first panel, and the screen's with it)
  overFrame.part('render: before the panels');
  beginFrame();
  overFrame.part('render: the panels\' sheets followed');
  const screen = screenNow();
  if (!screen) return;
  uiScreen(innerWidth, innerHeight, canvas.width / Math.max(1, innerWidth));
  screen.show(shown);
  // (shown again after a draw apart, which faded it out: `hidePanels`)
  screen.look({ opacity: 1 });
  const ratio = G.renderer.getPixelRatio();
  const screenKey = `${innerWidth}x${innerHeight}@${canvas.width}`;
  const screenChanged = screenKey !== lastScreen;
  lastScreen = screenKey;
  const scalesChanged = ratio !== lastRatio || uiScales.hud !== lastScales.hud || uiScales.ui !== lastScales.ui
    || uiScales.touch !== lastScales.touch || uiScales.panes !== lastScales.panes;
  if (scalesChanged) {
    lastRatio = ratio;
    lastScales = { hud: uiScales.hud, ui: uiScales.ui, touch: uiScales.touch, panes: uiScales.panes };
  }
  // (the engine's glides stepped; a scroller moved is looked at again, `scrolledOut`, and the frame drawn)
  uiLayout();
  if (uiTakeChanged()) {
    layoutGen++;
    overChanged('a panel scrolled');
  }
  const layoutRan = layoutGen !== lastLayoutGen || screenChanged || scalesChanged;
  const seenChanged = layoutRan || seenGen !== lastSeenGen;
  lastLayoutGen = layoutGen;
  lastSeenGen = seenGen;
  if (layoutRan) outOfView = scrolledOut(scrollers);
  if (seenChanged) {
    for (const panel of roots) panel.releaseTree(true);
  }
  // (the texts not seen given back first, so a full atlas of them is packed again before this frame's paints)
  keepAtlas();
  const repacked = atlasRepacks.count !== lastRepacks;
  lastRepacks = atlasRepacks.count;
  beginPaints();
  for (const fn of afterAtlasListeners) fn(ratio);
  // (laid out once, every wrapped text's width read off that layout: read fresh, each text broken again laid the
  // whole tree out for the next one's read, and the guide's page, thousands of panels, was laid out a dozen times in
  // a frame, 30 to 70 ms; a text whose new height moves another's width is broken again the frame after)
  if (layoutRan) {
    uiLayout();
    laidGen++;
  }
  holdLayout(() => {
    for (const panel of roots) panel.refreshTree(ratio, true, scalesChanged, layoutRan, repacked);
  });
  overFrame.part('render: the panels\' texts painted');
}
overFrame.panels = refreshPanels;
// (faded out for a draw apart, never taken out of the layout: shown and hidden by `display`, every panel was laid
// out twice a frame while the guide's portraits were drawn, and every screen's sheet followed its page again, the
// open guide 57 ms a frame till all were made)
overFrame.hidePanels = () => { screenNow()?.look({ opacity: 0 }); };
