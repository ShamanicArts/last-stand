// Enemy navigation: a flow field over the arena floor, so enemies walk around obstacles to reach
// the player instead of pushing into a pillar that stands between them.
// The floor is a grid; each cell knows its clearance (distance to the nearest obstacle or the arena
// edge). For each size of enemy, a Dijkstra from the player's position gives every cell its path
// length to the player, over the cells wide enough for that size. An enemy steers at the furthest
// cell along its descending path that it can see in a straight line, which gives smooth lines
// hugging the obstacles rather than grid steps. With a clear line to the player it walks straight.
// Paths keep a margin off every obstacle, and `steerClear` bends any other movement (flanking,
// strafing, backing off) round what's ahead before touching it, so enemies never bump and slide.
// A big foe (`TRAMPLES_FROM`) walks through the breakable props as if they weren't there, breaking each it walks into
// (`trampleProps`): its paths, its straight lines and its steering read the props that stand firm alone (`through`).
// Every other foe goes round them; where no way round is left (`navTarget` says so), it breaks its way through the
// breakable prop across its line (`propAcross`, enemyAI's `chase`).
import { G } from '../state';
import type { Obstacle } from '../types';
import { state as propState, TRAMPLES_FROM } from './destructible';

/** cell size (m), and how often a field follows the player (s) */
const CELL = 0.5, REFRESH = 0.2;
/** the gap kept between a body and an obstacle when planning (m) */
export const MARGIN = 0.25;
/** bodies share the field of the smallest size class that holds them (fewer fields to keep fresh) */
const SIZES = [0.65, 1.05];

/** the most clearance a cell is known to have (m): a cell is open to a size by its clearance against the size and half
 *  the margin, the largest `SIZES[1] + MARGIN / 2`, so what lies past this is never read. Capped, an obstacle reaches
 *  only the cells within its radius and this, and a prop broken or raised changes those alone (`patchGrid`): every
 *  break made the whole grid again, each cell against every obstacle, a million distances a break, and the foes' AI
 *  took three times main's at wave 36 (`lab perf --wave 36 --throttle 4 --ab --profile=update`: `getGrid`) */
const CLEAR_MOST = 1.25;

/** `clear`: each cell's clearance from the wall and every obstacle; `firm`: from the wall and the obstacles that don't
 *  break alone (a big foe's, which walks through the rest); `wallClear` from the wall alone; each at most `CLEAR_MOST`.
 *  `standing`: the obstacles laid into it, each as it was laid. */
interface Grid {
  obstacles: Obstacle[]; rev: number; n: number; half: number; clear: Float32Array; firm: Float32Array;
  wallClear: Float32Array; standing: Map<Obstacle, Laid>; steps: Int32Array; weights: Float32Array;
  sideX: Int32Array; sideZ: Int32Array;
}

/** An obstacle's circle as it was laid into the grid, and whether it breaks (a run's roll moves a stump's in place). */
interface Laid { x: number; z: number; r: number; breaks: boolean }

const laidOf = (o: Obstacle): Laid => ({ x: o.x, z: o.z, r: o.r, breaks: !!o.prop });
const sameLaid = (laid: Laid, o: Obstacle): boolean =>
  laid.x === o.x && laid.z === o.z && laid.r === o.r && laid.breaks === !!o.prop;
interface Field {
  r: number; open: Uint8Array; cost: Float32Array; dirX: Float32Array; dirZ: Float32Array; t: number; cell: number;
}

let grid: Grid | null = null;
const fields = new Map<number, Field>();
let rebuiltAt = -1;

/** The fields let go, as a run starts: each is found again as its foes first ask, as on a run's first frames
 *  (stamped by the game's clock, a field kept from the last run read as fresh where the lab's set-up moves the clock
 *  back, and its foes walked otherwise than on a page booted for it). */
export function forgetFields(): void {
  fields.clear();
  rebuiltAt = -1;
}

/** Exposes an active, up-to-date flow-field gradient buffer tagged with its player slot, trample policy, and max radius.
 *  When `ensureR` > 0 and no field is active yet for `G.player`, lazily builds one so SwarmCore stays on its fast path
 *  even when straight-line LOS succeeds or breakable props were recently trampled. */
export function flowFieldForWasm(ensureR = 0): {
  n: number;
  cell: number;
  half: number;
  t: number;
  targetCell: number;
  slot: number;
  trample: boolean;
  r: number;
  dirX: Float32Array;
  dirZ: Float32Array;
} | null {
  if (!G.arena?.wall || G.arena.room) return null;
  if (grid && grid.obstacles === G.arena.obstacles && grid.rev !== propState.rev) getGrid();
  if (grid && fields.size > 0 && grid.obstacles === G.arena.obstacles && grid.rev === propState.rev) {
    for (const [key, f] of fields.entries()) {
      if (f.cell < 0) continue;
      const trample = key >= 100000;
      const slot = Math.floor((key % 100000) / 1000);
      const p = G.players.find((q) => q.slot === slot && q.active);
      if (!p || f.cell !== cellOf(grid, p.pos.x, p.pos.z)) continue;
      return {
        n: grid.n, cell: CELL, half: grid.half, t: f.t, targetCell: f.cell,
        slot, trample, r: f.r, dirX: f.dirX, dirZ: f.dirZ,
      };
    }
  }
  if (ensureR > 0 && G.player?.active) {
    const g = getGrid();
    const p = G.player;
    const f = getField(g, ensureR, p.pos.x, p.pos.z, p.slot);
    if (f.cell >= 0) {
      return {
        n: g.n, cell: CELL, half: g.half, t: f.t, targetCell: f.cell,
        slot: p.slot, trample: ensureR >= TRAMPLES_FROM, r: f.r, dirX: f.dirX, dirZ: f.dirZ,
      };
    }
  }
  return null;
}

/** The clearance grid of the current biome: made for a biome's obstacles, and patched where a prop breaks, comes
 *  back or is raised (`patchGrid`). */
function getGrid(): Grid {
  const obstacles = G.arena.obstacles;
  if (grid?.obstacles === obstacles && grid.rev === propState.rev) return grid;
  if (grid?.obstacles === obstacles) {
    const firmChanged = patchGrid(grid);
    grid.rev = propState.rev;
    if (firmChanged) {
      fields.clear();
    } else {
      // Breakable prop changes never alter `g.firm`, so trampler flow fields (`key >= 100000`) stay valid.
      for (const key of fields.keys()) if (key < 100000) fields.delete(key);
    }
    return grid;
  }
  // the outermost cells lie beyond the wall, so they're never open: no bounds checks needed
  const wall = G.arena.wall, n = Math.ceil((2 * wall.most) / CELL) + 2, half = (n * CELL) / 2;
  const wallClear = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) * CELL - half, z = (j + 0.5) * CELL - half;
    wallClear[j * n + i] = Math.min(CLEAR_MOST, wall.reachAt(x, z) - Math.hypot(x, z));
  }
  // the 8 neighbours; a diagonal step's two side cells are sideX[k] and sideZ[k] away
  const steps = new Int32Array([1, -1, n, -n, n + 1, n - 1, -n + 1, -n - 1]);
  const sideX = new Int32Array([0, 0, 0, 0, 1, -1, 1, -1]), sideZ = new Int32Array([0, 0, 0, 0, n, n, -n, -n]);
  const weights = new Float32Array([1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2].map((w) => w * CELL));
  fields.clear();
  const made: Grid = {
    obstacles, rev: propState.rev, n, half, clear: wallClear.slice(), firm: wallClear.slice(), wallClear,
    standing: new Map(obstacles.map((o) => [o, laidOf(o)])), steps, weights, sideX, sideZ,
  };
  for (const laid of made.standing.values()) layWithin(made, laid, 0, n - 1, 0, n - 1);
  return (grid = made);
}

/** The cells `o` reaches (its radius and `CLEAR_MOST` round it): the first and last column, the first and last row. */
function cellsOf(g: Grid, o: Laid): [number, number, number, number] {
  const reach = o.r + CLEAR_MOST;
  const first = (at: number) => Math.max(0, Math.floor((at - reach + g.half) / CELL));
  const last = (at: number) => Math.min(g.n - 1, Math.floor((at + reach + g.half) / CELL));
  return [first(o.x), last(o.x), first(o.z), last(o.z)];
}

/** `o` laid into the cells it reaches from column `i0` to `i1` and row `j0` to `j1`: each given its clearance from
 *  it where that's less. */
function layWithin(g: Grid, o: Laid, i0: number, i1: number, j0: number, j1: number): void {
  const [oi0, oi1, oj0, oj1] = cellsOf(g, o);
  const { n, half, clear, firm } = g;
  for (let j = Math.max(j0, oj0); j <= Math.min(j1, oj1); j++) {
    const z = (j + 0.5) * CELL - half;
    for (let i = Math.max(i0, oi0); i <= Math.min(i1, oi1); i++) {
      const c = j * n + i;
      const d = Math.hypot((i + 0.5) * CELL - half - o.x, z - o.z) - o.r;
      if (d < clear[c]) clear[c] = d;
      if (!o.breaks && d < firm[c]) firm[c] = d;
    }
  }
}

/** The cells `o` reached made again from the wall and every obstacle standing that reaches them. */
function clearUnder(g: Grid, o: Laid): void {
  const [i0, i1, j0, j1] = cellsOf(g, o);
  const { n, clear, firm, wallClear } = g;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const c = j * n + i;
      clear[c] = wallClear[c];
      firm[c] = wallClear[c];
    }
  }
  for (const other of g.standing.values()) layWithin(g, other, i0, i1, j0, j1);
}

/** what a check may break in the patch, to prove it's caught (`lab navgrid --canary`): a gone obstacle's cells left
 *  as they were */
export const NAV_CANARY = { leaveGone: false };

/**
 * The grid as patched against one made whole for the obstacles standing now (the lab's, `lab navgrid`): how many
 * cells there are, and how many differ in either clearance. Patched and made whole take the same minimum of the same
 * distances, so they agree to the bit.
 */
export function gridAgainstWhole(): { cells: number; differ: number } {
  const patched = getGrid();
  grid = null;
  const whole = getGrid();
  grid = patched;
  fields.clear();
  let differ = 0;
  for (let c = 0; c < whole.clear.length; c++) {
    if (whole.clear[c] !== patched.clear[c] || whole.firm[c] !== patched.firm[c]) differ++;
  }
  return { cells: whole.clear.length, differ };
}

/** The grid brought to the obstacles standing now: what's gone taken out where it reached, what's come laid in.
 *  Returns true if any non-breakable (`firm`) obstacle changed. */
function patchGrid(g: Grid): boolean {
  const now = new Set(g.obstacles);
  const gone: Laid[] = [];
  let firmChanged = false;
  for (const [o, laid] of g.standing) {
    if (now.has(o) && sameLaid(laid, o)) continue;
    gone.push(laid);
    if (!laid.breaks) firmChanged = true;
    g.standing.delete(o);
  }
  const come: Laid[] = [];
  for (const o of now) {
    if (g.standing.has(o)) continue;
    const laid = laidOf(o);
    g.standing.set(o, laid);
    come.push(laid);
    if (!laid.breaks) firmChanged = true;
  }
  if (!NAV_CANARY.leaveGone) for (const laid of gone) clearUnder(g, laid);
  for (const laid of come) layWithin(g, laid, 0, g.n - 1, 0, g.n - 1);
  return firmChanged;
}

const cellOf = (g: Grid, x: number, z: number): number => {
  const i = Math.min(g.n - 1, Math.max(0, Math.floor((x + g.half) / CELL)));
  const j = Math.min(g.n - 1, Math.max(0, Math.floor((z + g.half) / CELL)));
  return j * g.n + i;
};
const cx = (g: Grid, c: number): number => ((c % g.n) + 0.5) * CELL - g.half;
const cz = (g: Grid, c: number): number => (Math.floor(c / g.n) + 0.5) * CELL - g.half;

/** Is the straight line from a to b clear of obstacles for a body of this radius? `above`: the line
 *  runs at that height (a shot), so obstacles whose top is lower don't block it; `through`: a big foe's way, which the
 *  breakable props don't block. */
export function lineClear(ax: number, az: number, bx: number, bz: number, radius: number, above = -Infinity,
  through = false): boolean {
  const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
  // (the line's box first: most circles lie off it, and each foe asks every frame)
  const minX = Math.min(ax, bx) - radius, maxX = Math.max(ax, bx) + radius;
  const minZ = Math.min(az, bz) - radius, maxZ = Math.max(az, bz) + radius;
  for (const o of G.arena.obstacles) {
    if (o.x + o.r < minX || o.x - o.r > maxX || o.z + o.r < minZ || o.z - o.r > maxZ) continue;
    if (o.h <= above || (through && o.prop)) continue;
    const k = len2 > 1e-9 ? Math.min(1, Math.max(0, ((o.x - ax) * dx + (o.z - az) * dz) / len2)) : 0;
    const px = ax + dx * k - o.x, pz = az + dz * k - o.z, r = o.r + radius;
    if (px * px + pz * pz < r * r) return false;
  }
  return true;
}

// a binary min-heap of cells keyed by cost, reused between fields
let heap = new Int32Array(4096), hsize = 0;
function push(cost: Float32Array, c: number): void {
  if (hsize === heap.length) { const h = new Int32Array(hsize * 2); h.set(heap); heap = h; }
  const v = cost[c];
  let i = hsize++;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (cost[heap[p]] <= v) break;
    heap[i] = heap[p]; i = p;
  }
  heap[i] = c;
}
function pop(cost: Float32Array): number {
  const top = heap[0], last = heap[--hsize], v = cost[last];
  let i = 0;
  for (;;) {
    let m = 2 * i + 1;
    if (m >= hsize) break;
    if (m + 1 < hsize && cost[heap[m + 1]] < cost[heap[m]]) m++;
    if (cost[heap[m]] >= v) break;
    heap[i] = heap[m]; i = m;
  }
  heap[i] = last;
  return top;
}

/** Path lengths to (tx, tz) for bodies up to radius `r`, over the cells wide enough for them.
 *  Each co-op player (`slot`) has fields of their own, as enemies go for either. */
function getField(g: Grid, r: number, tx: number, tz: number, slot: number): Field {
  const size = SIZES.find((s) => r <= s) ?? r, through = r >= TRAMPLES_FROM;
  const key = Math.round(size * 100) + slot * 1000 + (through ? 100000 : 0), target = cellOf(g, tx, tz);
  let f = fields.get(key);
  // at most one field is rebuilt per frame (a couple of ms each): the others wait their turn
  if (f && (f.cell === target || G.time - f.t < REFRESH || rebuiltAt === G.time)) return f;
  rebuiltAt = G.time;
  if (!f) {
    const open = new Uint8Array(g.n * g.n);
    const clear = through ? g.firm : g.clear;
    for (let c = 0; c < open.length; c++) open[c] = clear[c] >= size + MARGIN * 0.5 ? 1 : 0;
    f = {
      r: size, open, cost: new Float32Array(g.n * g.n),
      dirX: new Float32Array(g.n * g.n), dirZ: new Float32Array(g.n * g.n), t: 0, cell: -1,
    };
    fields.set(key, f);
  }
  const { open, cost } = f, { n, steps, weights, sideX, sideZ } = g;
  cost.fill(Infinity);
  // seeded from the cells around the player that this body fits in (the player may stand closer
  // to a pillar than a big enemy can), each at its straight distance
  const reach = Math.ceil((size + 1.5) / CELL), ti = target % n, tj = Math.floor(target / n);
  hsize = 0;
  for (let j = Math.max(0, tj - reach); j <= Math.min(n - 1, tj + reach); j++) {
    for (let i = Math.max(0, ti - reach); i <= Math.min(n - 1, ti + reach); i++) {
      const c = j * n + i;
      if (!open[c]) continue;
      const d = Math.hypot(cx(g, c) - tx, cz(g, c) - tz);
      if (d > size + 1.5 || !lineClear(cx(g, c), cz(g, c), tx, tz, 0.3, -Infinity, through)) continue;
      cost[c] = d;
      push(cost, c);
    }
  }
  while (hsize > 0) {
    const c = pop(cost), base = cost[c];
    for (let k = 0; k < 8; k++) {
      const nc = c + steps[k];
      if (!open[nc]) continue;
      // diagonals can't cut a blocked corner
      if (k >= 4 && (!open[c + sideX[k]] || !open[c + sideZ[k]])) continue;
      const v = base + weights[k];
      if (v < cost[nc]) { cost[nc] = v; push(cost, nc); }
    }
  }
  flowGradient(g, f);
  f.t = G.time; f.cell = target;
  return f;
}

/** Precomputes smooth downhill steering gradients for O(1) flow-field lookups (JS + Bulwark WASM). */
function flowGradient(g: Grid, f: Field): void {
  const { n, steps } = g;
  const { cost } = f;
  const { dirX, dirZ } = f;
  for (let j = 1; j < n - 1; j++) {
    const row = j * n;
    for (let i = 1; i < n - 1; i++) {
      const c = row + i;
      const c0 = cost[c];
      if (!Number.isFinite(c0)) { dirX[c] = 0; dirZ[c] = 0; continue; }
      const cL = Number.isFinite(cost[c - 1]) ? cost[c - 1] : c0;
      const cR = Number.isFinite(cost[c + 1]) ? cost[c + 1] : c0;
      const cU = Number.isFinite(cost[c - n]) ? cost[c - n] : c0;
      const cD = Number.isFinite(cost[c + n]) ? cost[c + n] : c0;
      let vx = cL - cR;
      let vz = cU - cD;
      const len = Math.hypot(vx, vz);
      if (len > 1e-5) {
        dirX[c] = vx / len;
        dirZ[c] = vz / len;
      } else {
        // Fall back to steepest single open neighbor if symmetric.
        let best = -1, bestCost = c0;
        for (let d = 0; d < 8; d++) {
          const nc = c + steps[d];
          if (cost[nc] < bestCost) { bestCost = cost[nc]; best = nc; }
        }
        if (best >= 0) {
          const dx = cx(g, best) - cx(g, c), dz = cz(g, best) - cz(g, c);
          const bl = Math.hypot(dx, dz) || 1;
          dirX[c] = dx / bl; dirZ[c] = dz / bl;
        } else {
          dirX[c] = 0; dirZ[c] = 0;
        }
      }
    }
  }
}

/**
 * Where a body of radius `r` at (x, z) should head to reach (tx, tz): the target itself when the way
 * is clear, else a waypoint around what's in the way. Writes the waypoint into `out`; false where no way round is
 * left (it walks straight then).
 */
export function navTarget(x: number, z: number, r: number, tx: number, tz: number, slot: number, out: { x: number; z: number }): boolean {
  out.x = tx; out.z = tz;
  const through = r >= TRAMPLES_FROM;
  if (lineClear(x, z, tx, tz, r + MARGIN, -Infinity, through)) return true;
  const g = getGrid(), f = getField(g, r, tx, tz, slot), cost = f.cost;

  let c = cellOf(g, x, z);
  // pushed into a cell too narrow for it (against a pillar or the edge): start from the best neighbour
  if (!Number.isFinite(cost[c])) {
    let best = -1, bestCost = Infinity;
    const i = c % g.n, j = Math.floor(c / g.n);
    for (let nj = Math.max(0, j - 2); nj <= Math.min(g.n - 1, j + 2); nj++) {
      for (let ni = Math.max(0, i - 2); ni <= Math.min(g.n - 1, i + 2); ni++) {
        const nc = nj * g.n + ni;
        if (cost[nc] < bestCost) { bestCost = cost[nc]; best = nc; }
      }
    }
    if (best < 0) return false;   // no way round: walking straight, and the caller may break its way through
    c = best;
  }
  // Smooth O(1) precomputed flow-field gradient steering (shared with Bulwark WASM).
  const vx = f.dirX[c], vz = f.dirZ[c];
  if (vx * vx + vz * vz > 1e-4) {
    out.x = x + vx * 2.5;
    out.z = z + vz * 2.5;
    return true;
  }
  out.x = cx(g, c); out.z = cz(g, c);
  return true;
}

/** The first breakable prop's circle across the floor's line from (ax, az) to (bx, bz) for a body of `radius`, the
 *  nearest along it; null if none (what a foe with no way round breaks its way through). */
export function propAcross(ax: number, az: number, bx: number, bz: number, radius: number): Obstacle | null {
  const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
  let best: Obstacle | null = null, bestK = Infinity;
  for (const o of G.arena.obstacles) {
    if (!o.prop || o.prop.broken) continue;
    const k = len2 > 1e-9 ? Math.min(1, Math.max(0, ((o.x - ax) * dx + (o.z - az) * dz) / len2)) : 0;
    const px = ax + dx * k - o.x, pz = az + dz * k - o.z, r = o.r + radius;
    if (px * px + pz * pz < r * r && k < bestK) { best = o; bestK = k; }
  }
  return best;
}

/**
 * Bends a heading (ux, uz: unit) round the obstacles within `reach` ahead, onto the tangent of the
 * nearest one in the way (plus the margin), on the side the heading already leans to. It starts
 * turning as soon as an obstacle is within reach, so the curve is smooth and never touches. Near
 * the arena edge the outward part of the heading fades out. Writes the unit heading into `out`. An obstacle `skip`
 * says to (given it and how far ahead its centre is) is passed over: a hero walking to a seat goes round the seat on
 * his own way, and leaves what lies past where he's going.
 */
export function steerClear(x: number, z: number, r: number, ux: number, uz: number, reach: number, out: { x: number; z: number },
  skip?: (o: Obstacle, ahead: number) => boolean): void {
  let last: Obstacle | null = null;
  const through = r >= TRAMPLES_FROM;
  for (let pass = 0; pass < 3; pass++) {
    let hit: Obstacle | null = null, hitT = Infinity, hitR = 0;
    for (const o of G.arena.obstacles) {
      if (o === last || (through && o.prop)) continue;   // already on its tangent; a big foe's to break
      const ox = o.x - x, oz = o.z - z, R = o.r + r + MARGIN;
      const t = ox * ux + oz * uz, side = ox * uz - oz * ux;
      if (t <= 0 || t - R > reach || Math.abs(side) >= R || t >= hitT || skip?.(o, t)) continue;
      hit = o; hitT = t; hitR = R;
    }
    if (!hit) break;
    last = hit;
    const ox = hit.x - x, oz = hit.z - z, d = Math.hypot(ox, oz);
    // which way round: the side of the centre the heading already passes on
    const s = ox * uz - oz * ux >= 0 ? 1 : -1;
    // the tangent's angle off the line to the centre; inside the margin, straight round it
    const a = s * (d > hitR ? Math.asin(hitR / d) : Math.PI / 2);
    const c = Math.cos(a), sn = Math.sin(a), bx = ox / d, bz = oz / d;
    ux = bx * c - bz * sn; uz = bx * sn + bz * c;
  }
  // the wall: no pushing on into it
  const rr = Math.hypot(x, z), edge = G.arena.wall.reachAt(x, z) - r;
  if (rr > edge - 2 && rr > 1e-3) {
    const nx = x / rr, nz = z / rr, outward = ux * nx + uz * nz;
    if (outward > 0) {
      const k = Math.min(1, (rr - (edge - 2)) / 2) * outward;
      ux -= nx * k; uz -= nz * k;
      const l = Math.hypot(ux, uz);
      if (l > 1e-4) { ux /= l; uz /= l; }
    }
  }
  out.x = ux; out.z = uz;
}
