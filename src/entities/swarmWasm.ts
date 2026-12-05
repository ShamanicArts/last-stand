// Bulwark swarm simulation backed by typed views into the engine WASM memory.
import { G } from '../state';
import { rustCalls, rustMemory } from '../engine/rustCalls';
import type { SwarmSimulation } from '../engine/pkg/bulwark';
import { simulates } from '../net/role';
import { BIOMES } from '../data/biomes';
import { state as propState, TRAMPLES_FROM } from '../world/destructible';
import { flowFieldForWasm } from '../world/navigation';
import { trackFoeGridStep } from '../world/foeGrid';
import { gaitRate } from './models/ik';
import type { Enemy } from './enemy';

const FLAG_ALIVE = 1 << 0;
const FLAG_MOVES = 1 << 1;
const FLAG_STANDS = 1 << 2;
const FLAG_FROZEN = 1 << 3;
const FLAG_ROOTED = 1 << 4;
const FLAG_TRAMPLES = 1 << 5;
const FLAG_CHILL = 1 << 6;
const FLAG_FLOW_STEER = 1 << 7;
const FLAG_INTEGRATE = 1 << 8;

const OBS_BROKEN = 1 << 0;
const OBS_PROP = 1 << 1;

interface Views {
  buf: ArrayBuffer;
  cap: number;
  posX: Float32Array;
  posZ: Float32Array;
  velX: Float32Array;
  velZ: Float32Array;
  desX: Float32Array;
  desZ: Float32Array;
  knockX: Float32Array;
  knockZ: Float32Array;
  yaw: Float32Array;
  targetYaw: Float32Array;
  phase: Float32Array;
  speed: Float32Array;
  radius: Float32Array;
  mass: Float32Array;
  gait: Float32Array;
  turnRate: Float32Array;
  flags: Uint32Array;
}

let wasm: SwarmSimulation | null = null;
let views: Views | null = null;
let lastObsRef: unknown = null;
let lastObsRev = -1;
let lastFlowT = -1;
let lastFlowN = 0;
let lastFlowCell = -1;
let lastFlowX: Float32Array | null = null;

/** True when an active flow field currently matches this foe's target slot, trample policy, and size. */
export function wasmFlowMatches(e: Enemy): boolean {
  const flow = flowFieldForWasm();
  if (!flow || !e.target) return false;
  return e.target.slot === flow.slot
    && (e.radius >= TRAMPLES_FROM) === flow.trample
    && e.radius <= flow.r;
}

/** Game timestamp when Rust WASM already ran pairwise separation (lets `separateEnemies` skip duplicate JS work). */
let wasmSeparatedAt = -1;
export function wasmSeparatedThisTick(): boolean {
  return wasmSeparatedAt === G.time;
}

export function isSwarmWasmActive(): boolean {
  if (!G.run || G.run.training || G.arena?.room || !simulates()) {
    return false;
  }
  const calls = rustCalls();
  if (!calls) return false;
  wasm ??= new calls.SwarmSimulation();
  return true;
}

function viewsFor(need: number): Views {
  const e = wasm!;
  const cap = e.ensure(need);
  const buf = rustMemory()!.buffer;
  if (views && views.buf === buf && views.cap === cap) return views;
  views = {
    buf,
    cap,
    posX: new Float32Array(buf, e.ptr_pos_x(), cap),
    posZ: new Float32Array(buf, e.ptr_pos_z(), cap),
    velX: new Float32Array(buf, e.ptr_vel_x(), cap),
    velZ: new Float32Array(buf, e.ptr_vel_z(), cap),
    desX: new Float32Array(buf, e.ptr_des_x(), cap),
    desZ: new Float32Array(buf, e.ptr_des_z(), cap),
    knockX: new Float32Array(buf, e.ptr_knock_x(), cap),
    knockZ: new Float32Array(buf, e.ptr_knock_z(), cap),
    yaw: new Float32Array(buf, e.ptr_yaw(), cap),
    targetYaw: new Float32Array(buf, e.ptr_target_yaw(), cap),
    phase: new Float32Array(buf, e.ptr_phase(), cap),
    speed: new Float32Array(buf, e.ptr_speed(), cap),
    radius: new Float32Array(buf, e.ptr_radius(), cap),
    mass: new Float32Array(buf, e.ptr_mass(), cap),
    gait: new Float32Array(buf, e.ptr_gait(), cap),
    turnRate: new Float32Array(buf, e.ptr_turn_rate(), cap),
    flags: new Uint32Array(buf, e.ptr_flags(), cap),
  };
  return views;
}

function syncArenaToWasm(): void {
  const e = wasm!;
  const obstacles = G.arena.obstacles;
  if (obstacles !== lastObsRef || propState.rev !== lastObsRev) {
    lastObsRef = obstacles;
    lastObsRev = propState.rev;
    const n = obstacles.length;
    e.ensure_obstacles(n);
    const buf = rustMemory()!.buffer;
    const ox = new Float32Array(buf, e.ptr_obs_x(), n);
    const oz = new Float32Array(buf, e.ptr_obs_z(), n);
    const or = new Float32Array(buf, e.ptr_obs_r(), n);
    const of = new Uint32Array(buf, e.ptr_obs_flags(), n);
    for (let i = 0; i < n; i++) {
      const o = obstacles[i];
      ox[i] = o.x;
      oz[i] = o.z;
      or[i] = o.r;
      of[i] = (o.prop ? OBS_PROP : 0) | (o.prop?.broken ? OBS_BROKEN : 0);
    }
  }
  const flow = flowFieldForWasm();
  if (!flow) {
    if (lastFlowN !== 0) {
      lastFlowN = 0;
      lastFlowT = -1;
      lastFlowCell = -1;
      lastFlowX = null;
      e.ensure_flow(0, 1, 1);
    }
  } else {
    if (flow.t !== lastFlowT || flow.n !== lastFlowN || flow.targetCell !== lastFlowCell || flow.dirX !== lastFlowX) {
      lastFlowT = flow.t;
      lastFlowN = flow.n;
      lastFlowCell = flow.targetCell;
      lastFlowX = flow.dirX;
      e.ensure_flow(flow.n, flow.cell, flow.half);
      const buf = rustMemory()!.buffer;
      const len = flow.n * flow.n;
      new Float32Array(buf, e.ptr_flow_dx(), len).set(flow.dirX);
      new Float32Array(buf, e.ptr_flow_dz(), len).set(flow.dirZ);
    }
  }
}

const slotEnemies: (Enemy | null)[] = [];
let slotIntegBuf = new Uint8Array(256);

/**
 * Steps movement, knockback, yaw turn, stride phase, obstacle/wall push-out, and pairwise separation
 * in ONE Rust WASM call over flat SoA columns. Only foes in `integrateSet` run Phase-1 integration;
 * other alive foes still participate in pairwise separation without being double-integrated.
 */
export function stepSwarmWasm(
  list: readonly Enemy[],
  integrateSet: ReadonlySet<Enemy>,
  dt: number,
): boolean {
  if (!wasm || G.arena?.room) return false;
  syncArenaToWasm();

  const n = list.length;
  const v = viewsFor(n);
  if (slotIntegBuf.length < n) slotIntegBuf = new Uint8Array(Math.max(n, slotIntegBuf.length * 2));
  let count = 0;
  for (let i = 0; i < n; i++) {
    const e = list[i];
    if (!e.alive || e.spawning > 0 || e.tossed || e.buried || e.standIn || e.carried) continue;
    const idx = count++;
    const integ = integrateSet.has(e) && !e.net;
    slotEnemies[idx] = e;
    slotIntegBuf[idx] = integ ? 1 : 0;
    v.posX[idx] = e.pos.x;
    v.posZ[idx] = e.pos.z;
    v.velX[idx] = e.vel.x;
    v.velZ[idx] = e.vel.z;
    v.desX[idx] = e.desired.x;
    v.desZ[idx] = e.desired.z;
    v.knockX[idx] = e.knock.x;
    v.knockZ[idx] = e.knock.z;
    v.yaw[idx] = e.facing;
    v.targetYaw[idx] = e.targetFacing;
    v.phase[idx] = e.phase;
    v.speed[idx] = e.speed;
    v.radius[idx] = e.radius;
    v.mass[idx] = e.mass;
    v.gait[idx] = gaitRate(e.speed, e.legLen) * (e.def.gait ?? 2.3) / 2.3;
    v.turnRate[idx] = e.def.turn || (e.action ? -6 : -9);

    let f = FLAG_ALIVE;
    if (!e.net) f |= FLAG_MOVES;
    if (integ) f |= FLAG_INTEGRATE;
    if (e.def.dummy || e.rooted > 0 || (e.guard && !!e.def.asGuard?.stands)) f |= FLAG_STANDS;
    if (e.frozen > 0) f |= FLAG_FROZEN;
    if (e.rooted > 0) f |= FLAG_ROOTED;
    if (e.radius >= TRAMPLES_FROM) f |= FLAG_TRAMPLES;
    if (e.chill > 0) f |= FLAG_CHILL;
    if (integ && e.wasmFlowSteer && wasmFlowMatches(e)) f |= FLAG_FLOW_STEER;
    v.flags[idx] = f;
  }

  if (count === 0) return false;
  const wallSides = BIOMES[G.arena.biome]?.minimap.wall === 'circle' ? 0 : 8;
  const wallRadius = G.arena.wall?.most ?? 29;
  const sepPasses = count >= 240 ? 1 : 2;
  const maxNeighbors = count >= 300 ? 16 : 24;

  wasm.step(count, dt, wallRadius, wallSides, sepPasses, maxNeighbors, 10, 6);

  // Re-fetch views in case WASM memory grew inside step (defensive).
  const out = viewsFor(count);
  let maxDrift = 0;
  for (let i = 0; i < count; i++) {
    const e = slotEnemies[i]!;
    slotEnemies[i] = null;
    const nx = out.posX[i];
    const nz = out.posZ[i];
    const dx = Math.abs(nx - e.pos.x);
    const dz = Math.abs(nz - e.pos.z);
    if (dx > maxDrift) maxDrift = dx;
    if (dz > maxDrift) maxDrift = dz;
    e.pos.x = nx;
    e.pos.z = nz;
    if (slotIntegBuf[i]) {
      e.vel.x = out.velX[i];
      e.vel.z = out.velZ[i];
      e.knock.x = out.knockX[i];
      e.knock.z = out.knockZ[i];
      e.facing = out.yaw[i];
      e.phase = out.phase[i];
    }
  }
  if (maxDrift > 0) trackFoeGridStep(0, 0, maxDrift, 0, list);

  wasmSeparatedAt = G.time;
  return true;
}
