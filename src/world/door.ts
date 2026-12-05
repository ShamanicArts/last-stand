// A house's door walked through (the houses of data/houses.ts: their cottages' doors in the village, world/village.ts,
// and each room's own inside, world/rooms.ts), made as a joiner and a smith make one (from play: "lets make house doors
// fancy from both in/out", the door read as a flat slab). A moulded frame of timber round it, its head capped and a
// threshold at its foot; a leaf of grooved boards, each a body and a narrower face standing proud of it, so the joints
// read as V-grooves in shadow (the boards' gaps once let the light behind through as thin bright lines). Seen from
// outside its front is dressed by its house's style (`DoorStyle`), seen from inside its back to match it
// (doorFaces.ts, its iron doorIron.ts). Only the face seen is dressed: the other is in a wall or the night beyond.
// It stays shut: swung open as E was held, the leaf stood out at an angle before a dark hole and read as broken (from
// play, "Don't have the door animation, remove it"); the hold's prompt filling is all that moves. Each part merged into
// a mesh a material, in materials the place already has, so nothing compiles and nothing draws more. And the sign over
// a house's door, its name painted on a board hung from an iron arm.
import { Geometry, Material, mergeGeometries, Mesh, Node, Texture } from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { canvasOf, ctx2d, textureFromCanvas } from '../core/textures';
import type { DoorStyle } from '../data/houses';
import { mulberry } from '../util';
import { back, front } from './doorFaces';
import { DOOR_LOOK } from './doorLook';
import { LEAF, type LeafPlan, part } from './doorKit';
import { boxWithUV } from './props';
import { paintBoard, paintedFace } from './signPaint';

/** what a door is made of: its frame's timber, its leaf's planks, its iron */
export interface DoorMats { frame: Material; leaf: Material; iron: Material }

/** A door as built: its group (in its wall's frame: x along it, the opening's foot's middle at the origin, the wall's
 *  face at z = 0, facing +z). */
export interface Door {
  group: Node;
  /** how high its frame's head stands over its foot (m): a sign goes over it */
  top: number;
}

/**
 * How a door is hung: its opening's width and height (m), where its leaf stands in z (its back face), which side its
 * hinges are on (-1 left, 1 right, as seen from +z), which of its faces looks out to +z, where it's seen from (its
 * `front`, dressed by its `style`, outside a cottage; its ledged `back` inside a room), and whether its frame stands
 * round it on the wall's face (and its reveal lined, in from the wall's hole by `lining`).
 */
export interface DoorHang {
  wide: number; high: number; leafZ: number; hinge: 1 | -1;
  /** how far its frame stands out from the wall (m): `FRAME.out` by default; deeper, the leaf reads as set into it */
  frameOut?: number;
  /** how tall its frame's head is (m): `FRAME.head` by default */
  head?: number;
  face: 'front' | 'back'; frame: boolean;
  /** how its front is dressed (its house's, data/houses): `strapped` by default */
  style?: DoorStyle;
  /** how thick the boards lining the hole through the wall are, and how deep the hole (m): none if 0 */
  lining?: number; deep?: number;
}

/** the frame round the opening: its jambs' width, how far it stands out from the wall, its head's height and how far
 *  past the jambs it runs; its foot off the wall's face (in one plane with the plaster, it flickered against it); its
 *  head's cap (how tall, how far it reaches out and past the head) and the bead down the jambs' inner edges; the
 *  threshold under the leaf */
const FRAME = { wide: 0.14, out: 0.11, head: 0.18, past: 0.06, off: 0.002, cap: { high: 0.045, out: 0.035, past: 0.03 },
  bead: { wide: 0.026, proud: 0.012 }, sill: { high: 0.05, out: 0.04 }, stop: { wide: 0.04, deep: 0.02 } };


/** A mesh of `parts` merged, in `material`, casting and taking shadows as asked, its uvs scaled by `uvs`. */
function merged(parts: Geometry[], material: Material, cast: boolean, uvs: readonly [number, number] = [1, 1]): Mesh {
  const geometry = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;
  if (uvs[0] !== 1 || uvs[1] !== 1) {
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * uvs[0], uv.getY(i) * uvs[1]);
  }
  const mesh = new Mesh(geometry, material);
  for (const p of parts) p.dispose();
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  return mesh;
}

/** A door hung as `hang` says, in `M`. `seed` varies its planks' grain. */
export function buildDoor(M: DoorMats, hang: DoorHang, seed = 1): Door {
  const { wide, high, leafZ, hinge } = hang;
  const rng = mulberry(seed);
  const group = new Node();
  const lining = hang.lining ?? 0, deep = hang.deep ?? 0;
  const inW = wide - lining * 2, inH = high - lining, head = hang.head ?? FRAME.head;
  const out = hang.frameOut ?? FRAME.out;
  const iron: Geometry[] = [];
  // the frame: two jambs, each beaded down its inner edge, a head over them under a moulded cap, a threshold, a hair
  // off the wall's face, and the hole's reveal lined
  if (hang.frame) {
    const z = FRAME.off + out / 2, left = inW / 2;
    const lintel = head - FRAME.cap.high;
    const frame = [
      ...[-1, 1].map((s) => part(FRAME.wide, inH, out, s * (left + FRAME.wide / 2), inH / 2, z, rng(), rng())),
      part(inW + (FRAME.wide + FRAME.past) * 2, lintel, out + 0.02, 0, inH + lintel / 2, z + 0.01, rng(), rng()),
      // (its cap, reaching out over the head and past its ends, a drip to throw the rain clear)
      part(inW + (FRAME.wide + FRAME.past + FRAME.cap.past) * 2, FRAME.cap.high, out + 0.02 + FRAME.cap.out,
        0, inH + lintel + FRAME.cap.high / 2, z + 0.01 + FRAME.cap.out / 2, rng(), rng()),
      // (a fillet under the cap's front, a step between the head and it)
      part(inW + (FRAME.wide + FRAME.past) * 2 + 0.02, 0.018, out + 0.02 + FRAME.cap.out * 0.5,
        0, inH + lintel - 0.009 + 0.0005, z + 0.01 + FRAME.cap.out * 0.25, rng(), rng()),
    ];
    // (the beads down the jambs and across under the head, on the frame's face by the opening)
    const bead = FRAME.bead;
    const beadZ = FRAME.off + out + bead.proud / 2;
    for (const s of [-1, 1]) frame.push(part(bead.wide, inH - 0.002, bead.proud, s * (left + bead.wide / 2 + 0.004), inH / 2, beadZ, rng(), rng()));
    frame.push(part(inW + 0.008 + bead.wide * 2, bead.wide, bead.proud, 0, inH + bead.wide / 2 + 0.004, beadZ + 0.0015, rng(), rng()));
    // (the threshold across the foot, the leaf standing on it, a little narrower than the jambs: in one plane with
    // their sides, it fought; through a lined hole, on through the wall under the leaf)
    const sill = FRAME.sill;
    frame.push(part(inW + FRAME.wide * 2 - 0.02, sill.high, out + sill.out, 0, sill.high / 2, z + sill.out / 2 + 0.001,
      rng(), rng()));
    if (lining > 0) frame.push(part(inW - 0.004, sill.high - 0.002, deep - 0.004, 0, sill.high / 2 - 0.001, -deep / 2,
      rng(), rng()));
    // (the stop the leaf shuts against, behind its edges and head: with none, the light behind it showed through the
    // gap round the leaf as a thin bright line down its latch side)
    const stopZ = hang.leafZ - FRAME.stop.deep / 2 - 0.001;
    for (const s of [-1, 1]) {
      frame.push(part(FRAME.stop.wide, inH - sill.high, FRAME.stop.deep, s * (inW / 2 - FRAME.stop.wide / 2 + 0.012),
        sill.high + (inH - sill.high) / 2, stopZ, rng(), rng()));
    }
    frame.push(part(inW, FRAME.stop.wide, FRAME.stop.deep, 0, inH - FRAME.stop.wide / 2 + 0.012, stopZ, rng(), rng()));
    if (lining > 0) {
      // (each board a millimetre off the hole's faces, and stopped short of the frame: in one plane, they fought)
      const d = deep - FRAME.off * 2, zc = -deep / 2;
      const tall = high - 0.002;
      for (const s of [-1, 1]) frame.push(part(lining - 0.002, tall, d, s * (wide / 2 - lining / 2 - 0.001), tall / 2, zc, rng(), rng()));
      frame.push(part(inW, lining - 0.002, d, 0, inH + lining / 2 - 0.001, zc, rng(), rng()));
    }
    group.add(merged(frame, M.frame, true));
  }
  // the leaf, on its hinges' line at the hinge side's edge, standing on the threshold, its boards across from it
  const foot = hang.frame ? FRAME.sill.high : 0.004;
  const pivot = new Node();
  const leafW = inW - 0.012, leafH = inH - foot - 0.004;
  pivot.position.set(hinge * leafW / 2, foot, leafZ + LEAF.thick / 2);
  group.add(pivot);
  const fromHinge = (x: number): number => -hinge * x;
  const wood: Geometry[] = [];
  const each = leafW / LEAF.planks;
  const body = LEAF.thick - LEAF.proud;
  // (a panelled leaf is its frame and panels alone, doorFaces.ts: no boards)
  const boards = hang.style === 'panelled' ? 0 : LEAF.planks;
  for (let k = 0; k < boards; k++) {
    const x = fromHinge(each * (k + 0.5));
    const wander = (rng() - 0.5) * 2 * LEAF.wander;
    const u = rng() * 3, v = rng() * 3;
    // (its body butting the next, its face narrower and standing proud toward +z: the joint a groove in shadow)
    wood.push(part(each - 0.0005, leafH, body, x, leafH / 2, -LEAF.thick / 2 + body / 2 + wander, u, v));
    wood.push(part(each - LEAF.groove, leafH - 0.004, LEAF.proud, x, leafH / 2, LEAF.thick / 2 - LEAF.proud / 2 + wander, u, v));
  }
  const plan: LeafPlan = { wide: leafW, high: leafH, at: fromHinge, face: LEAF.thick / 2 + LEAF.wander, rng };
  if (hang.face === 'front') front(plan, hang.style ?? 'strapped', wood, iron);
  else back(plan, hang.style ?? 'strapped', wood, iron);
  pivot.add(merged(wood, M.leaf, true, DOOR_LOOK.uvs.grain));
  pivot.add(merged(iron, M.iron, true, DOOR_LOOK.uvs.dents));
  return { group, top: inH + (hang.frame ? head : 0) };
}

/** the sign's board (m), its canvas (px a metre), how far off the wall it hangs (m: a cottage's timber plate stands
 *  0.06 out, and in one plane with it the board's back fought it), and its length for a letter of its name (m: its
 *  heavy capitals are wider than the gilt serif's were) */
const SIGN = { wide: 1.4, high: 0.3, thick: 0.05, px: 400, off: 0.075, perLetter: 0.11 };

/** The sign hung over a house's door: `name` painted on a board as the signposts' arms are (`signPaint.ts`; from
 *  Viktor: "labels on houses should be high contrast as well": they were dark boards, the name carved in gilt), in the wall's frame its foot's middle at (0, y) on
 *  the wall's face, held off it by iron brackets. In materials of the place's own (`face` gives the material its
 *  picture is painted in: a copy of a mapped one, the same program). */
export function doorSign(name: string, board: Material, iron: Material, face: (map: Texture) => Material,
  y: number): Node {
  const g = new Node();
  const w = Math.max(SIGN.wide, 0.16 + name.length * SIGN.perLetter), h = SIGN.high;
  const canvas = canvasOf(Math.round(w * SIGN.px), Math.round(h * SIGN.px));
  paintBoard(ctx2d(canvas), canvas.width, canvas.height, name);
  const map = textureFromCanvas(canvas);
  map.anisotropy = 4;
  const painted = paintedFace(face(map));
  // (the board itself, its face the picture, its edges the wood)
  const body = new Mesh(boxWithUV(w, h, SIGN.thick, 0.5, true), board);
  body.position.set(0, y + h / 2, SIGN.off + SIGN.thick / 2);
  body.castShadow = body.receiveShadow = true;
  const front = new Mesh(shapes.plane(w - 0.02, h - 0.02), painted);
  front.position.set(0, y + h / 2, SIGN.off + SIGN.thick + 0.002);
  front.receiveShadow = true;
  // (its iron: two short brackets from the wall to its back, a bar along its top)
  const bits = [-1, 1].map((s) => boxWithUV(0.03, 0.03, 0.08, 0.5).translate(s * (w / 2 - 0.15), y + h - 0.06, 0.04));
  bits.push(boxWithUV(w + 0.04, 0.025, 0.012, 0.5).translate(0, y + h + 0.0125, SIGN.off + SIGN.thick / 2));
  const ironMesh = merged(bits, iron, true);
  g.add(body, front, ironMesh);
  return g;
}
