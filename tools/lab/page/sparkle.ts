// `lab sparkle`: the glossy things of every place (Odo's bottles, the other houses' goods, the village's and the
// battlegrounds' metal and glass) as the player walks and strafes past them, every frame drawn and read back (from
// play: "Odo's bottles are flashing/sparkling when walking / strafing", then "other objects too"). The hero is stood
// in each place (`sparklePlaces.ts`: its walks), then the game's clock stands still (no flame flickers, no one
// moves) and the camera alone is moved a walk's step each frame. Each glossy material's meshes are cut into the
// things they were merged of (`sparkleThings.ts`), and each frame is drawn twice, as it is and with every glossy
// material made rough (`MATTE`): what the first has over the second, pixel by pixel, is the highlights' light alone
// (what stands before a bottle, the HUD's prompts and the lamps' flames are the same in both and go). Each thing's
// highlight light is summed over its box on the screen and judged (`sparkleJudge.ts`): a highlight the pixels sample
// smoothly slides over the glass and its light changes little from a frame to the next; one narrower than a pixel
// lands on a pixel's middle in one frame and between them in the next, its light blinking (specular aliasing). The
// things that sparkle are ranked across every place, each once. `--canary` floats a speck of white light before each
// walk, lit in one frame of two (in the frame drawn as it is alone), which must be read as sparkling.
// A faceted thing (a flat-shaded material: the gems in Odo's bowl and on the showpieces) is read and listed apart and
// never judged: a facet catching a candle for a frame as the eye passes is how a cut gem glints, not a highlight the
// pixels miss (with the engine's sampled highlight a gem's facet still lit for a frame or two, 0.75 of its light).
import { Box3, LitMaterial, Mesh, Node, shapes, Vec3 } from './sceneApi.ts';
import type { Lab, Pictured, Report, Tile } from './lab';
import { G } from '../../../src/state';
import { faceCamera, holdAdaptation } from '../../../src/core/renderer';
import { useQuality } from '../../../src/core/quality';
import type { QualityLevel } from '../../../src/data/quality';
import { stand, viewAs } from './houses';
import { drawFrame, type Canvas } from './light';
import { drawnWhole } from './gpuTurns';
import { levelDrawn } from './levelDrawn';
import { glossyMeshes, thingsOf, type Thing } from './sparkleThings';
import { highlightIn, judge, judgedLine, LEAST_LIGHT, onCanvas, sparkles, type Judged, type PixelBox,
  type Series } from './sparkleJudge';
import { groupOf, openPlace, PLACE_LABELS, PLACES, WALK_FRAMES, WALK_STEP, type Place,
  type Walk } from './sparklePlaces';

export interface SparkleOptions {
  canary: boolean;
  /** the quality levels each walk is read at (High alone by default) */
  levels?: QualityLevel[];
  /** the places walked, by their labels (`sparklePlaces.ts`; all by default) */
  places?: string[];
}

/** the roughness the glossy materials are drawn at for the frame without their highlights */
const MATTE = 1;
/** the frames the game runs at a stand before its clock is stood still, and the frames drawn after, unread */
const SETTLE_FRAMES = 90;
const STEADY_DRAWS = 4;
/** the frames of a walk pictured in its strip, from its worst thing's largest change, the strip's zoom and the px
 *  round the thing's box it shows */
const STRIP_FRAMES = 6;
const STRIP_ZOOM = 4;
const STRIP_MARGIN = 12;
/** the strip held to the other side's: a box of the screen round its middle (px of the canvas), its zoom and its
 *  first frame, the same on any commit */
const HELD_WIDTH = 420;
const HELD_HEIGHT = 240;
const HELD_ZOOM = 3;
const HELD_FROM = 40;
/** how many faceted things are listed, and how many of the things that sparkle are ranked a line each */
const LISTED = 5;
const RANKED_MOST = 200;
/** the canary's speck of light: its radius (m), how far before the camera it floats (m) and its glow */
const SPECK_RADIUS = 0.004;
const SPECK_AHEAD = 1.5;
const SPECK_GLOW = 40;

/** What a walk read: each thing's series, and the frames as drawn with each thing's box in them. */
export interface WalkRead {
  series: Series[];
  frames: Canvas[];
  boxes: (PixelBox | null)[][];
}


/** A thing's place in a line: its material and where it stands in its place's frame. */
function placeOf(thing: Thing, group: Node): string {
  const middle = group.worldToLocal(thing.box.getCenter(new Vec3()));
  return `${thing.name} at (${middle.x.toFixed(2)}, ${middle.y.toFixed(2)}, ${middle.z.toFixed(2)})`;
}

/** The canary: a speck of white light floating `SPECK_AHEAD` m before the camera as it stands at the walk's middle,
 *  a thing of its own: in view all through the walk, before whatever stands behind it (planted on a bottle, it went
 *  unseen where a shelf hid the bottle; 2.5 m ahead it floated behind Odo's shelves). */
function plantSpeck(group: Node, walk: Walk): { speck: Mesh; on: Thing } {
  const middle = G.camera.position.clone()
    .add(new Vec3(...walk.way).applyQuaternion(G.camera.quaternion).multiplyScalar((WALK_FRAMES * WALK_STEP) / 2));
  const ahead = G.camera.getWorldDirection(new Vec3());
  const at = middle.addScaledVector(ahead, SPECK_AHEAD);
  const material = new LitMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: SPECK_GLOW });
  const speck = new Mesh(shapes.sphere(SPECK_RADIUS, 8, 6), material);
  speck.position.copy(at);
  group.parent!.add(speck);
  speck.updateMatrixWorld(true);
  const box = new Box3()
    .expandByPoint(at.clone().addScalar(-SPECK_RADIUS))
    .expandByPoint(at.clone().addScalar(SPECK_RADIUS));
  return { speck, on: { name: 'the canary\'s speck', box, faceted: false } };
}

/** A crop of `canvas` (from its bottom left) as a picture's tile, `zoom` times its size, rows from the top. */
export function tileOf(canvas: Canvas, box: PixelBox, view: string, zoom: number): Tile {
  const width = box.right - box.left;
  const height = box.top - box.bottom;
  const image = new ImageData(width * zoom, height * zoom);
  for (let y = 0; y < height * zoom; y++) {
    const row = box.top - 1 - Math.floor(y / zoom);
    for (let x = 0; x < width * zoom; x++) {
      const from = (row * canvas.width + box.left + Math.floor(x / zoom)) * 4;
      const to = (y * width * zoom + x) * 4;
      for (let channel = 0; channel < 3; channel++) image.data[to + channel] = canvas.pixels[from + channel] * 255;
      image.data[to + 3] = 255;
    }
  }
  const picture = document.createElement('canvas');
  picture.width = image.width;
  picture.height = image.height;
  picture.getContext('2d')!.putImageData(image, 0, 0);
  return { view, png: picture.toDataURL('image/png'), width: picture.width, height: picture.height };
}

/** `box` grown by `margin` px each way, kept on a canvas `width` by `height`. */
function grown(box: PixelBox, margin: number, width: number, height: number): PixelBox {
  return {
    left: Math.max(0, box.left - margin),
    bottom: Math.max(0, box.bottom - margin),
    right: Math.min(width, box.right + margin),
    top: Math.min(height, box.top + margin),
  };
}

/** The camera moved by `step` along `way` (its own frame), its matrices made again. */
export function moveCamera(way: readonly [number, number, number], step: number): void {
  const along = new Vec3(...way).applyQuaternion(G.camera.quaternion).multiplyScalar(step);
  G.camera.position.add(along);
  G.camera.updateMatrixWorld(true);
}

/** The frame drawn with every glossy material made rough (and the canary's speck hidden): it without highlights. */
function drawMatte(lab: Lab, materials: LitMaterial[], speck: Mesh | null): Canvas {
  const roughness = materials.map((material) => material.roughness);
  const shown = speck?.visible ?? false;
  for (const material of materials) material.roughness = MATTE;
  if (speck) speck.visible = false;
  try {
    return drawFrame(lab);
  } finally {
    materials.forEach((material, at) => {
      material.roughness = roughness[at];
    });
    if (speck) speck.visible = shown;
  }
}

/** A walk's frames drawn and read: the camera moved a step a frame from where the game left it, the clock still. */
function walkFrames(lab: Lab, walk: Walk, things: Thing[], materials: LitMaterial[], speck: Mesh | null): WalkRead {
  const series: Series[] = things.map((thing) => ({ thing, light: [] }));
  const frames: Canvas[] = [];
  const boxes: (PixelBox | null)[][] = [];
  for (let frame = 0; frame < WALK_FRAMES; frame++) {
    if (speck) speck.visible = frame % 2 === 0;
    const shown = drawFrame(lab);
    const matte = drawMatte(lab, materials, speck);
    frames.push(shown);
    const placed = things.map((thing) => onCanvas(thing.box, shown.width, shown.height));
    boxes.push(placed);
    placed.forEach((box, at) => series[at].light.push(box ? highlightIn(shown, matte, box) : NaN));
    moveCamera(walk.way, WALK_STEP);
  }
  return { series, frames, boxes };
}

/** A walk's strip: the frames round its worst thing's largest change, its box grown, side by side, and the middle
 *  frame whole. */
export function stripOf(walk: Walk, read: WalkRead, worst: Judged | undefined, label: string): Pictured {
  const at = worst ? read.series.findIndex((series) => series.thing === worst.thing) : -1;
  const first = worst ? Math.max(0, Math.min(WALK_FRAMES - STRIP_FRAMES, worst.worstFrame - 2)) : 0;
  const tiles: Tile[] = [];
  for (let frame = first; worst && frame < first + STRIP_FRAMES; frame++) {
    const canvas = read.frames[frame];
    const box = read.boxes[frame][at];
    if (!box) continue;
    const around = grown(box, STRIP_MARGIN, canvas.width, canvas.height);
    tiles.push(tileOf(canvas, around, `frame ${frame}`, STRIP_ZOOM));
  }
  const middle = read.frames[Math.floor(WALK_FRAMES / 2)];
  tiles.push(tileOf(middle, { left: 0, bottom: 0, right: middle.width, top: middle.height }, 'whole', 1));
  return { label, tiles, notes: [`${walk.label}: the frames round its worst thing's largest change`] };
}

/** A walk's strip held to the other side's: the same box round the screen's middle in the same frames, whatever
 *  either side read. */
export function heldStripOf(walk: Walk, read: WalkRead, label: string): Pictured {
  const tiles: Tile[] = [];
  for (let frame = HELD_FROM; frame < HELD_FROM + STRIP_FRAMES; frame++) {
    const canvas = read.frames[frame];
    const left = Math.round((canvas.width - HELD_WIDTH) / 2);
    const bottom = Math.round((canvas.height - HELD_HEIGHT) / 2);
    const box = { left, bottom, right: left + HELD_WIDTH, top: bottom + HELD_HEIGHT };
    tiles.push(tileOf(canvas, box, `frame ${frame}`, HELD_ZOOM));
  }
  return { label, tiles, notes: [`${walk.label}: the screen's middle, frame by frame`] };
}

/** A quality level put to use as the pause menu does, drawn by its own making before anything's read. */
export async function atLevel(lab: Lab, level: QualityLevel): Promise<void> {
  useQuality(level);
  await levelDrawn(lab);
  await lab.step(SETTLE_FRAMES);
}

/** What moves on its own in `group` (Odo, the village's folk): its skinned meshes, hidden for the walks. */
export function folkIn(group: Node): Node[] {
  const folk: Node[] = [];
  group.traverse((object) => {
    if ((object as Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh === true) folk.push(object);
  });
  return folk;
}

/** A thing that sparkled, and where: its place and walk. */
interface Offender {
  where: string;
  one: Judged;
  said: string;
}

/** What one walk said: its strips (the screen's middle, and its worst thing's where it has one that sparkles), the
 *  things that sparkled, and whether the canary's speck was caught. */
interface WalkResult {
  held: Pictured;
  worst: { strip: Pictured; flicker: number } | null;
  offenders: Offender[];
  facets: Offender[];
  planted: boolean;
  caught: boolean;
}

/** The hero stood for `walk` in `group`'s place, facing its way, the camera turned with him and moved back to where
 *  the walk starts. */
export async function standFor(lab: Lab, walk: Walk, group: Node, setUpAt: Vec3): Promise<void> {
  await viewAs(lab, walk.view);
  const origin = walk.at ? group.localToWorld(new Vec3(walk.at[0], 0, walk.at[1])) : setUpAt;
  await stand(lab, [origin.x, origin.z], walk.facing);
  faceCamera(walk.facing);
  await lab.step(SETTLE_FRAMES);
  moveCamera(walk.way, -walk.lead);
}

/** One walk at one level: the hero stood, the game settled, the clock stood still and the frames read; its line, its
 *  strips, what sparkled and whether the canary's speck was caught. */
async function readWalk(lab: Lab, place: Place, walk: Walk, level: QualityLevel, options: SparkleOptions,
  lines: string[], setUpAt: Vec3): Promise<WalkResult> {
  const group = groupOf(place.scene);
  await standFor(lab, walk, group, setUpAt);
  const meshes = glossyMeshes(group);
  const materials = [...new Set(meshes.map((mesh) => mesh.material))];
  const things = thingsOf(meshes);
  const hidden = [lab.model.root, ...folkIn(group)];
  const shown = hidden.map((object) => object.visible);
  for (const object of hidden) object.visible = false;
  const planted = options.canary ? plantSpeck(group, walk) : null;
  if (planted) things.push(planted.on);
  const eye = G.camera.position.clone();
  holdAdaptation(true);
  try {
    await drawnWhole(() => drawFrame(lab));
    for (let draw = 0; draw < STEADY_DRAWS; draw++) drawFrame(lab);
    const read = walkFrames(lab, walk, things, materials, planted?.speck ?? null);
    const lit = read.series.map(judge).filter((one) => one.mean >= LEAST_LIGHT);
    lit.sort((one, other) => other.flicker - one.flicker);
    const judged = lit.filter((one) => !one.thing.faceted);
    const label = `${place.label} ${walk.label} at ${level}`;
    const bad = judged.filter(sparkles);
    lines.push(`${label}: ${things.length} glossy things, ${judged.length} smooth with a highlight; ${bad.length} `
      + 'sparkle');
    const caught = planted !== null && bad.some((one) => one.thing === planted.on);
    if (planted) {
      const its = read.series.find((series) => series.thing === planted.on)!;
      const seenIn = read.boxes.filter((boxes) => boxes[read.series.indexOf(its)] !== null).length;
      const verdict = caught ? 'caught' : `unseen (${judgedLine(judge(its), `on screen in ${seenIn} frames`)})`;
      lines.push(`  canary: its speck at ${placeOf(planted.on, group).replace(/^.* at /, '')} ${verdict}`);
    }
    const offender = (one: Judged): Offender => ({ where: label, one, said: placeOf(one.thing, group) });
    const facets = lit.filter((one) => one.thing.faceted).map(offender);
    const held = heldStripOf(walk, read, `sparkle-${place.label}-${walk.label}-${level}-middle`);
    const worstLabel = `sparkle-${place.label}-${walk.label}-${level}-worst`;
    const worst = bad.length ? { strip: stripOf(walk, read, bad[0], worstLabel), flicker: bad[0].flicker } : null;
    const offenders = bad.filter((one) => one.thing !== planted?.on).map(offender);
    return { held, worst, offenders, facets, planted: planted !== null, caught };
  } finally {
    holdAdaptation(false);
    planted?.speck.removeFromParent();
    hidden.forEach((object, at) => {
      object.visible = shown[at];
    });
    G.camera.position.copy(eye);
  }
}

/** The offenders, each thing once (at its walk of most flicker: a place's thing by its place's label and where it
 *  stands), the most flickering first. */
function rankedOf(offenders: Offender[]): Offender[] {
  const kept = new Map<string, Offender>();
  for (const offender of offenders) {
    const key = `${offender.where.split(' ')[0]} ${offender.said}`;
    const had = kept.get(key);
    if (!had || had.one.flicker < offender.one.flicker) kept.set(key, offender);
  }
  return [...kept.values()].sort((one, other) => other.one.flicker - one.one.flicker);
}

/** The offenders ranked, as lines: `most` of them, a line each. */
function rankedLines(heading: string, offenders: Offender[], most: number): string[] {
  const ranked = rankedOf(offenders);
  const lines = [`${heading}: ${ranked.length}`];
  for (const offender of ranked.slice(0, most)) {
    lines.push(`  ${offender.where}: ${judgedLine(offender.one, offender.said)}`);
  }
  if (ranked.length > most) lines.push(`  and ${ranked.length - most} more`);
  return lines;
}

/** The places `options` names, all where it names none. */
export function placesOf(options: { places?: string[] }): readonly Place[] {
  const named = options.places;
  if (!named?.length) return PLACES;
  const unknown = named.filter((label) => !PLACES.some((place) => place.label === label));
  if (unknown.length) throw new Error(`sparkle: no place ${unknown.join(', ')} (${PLACE_LABELS.join(', ')})`);
  return PLACES.filter((place) => named.includes(place.label));
}

/** `lab sparkle`: the glossy things of every place read as he walks and strafes past them, the offenders ranked. */
export async function sparkle(lab: Lab, options: SparkleOptions): Promise<Report> {
  lab.drawing = true;
  const lines: string[] = [];
  const problems: string[] = [];
  const moments: Pictured[] = [];
  const offenders: Offender[] = [];
  const facets: Offender[] = [];
  let missed = 0;
  for (const place of placesOf(options)) {
    await openPlace(lab, place.scene);
    const setUpAt = G.player.pos.clone();
    for (const level of options.levels ?? ['high']) {
      await atLevel(lab, level);
      let worst: WalkResult['worst'] = null;
      for (const [at, walk] of place.walks.entries()) {
        const result = await readWalk(lab, place, walk, level, options, lines, setUpAt);
        // (the screen's middle pictured for the place's first walk, the same on any commit, and its worst thing's)
        if (at === 0) moments.push(result.held);
        if (result.worst && (!worst || result.worst.flicker > worst.flicker)) worst = result.worst;
        offenders.push(...result.offenders);
        facets.push(...result.facets);
        if (result.planted && !result.caught) missed++;
      }
      if (worst) moments.push(worst.strip);
    }
  }
  lines.push(...rankedLines('glossy things that sparkle, ranked', offenders, RANKED_MOST));
  lines.push(...rankedLines('faceted things with a highlight, their glints not judged', facets, LISTED));
  const sparkled = rankedOf(offenders).length;
  if (!options.canary && sparkled) problems.push(`${sparkled} glossy things sparkle as he moves (ranked)`);
  if (options.canary && missed) problems.push(`canary: the blinking speck went unseen in ${missed} walks`);
  return { text: lines.join('\n'), problems, moments };
}
