// What a door's two faces are built with (world/door.ts, its faces doorFaces.ts, its iron doorIron.ts): the leaf's
// boards and where its ledges lie, the iron's straps, a box of wood or iron, a beaten plate, a nail's head, and where
// on either door (a cottage's or its room's, of different heights) the speak-hole and the keyhole lie, by a share of
// its height so the two faces match.
import { Geometry, Outline } from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { boxWithUV } from './props';

/** the leaf: its boards' count and thickness, how much narrower each board's face is than its body and how proud,
 *  how far one board may stand proud or sunk of the next (hand-split boards are never in one plane), and its ledges'
 *  heights (shares of its height) and size */
export const LEAF = { planks: 5, thick: 0.045, groove: 0.016, proud: 0.008, wander: 0.0015, ledges: [0.14, 0.5, 0.86],
  ledge: { high: 0.12, thick: 0.03 } };

/** the iron: a strap's width at its hinge and at its end, how thick, its nails' spacing and head (at 6.2 cm and a
 *  13 cm knuckle round a 5.6 cm pin, from play: "cannot have such big hinges"; heads of 1 cm on it read as none, and
 *  its bolts clenched inside under bare straps, a review) */
export const STRAP = { root: 0.04, tip: 0.026, thick: 0.006, nails: 0.12, nail: 0.015 };

/** a hinge's knuckle round its pin: its radius and length, the pin's radius, the pintle's shank's thickness */
export const KNUCKLE = { radius: 0.017, long: 0.1, pin: 0.007, shank: 0.018 };

/** where the dressing stands off the boards' faces (m): their faces wander by `LEAF.wander`, and in one plane with
 *  the iron, they fought */
export const OFF = 0.003;

/** how far the library's panels' rails and stiles stand off the boards (m), and their faces' chamfered strip */
export const PANEL = { proud: 0.03, face: 0.006 };

/** A box `w` x `h` x `d` with its middle at (x, y, z), its uvs shifted by (u, v) so no two planks show one grain. */
export function part(w: number, h: number, d: number, x: number, y: number, z: number, u = 0, v = 0, grained = true): Geometry {
  const g = boxWithUV(w, h, d, 0.5, grained);
  if (u || v) {
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + u, uv.getY(i) + v);
  }
  return g.translate(x, y, z);
}

/** A flat iron shape: `outline` (in the door's x and y) beaten `thick` m out from z, its edges a little rounded. */
export function plate(outline: Outline, thick: number, z: number): Geometry {
  const bevel = Math.min(0.002, thick / 3);
  return shapes.extrude(outline, {
    depth: thick - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1,
    curveSegments: 4,
  }).translate(0, 0, z + bevel);
}

/** A nail's head, a little four-sided pyramid standing out of z at (x, y), open at its foot (on the wood, never seen). */
export function nailHead(x: number, y: number, z: number, size = STRAP.nail): Geometry {
  return shapes.cone(size * 0.72, size * 0.6, 4, 1, true).rotateY(Math.PI / 4).rotateX(Math.PI / 2)
    .translate(x, y, z + size * 0.3);
}

/** What the leaf's dressing is laid out by: its size, which way along it leads from its hinge, and its face's z. */
export interface LeafPlan {
  wide: number;
  high: number;
  /** x along the leaf, `along` m from its hinge edge */
  at: (along: number) => number;
  /** the face's z, where the boards' faces stand (the dressing stands on it) */
  face: number;
  rng: () => number;
}

/** the speak-hole's middle on a leaf `high` m tall: between the middle and top ledges, at the same share of either
 *  door's height (the cottage's and its room's differ) */
export function speakY(high: number): number {
  return high * 0.72;
}

/** the keyhole's middle on a leaf `high` m tall, the lock's case behind it inside: under the latch, at the same
 *  share of either door's height (the lock stood above the latch inside, the keyhole under it outside, a review) */
export function keyY(high: number): number {
  return high * 0.3;
}

/** where the latch goes through a leaf `high` m tall: outside, the thumb's lever over the grip or the ring's spindle;
 *  inside, the bar it lifts, at the same share of either door's height (the grip was at a height in metres outside
 *  and its bar at a share inside, so the lever came through 5 cm under the bar it lifts) */
export function latchY(high: number): number {
  return high * 0.55;
}

/** where along a strap `long` m from the hinge its nails go through (m from the hinge edge): the same bolts are
 *  clenched on the ledge or rail behind it inside (its back's roves were spaced to a length of their own) */
export function strapNails(long: number, scrolled: boolean): number[] {
  const end = long - (scrolled ? 0.07 : 0.05);
  const nails: number[] = [];
  for (let along = 0.05; along < end - 0.03; along += STRAP.nails) nails.push(along);
  return nails;
}

/** the studs' rows (shares of the height, from the foot: two between each pair of straps and one past each end, as a
 *  studded door's are) and size, and how far they keep from what's in their way */
export const STUDS = { rows: [0.07, 0.27, 0.38, 0.62, 0.73, 0.93], size: 0.028, clear: 0.12 };

/** Where a studded leaf's studs go, (x, y) in the leaf: a row across each board's middle, clear of the bands `kept`
 *  (y, half height: the straps) and the points `clear` (the pull's plate, the keyhole's). Their nails come through
 *  and are clenched at the same points inside (one list for both faces: inside they stood 12 mm aside, and behind
 *  the pull and the keyhole where outside there were none). */
export function studPoints(plan: LeafPlan, kept: [number, number][], clear: [number, number][]): [number, number][] {
  const points: [number, number][] = [];
  const each = plan.wide / LEAF.planks;
  for (const row of STUDS.rows) {
    const y = plan.high * row;
    if (kept.some(([at, half]) => Math.abs(y - at) < half)) continue;
    for (let k = 0; k < LEAF.planks; k++) {
      const x = plan.at(each * (k + 0.5));
      if (clear.some(([cx, cy]) => Math.hypot(x - cx, y - cy) < STUDS.clear)) continue;
      points.push([x, y]);
    }
  }
  return points;
}
