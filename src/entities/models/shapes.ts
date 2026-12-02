// Geometry for the creatures: tapered tubes along a curve (horns, claws, ribs, tentacles), lathed
// profiles, organic noise displacement, ragged cloth, and `Sculpt`, which merges the static pieces
// of each joint per material into one mesh, so a detailed creature stays a few draw calls. A creature
// is built once per kind: later ones replay the merged geometry (see Sculpt), so spawning stays cheap.
import {
  Attribute, Bone, CatmullRom3, Euler, floats, Geometry, LitMaterial, Mat4, Material, Maths, mergeGeometries,
  mergeVertices, Mesh, Node, Quat, Raycaster, Skeleton, SkinnedMesh, Vec2, Vec3,
} from '../../engine/api/index.ts';
import * as shapes from '../../engine/api/shapes/index.ts';
import { mulberry } from '../../util';
import { forearmAt, wristOf, type ArmBuild } from './build';

/** while a Sculpt replays cached geometry, the builders return this stand-in instead of doing work */
const NONE = new Geometry();
let replaying = false;
/** true while a creature's geometry comes from the cache: skip building any geometry by hand */
export const skipping = (): boolean => replaying;

const _v = new Vec3(), _n = new Vec3(), _b = new Vec3(), _t = new Vec3();

/**
 * A tube along `pts` (a Catmull-Rom curve through them) whose radius follows `radius(t)`, t 0..1 from
 * the first point, closed with a point at the far end. Horns, claws, ribs, tails, fingers. Its faces point out.
 * (They pointed in, which a double-sided material hides, as three turns a back face's normal to the camera: one
 * sided, the forest's roots showed their inside, lit from below, black. #289)
 */
export function taperTube(pts: Vec3[], radius: (t: number) => number, segs = 12, radial = 7): Geometry {
  if (replaying) return NONE;
  const curve = new CatmullRom3(pts);
  // (its arc lengths over 8 steps a segment: by three's 200 a fur tuft of 3 segments took 200 points of the curve to
  // place 4 rings, half of a hero's fur; the rings move under 0.2 mm)
  curve.arcLengthDivisions = Math.max(segs * 8, 32);
  const frames = curve.computeFrenetFrames(segs, false);
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, r = Math.max(1e-4, radius(t));
    curve.getPointAt(t, _v);
    for (let k = 0; k <= radial; k++) {
      const a = (k / radial) * Math.PI * 2;
      _n.copy(frames.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(_v.x + _n.x * r, _v.y + _n.y * r, _v.z + _n.z * r);
      uv.push(k / radial, t);
    }
  }
  for (let i = 0; i < segs; i++) for (let k = 0; k < radial; k++) {
    const a = i * (radial + 1) + k, b = a + radial + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  // cap the far end with a point
  curve.getPointAt(1, _v); curve.getTangentAt(1, _t);
  const tip = pos.length / 3;
  pos.push(_v.x + _t.x * radius(1) * 0.8, _v.y + _t.y * radius(1) * 0.8, _v.z + _t.z * radius(1) * 0.8); uv.push(0.5, 1);
  for (let k = 0; k < radial; k++) { const a = segs * (radial + 1) + k; idx.push(a, a + 1, tip); }
  const g = new Geometry();
  g.setAttribute('position', floats(pos, 3));
  g.setAttribute('uv', floats(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A horn: out along `dir`, curling by `curl` radians about `axis`, with growth rings. */
export function horn(len: number, base: number, curl: number, axis = new Vec3(1, 0, 0), dir = new Vec3(0, 1, 0), rings = 0): Geometry {
  if (replaying) return NONE;
  const pts: Vec3[] = [], p = new Vec3(), d = dir.clone().normalize(), step = len / 6;
  for (let i = 0; i <= 6; i++) { pts.push(p.clone()); p.addScaledVector(d, step); d.applyAxisAngle(axis, curl / 6); }
  return taperTube(pts, (t) => base * (1 - t * 0.92) * (rings ? 1 + 0.1 * Math.max(0, Math.sin(t * rings * Math.PI * 2)) * (1 - t) : 1), rings ? 16 : 10, 7);
}

/** A lathed solid from a profile of [radius, y] pairs, bottom to top: its faces point out (top to bottom, in). */
export const lathe = (profile: [number, number][], segs = 16): Geometry => replaying ? NONE :
  shapes.lathe(profile.map(([r, y]) => new Vec2(Math.max(1e-4, r), y)), segs);

/** how far out from the forearm's axis a ray looking for the skin under a wrap starts (m) */
const RAY_OUT = 0.12;
/** below this height over the wrist the hand's mesh is under the wrap; the rows above it blend back to the wrap's own
 *  oval by `SKIN_TO` (m, in the forearm's frame from the wrist) */
const SKIN_FROM = 0, SKIN_TO = 0.04;
/** the rows up to this height over the wrist look for the skin under them (m): above it the forearm's sleeve is */
const SKIN_CAST = 0.1;
/** how far over the resting skin a wrap lies (m): laid on it, the closed fist's skin came through it in patches */
const WRAP_GAP = 0.0045;
/** how far over the forearm's own section a wrap lies (m): the wrap is the arm there, with no skin under it to come
 *  through, and at the hand's gap it stood 15 mm broader than the wrist, 0.85 of the fist across to a wrist's 0.67 */
const FOREARM_GAP = 0.0015;
/** how far over the resting skin a strip's edges lie (m): a wrap pulled tight is drawn into the skin at its edges, and
 *  at the middle's gap the backdrop was seen through the slit under an edge (`lab hands`' seen through). On the skin:
 *  at 3 mm the strip's edge still stood off a shut fist, daylight under it from the cuff's side (0.14% of the hand,
 *  now 0.02) and the little finger's (0.41, now 0.23); its middle kept at `WRAP_GAP`, as at 3 mm the fist's skin
 *  showed through it in spots */
const EDGE_GAP = 0;
/** where across a wrap's strip its section's points lie (0 one edge, 1 the other): each laid on the skin under it */
const ACROSS = [0, 0.53, 1];
const _ray = new Raycaster(), _rayFrom = new Vec3(), _rayAxis = new Vec3();
const _rayWay = new Vec3(), _rayHit = new Vec3();

/**
 * How far out the skin is under a point of a wrap, as a share of the point's own distance from the forearm's axis
 * (1 where no skin is under it). `axis` and `at` are in `elbow`'s frame. A ray from outside in along the point's way
 * out from the axis, its innermost hit: under the thumb's web the palm, not the thumb over it.
 */
function skinShare(elbow: Node, axis: Vec3, at: Vec3, skin: readonly Node[]):
  number {
  const reach = at.distanceTo(axis);
  if (!skin.length || reach < 1e-4) return 1;
  elbow.localToWorld(_rayAxis.copy(axis));
  elbow.localToWorld(_rayFrom.copy(at).sub(axis).multiplyScalar(RAY_OUT / reach).add(axis));
  _rayWay.subVectors(_rayAxis, _rayFrom);
  _ray.set(_rayFrom, _rayWay.normalize());
  _ray.far = _rayFrom.distanceTo(_rayAxis);
  const hits = _ray.intersectObjects(skin as Node[], false);
  if (!hits.length) return 1;
  return elbow.worldToLocal(_rayHit.copy(hits[hits.length - 1].point)).distanceTo(axis) / reach;
}

/** a skin as one pose draws it, for rays level in a forearm's frame: what a ray at height `y` there can meet */
interface StillSkin {
  slab(y: number): readonly Node[];
  dispose(): void;
}

/** how thick a slab of a still skin is (m, up the forearm): a ray meets only its own slab's triangles */
const STILL_SLAB = 0.004;
const _still = new Vec3();
const scratchBasis = new Vec3(), scratchSkinned = new Vec3();

/** Vertex `i` of `skin` where its bones put it now, in its own space (as linear skinning poses it: three's
 *  `getVertexPosition`), into `target`; `boneMatrices` each bone's world matrix after its inverse bind. */
function posedVertex(skin: SkinnedMesh, boneMatrices: readonly Mat4[], i: number, target: Vec3): Vec3 {
  const geometry = skin.geometry;
  const index = geometry.attributes.skinIndex, weight = geometry.attributes.skinWeight;
  scratchBasis.fromBufferAttribute(geometry.attributes.position, i).applyMatrix4(skin.bindMatrix);
  target.set(0, 0, 0);
  for (let k = 0; k < 4; k++) {
    const share = weight.getComponent(i, k);
    if (share === 0) continue;
    const bone = boneMatrices[index.getComponent(i, k)];
    target.addScaledVector(scratchSkinned.copy(scratchBasis).applyMatrix4(bone), share);
  }
  return target.applyMatrix4(skin.bindMatrixInverse);
}

/**
 * `skin` as it's drawn now, for the rays a wrap's lay casts at it, which run level in `elbow`'s frame: a skinned
 * mesh's every point where its bones put it (three's own, as its ray test poses them), kept in the world's frame, and
 * its triangles sorted into slabs up the forearm, so a ray meets the few that cross its own height. Cast at the
 * skinned mesh, each ray posed every vertex again; at one plain mesh of it all, each still met every triangle, and
 * the two wrists' thousand rays were 1.2 s of a boot's task. A mesh that isn't skinned is met whole, as it was.
 */
function stillSkin(skin: Node, elbow: Node): StillSkin {
  if (!(skin instanceof SkinnedMesh)) return { slab: () => [skin], dispose: () => {} };
  const from = skin.geometry.attributes.position, count = from.count;
  const at = new Float32Array(count * 3), heights = new Float32Array(count);
  const skeleton = skin.skeleton;
  const boneMatrices = skeleton.bones.map((bone, n) => new Mat4().multiplyMatrices(bone.matrixWorld,
    skeleton.boneInverses[n]));
  for (let i = 0; i < count; i++) {
    posedVertex(skin, boneMatrices, i, _still).applyMatrix4(skin.matrixWorld);
    at[i * 3] = _still.x;
    at[i * 3 + 1] = _still.y;
    at[i * 3 + 2] = _still.z;
    heights[i] = elbow.worldToLocal(_still).y;
  }
  const corners = skin.geometry.index?.array;
  const slabs = new Map<number, number[]>();
  for (let n = 0; n + 2 < (corners ? corners.length : count); n += 3) {
    const a = corners ? corners[n] : n, b = corners ? corners[n + 1] : n + 1, c = corners ? corners[n + 2] : n + 2;
    const low = Math.floor(Math.min(heights[a], heights[b], heights[c]) / STILL_SLAB);
    const high = Math.floor(Math.max(heights[a], heights[b], heights[c]) / STILL_SLAB);
    for (let slab = low; slab <= high; slab++) {
      const held = slabs.get(slab) ?? [];
      held.push(a, b, c);
      slabs.set(slab, held);
    }
  }
  const points = new Attribute(at, 3);
  const meshes = new Map<number, Mesh>();
  const none: readonly Node[] = [];
  return {
    slab(y) {
      const slab = Math.floor(y / STILL_SLAB), held = slabs.get(slab);
      if (!held) return none;
      let mesh = meshes.get(slab);
      if (!mesh) {
        const geometry = new Geometry();
        geometry.setAttribute('position', points);
        geometry.setIndex(new Attribute(new Uint32Array(held), 1));
        mesh = new Mesh(geometry, skin.material);
        meshes.set(slab, mesh);
      }
      return [mesh];
    },
    dispose() {
      for (const mesh of meshes.values()) mesh.geometry.dispose();
    },
  };
}

/** the skin a wrap is laid over: its meshes, or what gives the meshes drawn in the hand's pose as it's posed */
type SkinShown = readonly Node[] | (() => readonly Node[]);

/** how a wrap takes up its hand's turn (m up the forearm from the wrist): from `from`, the wrist's bend by `bend` and
 *  the forearm's roll by `roll`, through `bones` joints between the elbow's and the hand's */
const WRAP_TURN = { from: 0.010, bend: 0.065, roll: 0.13, bones: 8 };
/** each wrap's rows laid on its hand's skin (`skinShare`), kept by the hand's size and side: made once a hand */
const wrapShares = new Map<string, number[][]>();

/**
 * One strip from the hand's back through the thumb web, then around the forearm and under the sleeve. Where the hand
 * is under it (`skin`: the hand's skinned meshes, as it rests), each row is laid on the skin, as a wrap pulled tight
 * is: an oval of its own held the strip off the back of the hand, its edges standing out as a rigid cuff's rim with
 * the skin seen under them (an adversarial review: "notches showing skin", "a flared cuff"). `poses` put the hand in
 * each way it's held (`wrapPoses` in `hands.ts`: at rest and in a fist), and each point lies over the skin as the
 * furthest out of them has it: laid over the hand at rest alone, the clenched fist's knuckles and back came through the
 * strip and buried it.
 */
export function fighterWrap(sculpt: Sculpt, leather: Material, elbow: Node,
  palm: Node, towardThumb: number, arm: ArmBuild, skinShown: SkinShown = [],
  poses: readonly (() => void)[] = []): () => void {
  // (a fighter's hand draws another skin in its fist than open: the wrap is laid over the one each pose draws)
  const skinNow = () => (typeof skinShown === 'function' ? skinShown() : skinShown);
  const skin = skinNow();
  const wrist = palm.parent!;
  const length = -wrist.position.y;
  const wristSection = wristOf(arm.hand, arm.k);
  const tau = 2 * Math.PI;
  // The hand turn runs diagonally over the back and folds narrower where it passes through the thumb web.
  const handTurn = [
    [-1, -0.025, 0.026], [-0.5, -0.044, 0.043], [0, -0.054, 0.044], [0.56, -0.067, 0.043],
    [1.10, -0.077, 0.033], [1.56, -0.077, 0.022], [1.95, -0.063, 0.031], [2.40, -0.049, 0.041],
    [2.88, -0.035, 0.044], [3.40, -0.028, 0.044], [3.92, -0.025, 0.044], [4.45, -0.025, 0.044],
    [4.90, -0.026, 0.044], [tau - 1, -0.027, 0.044],
    // (laid out on a hand drawn 1.28 times its size: on another, as far down it and as wide by its own size. Kept as
    // it was on a hand a man's size, the strip reached the knuckles and stood as wide as the fist)
  ].map(([angle, y, wide]) => [angle, y * arm.k / 1.28, wide * arm.k / 1.28]);
  // A 30 mm rise per turn gives the overlap and slant on a flattened wrist. The outer end tucks under the cuff.
  const turns = 4, segments = 16, rise = 0.030;
  const [azimuth, start, width] = handTurn[handTurn.length - 1];
  const path = handTurn.slice();
  for (let i = 1; i <= turns * segments; i++) {
    const turn = i / segments;
    path.push([azimuth + tau * turn, start + rise * turn, width]);
  }

  // Separate normals on the 1.8 mm exposed edge. Rounded rings looked like a bracer even when stepped.
  const section = [[0, 0.0010], [0, 0.0028], [0, 0.0028], [0.53, 0.0018], [1, 0.0010]];
  const positions: number[] = [], uvs: number[] = [], weights: number[] = [], indices: number[] = [];
  const smooth = Maths.smoothstep;
  const flatOval = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), 0.72);
  // (over the forearm its build's section (`build.ts`: from the hand's own wrist out to the belly), the wrap
  // `WRAP_GAP` over it all round: from play, "and wrist/arm thickness, its a warrior dude", "we need parametric
  // wrists". Over the hand an oval as wide as the palm, which the skin under it sets row by row, `skinShare`)
  const radii = (y: number, angle: number, z: number): [number, number] => {
    const hand = smooth(-y, 0, 0.075);
    const thumb = Math.max(0, Math.sin(angle));
    const [ax, az] = forearmAt(arm.forearm, wristSection, length, Math.max(0, y));
    // (over the hand by the hand's own breadth, `k`: the wrist's breadth set it once, and a broad wrist flared it)
    const across = 0.035 * arm.k / 1.28;
    const gap = FOREARM_GAP + (WRAP_GAP - FOREARM_GAP) * hand;
    const rx = ax + gap + (0.4 + 0.14 * thumb) * across * hand;
    // The thenar mound is deeper than the centre of the palm. A symmetric oval cut through it in teeth.
    const rz = az + gap + (z > 0 ? -0.14 : 0.11 + 0.49 * thumb) * across * hand;
    return [rx, rz];
  };
  // (each row's share of its oval the skin lies at, its middle's, with the rows above the hand eased back to 1)
  // (by the hand's size and side, the same for every build of it: by its mesh's own id, every build cast its rays
  // again, 5 to 7 ms of a hero's build, `lab behind`)
  const key = skin.map((m) => (m as Mesh).geometry?.attributes.position?.count).join() + '/' + towardThumb +
    '/' + palm.scale.x.toFixed(3);
  let shares = wrapShares.get(key);
  if (!shares) {
    palm.updateWorldMatrix(true, true);
    elbow.updateWorldMatrix(true, false);
    const axis = new Vec3(), at = new Vec3();
    // (each of a row's edges and its middle on the skin under it, eased back to its oval above the hand, never under
    // the skin: eased in under it, a bump of the wrist came through the strip as a hole. A row laid at the most any of
    // them needed stood an edge off the skin where it dipped under it, and the wrist was seen through under the strip's
    // edge, on the little finger's side most: `lab hands`' seen through, 1.9% of the hand from that side)
    const needed = (angle: number, y: number, gap: number): number | null => {
      const x = flatOval(Math.sin(angle)), z = flatOval(Math.cos(angle));
      const [rx, rz] = radii(y, angle, z);
      axis.set(wrist.position.x, y + wrist.position.y, wrist.position.z);
      at.set(towardThumb * x * rx, y, z * rz).add(wrist.position);
      const reach = at.distanceTo(axis), out = skinShare(elbow, axis, at, under.flatMap((still) => still.slab(axis.y)));
      return out === 1 ? null : Maths.clamp(out + gap / reach, 0.6, 1.4);
    };
    // (the skin as each pose draws it, posed once and kept for every ray of the lay, `stillSkin`. Cast at the skinned
    // meshes themselves, each ray had three pose every vertex of the hand by its bones, and each of a row's six points
    // put the hand in each pose again: about 500 such rays a wrist, one task of 48 s as the warrior's pieces were
    // built on a first visit with the CPU slowed 4 times, `stalls --scenario boot --js`, and a frame of half a second
    // behind the lobby on a phone)
    elbow.updateWorldMatrix(true, false);
    const stills = (poses.length ? poses : [() => {}]).map((pose) => {
      pose();
      palm.updateWorldMatrix(true, true);
      return skinNow().map((shown) => stillSkin(shown, elbow));
    });
    let under: readonly StillSkin[] = [];
    const posed = (angle: number, y: number, gap: number): number | null => {
      let most: number | null = null;
      for (const still of stills) {
        under = still;
        const share = needed(angle, y, gap);
        if (share !== null) most = Math.max(most ?? 0, share);
      }
      return most;
    };
    shares = path.map(([angle, centre, wide]) => {
      if (centre > SKIN_CAST) return ACROSS.map(() => 1);
      const ys = ACROSS.map((across) => centre + (across - 0.5) * wide);
      const found = ys.map((y, k) => posed(angle, y, ACROSS[k] === 0 || ACROSS[k] === 1 ? EDGE_GAP : WRAP_GAP));
      const middles = ys.map((y) => posed(angle, y, WRAP_GAP));
      const known = middles.filter((s) => s !== null);
      if (!known.length) return ACROSS.map(() => 1);
      // (an edge with no skin under it takes the most the row's others need)
      const most = Math.max(...known);
      // (the middle at the most the row needs, the edges each on the skin under it: with the middle on its own skin the
      // skin rose between it and the edges through the strip)
      return found.map((s, k) => {
        const on = ACROSS[k] === 0 || ACROSS[k] === 1 ? s ?? most : most;
        return Math.max(on, Maths.lerp(on, 1, smooth(ys[k], SKIN_FROM, SKIN_TO)));
      });
    });
    if (skin.length) wrapShares.set(key, shares);
    for (const still of stills.flat()) still.dispose();
  }
  const face = (a: number, b: number, c: number) => {
    if (towardThumb > 0) indices.push(a, b, c);
    else indices.push(a, c, b);
  };
  path.forEach(([angle, centre, wide], row) => {
    const x = flatOval(Math.sin(angle)), z = flatOval(Math.cos(angle));
    for (const [across, above] of section) {
      const y = centre + (across - 0.5) * wide;
      const [rx, rz] = radii(y, angle, z);
      const share = shares![row][ACROSS.indexOf(across)];
      positions.push(towardThumb * x * (rx * share + above) + wrist.position.x,
        y + wrist.position.y, z * (rz * share + above) + wrist.position.z);
      uvs.push((angle + 1) * 2 / tau, across * wide / 0.10);
      // The hand's sculpt extends past the crease. Start bending the strip on the forearm above that extent.
      // (its share of the hand's turn eased up the whole strip, `WRAP_TURN`: the roll's; the wrist's bend is taken
      // within the first of it, by the bones' own shares below)
      weights.push(1 - smooth(y, WRAP_TURN.from, WRAP_TURN.roll));
    }
  });
  const stride = section.length;
  for (let i = 0; i + 1 < path.length; i++) {
    // Across the wrist a middle row keeps the broad strip close as it turns. The forearm needs only its two edges.
    const bends = i < handTurn.length - 1 + 2 * segments;
    for (const [left, right] of (bends ? [[0, 1], [2, 3], [3, 4]] : [[0, 1], [2, 4]])) {
      const a = stride * i, b = a + stride;
      face(a + left, b + left, a + right);
      face(a + right, b + left, b + right);
    }
  }
  const geometry = new Geometry();
  geometry.setAttribute('position', floats(positions, 3));
  geometry.setAttribute('uv', floats(uvs, 2));
  geometry.setAttribute('skinK', floats(weights, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  // Take up the turn in small steps around the wrist. Blending straight across the wrist pinched the strip flat.
  // (the hand's turn is two turns, and a forearm takes them up in two places: its roll about the arm's length along
  // the whole forearm, the two bones turning round each other, and its bend at the wrist. All of it taken up within
  // 5 cm of the wrist, a fist turned a quarter round on its forearm, the guard's palm to his own face, wrung the
  // strip there: a fist seen broadside on a wrist seen edge on, from play, "also the wrist")
  const twists = Array.from({ length: WRAP_TURN.bones }, () => {
    const bone = new Node();
    bone.position.copy(wrist.position);
    elbow.add(bone);
    return bone;
  });
  // (each bone's share of the roll is its place along the chain, as the strip's points are weighted; of the bend, what
  // the strip had there before: by how far up the forearm that place is)
  const bendShares = twists.map((_, i) => {
    const share = (i + 1) / (twists.length + 1);
    let low = WRAP_TURN.from, high = WRAP_TURN.roll;
    for (let step = 0; step < 24; step++) {
      const mid = (low + high) / 2;
      if (1 - smooth(mid, WRAP_TURN.from, WRAP_TURN.roll) > share) low = mid; else high = mid;
    }
    return 1 - smooth((low + high) / 2, WRAP_TURN.from, WRAP_TURN.bend);
  });
  sculpt.skinChain(geometry, leather, elbow, [elbow, ...twists, palm]);
  const turn = new Quat(), rest = new Quat();
  const roll = new Quat(), bend = new Quat(), part = new Quat();
  return () => {
    turn.multiplyQuaternions(wrist.quaternion, palm.quaternion);
    // (the turn's roll about the forearm's length, its y, and the bend that's left of it)
    roll.set(0, turn.y, 0, turn.w);
    if (roll.lengthSq() < 1e-8) roll.identity(); else roll.normalize();
    bend.copy(roll).invert().premultiply(turn);
    twists.forEach((bone, i) => {
      const share = (i + 1) / (twists.length + 1);
      bone.quaternion.slerpQuaternions(rest, bend, bendShares[i]).multiply(part.slerpQuaternions(rest, roll, share));
    });
  };
}

/** Push every vertex along its normal by smooth 3D noise: turns primitives into flesh, rock or bark. */
export function organic(src: Geometry, amp: number, freq: number, seed = 1): Geometry {
  if (replaying) return NONE;
  const n = noise3(seed);
  // faceted geometry (polyhedra) has a vertex per face: weld it first, or the faces would drift apart
  let g = src;
  if (!g.index) {
    g.deleteAttribute('normal'); g.deleteAttribute('uv');
    g = mergeVertices(g); src.dispose();
    // a cylindrical projection stands in for the per-face uvs
    const p = g.attributes.position, uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) { uv[i * 2] = Math.atan2(p.getZ(i), p.getX(i)) / Math.PI + 1; uv[i * 2 + 1] = p.getY(i); }
    g.setAttribute('uv', new Attribute(uv, 2));
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  const p = g.attributes.position, nr = g.attributes.normal;
  // vertices on a seam share a position: key the offset by position so seams stay closed
  for (let i = 0; i < p.count; i++) {
    _v.fromBufferAttribute(p, i); _n.fromBufferAttribute(nr, i);
    const d = (n(_v.x * freq, _v.y * freq, _v.z * freq) - 0.5) * 2 * amp;
    p.setXYZ(i, _v.x + _n.x * d, _v.y + _n.y * d, _v.z + _n.z * d);
  }
  g.computeVertexNormals();
  return g;
}

/** Bend a geometry: x offset grows with y (lean), for drooping cloth or curved blades. */
export function bend<G extends Geometry>(g: G, k: number, axis: 'x' | 'z' = 'z'): G {
  if (replaying) return g;
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i); axis === 'z' ? p.setZ(i, p.getZ(i) + k * y * y) : p.setX(i, p.getX(i) + k * y * y); }
  g.computeVertexNormals();
  return g;
}

/** A hanging ragged strip of cloth, top edge at y = 0: uneven torn hem, a little crumple. */
export function rag(w: number, h: number, seed = 1, tears = 3): Geometry {
  if (replaying) return NONE;
  const r = mulberry(seed), g = shapes.plane(w, h, 4, 6).translate(0, -h / 2, 0), p = g.attributes.position;
  const cuts = Array.from({ length: 5 }, () => r());
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), u = (x / w + 0.5), k = -y / h;
    // the bottom rows are pulled up into a torn edge
    if (k > 0.99) p.setY(i, y + h * 0.35 * cuts[Math.round(u * 4)] * Math.min(1, tears / 3));
    p.setZ(i, Math.sin(u * 9 + seed) * 0.012 + (r() - 0.5) * 0.01 * k);
  }
  g.computeVertexNormals();
  return g;
}

/** An open robe cone (top radius r0 at y = 0, bottom r1 at -h) with folds and a torn, uneven hem. */
export function tatteredSkirt(r0: number, r1: number, h: number, seed: number, radial = 28): Geometry {
  if (replaying) return NONE;
  const r = mulberry(seed), geo = shapes.cylinder(r0, r1, h, radial, 8, true).translate(0, -h / 2, 0);
  const cuts = Array.from({ length: radial + 1 }, () => r());
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = -y / h;
    const a = Math.atan2(z, x), c = cuts[Math.round(((a / (Math.PI * 2)) + 1) % 1 * radial)];
    // folds, and the lower edge torn into tongues of different lengths
    const fold = 1 + Math.sin(a * 9 + seed) * 0.06 * k;
    p.setXYZ(i, x * fold, k > 0.99 ? y + h * 0.55 * c * c : y, z * fold);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * A leaf blade growing along +Y from its stalk at the origin, facing +Z: `len` long, `w` wide, its halves
 * folded up along the midrib by `fold` and the blade curling back (-Z) by `curl`. Draw it double-sided.
 */
export function leaf(len: number, w: number, fold = 0.35, curl = 0.3, segs = 6): Geometry {
  if (replaying) return NONE;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, half = (w / 2) * Math.sin(Math.PI * Math.pow(t, 0.75)), y = len * t, z = -curl * len * t * t;
    for (const k of [-1, 0, 1]) { pos.push(k * half, y, z + Math.abs(k) * fold * half); uv.push(k * 0.5 + 0.5, t); }
  }
  for (let i = 0; i < segs; i++) for (let k = 0; k < 2; k++) {
    const a = i * 3 + k, b = a + 3;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new Geometry();
  g.setAttribute('position', floats(pos, 3));
  g.setAttribute('uv', floats(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A fern frond along +Y: an arching stem with paired leaflets shrinking to the tip; arches towards +Z. */
export function frond(len: number, pairs = 7, arch = 0.5, seed = 1): Geometry {
  if (replaying) return NONE;
  const r = mulberry(seed), parts: Geometry[] = [];
  const at = (t: number) => V3(0, len * t, arch * len * t * t);
  parts.push(taperTube([at(0), at(0.33), at(0.66), at(1)], (t) => len * 0.02 * (1 - t * 0.8), 8, 4));
  for (let i = 1; i <= pairs; i++) {
    const t = i / (pairs + 1), p = at(t), s = 1 - t * 0.75, tilt = Math.atan2(2 * arch * t, 1);
    for (const side of [-1, 1]) {
      const l = leaf(len * 0.26 * s, len * 0.07 * s, 0.3, 0.3, 3);
      l.rotateZ(-side * (1.05 + (r() - 0.5) * 0.2)).rotateX(tilt).translate(p.x, p.y, p.z);
      parts.push(l.index ? l.toNonIndexed() : l);
    }
  }
  const g = mergeGeometries(parts.map((x) => (x.index ? x.toNonIndexed() : x)))!;
  for (const x of parts) x.dispose();
  return g;
}

/** A strand winding round the Y axis from y = 0 down to -len: a vine or root wrapping a limb or trunk. */
export function twist(len: number, rad: number, thick: number, turns: number, phase = 0): Geometry {
  if (replaying) return NONE;
  const pts: Vec3[] = [];
  for (let i = 0; i <= 8; i++) { const t = i / 8, a = phase + t * turns * Math.PI * 2; pts.push(V3(Math.cos(a) * rad, -len * t, Math.sin(a) * rad)); }
  return taperTube(pts, (t) => thick * (1 - t * 0.5), 12, 4);
}

/**
 * A branching limb: a bent tube from `from` along `dir`, forking `depth` more times. Pushes each tube into
 * `out` and every twig end into `tips` (for leaves or blossoms). Seeded: the same rng gives the same tree.
 */
export function branches(rng: () => number, from: Vec3, dir: Vec3, len: number, rad: number, depth: number,
  out: Geometry[], tips: Vec3[], spread = 0.6, radial = 6): void {
  const d = dir.clone().normalize(), pts = [from.clone()], p = from.clone();
  for (let i = 1; i <= 3; i++) {
    d.x += (rng() - 0.5) * 0.35; d.z += (rng() - 0.5) * 0.35; d.normalize();
    pts.push(p.addScaledVector(d, len / 3).clone());
  }
  const end = depth > 0 ? 0.62 : 0.15;
  out.push(taperTube(pts, (t) => rad * (1 - t * (1 - end)), 8, radial));
  if (depth <= 0) { tips.push(p.clone()); return; }
  const side = V3(rng() - 0.5, 0, rng() - 0.5).cross(d).normalize();
  for (let k = 0; k < 2; k++) {
    const at = pts[2 + k].clone(), nd = d.clone().applyAxisAngle(side, (k ? 1 : -1) * spread * (0.7 + rng() * 0.6)).applyAxisAngle(d, rng() * Math.PI * 2);
    branches(rng, at, nd, len * (0.6 + rng() * 0.15), rad * end, depth - 1, out, tips, spread, Math.max(4, radial - 1));
  }
}

const V3 = (x: number, y: number, z: number) => new Vec3(x, y, z);

/** Smooth 3D value noise in [0, 1]. */
export function noise3(seed: number): (x: number, y: number, z: number) => number {
  const r = mulberry(seed), perm = new Uint8Array(512), val = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; val[i] = r(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const h = (x: number, y: number, z: number) => val[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]];
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z), u = s(x - X), v = s(y - Y), w = s(z - Z);
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    return l(l(l(h(X, Y, Z), h(X + 1, Y, Z), u), l(h(X, Y + 1, Z), h(X + 1, Y + 1, Z), u), v),
      l(l(h(X, Y, Z + 1), h(X + 1, Y, Z + 1), u), l(h(X, Y + 1, Z + 1), h(X + 1, Y + 1, Z + 1), u), v), w);
  };
}

/** Mirror a non-indexed geometry across x = 0, keeping its triangles facing out. */
export function mirrorX<G extends Geometry>(g: G): G {
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); if (n) n.setX(i, -n.getX(i)); }
  for (let i = 0; i + 2 < p.count; i += 3) for (const a of [p, n, uv]) {
    if (!a) continue;
    for (let c = 0; c < a.itemSize; c++) { const t = a.getComponent(i + 1, c); a.setComponent(i + 1, c, a.getComponent(i + 2, c)); a.setComponent(i + 2, c, t); }
  }
  return g;
}

/**
 * A limb hanging down from its joint: length `len`, radius r0 at the joint to r1 at the far end,
 * a muscle `bulge` (fraction of the radius) centred at `at`, rounded ends. Lathed about -Y.
 */
export function limb(len: number, r0: number, r1: number, bulge = 0, at = 0.35, segs = 12): Geometry {
  if (replaying) return NONE;
  const prof: [number, number][] = [];
  const r = (t: number) => (r0 + (r1 - r0) * t) * (1 + bulge * Math.exp(-(((t - at) / 0.28) ** 2)));
  for (let i = 4; i >= 1; i--) { const a = (i / 4) * Math.PI / 2; prof.push([Math.cos(a) * r1, -len - Math.sin(a) * r1 * 0.8]); }
  for (let i = 10; i >= 0; i--) { const t = i / 10; prof.push([r(t), -len * t]); }
  for (let i = 1; i <= 4; i++) { const a = (i / 4) * Math.PI / 2; prof.push([Math.cos(a) * r0, Math.sin(a) * r0 * 0.8]); }
  return lathe(prof, segs);
}

/** Remove the rig's stand-in primitives (a creature sculpts its own body on the joints). */
export function stripRig(root: Node): void {
  const meshes: Mesh[] = [];
  root.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
  for (const m of meshes) { m.removeFromParent(); m.geometry.dispose(); }
}

const _m = new Mat4(), _q = new Quat(), _e = new Euler(), _s = new Vec3();

/** merged geometry per creature kind, shared by every creature of that kind (never disposed) */
const CACHE = new Map<string, Geometry[]>();
/** Skin weights across joints (prototype, issue #85): `?skin=0` puts every spanning piece back on its one joint */
export const SKINNING = typeof location === 'undefined' || !/[?&]skin=0/.test(location.search);
/** pieces smaller than this (bounding radius, m) cast no shadow: chain links, claws, charms */
const SHADOW_MIN = 0.07;

/**
 * Collects static pieces and merges them per (joint, material) into one mesh each on `build()`.
 * Pieces that move on their own need their own joint; everything on one joint moves together anyway.
 * With a `kind`, the first build is cached; later builds of that kind run the same code, but the
 * geometry builders return at once and `build()` hands out the cached meshes in the same order.
 * The build must be deterministic (seeded randomness only) for that to hold.
 */
export class Sculpt {
  private groups = new Map<Node, Map<Material, Geometry[]>>();
  private skins = new Map<Node, Map<Material, Geometry[]>>();
  private bones: Node[] = [];
  private noShadow = new Set<Material>();
  private cached: Geometry[] | undefined;

  constructor(private kind?: string) {
    this.cached = kind ? CACHE.get(kind) : undefined;
    replaying = !!this.cached;
  }

  /** add `geo` under `parent` at a position, Euler rotation (XYZ) and scale (number = uniform) */
  add(geo: Geometry, mat: Material, parent: Node,
    pos: [number, number, number] = [0, 0, 0], rot: [number, number, number] = [0, 0, 0], scale: number | [number, number, number] = 1): this {
    if (this.cached) { this.push(parent, mat, NONE); return this; }
    const sc = typeof scale === 'number' ? _s.setScalar(scale) : _s.set(...scale);
    _m.compose(_v.set(...pos), _q.setFromEuler(_e.set(...rot)), sc);
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(_m);
    if (geo.index) geo.dispose();
    // (a piece may give its own blend, b's share at each vertex: a `skinK` attribute)
    const own = g.attributes.skinK as Attribute | undefined;
    // (vertex colours kept for a material that uses them: they merge only with pieces of that material, which carry them too)
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && (k !== 'color' || !(mat as LitMaterial).vertexColors)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', floats(new Float32Array(g.attributes.position.count * 2), 2));
    this.push(parent, mat, g);
    return this;
  }

  /**
   * A piece hung on joint `a` that carries on past its child joint `b` (a sleeve over the elbow, the neck up
   * into the head): its vertices follow `a` above `from` and `b` below `to` (metres along the bone, from
   * `a`), blended between, so the surface bends with the joint instead of leaving a gap. `geo` is in `a`'s
   * space, placed like `add`. `b` must be a direct child of `a`. Without skinning it is a rigid piece of `a`.
   */
  skin(geo: Geometry, mat: Material, a: Node, b: Node, from: number, to: number,
    pos: [number, number, number] = [0, 0, 0], rot: [number, number, number] = [0, 0, 0], scale: number | [number, number, number] = 1): this {
    if (!SKINNING) return this.add(geo, mat, a, pos, rot, scale);
    const ia = this.bone(a), ib = this.bone(b);
    // a creature's skinned pieces are one mesh per material on the root (draws are what a crowd pays for);
    // a hero's stay on their joint, which the first-person view shows or hides by
    let space = a;
    if (this.kind) while (space.parent) space = space.parent;
    if (this.cached) { this.pushTo(this.skins, space, mat, NONE); return this; }
    const sc = typeof scale === 'number' ? _s.setScalar(scale) : _s.set(...scale);
    _m.compose(_v.set(...pos), _q.setFromEuler(_e.set(...rot)), sc);
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(_m);
    if (geo.index) geo.dispose();
    // (a piece may give its own blend, b's share at each vertex: a `skinK` attribute)
    const own = g.attributes.skinK as Attribute | undefined;
    // (vertex colours kept for a material that uses them: they merge only with pieces of that material, which carry them too)
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && (k !== 'color' || !(mat as LitMaterial).vertexColors)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', floats(new Float32Array(g.attributes.position.count * 2), 2));
    // (the bones' indices as floats: Uint16 ones read by a float attribute are a format D3D11 converts, and ANGLE
    // compiled a vertex shader for it at each skinned program's first draw, on the GPU process's main thread)
    const axis = b.position.clone().normalize(), p = g.attributes.position, idx = new Float32Array(p.count * 4), w = new Float32Array(p.count * 4);
    for (let i = 0; i < p.count; i++) {
      const t = Math.min(1, Math.max(0, (_v.fromBufferAttribute(p, i).dot(axis) - from) / (to - from))), k = own ? own.getX(i) : t * t * (3 - 2 * t);
      idx[i * 4] = ia; idx[i * 4 + 1] = ib; w[i * 4] = 1 - k; w[i * 4 + 1] = k;
    }
    g.setAttribute('skinIndex', floats(idx, 4));
    g.setAttribute('skinWeight', floats(w, 4));
    if (space !== a) {   // into the root's space, as the joints stand now (at rest)
      a.updateWorldMatrix(true, false);
      g.applyMatrix4(_m.copy(space.matrixWorld).invert().multiply(a.matrixWorld));
    }
    this.pushTo(this.skins, space, mat, g);
    return this;
  }
  /**
   * A piece hung on joint `a` blended along a chain of joints (a coat over the shoulder: the chest, a joint turned half as
   * far as the arm, the arm): its `skinK` attribute (0..1) says how far along the chain each vertex is, between each pair of
   * neighbours a linear blend. (Blended straight from the chest to an arm raised over the head, the cloth halfway took a
   * chord between the two and folded in on the joint.) `geo` is in `a`'s space; without skinning it is a rigid piece of `a`.
   */
  skinChain(geo: Geometry, mat: Material, a: Node, chain: Node[]): this {
    if (!SKINNING) { geo.deleteAttribute('skinK'); return this.add(geo, mat, a); }
    const ids = chain.map((b) => this.bone(b));
    let space = a;
    if (this.kind) while (space.parent) space = space.parent;
    if (this.cached) { this.pushTo(this.skins, space, mat, NONE); return this; }
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (geo.index) geo.dispose();
    const own = g.attributes.skinK as Attribute;
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && (k !== 'color' || !(mat as LitMaterial).vertexColors)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', floats(new Float32Array(g.attributes.position.count * 2), 2));
    // (the bones' indices as floats, as `skin`'s)
    const n = ids.length - 1, p = g.attributes.position, idx = new Float32Array(p.count * 4), w = new Float32Array(p.count * 4);
    for (let i = 0; i < p.count; i++) {
      const t = Math.min(1, Math.max(0, own.getX(i))) * n, at = Math.min(n - 1, Math.floor(t)), f = t - at;
      idx[i * 4] = ids[at]; idx[i * 4 + 1] = ids[at + 1]; w[i * 4] = 1 - f; w[i * 4 + 1] = f;
    }
    g.setAttribute('skinIndex', floats(idx, 4));
    g.setAttribute('skinWeight', floats(w, 4));
    if (space !== a) {
      a.updateWorldMatrix(true, false);
      g.applyMatrix4(_m.copy(space.matrixWorld).invert().multiply(a.matrixWorld));
    }
    this.pushTo(this.skins, space, mat, g);
    return this;
  }
  /** `skin` on both sides: the piece on the left joints and its mirror image on the right */
  skinPair(geo: Geometry, mat: Material, aL: Node, bL: Node, aR: Node, bR: Node, from: number, to: number,
    pos: [number, number, number] = [0, 0, 0]): this {
    const mirror = this.cached ? geo.clone() : mirrorX(geo.index ? geo.toNonIndexed() : geo.clone());
    this.skin(geo, mat, aL, bL, from, to, pos);
    return this.skin(mirror, mat, aR, bR, from, to, [-pos[0], pos[1], pos[2]]);
  }
  private bone(o: Node): number {
    let i = this.bones.indexOf(o);
    if (i < 0) i = this.bones.push(o) - 1;
    return i;
  }

  private push(parent: Node, mat: Material, g: Geometry): void { this.pushTo(this.groups, parent, mat, g); }
  private pushTo(store: Map<Node, Map<Material, Geometry[]>>, parent: Node, mat: Material, g: Geometry): void {
    // (a piece of no triangles is left out, so a material none of whose pieces has any draws nothing: a hero's
    // stitches below Low's detail, models/armor.ts. Never a replay's stand-in, which holds a cached piece's place)
    if (g !== NONE && !this.cached && !(g.attributes.position?.count > 0)) { g.dispose(); return; }
    let m = store.get(parent);
    if (!m) store.set(parent, (m = new Map()));
    let list = m.get(mat);
    if (!list) m.set(mat, (list = []));
    list.push(g);
  }

  /** the piece on the left joint and its mirror image (x → -x) on the right one */
  pair(geo: Geometry, mat: Material, parentL: Node, parentR: Node | null,
    pos: [number, number, number] = [0, 0, 0], rot: [number, number, number] = [0, 0, 0], scale: number | [number, number, number] = 1): this {
    // (a piece of no triangles has no mirror image either: `pushTo` leaves it out)
    if (!this.cached && !(geo.attributes.position?.count > 0)) return this;
    this.add(geo, mat, parentL, pos, rot, scale);
    const list = this.groups.get(parentL)!.get(mat)!;
    this.push(parentR ?? parentL, mat, this.cached ? NONE : mirrorX(list[list.length - 1].clone()));
    return this;
  }

  /** pieces in this material cast no shadow (glows, and leaves: small and thin, their shadows add little) */
  glow(mat: Material): this { this.noShadow.add(mat); return this; }

  build(): Mesh[] {
    replaying = false;
    const out: Mesh[] = [], made: Geometry[] = [];
    let i = 0;
    for (const [parent, m] of this.groups) for (const [mat, list] of m) {
      let g = this.cached?.[i++];
      if (!g) {
        g = list.length === 1 ? list[0] : mergeGeometries(list)!;
        if (list.length > 1) for (const x of list) x.dispose();
        g.computeBoundingSphere();
        if (this.kind) g.userData.shared = true;
      }
      made.push(g);
      const mesh = new Mesh(g, mat);
      mesh.userData.sculpted = true;
      mesh.castShadow = !this.noShadow.has(mat) && g.boundingSphere!.radius > SHADOW_MIN;
      mesh.receiveShadow = true;
      parent.add(mesh);
      out.push(mesh);
    }
    if (this.skins.size) {
      // one skeleton over the joints the spanning pieces use; each joint's pieces are a SkinnedMesh on it
      let top = this.bones[0];
      while (top.parent) top = top.parent;
      top.updateMatrixWorld(true);
      const skeleton = new Skeleton(this.bones as unknown as Bone[]);
      for (const [parent, m] of this.skins) for (const [mat, list] of m) {
        let g = this.cached?.[i++];
        if (!g) {
          g = list.length === 1 ? list[0] : mergeGeometries(list)!;
          if (list.length > 1) for (const x of list) x.dispose();
          g.computeBoundingSphere();
          if (this.kind) g.userData.shared = true;
        }
        made.push(g);
        // Under Bulwark, skinned and rigid meshes share the same engine material directly (no Three.js program clone).
        const mesh = new SkinnedMesh(g, mat);
        mesh.castShadow = !this.noShadow.has(mat) && g.boundingSphere!.radius > SHADOW_MIN;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;   // the bounds are the bind pose's
        parent.add(mesh);
        mesh.updateWorldMatrix(true, false);
        mesh.bind(skeleton);
        out.push(mesh);
      }
    }
    if (this.kind && !this.cached) CACHE.set(this.kind, made);
    // (its kind, on the model's root: every body of the kind is drawn as one crowd, models/crowd.ts)
    if (this.kind && out.length) {
      let top: Node = out[0];
      while (top.parent) top = top.parent;
      top.userData.crowdKind = this.kind;
    }
    this.groups.clear();
    this.skins.clear();
    return out;
  }
}
