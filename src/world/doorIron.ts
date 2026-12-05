// A door's iron, as a smith forges it (world/door.ts): strap hinges with leaf or fishtail ends and their knuckles on
// pintles, a ring pull on its rose or quatrefoil, a keyhole's escutcheon, a latch's grip outside and its bar inside,
// a lock's case, a clenched bolt's end. Each piece a list of geometries in the door's leaf's frame, merged by the
// door into one mesh in its iron.
import { Geometry, Outline } from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { KNUCKLE, type LeafPlan, nailHead, part, plate, STRAP, strapNails } from './doorKit';

/**
 * A strap hinge from the hinge edge `long` m across at height `y`, standing on z: tapering from its root, ending in
 * a leaf or split into a fishtail whose two tails curl out (`scrolled`), nailed along; its knuckle round the pin at
 * the edge.
 */
export function strap(plan: LeafPlan, y: number, long: number, z: number, scrolled: boolean): Geometry[] {
  const { at } = plan;
  const outline = new Outline();
  const half = (along: number): number => (STRAP.root + (STRAP.tip - STRAP.root) * (along / long)) / 2;
  const tail = { reach: 0.055, spread: 0.034, notch: 0.02 };
  const end = long - (scrolled ? tail.reach : 0.05);
  outline.moveTo(0, y - half(0));
  outline.lineTo(at(end), y - half(end));
  if (scrolled) {
    // (each tail swelling out and curling away from the strap's line, the notch between them)
    outline.quadraticCurveTo(at(end + tail.reach * 0.55), y - half(end), at(end + tail.reach), y - tail.spread);
    outline.quadraticCurveTo(at(end + tail.reach * 0.6), y - 0.015, at(end + tail.notch), y);
    outline.quadraticCurveTo(at(end + tail.reach * 0.6), y + 0.015, at(end + tail.reach), y + tail.spread);
    outline.quadraticCurveTo(at(end + tail.reach * 0.55), y + half(end), at(end), y + half(end));
  } else {
    // (a leaf: swelling round past the strap, to a point)
    outline.quadraticCurveTo(at(end + 0.012), y - 0.027, at(long), y);
    outline.quadraticCurveTo(at(end + 0.012), y + 0.027, at(end), y + half(end));
  }
  outline.lineTo(0, y + half(0));
  outline.lineTo(0, y - half(0));
  const parts = [plate(outline, STRAP.thick, z)];
  if (scrolled) {
    // (a nail through each tail near its tip)
    for (const up of [-1, 1]) {
      parts.push(nailHead(at(end + tail.reach * 0.72), y + up * tail.spread * 0.62, z + STRAP.thick));
    }
  }
  for (const along of strapNails(long, scrolled)) parts.push(nailHead(at(along), y, z + STRAP.thick));
  parts.push(...hung(plan, y, z + 0.006));
  return parts;
}

/** A hinge's knuckle at the leaf's edge at height `y`, round its pin, and the pintle the pin stands on: a shank
 *  driven into the jamb beside the edge (with none, a strap stopped at the edge and hung on nothing, a review). */
export function hung(plan: LeafPlan, y: number, z: number, edge = 0): Geometry[] {
  const { at } = plan;
  const x = at(edge);
  return [
    shapes.cylinder(KNUCKLE.radius, KNUCKLE.radius, KNUCKLE.long, 8).translate(x, y, z),
    // (the pin out of the knuckle's ends, and the pintle's shank under it, into the jamb)
    shapes.cylinder(KNUCKLE.pin, KNUCKLE.pin, KNUCKLE.long + 0.04, 6).translate(x, y - 0.01, z),
    part(0.04 + edge, KNUCKLE.shank, KNUCKLE.shank, at((edge - 0.034) / 2), y - KNUCKLE.long / 2 - 0.02, z, 0, 0, false),
  ];
}

/** A ring to pull on a round plate (or a quatrefoil's four lobes), its staple through it, centred at (x, y). */
export function ringPull(x: number, y: number, z: number, foiled: boolean): Geometry[] {
  const parts: Geometry[] = [];
  if (foiled) {
    const outline = new Outline();
    const lobe = 0.027;
    const reach = 0.036;
    outline.absarc(x + reach, y, lobe, -Math.PI / 2, Math.PI / 2, false);
    outline.absarc(x, y + reach, lobe, 0, Math.PI, false);
    outline.absarc(x - reach, y, lobe, Math.PI / 2, Math.PI * 1.5, false);
    outline.absarc(x, y - reach, lobe, Math.PI, Math.PI * 2, false);
    parts.push(plate(outline, 0.006, z));
  } else {
    // (a rose of eight cusps, bevelled: a round plate read as a painted dot, a review)
    const outline = new Outline();
    const cusps = 8;
    for (let i = 0; i < cusps; i++) {
      const from = (i / cusps) * Math.PI * 2;
      const middle = from + Math.PI / cusps;
      outline.absarc(x + Math.cos(middle) * 0.04, y + Math.sin(middle) * 0.04, 0.017, middle - 1.6, middle + 1.6, false);
    }
    parts.push(plate(outline, 0.008, z));
    for (const corner of [0, 1, 2, 3]) {
      const angle = corner * Math.PI / 2 + Math.PI / 4;
      parts.push(nailHead(x + Math.cos(angle) * 0.038, y + Math.sin(angle) * 0.038, z + 0.008, 0.01));
    }
  }
  // (a boss on the plate, the staple out of it, and the ring hanging from it, leaning out a little)
  parts.push(shapes.sphere(0.018, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).translate(x, y, z + 0.006));
  parts.push(part(0.014, 0.012, 0.03, x, y + 0.004, z + 0.02, 0, 0, false));
  parts.push(shapes.torus(0.062, 0.0085, 5, 14).rotateX(-0.22).translate(x, y - 0.058, z + 0.03));
  return parts;
}

/** A keyhole's escutcheon: a plate drawn to a point above and below, its keyhole's cover pinned over it. */
export function escutcheon(x: number, y: number, z: number): Geometry[] {
  const outline = new Outline();
  outline.moveTo(x, y + 0.075);
  outline.quadraticCurveTo(x + 0.034, y + 0.03, x + 0.03, y);
  outline.quadraticCurveTo(x + 0.034, y - 0.03, x, y - 0.075);
  outline.quadraticCurveTo(x - 0.034, y - 0.03, x - 0.03, y);
  outline.quadraticCurveTo(x - 0.034, y + 0.03, x, y + 0.075);
  const cover = new Outline();
  cover.absarc(x, y + 0.012, 0.012, 0, Math.PI, false);
  cover.lineTo(x - 0.007, y - 0.03);
  cover.lineTo(x + 0.007, y - 0.03);
  cover.lineTo(x + 0.012, y + 0.012);
  return [plate(outline, 0.005, z), plate(cover, 0.004, z + 0.005), nailHead(x, y + 0.052, z + 0.005, 0.009),
    nailHead(x, y - 0.052, z + 0.005, 0.009)];
}

/** how far over a grip's middle its thumb's lever goes through the leaf (m) */
export const GRIP_LEVER = 0.15;

/** A latch's grip: a bar standing off the leaf on two cusped plates, its thumb's lever over the top one, going
 *  through to the bar it lifts inside (`GRIP_LEVER` over `y`). A hand's length: at 0.37 m it reached down onto the
 *  keyhole's plate (a review). */
export function grip(x: number, y: number, z: number): Geometry[] {
  const parts: Geometry[] = [];
  for (const up of [1, -1]) {
    const tip = y + up * 0.1;
    const root = y + up * 0.06;
    const outline = new Outline();
    outline.moveTo(x, tip + up * 0.035);
    outline.quadraticCurveTo(x + 0.03, tip, x + 0.022, root);
    outline.lineTo(x - 0.022, root);
    outline.quadraticCurveTo(x - 0.03, tip, x, tip + up * 0.035);
    parts.push(plate(outline, 0.005, z));
    parts.push(nailHead(x, tip + up * 0.012, z + 0.005, 0.01));
    // (the bar's foot on the plate, standing out a hand's thickness: at 4 cm the grip lay on the door, a review)
    parts.push(part(0.016, 0.022, 0.056, x, root + up * 0.02, z + 0.028, 0, 0, false));
  }
  // (the bar, bowed out from the leaf where the hand takes it)
  parts.push(shapes.cylinder(0.018, 0.018, 0.17, 6).scale(1.3, 1, 1).translate(x, y, z + 0.062));
  // (the thumb's lever out of its slot over the grip, a paddle tipped down to the thumb, broadening at its tip: a
  // box straight out read as a dark square, a review)
  parts.push(part(0.012, 0.008, 0.03, x, y + GRIP_LEVER, z + 0.015, 0, 0, false));
  parts.push(part(0.03, 0.007, 0.045, 0, 0, 0, 0, 0, false).rotateX(-0.45).translate(x, y + GRIP_LEVER - 0.012, z + 0.048));
  return parts;
}

/** The latch's back at height `y` on a face at z: its bar, pinned at one end, dropping into a keeper on the jamb,
 *  a knob to lift it by, the staple holding it, the thumb lever's tip under it. Chunky, as forged: a 24 mm bar read
 *  as a hairline from the doorway, a review. */
export function latch(plan: LeafPlan, y: number, z: number, iron: Geometry[], through: number, reach = 0.34): void {
  const { wide, at } = plan;
  // (pinned `reach` m in from the latch edge, lifted where the handle comes through, `through` m from the hinge;
  // on a framed door all on its stile: across the panel beside it, the pin stood 3 cm off the sunk panel)
  const pin = at(wide - reach);
  const disc = Math.min(0.04, reach * 0.35);
  const barEnd = at(wide + 0.014);
  const barZ = z + 0.016;
  iron.push(shapes.cylinder(disc, disc, 0.007, 12).rotateX(Math.PI / 2).translate(pin, y, z + 0.0035));
  iron.push(part(Math.abs(barEnd - pin), 0.04, 0.016, (pin + barEnd) / 2, y, barZ, 0, 0, false));
  // (its keeper, a hook out of the jamb past the leaf's edge, the bar dropped into it)
  iron.push(part(0.02, 0.09, 0.05, at(wide + 0.016), y - 0.014, z + 0.025, 0, 0, false));
  iron.push(part(0.02, 0.022, 0.014, at(wide + 0.016), y + 0.03, barZ + 0.015, 0, 0, false));
  iron.push(shapes.cylinder(0.011, 0.011, 0.03, 6).rotateX(Math.PI / 2).translate(pin, y, z + 0.015));
  const knob = at(wide - reach * 0.4);
  iron.push(shapes.sphere(0.027, 8, 6).translate(knob, y, barZ + 0.03));
  iron.push(part(0.012, 0.012, 0.024, knob, y, barZ + 0.016, 0, 0, false));
  const staple = at(wide - Math.min(0.065, reach * 0.2));
  iron.push(part(0.016, 0.09, 0.008, staple, y + 0.01, barZ + 0.012, 0, 0, false));
  for (const up of [-1, 1]) iron.push(part(0.016, 0.01, 0.028, staple, y + 0.01 + up * 0.042, z + 0.014, 0, 0, false));
  // (the thumb lever's tip or the ring's spindle and cam, through the leaf under the bar where the handle is)
  iron.push(part(0.016, 0.04, 0.022, at(through), y - 0.034, z + 0.011, 0, 0, false));
}

/** A bolt's end through to the back at (x, y) on z: a rove over it and its tip bent down, clenched into the wood. */
export function clench(x: number, y: number, z: number): Geometry[] {
  return [
    shapes.cylinder(0.011, 0.013, 0.006, 6).rotateX(Math.PI / 2).translate(x, y, z + 0.003),
    part(0.007, 0.024, 0.006, x, y - 0.012, z + 0.009, 0, 0, false),
  ];
}

/** The lock the front's keyhole opens: a box `boxWide` m wide round the keyhole at `x` (m from the hinge) at height
 *  `y`, nailed at its corners, its bolt's keeper on the jamb (with none, every keyhole outside opened onto bare boards
 *  inside, a review; set 3.5 cm aside of it, the key went in beside its box). */
export function lockBox(plan: LeafPlan, y: number, z: number, iron: Geometry[], keyAt: number, boxWide = 0.15): void {
  const { wide, at } = plan;
  // (kept 2 cm in from the leaf's edge, its lip with it: at 1 cm it stood over the gap at the jamb, a review)
  const x = at(Math.min(keyAt, wide - 0.026 - boxWide / 2));
  const key = at(keyAt);
  const box = { wide: boxWide, high: 0.12, deep: 0.05 };
  iron.push(part(box.wide, box.high, box.deep, x, y, z + box.deep / 2, 0, 0, false));
  // (its cover's lip, a little larger and thinner, and the key's drop over the hole)
  iron.push(part(box.wide + 0.012, box.high + 0.012, 0.006, x, y, z + box.deep + 0.003, 0, 0, false));
  // (the key's drop over the hole, on the keyhole itself, hung from a pin over it: aside of it, the key went in
  // beside its box; with no drop or knob the case read as a blank cube, a review)
  iron.push(part(0.022, 0.04, 0.005, key, y - 0.01, z + box.deep + 0.0085, 0, 0, false));
  iron.push(shapes.cylinder(0.007, 0.007, 0.012, 6).rotateX(Math.PI / 2).translate(key, y + 0.014, z + box.deep + 0.012));
  // (the knob that draws the bolt from inside, and the bolt shot out of the case into its keeper)
  iron.push(shapes.sphere(0.016, 8, 6).translate(x - Math.sign(at(1)) * box.wide * 0.25, y + box.high * 0.25,
    z + box.deep + 0.018));
  const caseEdge = x + Math.sign(at(1)) * box.wide / 2;
  const keeper = at(wide + 0.016);
  iron.push(part(Math.abs(keeper - caseEdge), 0.026, 0.016, (caseEdge + keeper) / 2, y - 0.02, z + 0.02, 0, 0, false));
  for (const side of [-1, 1]) for (const up of [-1, 1]) {
    iron.push(nailHead(x + side * (box.wide / 2 - 0.012), y + up * (box.high / 2 - 0.012), z + box.deep + 0.006, 0.012));
  }
  iron.push(part(0.02, 0.07, 0.04, at(wide + 0.016), y, z + 0.02, 0, 0, false));
}
