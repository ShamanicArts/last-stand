// Circle-vs-world collision: static obstacles and the arena's wall as it's drawn (`world/wall.ts`).
import { Geometry, Mat4, Vec3 } from '../engine/api/index.ts';
import { G } from '../state';
import { FOE_SPACE } from '../data/balance';
import { foeGridMaxRadius, queryFoeBox, separateFoeGrid } from './foeGrid';
import { wasmSeparatedThisTick } from '../entities/swarmWasm';
import { groundHeight } from './ground';
import { state as props, type Prop } from './destructible';
import { placeBefore, stackBefore } from '../entities/carry';
import type { Enemy } from '../entities/enemy';
import type { Player } from '../entities/player';
import type { Wall } from './wall';
import type { Relaxed } from './seats';

export function resolveWorld(pos: { x: number; z: number }, radius: number): void {
  resolveProps(pos, radius);
  G.arena.wall.keepIn(pos, radius);
}

/** A body of `radius` at `pos` pushed off the static obstacles (not the wall). */
export function resolveProps(pos: { x: number; z: number }, radius: number, relaxed?: Relaxed | null): void {
  for (const o of G.arena.obstacles) {
    const dx = pos.x - o.x, dz = pos.z - o.z;
    // (a seat's circles nearer: walking up to sit and leaving it, `entities/sitting.ts`)
    const min = o.r + (relaxed?.circles.includes(o) ? Math.min(radius, relaxed.r) : radius);
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-6) {
      const d = Math.sqrt(d2);
      pos.x = o.x + (dx / d) * min;
      pos.z = o.z + (dz / d) * min;
    }
  }
}

/** How high the top of what a prop draws is over (x, z), as its top grid has it (`buildTops`: a breakable
 *  prop: the crypt's and the forest's four pillars, the columns, the stones), or its circle's height where it draws
 *  nothing that can be met (`Obstacle.h`); none (-Infinity) where no standing prop is. A blow brought down onto a
 *  prop stops on it as it does on a foe (from play: "if warrior hits a prop, weapon should not disappear inside of
 *  it, it should collide like enemy", "props collision should keep into the account the shape of prop, including 4
 *  pillars in the center area"). */
export function propTopAt(x: number, z: number): number {
  let top = -Infinity;
  // (the hall of heroes' stage stands no props: its obstacles stay the village's, and a hall hero's two-handed Power
  // Strike met a village prop where the stage is bare, held overhead and snapped down after, #738)
  if (!G.arena || G.arena.hallShown) return top;
  for (const o of G.arena.obstacles) {
    if (o.prop?.broken) continue;
    const dx = x - o.x, dz = z - o.z;
    if (dx * dx + dz * dz >= o.r * o.r) continue;
    if (!o.prop) {
      top = Math.max(top, groundHeight(o.x, o.z) + o.h);
      continue;
    }
    top = Math.max(top, topOf(gridOf(o.prop), x, z));
  }
  return top;
}

/** How high the top of the arena's wall is over (x, z), as its top tiles have it (`wallTiles`: the crypt's walls and
 *  buttresses, the thicket's rocks and bushes, the gates, the trunks and tombs beyond), not its foliage; none
 *  (-Infinity) where none of it stands. A blow brought down onto the wall stops on it as on a prop (from play: "power
 *  strike is not hitting obstacles if they are walls of the arena, it should stop on them same like destructible
 *  props"). */
export function wallTopAt(x: number, z: number): number {
  // (the hall's own walls stand out of a blow's reach; the village's would be met where the stage is: `propTopAt`)
  if (!G.arena || G.arena.hallShown) return -Infinity;
  const wall = G.arena.wall;
  if (Math.hypot(x, z) < wall.near) return -Infinity;
  return topOf(wallTile(wall, Math.floor(x / WALL_TILE), Math.floor(z / WALL_TILE)), x, z);
}

/** a tile of the wall's top (m), made as it's first read: the wall's parts are big (a side of the crypt's wall is one
 *  geometry), and a grid of the whole ring at `TOP_CELL` would be 2 million cells a biome */
const WALL_TILE = 1;
/** each wall's top tiles, by the tile's place (`tileKey`); the wall never changes */
const wallTiles = new WeakMap<Wall, Map<number, TopGrid>>();
const tileKey = (i: number, k: number): number => (i + 1000) * 2000 + (k + 1000);

function wallTile(wall: Wall, i: number, k: number): TopGrid {
  let tiles = wallTiles.get(wall);
  if (!tiles) {
    tiles = new Map();
    wallTiles.set(wall, tiles);
  }
  const key = tileKey(i, k);
  let tile = tiles.get(key);
  if (!tile) {
    tile = buildWallTile(wall, i * WALL_TILE, k * WALL_TILE);
    tiles.set(key, tile);
  }
  return tile;
}

/** The wall's top over the tile from (`x0`, `z0`): each triangle of the parts reaching over it laid over its cells. */
function buildWallTile(wall: Wall, x0: number, z0: number): TopGrid {
  const n = Math.round(WALL_TILE / TOP_CELL);
  const grid: TopGrid = { x0, z0, nx: n, nz: n, tops: new Float32Array(n * n).fill(-Infinity) };
  wall.solidsOver(x0, z0, x0 + WALL_TILE, z0 + WALL_TILE, (geometry, matrix) => layGeometry(grid, geometry, matrix));
  return grid;
}

/** A prop's top on a grid over its circles: the highest of what it draws over each cell's middle (m), made once from
 *  its triangles. (Read by three's raycaster, every triangle of the prop for each point, a two-hander's blow brought
 *  down onto a pillar or a log held the game at 4 fps: its stop reads hundreds of points a frame.) */
interface TopGrid { x0: number; z0: number; nx: number; nz: number; tops: Float32Array }
/** a top grid's cell (m) */
const TOP_CELL = 0.04;
/** each prop's top grid, made as it's first read, all made again once the props change (`state.rev`: rolled, broken,
 *  back) */
const grids = new Map<Prop, TopGrid>();
let gridsRev = -1;

function gridOf(p: Prop): TopGrid {
  if (gridsRev !== props.rev) {
    grids.clear();
    gridsRev = props.rev;
  }
  let grid = grids.get(p);
  if (!grid) {
    grid = buildTops(p);
    grids.set(p, grid);
  }
  return grid;
}

/** what `grid` holds at (x, z), -Infinity outside it or where the prop draws nothing */
function topOf(grid: TopGrid, x: number, z: number): number {
  const i = Math.floor((x - grid.x0) / TOP_CELL), k = Math.floor((z - grid.z0) / TOP_CELL);
  if (i < 0 || k < 0 || i >= grid.nx || k >= grid.nz) return -Infinity;
  return grid.tops[k * grid.nx + i];
}

/** `p`'s top grid over the box round its circles: each triangle it draws laid over the cells whose middles it covers
 *  seen from above, the highest kept, and each corner in its own cell (a face standing upright covers none). */
function buildTops(p: Prop): TopGrid {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const o of p.parts) {
    minX = Math.min(minX, o.x - o.r); maxX = Math.max(maxX, o.x + o.r);
    minZ = Math.min(minZ, o.z - o.r); maxZ = Math.max(maxZ, o.z + o.r);
  }
  const nx = Math.max(1, Math.ceil((maxX - minX) / TOP_CELL)), nz = Math.max(1, Math.ceil((maxZ - minZ) / TOP_CELL));
  const grid: TopGrid = { x0: minX, z0: minZ, nx, nz, tops: new Float32Array(nx * nz).fill(-Infinity) };
  p.surfaces((mesh) => layGeometry(grid, mesh.geometry, mesh.matrixWorld));
  return grid;
}

/** Each triangle of `geometry`, placed by `matrix`, laid over `grid` (`layTriangle`). */
function layGeometry(grid: TopGrid, geometry: Geometry, matrix: Mat4): void {
  const position = geometry.getAttribute('position');
  if (!position) return;
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  for (let t = 0; t + 2 < count; t += 3) {
    for (let c = 0; c < 3; c++) {
      _corners[c].fromBufferAttribute(position, index ? index.getX(t + c) : t + c).applyMatrix4(matrix);
    }
    layTriangle(grid, _corners[0], _corners[1], _corners[2]);
  }
}
const _corners = [new Vec3(), new Vec3(), new Vec3()];

/** One triangle laid over `grid`: its height at each cell's middle it covers seen from above, and its corners'. */
function layTriangle(grid: TopGrid, a: Vec3, b: Vec3, c: Vec3): void {
  // (one wholly off the grid: a wall tile is crossed by a part's few triangles of thousands)
  const right = grid.x0 + grid.nx * TOP_CELL, far = grid.z0 + grid.nz * TOP_CELL;
  if (Math.max(a.x, b.x, c.x) < grid.x0 || Math.min(a.x, b.x, c.x) >= right) return;
  if (Math.max(a.z, b.z, c.z) < grid.z0 || Math.min(a.z, b.z, c.z) >= far) return;
  for (const v of [a, b, c]) raise(grid, Math.floor((v.x - grid.x0) / TOP_CELL), Math.floor((v.z - grid.z0) / TOP_CELL), v.y);
  const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
  if (Math.abs(area) < 1e-9) return;
  const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - grid.x0) / TOP_CELL));
  const i1 = Math.min(grid.nx - 1, Math.floor((Math.max(a.x, b.x, c.x) - grid.x0) / TOP_CELL));
  const k0 = Math.max(0, Math.floor((Math.min(a.z, b.z, c.z) - grid.z0) / TOP_CELL));
  const k1 = Math.min(grid.nz - 1, Math.floor((Math.max(a.z, b.z, c.z) - grid.z0) / TOP_CELL));
  for (let k = k0; k <= k1; k++) {
    const z = grid.z0 + (k + 0.5) * TOP_CELL;
    for (let i = i0; i <= i1; i++) {
      const x = grid.x0 + (i + 0.5) * TOP_CELL;
      // (the cell's middle in the triangle's own terms, seen from above)
      const wb = ((x - a.x) * (c.z - a.z) - (c.x - a.x) * (z - a.z)) / area;
      const wc = ((b.x - a.x) * (z - a.z) - (x - a.x) * (b.z - a.z)) / area;
      if (wb < 0 || wc < 0 || wb + wc > 1) continue;
      raise(grid, i, k, a.y + wb * (b.y - a.y) + wc * (c.y - a.y));
    }
  }
}

function raise(grid: TopGrid, i: number, k: number, y: number): void {
  if (i < 0 || k < 0 || i >= grid.nx || k >= grid.nz) return;
  const cell = k * grid.nx + i;
  if (y > grid.tops[cell]) grid.tops[cell] = y;
}

/** Does a body of `radius` at `pos` overlap a static obstacle? */
export function inObstacle(pos: { x: number; z: number }, radius: number): boolean {
  return G.arena.obstacles.some((o) => Math.hypot(pos.x - o.x, pos.z - o.z) < o.r + radius);
}

/**
 * A boss stands its ground (from play: "you should not be able to move the boss by just walking towards it"): a hero
 * walked into it is held off its body on his own game (`p.local`: a partner's own game holds him), and it gives way
 * not at all. Yielding the whole overlap as the small foes do, a boss was walked across the arena by a hero pressing
 * into it; giving 1.5% of it, it still crept 0.2 m in 3 s.
 */
function holdOffBoss(boss: Enemy, p: Player): void {
  if (!p.active || !p.local) return;
  const dx = boss.pos.x - p.pos.x, dz = boss.pos.z - p.pos.z;
  const min = boss.radius + p.radius, d2 = dx * dx + dz * dz;
  if (d2 >= min * min || d2 <= 1e-6) return;
  const d = Math.sqrt(d2), over = min - d, ux = dx / d, uz = dz / d;
  p.pos.x -= ux * over;
  p.pos.z -= uz * over;
  resolveWorld(p.pos, p.radius);
  // (his speed into it let go, as the wall lets it go: kept, his legs strode on in place, a hip past its range)
  const into = p.vel.x * ux + p.vel.z * uz;
  if (into > 0) {
    p.vel.x -= ux * into;
    p.vel.z -= uz * into;
  }
}

/** An encounter's guard that stands where it rose (`EnemyDef.asGuard.stands`), or a foe rooted in vines (`Enemy.root`):
 *  no foe pushes it aside. */
const stands = (e: Enemy): boolean => (e.guard && !!e.def.asGuard?.stands) || e.rooted > 0;

/** A co-op guest's copy its own game places (its own hero's charge swept it up), not the host's reports. */
const placedHere = (e: Enemy): boolean => e.carried !== null || e.ownFor >= 0;

/** Push overlapping enemies apart (and away from the players): on a co-op guest, which simulates no foe (`ownOnly`),
 *  only the copies its own hero's charge carries, as the host pushes the foes they are, off every other copy as off
 *  a wall (left on top of each other, they were thrown on fanned out as they rode, and one came down 2.5 m across
 *  from where the host threw it; kept off each other alone, one ran into a copy not yet met and was shoved out of
 *  it 73 cm in a frame as it was met). */
const _playerNearFoes: Enemy[] = [];

export function separateEnemies(ownOnly = false): void {
  const list = G.enemies;
  if (ownOnly && !list.some(placedHere)) return;
  const moves = (e: Enemy): boolean => !ownOnly || placedHere(e);
  const hasCarried = list.some((e) => e.carried);
  if (hasCarried) {
    for (const p of G.players) stackBefore(p, list.filter((e) => e.carried?.by === p && moves(e)));
  }
  // (the bodies pushed apart more than once a frame, `FOE_SPACE.passes`: once, each pair pushed apart left the next
  // pressed into another, and a pack closing on one spot stood heaped there, half inside each other)
  if (ownOnly || hasCarried || !wasmSeparatedThisTick()) {
    separateFoeGrid(list, FOE_SPACE.passes, ownOnly, placedHere, stands);
  }
  // (in a house's room the lobby's foes stand in the village's frame, unseen: none meets the hero there)
  if (G.arena.room) return;
  // Single unified spatial-box path for 1 foe or 4,000 (carried foes already stay within reach of their carrier).
  const reachPad = Math.max(3.5, foeGridMaxRadius() + 1.5);
  for (const p of G.players) {
    if (!p.active) continue;
    const reach = p.radius + reachPad;
    queryFoeBox(p.pos.x - reach, p.pos.z - reach, p.pos.x + reach, p.pos.z + reach, _playerNearFoes);
    for (let i = 0; i < _playerNearFoes.length; i++) {
      const a = _playerNearFoes[i];
      // (a foe thrown through the air flies over the others and the players; one under the floor meets none of them)
      // (a hero's stand-in is placed where his hero is, pushed by nothing: entities/rival.ts)
      if (!a.alive || a.spawning || a.tossed || a.buried || a.standIn) continue;
      if (a.boss && !a.carried) {
        holdOffBoss(a, p);
        continue;
      }
      if (!moves(a)) continue;
      const dx = a.pos.x - p.pos.x, dz = a.pos.z - p.pos.z;
      const min = a.radius + p.radius;
      const d2 = dx * dx + dz * dz;
      if (d2 < min * min && d2 > 1e-6) {
        const d = Math.sqrt(d2);
        if (a.carried) {
          // (carried before a charge: kept clear before its hero, where the foes it rides with pushed it)
          placeBefore(a.pos, a.radius, a.carried);
        } else if (a.def.dummy || a.rooted > 0) {
          // training dummies are planted, and a rooted foe held: the player slides around them (a partner is moved by
          // its own game)
          if (!p.local) continue;
          p.pos.x = a.pos.x - (dx / d) * min;
          p.pos.z = a.pos.z - (dz / d) * min;
        } else {
          // enemies yield the overlap so the player isn't shoved around
          a.pos.x = p.pos.x + (dx / d) * min;
          a.pos.z = p.pos.z + (dz / d) * min;
        }
      }
    }
  }
  _playerNearFoes.length = 0;
}
