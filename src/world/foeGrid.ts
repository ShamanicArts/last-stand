// Flat SoA spatial hash grid for active foes: turns O(N^2) body separation, steering (`roundFoes`),
// friendly-fire line checks (`foeInLine`), and projectile queries (`foeMet`, `strikeFoes`, `foresee`,
// `findTarget`) into bounded O(N) cell sweeps with zero per-frame heap allocations.
import { G } from '../state';
import { FOE_SPACE } from '../data/balance';
import type { Enemy } from '../entities/enemy';

/** Power-of-two open-chained hash table size (2048 buckets covers ~1000+ foes with tiny chains). */
const TABLE_SIZE = 2048;
const TABLE_MASK = TABLE_SIZE - 1;
const MIN_CELL = 2.5;
/** Max per-tick drift before forcing a lightweight grid rebuild (covers blinks / teleports). */
const DRIFT_REBUILD = 0.6;

/** Bit flags for separation SoA buffer. */
const FLAG_MOVES = 1;
const FLAG_STANDS = 2;

const cellHead = new Int32Array(TABLE_SIZE).fill(-1);
const usedCells = new Int32Array(TABLE_SIZE);
let usedCount = 0;

let capacity = 256;
let gridFoe: (Enemy | null)[] = new Array(capacity).fill(null);
let gridX = new Float32Array(capacity);
let gridZ = new Float32Array(capacity);
let sepStartX = new Float32Array(capacity);
let sepStartZ = new Float32Array(capacity);
let gridR = new Float32Array(capacity);
let gridMass = new Float32Array(capacity);
let gridFlags = new Uint8Array(capacity);
let cellX = new Int32Array(capacity);
let cellZ = new Int32Array(capacity);
let cellNext = new Int32Array(capacity);
let scratchIndices = new Int32Array(capacity);

let gridCount = 0;
let gridCellSize = MIN_CELL;
let gridInvCell = 1 / MIN_CELL;
let gridMaxRadius = 0;
let gridMaxReach = 0;
let gridEvadeCount = 0;
let gridDrift = 0;
let gridBatchDepth = 0;
let gridListLen = 0;
let gridSyncedTime = -1;
let gridDirty = true;
let gridBatchList: readonly Enemy[] | null = null;

function ensureGridReady(list: readonly Enemy[] = gridBatchList ?? G.enemies): void {
  if (gridDirty || (gridBatchDepth === 0 && (gridSyncedTime !== G.time || gridListLen !== list.length))) {
    syncFoeGrid(list);
  }
}

function ensureCapacity(n: number): void {
  if (n <= capacity) return;
  while (capacity < n) capacity *= 2;
  gridFoe = new Array(capacity).fill(null);
  gridX = new Float32Array(capacity);
  gridZ = new Float32Array(capacity);
  sepStartX = new Float32Array(capacity);
  sepStartZ = new Float32Array(capacity);
  gridR = new Float32Array(capacity);
  gridMass = new Float32Array(capacity);
  gridFlags = new Uint8Array(capacity);
  cellX = new Int32Array(capacity);
  cellZ = new Int32Array(capacity);
  cellNext = new Int32Array(capacity);
  scratchIndices = new Int32Array(capacity);
}

/** Insert `val` into ascending sorted slice `arr[0..len)` and return the new length. */
function insertSorted(arr: Int32Array, len: number, val: number): number {
  let k = len;
  while (k > 0 && arr[k - 1] > val) {
    arr[k] = arr[k - 1];
    k--;
  }
  arr[k] = val;
  return len + 1;
}

function clearBuckets(): void {
  for (let i = 0; i < usedCount; i++) cellHead[usedCells[i]] = -1;
  usedCount = 0;
}

function hashCell(cx: number, cz: number): number {
  return (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & TABLE_MASK;
}

function indexCurrentCoords(count: number, cellSize: number): void {
  clearBuckets();
  gridCellSize = cellSize;
  gridInvCell = 1 / cellSize;
  const inv = gridInvCell;
  for (let i = count - 1; i >= 0; i--) {
    const cx = Math.floor(gridX[i] * inv);
    const cz = Math.floor(gridZ[i] * inv);
    cellX[i] = cx;
    cellZ[i] = cz;
    const h = hashCell(cx, cz);
    const head = cellHead[h];
    if (head === -1) usedCells[usedCount++] = h;
    cellNext[i] = head;
    cellHead[h] = i;
  }
}

/** Rebuild the spatial grid from all alive foes in `list` for steering, line-of-fire, and projectile queries. */
export function syncFoeGrid(list: readonly Enemy[] = G.enemies): void {
  const n = list.length;
  ensureCapacity(n);
  let count = 0;
  let maxR = 0;
  let maxReach = 0;
  let evaders = 0;
  for (let i = 0; i < n; i++) {
    const e = list[i];
    if (!e.alive) continue;
    gridFoe[count] = e;
    gridX[count] = e.pos.x;
    gridZ[count] = e.pos.z;
    const r = e.radius;
    gridR[count] = r;
    if (r > maxR) maxR = r;
    const reach = e.reach.out > r ? e.reach.out : r;
    if (reach > maxReach) maxReach = reach;
    if (e.def.evade) evaders++;
    count++;
  }
  for (let i = count; i < gridCount; i++) gridFoe[i] = null;
  gridCount = count;
  gridMaxRadius = maxR;
  gridMaxReach = maxReach;
  gridEvadeCount = evaders;
  gridDrift = 0;
  gridListLen = n;
  gridSyncedTime = G.time;
  gridDirty = false;
  indexCurrentCoords(count, Math.max(MIN_CELL, maxR * 2.05));
}

/** Open a frame batch (`updateEnemies` / `updateProjectiles`): marks the grid lazily so frames with zero spatial
 *  queries pay zero rebuild cost, while any query inside the batch builds a fresh grid for that phase. */
export function beginFoeGridBatch(list: readonly Enemy[] = G.enemies): void {
  if (gridBatchDepth === 0) {
    gridBatchList = list;
    gridDirty = true;
  }
  gridBatchDepth++;
}

/** Close a frame batch started by `beginFoeGridBatch`. */
export function endFoeGridBatch(): void {
  if (gridBatchDepth > 0) {
    gridBatchDepth--;
    if (gridBatchDepth === 0) gridBatchList = null;
  }
}

/** Track how far a foe moved during `updateEnemies`; invalidates lazily on teleports/blinks or mid-tick spawns. */
export function trackFoeGridStep(
  oldX: number,
  oldZ: number,
  newX: number,
  newZ: number,
  list: readonly Enemy[] = G.enemies,
): void {
  if (list.length > gridListLen) {
    gridDirty = true;
    return;
  }
  const dx = Math.abs(newX - oldX);
  const dz = Math.abs(newZ - oldZ);
  const d = dx > dz ? dx : dz;
  if (d > DRIFT_REBUILD) {
    gridDirty = true;
    return;
  }
  if (d > gridDrift) gridDrift = d;
}

/** Notify the batch that a dead foe was spliced out of `G.enemies` so mid-tick spawns stay detectable. */
export function trackFoeGridRemove(): void {
  if (gridListLen > 0) gridListLen--;
}

/** Drop cached `Enemy` references when the enemy list is cleared. */
export function clearFoeGrid(): void {
  clearBuckets();
  for (let i = 0; i < gridCount; i++) gridFoe[i] = null;
  gridCount = 0;
  gridMaxRadius = 0;
  gridMaxReach = 0;
  gridEvadeCount = 0;
  gridDrift = 0;
  gridListLen = 0;
  gridSyncedTime = -1;
  gridDirty = true;
}

export function foeGridHasEvaders(): boolean {
  ensureGridReady();
  return gridEvadeCount > 0;
}

export function foeGridMaxRadius(): number {
  ensureGridReady();
  return gridMaxRadius;
}

export function foeGridMaxReach(): number {
  ensureGridReady();
  return gridMaxReach;
}

/**
 * Push all eligible overlapping enemies apart for `passes` iterations using flat SoA arrays and a 3x3 cell sweep,
 * writing the resolved `(x, z)` back to each enemy's `pos`.
 */
export function separateFoeGrid(
  list: readonly Enemy[],
  passes: number,
  ownOnly: boolean,
  placedHere: (e: Enemy) => boolean,
  stands: (e: Enemy) => boolean,
): void {
  const n = list.length;
  if (n < 2) return;
  ensureCapacity(n);

  let count = 0;
  let maxR = 0;
  for (let i = 0; i < n; i++) {
    const e = list[i];
    // (a foe thrown through the air flies over the others and the players; one under the floor meets none of them)
    if (!e.alive || e.spawning || e.tossed || e.buried || e.standIn) continue;
    gridFoe[count] = e;
    gridX[count] = e.pos.x;
    gridZ[count] = e.pos.z;
    const r = e.radius;
    gridR[count] = r;
    gridMass[count] = e.mass;
    const moves = !ownOnly || placedHere(e);
    gridFlags[count] = (moves ? FLAG_MOVES : 0) | (stands(e) ? FLAG_STANDS : 0);
    if (r > maxR) maxR = r;
    count++;
  }
  for (let i = count; i < gridCount; i++) gridFoe[i] = null;
  gridCount = count;
  if (count < 2) return;

  const cellSize = Math.max(3.0, maxR * 3.0);
  const invCell = 1 / cellSize;

  // Dense-swarm fast-path (>=120 foes): skip O(K^2) insertion sort, drop to 1-2 passes, and cap per-foe checks
  // so 500-1000 foes packed into a tight mosh pit stay O(N) instead of going quadratic.
  if (count >= 120) {
    const swarmPasses = count >= 240 ? 1 : Math.min(passes, 2);
    const maxNeighbors = count >= 300 ? 14 : 24;
    for (let pass = 0; pass < swarmPasses; pass++) {
      indexCurrentCoords(count, cellSize);
      for (let a = 0; a < count; a++) {
        let ax = gridX[a];
        let az = gridZ[a];
        const ar = gridR[a];
        const aMass = gridMass[a];
        const aFlags = gridFlags[a];
        const aMoves = (aFlags & FLAG_MOVES) !== 0;
        const aStands = (aFlags & FLAG_STANDS) !== 0;
        const cx = cellX[a];
        const cz = cellZ[a];

        let resolved = 0;
        outer: for (let dz = -1; dz <= 1; dz++) {
          const ncz = cz + dz;
          for (let dx = -1; dx <= 1; dx++) {
            const ncx = cx + dx;
            for (let b = cellHead[hashCell(ncx, ncz)]; b !== -1; b = cellNext[b]) {
              if (b <= a || cellX[b] !== ncx || cellZ[b] !== ncz) continue;
              const bFlags = gridFlags[b];
              const bMoves = (bFlags & FLAG_MOVES) !== 0;
              if (!aMoves && !bMoves) continue;
              const min = ar + gridR[b];
              const ddx = gridX[b] - ax;
              const ddz = gridZ[b] - az;
              const d2 = ddx * ddx + ddz * ddz;
              if (d2 >= min * min) continue;
              if (++resolved > maxNeighbors) break outer;
              const d = Math.sqrt(d2) || 0.001;
              const ov = min - d;
              const nx = ddx / d;
              const nz = ddz / d;
              const bStands = (bFlags & FLAG_STANDS) !== 0;
              const sa = aStands && !bStands ? 0 : bStands && !aStands ? 1 : gridMass[b] / (aMass + gridMass[b]);
              if (aMoves) {
                ax -= nx * ov * sa;
                az -= nz * ov * sa;
              }
              if (bMoves) {
                gridX[b] += nx * ov * (1 - sa);
                gridZ[b] += nz * ov * (1 - sa);
              }
            }
          }
        }
        gridX[a] = ax;
        gridZ[a] = az;
      }
    }
    for (let i = 0; i < count; i++) {
      const e = gridFoe[i]!;
      e.pos.x = gridX[i];
      e.pos.z = gridZ[i];
    }
    return;
  }

  for (let pass = 0; pass < passes; pass++) {
    indexCurrentCoords(count, cellSize);
    for (let i = 0; i < count; i++) {
      sepStartX[i] = gridX[i];
      sepStartZ[i] = gridZ[i];
    }
    let sepDrift = 0;
    for (let a = 0; a < count; a++) {
      let ax = gridX[a];
      let az = gridZ[a];
      const ar = gridR[a];
      const aMass = gridMass[a];
      const aFlags = gridFlags[a];
      const aMoves = (aFlags & FLAG_MOVES) !== 0;
      const aStands = (aFlags & FLAG_STANDS) !== 0;
      const cx = cellX[a];
      const cz = cellZ[a];
      // Expand search neighborhood conservatively if earlier shoves in this pass exceeded the cell margin.
      const reach = ar + maxR + sepDrift * 2;
      const span = reach <= cellSize ? 1 : Math.ceil(reach * invCell);

      let pCount = 0;
      for (let dz = -span; dz <= span; dz++) {
        const ncz = cz + dz;
        for (let dx = -span; dx <= span; dx++) {
          const ncx = cx + dx;
          for (let b = cellHead[hashCell(ncx, ncz)]; b !== -1; b = cellNext[b]) {
            if (b <= a || cellX[b] !== ncx || cellZ[b] !== ncz) continue;
            pCount = insertSorted(scratchIndices, pCount, b);
          }
        }
      }

      for (let k = 0; k < pCount; k++) {
        const b = scratchIndices[k];
        const bFlags = gridFlags[b];
        const bMoves = (bFlags & FLAG_MOVES) !== 0;
        if (!aMoves && !bMoves) continue;
        const ddx = gridX[b] - ax;
        const ddz = gridZ[b] - az;
        const min = ar + gridR[b];
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < min * min && d2 > 1e-6) {
          const d = Math.sqrt(d2);
          const push = (min - d) * 0.5;
          const bMass = gridMass[b];
          const shared = bMass / (aMass + bMass);
          const bStands = (bFlags & FLAG_STANDS) !== 0;
          const wa = !bMoves || bStands ? 1 : !aMoves || aStands ? 0 : shared;
          const wb = 1 - wa;
          const nx = ddx / d;
          const nz = ddz / d;
          ax -= nx * push * wa * 2;
          az -= nz * push * wa * 2;
          const bx = gridX[b] + nx * push * wb * 2;
          const bz = gridZ[b] + nz * push * wb * 2;
          gridX[b] = bx;
          gridZ[b] = bz;
          const dbx = Math.abs(bx - sepStartX[b]);
          const dbz = Math.abs(bz - sepStartZ[b]);
          const db = dbx > dbz ? dbx : dbz;
          if (db > sepDrift) sepDrift = db;
        }
      }
      gridX[a] = ax;
      gridZ[a] = az;
      const dax = Math.abs(ax - sepStartX[a]);
      const daz = Math.abs(az - sepStartZ[a]);
      const da = dax > daz ? dax : daz;
      if (da > sepDrift) sepDrift = da;
    }
  }

  for (let i = 0; i < count; i++) {
    const e = gridFoe[i]!;
    e.pos.x = gridX[i];
    e.pos.z = gridZ[i];
  }
}

export interface BlockingFoeHit {
  foe: Enemy | null;
  hitR: number;
}

/**
 * Nearest foe ahead of `e` along unit `(ux, uz)` within `reach` that is holding it up (for `roundFoes`).
 * Matches the full `G.enemies` scan exactly while checking only the cells intersecting the swept corridor.
 */
export function nearestBlockingFoe(
  e: Enemy,
  ux: number,
  uz: number,
  wayX: number,
  wayZ: number,
  reach: number,
  speed: number,
  last: Enemy | null,
  out: BlockingFoeHit,
): boolean {
  ensureGridReady();
  out.foe = null;
  out.hitR = 0;
  if (gridCount <= 1) return false;

  const ex = e.pos.x;
  const ez = e.pos.z;
  const er = e.radius;
  const margin = FOE_SPACE.margin;
  const speedLimit = speed * FOE_SPACE.gives;
  const rMax = er + margin + gridMaxRadius;
  const pad = rMax * (Math.abs(ux) + Math.abs(uz)) + gridDrift;
  const endX = ux * reach;
  const endZ = uz * reach;

  const minX = ex + (endX < 0 ? endX : 0) - pad;
  const maxX = ex + (endX > 0 ? endX : 0) + pad;
  const minZ = ez + (endZ < 0 ? endZ : 0) - pad;
  const maxZ = ez + (endZ > 0 ? endZ : 0) + pad;

  const inv = gridInvCell;
  const minCx = Math.floor(minX * inv);
  const maxCx = Math.floor(maxX * inv);
  const minCz = Math.floor(minZ * inv);
  const maxCz = Math.floor(maxZ * inv);

  let hit: Enemy | null = null;
  let hitT = Infinity;
  let hitR = 0;

  for (let cz = minCz; cz <= maxCz; cz++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let i = cellHead[hashCell(cx, cz)]; i !== -1; i = cellNext[i]) {
        if (cellX[i] !== cx || cellZ[i] !== cz) continue;
        const o = gridFoe[i]!;
        if (o === last || o === e || !o.alive || o.spawning || o.tossed || o.carried || o.buried || o.standIn) continue;
        const ox = o.pos.x - ex;
        const oz = o.pos.z - ez;
        const R = o.radius + er + margin;
        const t = ox * ux + oz * uz;
        if (t <= 0 || t >= hitT || t - R > reach) continue;
        const side = ox * uz - oz * ux;
        if (Math.abs(side) >= R) continue;
        if (o.vel.x * wayX + o.vel.z * wayZ >= speedLimit) continue;
        hit = o;
        hitT = t;
        hitR = R;
      }
    }
  }

  if (!hit) return false;
  out.foe = hit;
  out.hitR = hitR;
  return true;
}

/**
 * Whether another active foe stands across the line of fire from `e` to `(tx, tz)` within `clearR` past its radius.
 * Matches `foeInLine` exactly, pruning cells outside the corridor before touching bucket chains.
 */
export function hasFoeInLine(e: Enemy, tx: number, tz: number, clearR: number): boolean {
  ensureGridReady();
  if (gridCount <= 1) return false;

  const ex = e.pos.x;
  const ez = e.pos.z;
  const dx = tx - ex;
  const dz = tz - ez;
  const len = Math.hypot(dx, dz);
  if (len < 1e-3) return false;
  const ux = dx / len;
  const uz = dz / len;

  const rMax = gridMaxRadius + clearR;
  const padX = rMax * Math.abs(uz) + gridDrift;
  const padZ = rMax * Math.abs(ux) + gridDrift;

  const minX = ex + (dx < 0 ? dx : 0) - padX;
  const maxX = ex + (dx > 0 ? dx : 0) + padX;
  const minZ = ez + (dz < 0 ? dz : 0) - padZ;
  const maxZ = ez + (dz > 0 ? dz : 0) + padZ;

  const cs = gridCellSize;
  const inv = gridInvCell;
  const minCx = Math.floor(minX * inv);
  const maxCx = Math.floor(maxX * inv);
  const minCz = Math.floor(minZ * inv);
  const maxCz = Math.floor(maxZ * inv);
  const cellSideLimit = rMax + gridDrift + cs * 0.7072;

  for (let cz = minCz; cz <= maxCz; cz++) {
    const ccz = (cz + 0.5) * cs - ez;
    for (let cx = minCx; cx <= maxCx; cx++) {
      const ccx = (cx + 0.5) * cs - ex;
      if (Math.abs(ccx * uz - ccz * ux) > cellSideLimit) continue;
      for (let i = cellHead[hashCell(cx, cz)]; i !== -1; i = cellNext[i]) {
        if (cellX[i] !== cx || cellZ[i] !== cz) continue;
        const o = gridFoe[i]!;
        if (o === e || !o.alive || o.spawning || o.tossed || o.buried || o.standIn) continue;
        const ox = o.pos.x - ex;
        const oz = o.pos.z - ez;
        const along = ox * ux + oz * uz;
        if (along <= 0 || along >= len) continue;
        if (Math.abs(ox * uz - oz * ux) < o.radius + clearR) return true;
      }
    }
  }
  return false;
}

/**
 * Append every indexed alive foe inside `[minX, maxX] x [minZ, maxZ]` (expanded by `gridDrift`) into `out`.
 * Caller owns `out` and should clear it after iterating so no `Enemy` references linger.
 */
export function queryFoeBox(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  out: Enemy[],
): number {
  ensureGridReady();
  out.length = 0;
  if (gridCount === 0) return 0;

  const inv = gridInvCell;
  const pad = gridDrift + gridMaxRadius;
  const minCx = Math.floor((minX - pad) * inv);
  const maxCx = Math.floor((maxX + pad) * inv);
  const minCz = Math.floor((minZ - pad) * inv);
  const maxCz = Math.floor((maxZ + pad) * inv);

  let found = 0;
  for (let cz = minCz; cz <= maxCz; cz++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let i = cellHead[hashCell(cx, cz)]; i !== -1; i = cellNext[i]) {
        if (cellX[i] !== cx || cellZ[i] !== cz) continue;
        scratchIndices[found++] = i;
      }
    }
  }
  if (found > 1) scratchIndices.subarray(0, found).sort();
  for (let k = 0; k < found; k++) out.push(gridFoe[scratchIndices[k]]!);
  return found;
}

/**
 * Append every indexed alive foe whose XZ center could lie within `radius + foe.radius` of `(x, z)`
 * into `out` in deterministic `G.enemies` order (caller still applies exact circle/arc tests).
 */
export function queryFoeRadius(x: number, z: number, radius: number, out: Enemy[]): number {
  return queryFoeBox(x - radius, z - radius, x + radius, z + radius, out);
}

/**
 * Append every indexed alive foe whose XZ cell lies near the 2D ray segment `(ox, oz) -> (ox + dx, oz + dz)`
 * padded by `pad` (plus `gridMaxReach` and `gridDrift`). Reuses the current frame's spatial grid when fresh,
 * turning `aimAlong`'s O(N) full-enemy scan into an O(1) cell corridor sweep.
 */
export function queryFoeRay(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  pad: number,
  out: Enemy[],
): number {
  ensureGridReady(G.enemies);
  out.length = 0;
  if (gridCount === 0) return 0;

  const len = Math.hypot(dx, dz);
  const rMax = Math.max(gridMaxRadius * 1.25, gridMaxReach) + pad + gridDrift;
  const minX = ox + (dx < 0 ? dx : 0) - rMax;
  const maxX = ox + (dx > 0 ? dx : 0) + rMax;
  const minZ = oz + (dz < 0 ? dz : 0) - rMax;
  const maxZ = oz + (dz > 0 ? dz : 0) + rMax;

  const cs = gridCellSize;
  const inv = gridInvCell;
  const minCx = Math.floor(minX * inv);
  const maxCx = Math.floor(maxX * inv);
  const minCz = Math.floor(minZ * inv);
  const maxCz = Math.floor(maxZ * inv);
  const ux = len > 1e-4 ? dx / len : 0;
  const uz = len > 1e-4 ? dz / len : 0;
  const sideLimit = rMax + cs * 0.7072;

  let found = 0;
  for (let cz = minCz; cz <= maxCz; cz++) {
    const ccz = (cz + 0.5) * cs - oz;
    for (let cx = minCx; cx <= maxCx; cx++) {
      if (len > 1e-4) {
        const ccx = (cx + 0.5) * cs - ox;
        if (Math.abs(ccx * uz - ccz * ux) > sideLimit) continue;
      }
      for (let i = cellHead[hashCell(cx, cz)]; i !== -1; i = cellNext[i]) {
        if (cellX[i] !== cx || cellZ[i] !== cz) continue;
        out.push(gridFoe[i]!);
        found++;
      }
    }
  }
  return found;
}
