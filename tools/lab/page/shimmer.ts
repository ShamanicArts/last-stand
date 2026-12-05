// `lab shimmer`: what is thinner than a pixel or two in every place (a slit between the palisade's logs, a pole, a
// twig) as the player walks and strafes past it, every frame drawn and read back (from play, of the village's square:
// thin bright strands by a tree trunk popping in and out as the camera strafed, a pale pole changing length frame to
// frame, the same with specular anti-aliasing as without: no highlight but geometry). Its walks are `lab sparkle`'s
// (`sparklePlaces.ts`): the hero stood, the game's clock stood still and the camera alone moved a walk's step a frame.
// The place's meshes are taken by their names as parts (a part's meshes hidden together), and each part is read by
// the frame drawn with it and the same frame drawn without it: how far the two differ is how much of it a pixel
// shows, and a dip in that one or two pixels wide is a slit, a peak a strand, each weighed by what it shows
// (`thinPixels.ts`). A slit or strand narrower than a pixel is drawn where it covers a pixel's middle and not where
// it falls between them, so its light pops in and out as the camera moves; one wide enough to be drawn in every frame
// changes smoothly. Each part's thin light is summed in squares of the screen (`TILE`) and judged square by square as
// `lab sparkle` judges a highlight's (`sparkleJudge.ts`: its flicker and its blinks), the part by its worst square.
// The parts read are those whose thin light already changes over three runs of three frames of a walk
// (`CHOOSE_FRAMES`), the most changing `CHOSEN_MOST` of them: the square's 45 parts drawn without each in each of
// its 90 frames, a frame drawn and read back whole 61 ms here, a walk took over ten minutes. `--canary` stands a dark
// board with a slit 2 mm wide before each walk, a white panel behind it, which must be read as shimmering.
import { boundsOf, Box3, InstancedMesh, Mat4, Mesh, Node, shapes, UnlitMaterial, Vec3 } from './sceneApi.ts';
import type { Lab, Pictured, Report, Tile } from './lab';
import { G } from '../../../src/state';
import { holdAdaptation } from '../../../src/core/renderer';
import type { QualityLevel } from '../../../src/data/quality';
import { drawFrame, type Canvas, type CanvasBox } from './light';
import { drawnWhole } from './gpuTurns';
import { judge, judgedLine, LEAST_LIGHT, sparkles, type Judged } from './sparkleJudge';
import type { Thing } from './sparkleThings';
import { atLevel, folkIn, heldStripOf, moveCamera, placesOf, standFor, tileOf } from './sparkle';
import { groupOf, openPlace, WALK_FRAMES, WALK_STEP, type Place, type Walk } from './sparklePlaces';
import { lumaOf, thinOf } from './thinPixels';

export interface ShimmerOptions {
  canary: boolean;
  /** the quality levels each walk is read at (High alone by default) */
  levels?: QualityLevel[];
  /** the places walked, by their labels (`sparklePlaces.ts`; all by default) */
  places?: string[];
  /** the walks read in each place, by their labels (all by default) */
  walks?: string[];
  /** the parts read in each walk, by their names, in place of those its runs choose */
  parts?: string[];
  /** a point of the screen (shares of its width from the left and its height from the top) each walk's frames are
   *  pictured round, zoomed, the same box on every side: one place compared across commits, where the worst part's
   *  strip is round each side's own worst */
  close?: [number, number];
}

/** the middles of the runs of three frames a walk's parts are chosen by, the flicker over them a part needs to be
 *  read (half `FLICKER_MOST`'s: three runs see few of a walk's pops) and the most parts read a walk */
const CHOOSE_FRAMES = [20, 45, 70];
const CHOSEN_FLICKER = 0.25;
const CHOSEN_MOST = 8;
/** the side of the screen's squares a part's thin light is judged by (px of the canvas): judged whole, the palisade
 *  round the screen, a few slits popping among its thousands of steady edges, flickered 0.04 of its light; in
 *  squares of 128 px 0.2, of 32 px 0.62 */
const TILE = 32;
/** the frames drawn at a stand before its walk is read, unread */
const STEADY_DRAWS = 4;
/** the worst part's strip: its frames, its box round its worst tile's middle (px of the canvas), its zoom */
const STRIP_FRAMES = 6;
const STRIP_WIDTH = 160;
const STRIP_HEIGHT = 100;
const STRIP_ZOOM = 4;
/** the first of the frames a close strip pictures (`--close`): those of the screen's middle strip */
const CLOSE_FIRST = 40;
/** how many of the parts that shimmer are ranked a line each */
const RANKED_MOST = 100;
/** the canary: how far before the walk's middle its board stands (m), the board's width and height, from a slit to
 *  the next and a slit's width, and how far behind it the white panel stands (m). A slit alone crossed a square of
 *  `TILE` in a few frames of the strafe, and no square read light enough to judge it; a comb as wide as the walk
 *  keeps slits in every square it stands in, as the palisade does. */
const CANARY_AHEAD = 4;
const BOARD_WIDE = 8;
const BOARD_HIGH = 1;
const SLIT_PITCH = 0.08;
const SLIT = 0.002;
const PANEL_BEHIND = 0.25;

/** the box read of a frame drawn only to be drawn: a pixel */
const UNREAD: CanvasBox = { left: 0, bottom: 0, width: 1, height: 1 };

/** A part of a place: its name, its meshes (hidden together) and the box round them. */
interface Part {
  thing: Thing;
  meshes: Mesh[];
}

/** What a walk read: its parts, each one's thin light tile by tile frame by frame (null: off the screen), the frames
 *  as drawn and the screen's tiles. */
interface WalkRead {
  parts: Part[];
  read: (Float64Array | null)[][];
  frames: Canvas[];
  tiling: Tiling;
}

/** The name a mesh's part goes by: its own, else its parent's. */
function partName(mesh: Mesh): string {
  return mesh.name || mesh.parent?.name || 'unnamed';
}

/** The meshes shown under `group` (a hidden branch left out), by their parts' names. */
function partsOf(group: Node): Part[] {
  const byName = new Map<string, Mesh[]>();
  const visit = (node: Node): void => {
    if (!node.visible) return;
    if ((node as Mesh).isMesh) {
      const name = partName(node as Mesh);
      byName.set(name, [...(byName.get(name) ?? []), node as Mesh]);
    }
    for (const child of node.children) visit(child);
  };
  visit(group);
  return [...byName].map(([name, meshes]) => partOfMeshes(name, meshes));
}

/** The box round `mesh` where it stands: an instanced one's round each of its instances (`boundsOf` takes its
 *  geometry's box alone, where its first instance would stand). */
function boxOfMesh(mesh: Mesh): Box3 {
  if (!(mesh as InstancedMesh).isInstancedMesh) return boundsOf(mesh);
  const instanced = mesh as InstancedMesh;
  if (!instanced.geometry.boundingBox) instanced.geometry.computeBoundingBox();
  const box = new Box3();
  const matrix = new Mat4();
  for (let index = 0; index < instanced.count; index++) {
    instanced.getMatrixAt(index, matrix).premultiply(instanced.matrixWorld);
    box.union(instanced.geometry.boundingBox!.clone().applyMatrix4(matrix));
  }
  return box;
}

/** A part of `meshes`, named `name`, its box round them where they stand. */
function partOfMeshes(name: string, meshes: Mesh[]): Part {
  const box = new Box3();
  for (const mesh of meshes) box.union(boxOfMesh(mesh));
  return { thing: { name, box, faceted: false }, meshes };
}

/** `box`'s place on a canvas `width` by `height` as the game's camera sees it now: the whole canvas where a corner of
 *  it is behind the camera (the palisade's ring stands round it), null where it's off the canvas. */
function screenBoxOf(box: Box3, width: number, height: number): CanvasBox | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const corner = new Vec3(x, y, z);
        if (corner.clone().applyMatrix4(G.camera.matrixWorldInverse).z > -G.camera.near) {
          return { left: 0, bottom: 0, width, height };
        }
        const ndc = corner.project(G.camera);
        xs.push((ndc.x + 1) / 2 * width);
        ys.push((ndc.y + 1) / 2 * height);
      }
    }
  }
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const right = Math.min(width, Math.ceil(Math.max(...xs)));
  const bottom = Math.max(0, Math.floor(Math.min(...ys)));
  const top = Math.min(height, Math.ceil(Math.max(...ys)));
  return right > left && top > bottom ? { left, bottom, width: right - left, height: top - bottom } : null;
}

/** The frame drawn now, `box` of it read (the whole where none): drawn once unread first, as the engine shows a mesh
 *  hidden or shown again a frame after it's told (drawn once, a part's frame without it was the frame without the
 *  part read before it, and every part read the same light). */
function settledFrame(lab: Lab, box?: CanvasBox): Canvas {
  drawFrame(lab, UNREAD);
  return drawFrame(lab, box);
}

/** `box` of a frame's luma `width` wide, its rows from the bottom up. */
function cropOf(luma: Float32Array, width: number, box: CanvasBox): Float32Array {
  const crop = new Float32Array(box.width * box.height);
  for (let row = 0; row < box.height; row++) {
    const from = (box.bottom + row) * width + box.left;
    crop.set(luma.subarray(from, from + box.width), row * box.width);
  }
  return crop;
}

/** The screen's tiles a canvas `width` by `height` is cut into, `TILE` px a side. */
interface Tiling {
  across: number;
  up: number;
}

const tilingOf = (width: number, height: number): Tiling => ({
  across: Math.ceil(width / TILE),
  up: Math.ceil(height / TILE),
});

/** What `part` shows thin in the frame just drawn (`shown`, its luma `width` by `height`), tile by tile of the
 *  screen: the frame drawn again without it and the two told apart over its box on the screen. Null where it's off
 *  the screen. */
function thinOfPart(lab: Lab, part: Part, shown: Float32Array, width: number, height: number): Float64Array | null {
  const box = screenBoxOf(part.thing.box, width, height);
  if (!box) return null;
  const visible = part.meshes.map((mesh) => mesh.visible);
  for (const mesh of part.meshes) mesh.visible = false;
  let hidden: Canvas;
  try {
    hidden = settledFrame(lab, box);
  } finally {
    part.meshes.forEach((mesh, at) => {
      mesh.visible = visible[at];
    });
  }
  const tiling = tilingOf(width, height);
  const tiles = new Float64Array(tiling.across * tiling.up);
  const into = (x: number, y: number, light: number): void => {
    const tile = Math.floor((y + box.bottom) / TILE) * tiling.across + Math.floor((x + box.left) / TILE);
    tiles[tile] += light;
  };
  thinOf(cropOf(shown, width, box), lumaOf(hidden.pixels), box.width, box.height, into);
  return tiles;
}

/** One tile's light frame by frame out of a part's frames read (NaN where the part was off the screen). */
function tileLight(frames: (Float64Array | null)[], tile: number): number[] {
  return frames.map((tiles) => (tiles ? tiles[tile] : NaN));
}

/** A tile's flicker over runs of three frames (`lights`, a run's three in turn): its middles' change against the
 *  line between their neighbours, a share of their light; and its mean light. */
function runFlicker(lights: number[]): { flicker: number; mean: number } {
  let changed = 0;
  let total = 0;
  for (let run = 0; run + 2 < lights.length; run += 3) {
    const [before, middle, after] = lights.slice(run, run + 3);
    if ([before, middle, after].some(Number.isNaN)) continue;
    changed += Math.abs(middle - (before + after) / 2);
    total += middle;
  }
  return { flicker: total > 0 ? changed / total : 0, mean: total / CHOOSE_FRAMES.length };
}

/** A part as its runs of three frames read it: its tile most changing among those with light enough to read. */
interface Chosen {
  part: Part;
  flicker: number;
  mean: number;
}

/** How many of the parts most changing over the runs a walk's line names, chosen or not. */
const NAMED_RUNS = 4;

/** A part's tile most changing over its runs, among those with light enough to read; null where none has. */
function chosenOf(part: Part, frames: (Float64Array | null)[], tiles: number): Chosen | null {
  let chosen: Chosen | null = null;
  for (let tile = 0; tile < tiles; tile++) {
    const read = runFlicker(tileLight(frames, tile));
    if (read.mean < LEAST_LIGHT) continue;
    if (!chosen || read.flicker > chosen.flicker) chosen = { part, ...read };
  }
  return chosen;
}

/** Every part with light enough to read in a tile, as the runs of three frames round `CHOOSE_FRAMES` read it, the
 *  most changing first; the camera moved there and back. */
function chosenParts(lab: Lab, walk: Walk, parts: Part[]): Chosen[] {
  const frames = parts.map((): (Float64Array | null)[] => []);
  let at = 0;
  let tiles = 0;
  for (const middle of CHOOSE_FRAMES) {
    for (const frame of [middle - 1, middle, middle + 1]) {
      moveCamera(walk.way, (frame - at) * WALK_STEP);
      at = frame;
      const shown = settledFrame(lab);
      const tiling = tilingOf(shown.width, shown.height);
      tiles = tiling.across * tiling.up;
      const luma = lumaOf(shown.pixels);
      parts.forEach((part, index) => {
        frames[index].push(thinOfPart(lab, part, luma, shown.width, shown.height));
      });
    }
  }
  moveCamera(walk.way, -at * WALK_STEP);
  const chosen = parts.map((part, index) => chosenOf(part, frames[index], tiles));
  const lit = chosen.filter((one): one is Chosen => one !== null);
  return lit.sort((one, other) => other.flicker - one.flicker);
}

/** The runs' most changing parts as a line names them. */
function runsLine(runs: Chosen[]): string {
  const named = runs.slice(0, NAMED_RUNS).map((one) => `${one.part.thing.name} ${one.flicker.toFixed(2)} of `
    + one.mean.toFixed(1));
  return `  over the runs of three frames, each part's tile most changing: ${named.join(', ') || 'none'}`;
}

/** A walk's frames drawn and read: the camera moved a step a frame from where the game left it, the clock still. */
function walkFrames(lab: Lab, walk: Walk, parts: Part[]): WalkRead {
  const read = parts.map((): (Float64Array | null)[] => []);
  const frames: Canvas[] = [];
  for (let frame = 0; frame < WALK_FRAMES; frame++) {
    const shown = settledFrame(lab);
    frames.push(shown);
    const luma = lumaOf(shown.pixels);
    parts.forEach((part, at) => {
      read[at].push(thinOfPart(lab, part, luma, shown.width, shown.height));
    });
    moveCamera(walk.way, WALK_STEP);
  }
  const tiling = tilingOf(frames[0].width, frames[0].height);
  return { parts, read, frames, tiling };
}

/** A part judged by its worst tile: the tile that shimmers most, else the most flickering with light enough to read
 *  (null where none has). */
interface PartJudged {
  one: Judged;
  tile: number;
}

/** `part`'s tiles judged, its worst kept. */
function judgedPart(part: Part, frames: (Float64Array | null)[], tiling: Tiling): PartJudged | null {
  let worst: PartJudged | null = null;
  for (let tile = 0; tile < tiling.across * tiling.up; tile++) {
    const one = judge({ thing: part.thing, light: tileLight(frames, tile) });
    if (one.mean < LEAST_LIGHT) continue;
    const worse = !worst || (sparkles(one) && !sparkles(worst.one)) || (sparkles(one) === sparkles(worst.one)
      && one.flicker > worst.one.flicker);
    if (worse) worst = { one, tile };
  }
  return worst;
}

/** The canary: a dark board of slats `SLIT` apart, a white panel behind it, standing `CANARY_AHEAD` m before the
 *  camera as it stands at the walk's middle and facing it; the board a part of its own, the panel none. */
function plantBoard(walk: Walk): { part: Part; planted: Node } {
  const middle = G.camera.position.clone()
    .add(new Vec3(...walk.way).applyQuaternion(G.camera.quaternion).multiplyScalar((WALK_FRAMES * WALK_STEP) / 2));
  const ahead = G.camera.getWorldDirection(new Vec3());
  const planted = new Node();
  planted.position.copy(middle.addScaledVector(ahead, CANARY_AHEAD));
  planted.quaternion.copy(G.camera.quaternion);
  const dark = new UnlitMaterial({ color: 0x181818 });
  const white = new UnlitMaterial({ color: 0xffffff });
  const slat = shapes.plane(SLIT_PITCH - SLIT, BOARD_HIGH);
  const slats: Mesh[] = [];
  const count = Math.round(BOARD_WIDE / SLIT_PITCH);
  for (let at = 0; at < count; at++) {
    const one = new Mesh(slat, dark);
    one.position.set((at - (count - 1) / 2) * SLIT_PITCH, 0, 0);
    planted.add(one);
    slats.push(one);
  }
  const panel = new Mesh(shapes.plane(BOARD_WIDE * 1.2, BOARD_HIGH * 1.5), white);
  panel.position.set(0, 0, -PANEL_BEHIND);
  planted.add(panel);
  G.scene.add(planted);
  planted.updateMatrixWorld(true);
  return { part: partOfMeshes('the canary\'s slits', slats), planted };
}

/** The strip of a part's worst frames: a box round the middle of its worst tile, frame by frame. */
function worstStrip(read: WalkRead, worst: PartJudged, label: string, note: string): Pictured {
  const first = Math.max(0, Math.min(WALK_FRAMES - STRIP_FRAMES, worst.one.worstFrame - 2));
  const canvas = read.frames[first];
  const middleX = (worst.tile % read.tiling.across + 0.5) * TILE;
  const middleY = (Math.floor(worst.tile / read.tiling.across) + 0.5) * TILE;
  const left = Math.round(Math.max(0, Math.min(canvas.width - STRIP_WIDTH, middleX - STRIP_WIDTH / 2)));
  const bottom = Math.round(Math.max(0, Math.min(canvas.height - STRIP_HEIGHT, middleY - STRIP_HEIGHT / 2)));
  const box = { left, bottom, right: left + STRIP_WIDTH, top: bottom + STRIP_HEIGHT };
  const tiles: Tile[] = [];
  for (let frame = first; frame < first + STRIP_FRAMES; frame++) {
    tiles.push(tileOf(read.frames[frame], box, `frame ${frame}`, STRIP_ZOOM));
  }
  return { label, tiles, notes: [note] };
}

/** The strip round a point of the screen (`ShimmerOptions.close`): the same box frame by frame, on any commit. */
function closeStrip(read: WalkRead, close: [number, number], label: string, note: string): Pictured {
  const canvas = read.frames[CLOSE_FIRST];
  const [across, down] = close;
  const middleX = across * canvas.width;
  const middleY = (1 - down) * canvas.height;
  const left = Math.round(Math.max(0, Math.min(canvas.width - STRIP_WIDTH, middleX - STRIP_WIDTH / 2)));
  const bottom = Math.round(Math.max(0, Math.min(canvas.height - STRIP_HEIGHT, middleY - STRIP_HEIGHT / 2)));
  const box = { left, bottom, right: left + STRIP_WIDTH, top: bottom + STRIP_HEIGHT };
  const tiles: Tile[] = [];
  for (let frame = CLOSE_FIRST; frame < CLOSE_FIRST + STRIP_FRAMES; frame++) {
    tiles.push(tileOf(read.frames[frame], box, `frame ${frame}`, STRIP_ZOOM));
  }
  return { label, tiles, notes: [note] };
}

/** A part that shimmered, and where: its place and walk. */
interface Offender {
  where: string;
  one: Judged;
}

/** What one walk said: its strips (the screen's middle, and its worst part's where one shimmers), the parts that
 *  shimmered, and whether the canary's board was caught. */
interface WalkResult {
  held: Pictured;
  /** the strip round `--close`'s point, where one was asked */
  close: Pictured | null;
  worst: { strip: Pictured; flicker: number } | null;
  offenders: Offender[];
  planted: boolean;
  caught: boolean;
}

/** One walk at one level: the hero stood, the game settled, the clock stood still, the parts chosen and the frames
 *  read; its lines, its strips, what shimmered and whether the canary's board was caught. */
async function readWalk(lab: Lab, place: Place, walk: Walk, level: QualityLevel, options: ShimmerOptions,
  lines: string[], setUpAt: Vec3): Promise<WalkResult> {
  const group = groupOf(place.scene);
  await standFor(lab, walk, group, setUpAt);
  const hidden = [lab.model.root, ...folkIn(group)];
  const shown = hidden.map((object) => object.visible);
  for (const object of hidden) object.visible = false;
  const board = options.canary ? plantBoard(walk) : null;
  const eye = G.camera.position.clone();
  holdAdaptation(true);
  try {
    await drawnWhole(() => drawFrame(lab));
    for (let draw = 0; draw < STEADY_DRAWS; draw++) drawFrame(lab);
    const all = partsOf(group);
    const named = options.parts;
    const runs = named?.length ? [] : chosenParts(lab, walk, all);
    const changing = runs.filter((one) => one.flicker >= CHOSEN_FLICKER).slice(0, CHOSEN_MOST);
    const parts = named?.length
      ? all.filter((part) => named.includes(part.thing.name))
      : changing.map((one) => one.part);
    if (board) parts.push(board.part);
    const read = walkFrames(lab, walk, parts);
    const judged = parts.map((part, at) => judgedPart(part, read.read[at], read.tiling));
    const lit = judged.filter((one): one is PartJudged => one !== null);
    lit.sort((one, other) => other.one.flicker - one.one.flicker);
    const bad = lit.filter((one) => sparkles(one.one));
    const label = `${place.label} ${walk.label} at ${level}`;
    lines.push(`${label}: ${all.length} parts, ${parts.length} with something thin read; ${bad.length} shimmer`);
    if (!named?.length) lines.push(runsLine(runs));
    for (const one of lit.slice(0, 3)) lines.push(`  ${judgedLine(one.one, one.one.thing.name)}`);
    const caught = board !== null && bad.some((one) => one.one.thing === board.part.thing);
    if (board) {
      const its = lit.find((one) => one.one.thing === board.part.thing);
      const said = its ? judgedLine(its.one, 'the board') : 'nothing thin read';
      lines.push(`  canary: its slit ${caught ? 'caught' : 'unseen'} (${said})`);
    }
    const held = heldStripOf(walk, { series: [], frames: read.frames, boxes: [] },
      `shimmer-${place.label}-${walk.label}-${level}-middle`);
    const close = options.close
      ? closeStrip(read, options.close, `shimmer-${place.label}-${walk.label}-${level}-close`,
        `${walk.label}: round ${options.close.map((share) => `${Math.round(share * 100)}%`).join(', ')} of the screen`)
      : null;
    const worstNote = `${walk.label}: the frames round its worst part's largest change`;
    const worst = bad.length
      ? {
        strip: worstStrip(read, bad[0], `shimmer-${place.label}-${walk.label}-${level}-worst`,
          `${worstNote} (${bad[0].one.thing.name})`),
        flicker: bad[0].one.flicker,
      }
      : null;
    const offenders = bad.filter((one) => one.one.thing !== board?.part.thing)
      .map((one) => ({ where: label, one: one.one }));
    return { held, close, worst, offenders, planted: board !== null, caught };
  } finally {
    holdAdaptation(false);
    board?.planted.removeFromParent();
    hidden.forEach((object, at) => {
      object.visible = shown[at];
    });
    G.camera.position.copy(eye);
    G.camera.updateMatrixWorld(true);
  }
}

/** The offenders, each part once a place (at its walk of most flicker), the most flickering first, as lines. */
function rankedLines(offenders: Offender[]): { lines: string[]; count: number } {
  const kept = new Map<string, Offender>();
  for (const offender of offenders) {
    const key = `${offender.where.split(' ')[0]} ${offender.one.thing.name}`;
    const had = kept.get(key);
    if (!had || had.one.flicker < offender.one.flicker) kept.set(key, offender);
  }
  const ranked = [...kept.values()].sort((one, other) => other.one.flicker - one.one.flicker);
  const lines = [`parts that shimmer, ranked: ${ranked.length}`];
  for (const offender of ranked.slice(0, RANKED_MOST)) {
    lines.push(`  ${offender.where}: ${judgedLine(offender.one, offender.one.thing.name)}`);
  }
  if (ranked.length > RANKED_MOST) lines.push(`  and ${ranked.length - RANKED_MOST} more`);
  return { lines, count: ranked.length };
}

/** `lab shimmer`: what is thin in every place read as he walks and strafes past it, the offenders ranked. */
export async function shimmer(lab: Lab, options: ShimmerOptions): Promise<Report> {
  lab.drawing = true;
  const lines: string[] = [];
  const problems: string[] = [];
  const moments: Pictured[] = [];
  const offenders: Offender[] = [];
  let missed = 0;
  for (const place of placesOf(options)) {
    await openPlace(lab, place.scene);
    const setUpAt = G.player.pos.clone();
    for (const level of options.levels ?? ['high']) {
      await atLevel(lab, level);
      let worst: WalkResult['worst'] = null;
      for (const [at, walk] of place.walks.entries()) {
        if (options.walks?.length && !options.walks.includes(walk.label)) continue;
        const result = await readWalk(lab, place, walk, level, options, lines, setUpAt);
        // (the screen's middle pictured for the place's first walk, the same on any commit, and its worst part's)
        if (at === 0) moments.push(result.held);
        if (result.close) moments.push(result.close);
        if (result.worst && (!worst || result.worst.flicker > worst.flicker)) worst = result.worst;
        offenders.push(...result.offenders);
        if (result.planted && !result.caught) missed++;
      }
      if (worst) moments.push(worst.strip);
    }
  }
  const ranked = rankedLines(offenders);
  lines.push(...ranked.lines);
  if (!options.canary && ranked.count) problems.push(`${ranked.count} parts shimmer as he moves (ranked)`);
  if (options.canary && missed) problems.push(`canary: the board's slit went unseen in ${missed} walks`);
  return { text: lines.join('\n'), problems, moments };
}
