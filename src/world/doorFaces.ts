// A door's two faces dressed by its house's style (`DoorStyle`, world/door.ts): its front outside a cottage (strapped,
// grilled, studded or panelled) and its back inside its room. Both are laid out from one plan of the door (`layout`):
// what goes through the leaf shows on both at the same share of its height, mirrored (the straps' bolts clenched on
// the ledges or rails behind them, the studs' nails clenched behind them, the latch's bar where the handle comes
// through, the lock round the keyhole, the wicket behind the speak-hole), and a panelled door is a frame of stiles,
// rails and a muntin round its panels through and through, no boards behind them (from play: "it has to be
// realistic... and matching from both sides (logically)").
import { Geometry, Outline } from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import type { DoorStyle } from '../data/houses';
import { keyY, latchY, LEAF, type LeafPlan, nailHead, OFF, PANEL, part, speakY, strapNails, studPoints, STUDS } from './doorKit';
import { clench, escutcheon, grip, GRIP_LEVER, hung, latch, lockBox, ringPull, strap } from './doorIron';

/** a panelled door's frame: its stiles' and muntin's widths and its rails' heights, foot, middle and head (m), and
 *  the middle rail's middle (a share of the height); its panels sunk between them, flush with the frame's back. Its
 *  head rail is deep, as its foot's, so the top strap on it stands clear of the frame's head (at 12 cm it was hidden
 *  behind it, a review) */
export const FRAMED = { stile: 0.11, muntin: 0.08, rails: [0.22, 0.13, 0.2], middle: 0.5 };

/** One strap across a door: its height, its length from the hinge and whether its end is a fishtail. */
interface Strap { y: number; long: number; scrolled: boolean }

/** What both faces of a door are laid out by: its straps (and so its ledges' or rails' heights, its knuckles and its
 *  bolts), where its handle and keyhole go through (m from the hinge), how far in its latch bar is pinned, and the
 *  latch's height. */
interface Layout { straps: Strap[]; handle: number; key: number; reach: number; latch: number }

/** A panelled door's rails' middles: foot, middle and head. */
function railsOf(high: number): number[] {
  return [FRAMED.rails[0] / 2, high * FRAMED.middle, high - FRAMED.rails[2] / 2];
}

/** The plan of a door of `style` both its faces are dressed by. */
function layout(plan: LeafPlan, style: DoorStyle): Layout {
  const { wide, high } = plan;
  if (style === 'panelled') {
    // (straps on all three rails, as a framed door is hung; the ring and the keyhole on the latch stile, the latch
    // through its middle rail and its bar along it: on the stile alone above the rail, the bar was a 10 cm stub that
    // could hold nothing shut, a review)
    const rails = railsOf(high);
    const straps = rails.map((y) => ({ y, long: wide * 0.5, scrolled: false }));
    const stile = wide - FRAMED.stile / 2;
    return { straps, handle: stile, key: stile, reach: 0.3, latch: rails[1] };
  }
  const ledges = LEAF.ledges.map((share) => high * share);
  if (style === 'studded') {
    return { straps: ledges.map((y) => ({ y, long: wide * 0.7, scrolled: false })), handle: wide - 0.12,
      key: wide - 0.12, reach: 0.34, latch: latchY(high) };
  }
  // (strapped and grilled: the long fishtailed straps top and foot, a shorter one between)
  const straps = ledges.map((y, i) => ({ y, long: wide * (i === 1 ? 0.5 : 0.78), scrolled: true }));
  return { straps, handle: wide - 0.085, key: wide - 0.085, reach: 0.34, latch: latchY(high) };
}

/**
 * Where a strapped or grilled door's boards are nailed to its ledges beside its straps' bolts, (x, y) in the leaf: one
 * through each board's middle on every ledge, clear of a strap's bolt and of the grip's plates (nailed only under its
 * straps, the boards beyond the middle strap's end were held by nothing, a review). Driven from the front, its heads
 * there, clenched on the ledge behind.
 */
function ledgeNails(plan: LeafPlan, lay: Layout, style: DoorStyle): [number, number][] {
  if (style !== 'strapped' && style !== 'grilled') return [];
  const each = plan.wide / LEAF.planks;
  const points: [number, number][] = [];
  for (const s of lay.straps) {
    const bolts = strapNails(s.long, s.scrolled);
    for (let k = 0; k < LEAF.planks; k++) {
      const along = each * (k + 0.5);
      if (along < s.long + 0.03) continue;
      if (bolts.some((bolt) => Math.abs(bolt - along) < 0.06)) continue;
      if (Math.abs(along - lay.handle) < 0.07 && Math.abs(s.y - lay.latch) < 0.3) continue;
      points.push([plan.at(along), s.y]);
    }
  }
  return points;
}

/** A studded door's studs: clear of its straps and of its ring's plate and keyhole, the same on both faces. */
function studsOf(plan: LeafPlan, lay: Layout): [number, number][] {
  const kept = lay.straps.map((s): [number, number] => [s.y, 0.06]);
  const latch = lay.latch;
  const clear: [number, number][] = [[plan.at(lay.handle), latch], [plan.at(lay.handle), latch - 0.07],
    [plan.at(lay.key), keyY(plan.high)]];
  return studPoints(plan, kept, clear);
}

/**
 * A panelled leaf: two stiles the height of the leaf, three rails between them and a muntin up the middle of each
 * bay, all through the leaf's thickness, their faces chamfered; a panel in each of the four openings, sunk behind
 * the frame's face, raised and carved with a lozenge outside (`carved`), plain inside. Built on boards, its back was
 * ledged and its frame a dressing laid on them (a review: "reads as a ledged door").
 */
function framedLeaf(plan: LeafPlan, wood: Geometry[], carved: boolean): void {
  const { wide, high, at, face, rng } = plan;
  const back = -LEAF.thick / 2;
  const front = face + PANEL.proud;
  const member = (w: number, h: number, x: number, y: number): void => {
    wood.push(part(w, h, front - back, x, y, (front + back) / 2, rng(), rng()));
    // (its face's chamfer: a narrower face standing a little prouder)
    wood.push(part(w - 0.016, h - 0.016, PANEL.face, x, y, front + PANEL.face / 2, rng(), rng()));
  };
  const { stile, muntin, rails } = FRAMED;
  // (the panels' tongues in the frame's grooves, a sheet behind it all, never seen: with none, the light behind the
  // leaf came through the frame's joints as bright lines, `lab doors`)
  wood.push(part(wide - 0.004, high - 0.004, 0.004, at(wide / 2), high / 2, back + 0.002, rng(), rng()));
  for (const side of [stile / 2, wide - stile / 2]) member(stile, high, at(side), high / 2);
  const ys = railsOf(high);
  const between = wide - stile * 2;
  ys.forEach((y, i) => member(between - 0.002, rails[i], at(wide / 2), y));
  const panelW = (between - muntin) / 2;
  // (each panel from the frame's back to a little short of its face: sunk 2.4 cm behind it)
  const panelBack = back + 0.004;
  const panelFace = face + 0.006;
  for (let bay = 0; bay < 2; bay++) {
    const bottom = ys[bay] + rails[bay] / 2;
    const top = ys[bay + 1] - rails[bay + 1] / 2;
    const middle = (bottom + top) / 2;
    member(muntin, top - bottom - 0.002, at(wide / 2), middle);
    for (const side of [-1, 1]) {
      const x = at(wide / 2 + side * (muntin + panelW) / 2);
      wood.push(part(panelW - 0.004, top - bottom - 0.004, panelFace - panelBack, x, middle, (panelBack + panelFace) / 2,
        rng(), rng()));
      if (!carved) continue;
      // (a lozenge raised on it, its four faces at some 40 degrees to a flat top (at 20, from a lamp they read as the
      // boards' grain turned; at 30, "faint shallow bevels" that vanished from aside, reviews), as proud as the frame
      // round it and no prouder)
      const tall = (top - bottom) * 0.3;
      const broad = panelW * 0.32;
      const lozenge = new Outline();
      lozenge.moveTo(x, middle + tall);
      lozenge.lineTo(x + broad, middle);
      lozenge.lineTo(x, middle - tall);
      lozenge.lineTo(x - broad, middle);
      lozenge.lineTo(x, middle + tall);
      const carving = shapes.extrude(lozenge, { depth: 0.002, bevelEnabled: true, bevelThickness: 0.014,
        bevelSize: 0.016, bevelSegments: 1 }).translate(0, 0, panelFace + 0.014);
      // (the panel's grain laid straight across it, as carved from the panel's own wood, by each point's place on the
      // face: the extrusion's uvs wrap its bevels unevenly, and the grain's streaks stood across its edges as stair
      // steps; one point of the grain for all of it read as a painted diamond)
      const uv = carving.attributes.uv;
      const spot = carving.attributes.position;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, spot.getX(i) * 0.5, spot.getY(i) * 0.5);
      wood.push(carving);
    }
  }
}

/** A speak-hole at eye height: a frame of boards round a shutter of iron, barred before it. */
function speakHole(plan: LeafPlan, y: number, wood: Geometry[], iron: Geometry[]): void {
  const { at, face, rng } = plan;
  const x = at(plan.wide / 2);
  const wide = 0.24;
  const high = 0.2;
  const rim = 0.045;
  const proud = 0.024;
  for (const up of [-1, 1]) wood.push(part(wide + rim * 2, rim, proud, x, y + up * (high + rim) / 2, face + proud / 2, rng(), rng()));
  for (const side of [-1, 1]) wood.push(part(rim, high, proud, x + side * (wide + rim) / 2, y, face + proud / 2, rng(), rng()));
  // (the shutter behind the bars, its boards' grain across; its bars, two up and one across, set into the frame)
  for (const side of [-1, 1]) {
    wood.push(part(wide / 2 - 0.004, high + 0.004, 0.006, x + side * wide / 4, y, face + 0.003, rng(), rng()));
  }
  const barZ = face + proud * 0.55;
  for (const side of [-1, 0, 1]) {
    iron.push(shapes.cylinder(0.0095, 0.0095, high + rim, 6).translate(x + side * wide / 4, y, barZ));
  }
  for (const up of [-1, 1]) {
    iron.push(shapes.cylinder(0.0095, 0.0095, wide + rim, 6).rotateZ(Math.PI / 2).translate(x, y + up * high / 6, barZ + 0.012));
  }
}

/** The front's dressing, by `style`: iron and the leaf's own wood added to `iron` and `wood`. */
export function front(plan: LeafPlan, style: DoorStyle, wood: Geometry[], iron: Geometry[]): void {
  const { high, at, face } = plan;
  const lay = layout(plan, style);
  const framed = style === 'panelled';
  if (framed) framedLeaf(plan, wood, true);
  // (on a framed door the iron lies on its frame's face, the straps along its rails)
  const z = framed ? face + PANEL.proud + PANEL.face + OFF : face + OFF;
  for (const s of lay.straps) iron.push(...strap(plan, s.y, s.long, z, s.scrolled));
  iron.push(...escutcheon(at(lay.key), keyY(high), z));
  if (style === 'strapped' || style === 'grilled') {
    // (the grip under the latch, its thumb's lever through the leaf at the latch's height)
    iron.push(...grip(at(lay.handle), lay.latch - GRIP_LEVER, z));
    for (const [x, y] of ledgeNails(plan, lay, style)) iron.push(nailHead(x, y, z));
    if (style === 'grilled') speakHole(plan, speakY(high), wood, iron);
    return;
  }
  // (a ring to turn the latch by, its spindle through the leaf at the latch's height)
  iron.push(...ringPull(at(lay.handle), lay.latch, z, style === 'studded'));
  if (style === 'studded') for (const [x, y] of studsOf(plan, lay)) iron.push(nailHead(x, y, z, STUDS.size));
}

/** The speak-hole's back: a frame round it and a wicket of two boards shutting it, on two little strap hinges and
 *  held by a turn-button (with none, the hole the front showed was unbroken boards inside, a review). */
function wicket(plan: LeafPlan, y: number, wood: Geometry[], iron: Geometry[]): void {
  const { at, face, rng } = plan;
  const x = at(plan.wide / 2);
  const wide = 0.24;
  const high = 0.2;
  const rim = 0.04;
  const proud = 0.02;
  for (const up of [-1, 1]) wood.push(part(wide + rim * 2, rim, proud, x, y + up * (high + rim) / 2, face + proud / 2, rng(), rng()));
  for (const side of [-1, 1]) wood.push(part(rim, high, proud, x + side * (wide + rim) / 2, y, face + proud / 2, rng(), rng()));
  // (the wicket over the opening, lapping the frame, its two boards up and down)
  const lap = wide + 0.03;
  const shut = face + proud + 0.009;
  for (const side of [-1, 1]) wood.push(part(lap / 2 - 0.003, high + 0.03, 0.018, x + side * lap / 4, y, shut, rng(), rng()));
  // (its hinges on the hinge's side, its button on the other)
  const toward = Math.sign(plan.at(1));
  const hingeX = x - toward * lap / 2;
  for (const up of [-1, 1]) {
    iron.push(part(0.13, 0.026, 0.008, hingeX + toward * 0.055, y + up * 0.065, shut + 0.013, 0, 0, false));
    for (const along of [0.04, 0.1]) iron.push(nailHead(hingeX + toward * along, y + up * 0.065, shut + 0.017, 0.011));
    iron.push(shapes.cylinder(0.009, 0.009, 0.04, 6).translate(hingeX - toward * 0.006, y + up * 0.065, shut + 0.01));
  }
  const buttonX = x + toward * (lap / 2 + 0.012);
  iron.push(part(0.016, 0.07, 0.008, buttonX, y, shut + 0.013, 0, 0, false));
  iron.push(nailHead(buttonX, y, shut + 0.017, 0.012));
  iron.push(part(0.03, 0.03, 0.03, x + toward * (lap / 2 - 0.04), y, shut + 0.024, 0, 0, false));
}

/**
 * The back's dressing, by its house's `style` as the front's is: a panelled door's frame with its panels plain, a
 * boarded one ledged across with braces between (rising from the hinge side, as a brace must, to bear the leaf's
 * weight back onto its hinge); every strap's bolts clenched on the ledge or rail behind it, the knuckles they hang
 * by at its edge, the latch's bar where the handle comes through and the lock round the keyhole.
 */
export function back(plan: LeafPlan, style: DoorStyle, wood: Geometry[], iron: Geometry[]): void {
  const { high, at, face } = plan;
  const lay = layout(plan, style);
  const framed = style === 'panelled';
  if (framed) framedLeaf(plan, wood, false);
  else ledged(plan, style, wood, iron);
  // (what lies on the frame's face or on the boards, and the bolts' ends on the ledges or rails)
  const onFace = framed ? face + PANEL.proud + PANEL.face : face;
  const onBars = framed ? onFace : face + LEAF.ledge.thick;
  // (the hinges' knuckles round their pins, a little in from the edge (at it the jamb's shadow hid them), on pintles
  // in the jamb; their straps are on the face outside: shown on the back too, they read as the front's poking
  // through, a review)
  for (const s of lay.straps) {
    iron.push(...hung(plan, s.y, onFace + 0.012, 0.03));
    for (const along of strapNails(s.long, s.scrolled)) iron.push(...clench(at(along), s.y, onBars));
  }
  if (style === 'studded') for (const [x, y] of studsOf(plan, lay)) iron.push(...clench(x, y, face));
  for (const [x, y] of ledgeNails(plan, lay, style)) iron.push(...clench(x, y, onBars));
  if (style === 'grilled') wicket(plan, speakY(high), wood, iron);
  // (the latch's bar over the latch side, lifted where the handle comes through; on a framed door pinned on its
  // stile)
  latch(plan, lay.latch, onFace, iron, lay.handle, lay.reach);
  lockBox(plan, keyY(high), onFace, iron, lay.key, framed ? FRAMED.stile - 0.02 : 0.15);
}

/** The back's ledges across and braces between them, the braces nailed through at each board. */
function ledged(plan: LeafPlan, style: DoorStyle, wood: Geometry[], iron: Geometry[]): void {
  const { wide, high, at, face, rng } = plan;
  const { ledge } = LEAF;
  const long = wide - 0.06;
  const ledges = LEAF.ledges.map((share) => high * share);
  const z = face + ledge.thick / 2;
  for (const y of ledges) {
    wood.push(part(long, ledge.high, ledge.thick, at(wide / 2), y, z, rng(), rng()));
    // (its arrises chamfered: a narrower face, a little prouder)
    wood.push(part(long - 0.018, ledge.high - 0.018, 0.005, at(wide / 2), y, face + ledge.thick + 0.0015, rng(), rng()));
  }
  // (the braces, a little thinner than the ledges they run between: in one plane with them, they fought)
  const braceThick = ledge.thick - 0.006;
  // (a grilled door's wicket where the upper brace would run: one brace below it)
  const braces = style === 'grilled' ? 1 : ledges.length - 1;
  for (let i = 0; i < braces; i++) {
    const from = { x: at(0.07), y: ledges[i] + ledge.high / 2 };
    const to = { x: at(wide - 0.07), y: ledges[i + 1] - ledge.high / 2 };
    const run = Math.hypot(to.x - from.x, to.y - from.y);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    wood.push(part(run - 0.01, 0.1, braceThick, 0, 0, 0, rng(), rng()).rotateZ(angle)
      .translate((from.x + to.x) / 2, (from.y + to.y) / 2, face + braceThick / 2));
    // (nailed through at each board it crosses)
    for (let k = 1; k < LEAF.planks; k++) {
      const share = (k / LEAF.planks - 0.07 / wide) / (1 - 0.14 / wide);
      if (share < 0.05 || share > 0.95) continue;
      iron.push(nailHead(from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share, face + braceThick, 0.011));
    }
  }
}
