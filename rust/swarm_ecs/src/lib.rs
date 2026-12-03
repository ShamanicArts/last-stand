//! Zero-dependency SoA Swarm ECS sidecar for Bulwark / Last Stand.
//!
//! Runs hot crowd physics in one cache-linear WASM32 pass over flat typed arrays:
//!   1. Velocity damping, knockback decay, position integration, yaw turn, stride phase
//!   2. Optional O(1) flow-field velocity steering for unobstructed swarming foes
//!   3. Circular obstacle + arena boundary resolution
//!   4. Flat spatial-hash pairwise separation (O(N), zero heap allocation per frame)
//!
//! Designed so Bulwark can fold `SwarmEcs` directly into its existing WASM engine.

use std::alloc::{alloc, dealloc, Layout};
use std::cell::UnsafeCell;

const HASH_BITS: usize = 12;
const HASH_SIZE: usize = 1 << HASH_BITS;
const HASH_MASK: usize = HASH_SIZE - 1;

// Per-foe bit flags
const FLAG_ALIVE: u32 = 1 << 0;
const FLAG_MOVES: u32 = 1 << 1;
const FLAG_STANDS: u32 = 1 << 2;
const FLAG_FROZEN: u32 = 1 << 3;
const FLAG_ROOTED: u32 = 1 << 4;
const FLAG_TRAMPLES: u32 = 1 << 5;
const FLAG_CHILL: u32 = 1 << 6;
const FLAG_FLOW_STEER: u32 = 1 << 7;
const FLAG_INTEGRATE: u32 = 1 << 8;

// Obstacle bit flags
const OBS_BROKEN: u32 = 1 << 0;
const OBS_PROP: u32 = 1 << 1;

struct SwarmEcs {
    cap: usize,
    count: usize,

    // Per-foe SoA columns (directly read/written via JS Float32Array / Uint32Array views)
    pos_x: Vec<f32>,
    pos_z: Vec<f32>,
    vel_x: Vec<f32>,
    vel_z: Vec<f32>,
    des_x: Vec<f32>,
    des_z: Vec<f32>,
    knock_x: Vec<f32>,
    knock_z: Vec<f32>,
    yaw: Vec<f32>,
    target_yaw: Vec<f32>,
    phase: Vec<f32>,
    speed: Vec<f32>,
    radius: Vec<f32>,
    mass: Vec<f32>,
    gait: Vec<f32>,
    turn_rate: Vec<f32>,
    flags: Vec<u32>,

    // Flat spatial hash grid scratch
    cell_head: Vec<i32>,
    cell_next: Vec<i32>,
    cell_x: Vec<i32>,
    cell_z: Vec<i32>,

    // Arena obstacles (uploaded when arena or prop break state changes)
    obs_count: usize,
    obs_x: Vec<f32>,
    obs_z: Vec<f32>,
    obs_r: Vec<f32>,
    obs_flags: Vec<u32>,

    // Optional O(1) flow-field vectors (copied once per 0.2s Dijkstra refresh)
    flow_n: usize,
    flow_cell: f32,
    flow_half: f32,
    flow_dx: Vec<f32>,
    flow_dz: Vec<f32>,
}

impl SwarmEcs {
    const fn empty() -> Self {
        Self {
            cap: 0,
            count: 0,
            pos_x: Vec::new(),
            pos_z: Vec::new(),
            vel_x: Vec::new(),
            vel_z: Vec::new(),
            des_x: Vec::new(),
            des_z: Vec::new(),
            knock_x: Vec::new(),
            knock_z: Vec::new(),
            yaw: Vec::new(),
            target_yaw: Vec::new(),
            phase: Vec::new(),
            speed: Vec::new(),
            radius: Vec::new(),
            mass: Vec::new(),
            gait: Vec::new(),
            turn_rate: Vec::new(),
            flags: Vec::new(),
            cell_head: Vec::new(),
            cell_next: Vec::new(),
            cell_x: Vec::new(),
            cell_z: Vec::new(),
            obs_count: 0,
            obs_x: Vec::new(),
            obs_z: Vec::new(),
            obs_r: Vec::new(),
            obs_flags: Vec::new(),
            flow_n: 0,
            flow_cell: 0.5,
            flow_half: 0.0,
            flow_dx: Vec::new(),
            flow_dz: Vec::new(),
        }
    }

    fn ensure_cap(&mut self, need: usize) {
        if self.cell_head.len() != HASH_SIZE {
            self.cell_head.resize(HASH_SIZE, -1);
        }
        if need <= self.cap {
            return;
        }
        let mut cap = self.cap.max(256);
        while cap < need {
            cap *= 2;
        }
        self.cap = cap;
        self.pos_x.resize(cap, 0.0);
        self.pos_z.resize(cap, 0.0);
        self.vel_x.resize(cap, 0.0);
        self.vel_z.resize(cap, 0.0);
        self.des_x.resize(cap, 0.0);
        self.des_z.resize(cap, 0.0);
        self.knock_x.resize(cap, 0.0);
        self.knock_z.resize(cap, 0.0);
        self.yaw.resize(cap, 0.0);
        self.target_yaw.resize(cap, 0.0);
        self.phase.resize(cap, 0.0);
        self.speed.resize(cap, 0.0);
        self.radius.resize(cap, 0.5);
        self.mass.resize(cap, 1.0);
        self.gait.resize(cap, 1.0);
        self.turn_rate.resize(cap, 0.0);
        self.flags.resize(cap, 0);
        self.cell_next.resize(cap, -1);
        self.cell_x.resize(cap, 0);
        self.cell_z.resize(cap, 0);
    }

    fn ensure_obs(&mut self, count: usize) {
        self.obs_count = count;
        if self.obs_x.len() < count {
            let cap = count.next_power_of_two().max(64);
            self.obs_x.resize(cap, 0.0);
            self.obs_z.resize(cap, 0.0);
            self.obs_r.resize(cap, 0.0);
            self.obs_flags.resize(cap, 0);
        }
    }

    fn ensure_flow(&mut self, n: usize, cell: f32, half: f32) {
        self.flow_n = n;
        self.flow_cell = cell;
        self.flow_half = half;
        let len = n * n;
        if self.flow_dx.len() < len {
            self.flow_dx.resize(len, 0.0);
            self.flow_dz.resize(len, 0.0);
        }
    }

    #[inline(always)]
    fn hash_cell(cx: i32, cz: i32) -> usize {
        let h = cx.wrapping_mul(73856093) ^ cz.wrapping_mul(19349663);
        (h as usize) & HASH_MASK
    }

    /// Runs the full SoA swarm physics step:
    ///   - flow-field lookup for flagged swarmers
    ///   - velocity damping, knockback decay, position integration, yaw turn, stride phase
    ///   - obstacle + arena wall push-out
    ///   - flat spatial-hash pairwise separation (1-2 passes, bounded neighbor checks)
    fn step(
        &mut self,
        count: usize,
        dt: f32,
        wall_radius: f32,
        wall_sides: u32,
        sep_passes: u32,
        max_neighbors: u32,
    ) {
        self.count = count;
        if count == 0 {
            return;
        }
        let vel_k = 1.0 - (-10.0 * dt).exp();
        let knock_decay = (-6.0 * dt).exp();
        let yaw_k = 1.0 - (-9.0 * dt).exp();
        let flow_n = self.flow_n as i32;
        let inv_flow_cell = if self.flow_cell > 0.0 { 1.0 / self.flow_cell } else { 0.0 };
        let obs_n = self.obs_count;

        let mut max_r = 0.5f32;

        // 1. Flow-field steer + integrate + obstacle/wall resolve
        for i in 0..count {
            let f = self.flags[i];
            if (f & FLAG_ALIVE) == 0 {
                continue;
            }
            let r = self.radius[i];
            if r > max_r {
                max_r = r;
            }

            if (f & FLAG_INTEGRATE) != 0 {
                let mut px = self.pos_x[i];
                let mut pz = self.pos_z[i];

                if (f & FLAG_FROZEN) != 0 {
                    self.vel_x[i] = 0.0;
                    self.vel_z[i] = 0.0;
                } else {
                    let mut dx = self.des_x[i];
                    let mut dz = self.des_z[i];
                    if (f & FLAG_FLOW_STEER) != 0 && flow_n > 0 {
                        let ci = ((px + self.flow_half) * inv_flow_cell).floor() as i32;
                        let cj = ((pz + self.flow_half) * inv_flow_cell).floor() as i32;
                        if ci >= 0 && ci < flow_n && cj >= 0 && cj < flow_n {
                            let idx = (cj * flow_n + ci) as usize;
                            let fx = self.flow_dx[idx];
                            let fz = self.flow_dz[idx];
                            if fx * fx + fz * fz > 1e-4 {
                                let spd = self.speed[i];
                                dx = fx * spd;
                                dz = fz * spd;
                            }
                        }
                    }
                    let slow = if (f & FLAG_CHILL) != 0 { 0.6 } else { 1.0 };
                    self.vel_x[i] += (dx * slow - self.vel_x[i]) * vel_k;
                    self.vel_z[i] += (dz * slow - self.vel_z[i]) * vel_k;
                }

                if (f & FLAG_ROOTED) != 0 {
                    self.vel_x[i] = 0.0;
                    self.vel_z[i] = 0.0;
                    self.knock_x[i] = 0.0;
                    self.knock_z[i] = 0.0;
                }

                let kx = self.knock_x[i];
                let kz = self.knock_z[i];
                px += (self.vel_x[i] + kx) * dt;
                pz += (self.vel_z[i] + kz) * dt;
                self.knock_x[i] = kx * knock_decay;
                self.knock_z[i] = kz * knock_decay;

                // Circular obstacle push-out
                let tramples = (f & FLAG_TRAMPLES) != 0;
                for o in 0..obs_n {
                    let of = self.obs_flags[o];
                    if (of & OBS_BROKEN) != 0 {
                        continue;
                    }
                    if tramples && (of & OBS_PROP) != 0 {
                        continue;
                    }
                    let ox = px - self.obs_x[o];
                    let oz = pz - self.obs_z[o];
                    let min_d = r + self.obs_r[o];
                    let d2 = ox * ox + oz * oz;
                    if d2 < min_d * min_d {
                        let d = d2.sqrt().max(1e-4);
                        let push = (min_d - d) / d;
                        px += ox * push;
                        pz += oz * push;
                    }
                }

                // Arena wall push-out (circle or regular octagon apothem clamp)
                if wall_radius > 0.0 {
                    let limit = (wall_radius - r).max(1.0);
                    if wall_sides == 8 {
                        // Crypt regular octagon: 4 axis pairs (0, 45, 90, 135 deg)
                        let apothem = limit * 0.9238795; // cos(pi/8)
                        let inv_s2 = std::f32::consts::FRAC_1_SQRT_2;
                        if px > apothem { px = apothem; } else if px < -apothem { px = -apothem; }
                        if pz > apothem { pz = apothem; } else if pz < -apothem { pz = -apothem; }
                        let d1 = (px + pz) * inv_s2;
                        if d1 > apothem {
                            let s = (d1 - apothem) * inv_s2;
                            px -= s; pz -= s;
                        } else if d1 < -apothem {
                            let s = (d1 + apothem) * inv_s2;
                            px -= s; pz -= s;
                        }
                        let d2 = (px - pz) * inv_s2;
                        if d2 > apothem {
                            let s = (d2 - apothem) * inv_s2;
                            px -= s; pz += s;
                        } else if d2 < -apothem {
                            let s = (d2 + apothem) * inv_s2;
                            px -= s; pz += s;
                        }
                    } else {
                        let d2 = px * px + pz * pz;
                        if d2 > limit * limit {
                            let inv = limit / d2.sqrt();
                            px *= inv;
                            pz *= inv;
                        }
                    }
                }

                self.pos_x[i] = px;
                self.pos_z[i] = pz;

                // Facing turn & stride phase
                if (f & FLAG_FROZEN) == 0 {
                    let mut diff = self.target_yaw[i] - self.yaw[i];
                    let tau = std::f32::consts::TAU;
                    diff = ((diff + std::f32::consts::PI).rem_euclid(tau)) - std::f32::consts::PI;
                    let tr = self.turn_rate[i];
                    if tr > 0.0 {
                        let step = tr * dt;
                        self.yaw[i] += diff.clamp(-step, step);
                    } else {
                        self.yaw[i] += diff * yaw_k;
                    }
                }
                let spd2 = self.vel_x[i] * self.vel_x[i] + self.vel_z[i] * self.vel_z[i];
                if spd2 > 1e-6 {
                    self.phase[i] += dt * spd2.sqrt() * self.gait[i];
                }
            }
        }

        // 2. Flat spatial-hash pairwise separation
        if count < 2 || sep_passes == 0 {
            return;
        }
        let cell_size = (max_r * 3.0).max(3.0);
        let inv_cell = 1.0 / cell_size;

        for _ in 0..sep_passes {
            self.cell_head.fill(-1);
            for i in 0..count {
                if (self.flags[i] & FLAG_ALIVE) == 0 {
                    continue;
                }
                let cx = (self.pos_x[i] * inv_cell).floor() as i32;
                let cz = (self.pos_z[i] * inv_cell).floor() as i32;
                self.cell_x[i] = cx;
                self.cell_z[i] = cz;
                let h = Self::hash_cell(cx, cz);
                self.cell_next[i] = self.cell_head[h];
                self.cell_head[h] = i as i32;
            }

            for a in 0..count {
                let af = self.flags[a];
                if (af & FLAG_ALIVE) == 0 {
                    continue;
                }
                let mut ax = self.pos_x[a];
                let mut az = self.pos_z[a];
                let ar = self.radius[a];
                let a_mass = self.mass[a];
                let a_moves = (af & FLAG_MOVES) != 0;
                let a_stands = (af & FLAG_STANDS) != 0;
                let cx = self.cell_x[a];
                let cz = self.cell_z[a];

                let mut resolved = 0u32;
                'outer: for dz in -1..=1 {
                    let ncz = cz + dz;
                    for dx in -1..=1 {
                        let ncx = cx + dx;
                        let mut b_i = self.cell_head[Self::hash_cell(ncx, ncz)];
                        while b_i != -1 {
                            let b = b_i as usize;
                            b_i = self.cell_next[b];
                            if b <= a || self.cell_x[b] != ncx || self.cell_z[b] != ncz {
                                continue;
                            }
                            let bf = self.flags[b];
                            let b_moves = (bf & FLAG_MOVES) != 0;
                            if !a_moves && !b_moves {
                                continue;
                            }
                            let min_d = ar + self.radius[b];
                            let ddx = self.pos_x[b] - ax;
                            let ddz = self.pos_z[b] - az;
                            let d2 = ddx * ddx + ddz * ddz;
                            if d2 >= min_d * min_d {
                                continue;
                            }
                            resolved += 1;
                            if resolved > max_neighbors {
                                break 'outer;
                            }
                            let d = d2.sqrt().max(1e-3);
                            let ov = min_d - d;
                            let nx = ddx / d;
                            let nz = ddz / d;
                            let b_stands = (bf & FLAG_STANDS) != 0;
                            let sa = if a_stands && !b_stands {
                                0.0
                            } else if b_stands && !a_stands {
                                1.0
                            } else {
                                self.mass[b] / (a_mass + self.mass[b])
                            };
                            if a_moves {
                                ax -= nx * ov * sa;
                                az -= nz * ov * sa;
                            }
                            if b_moves {
                                self.pos_x[b] += nx * ov * (1.0 - sa);
                                self.pos_z[b] += nz * ov * (1.0 - sa);
                            }
                        }
                    }
                }
                self.pos_x[a] = ax;
                self.pos_z[a] = az;
            }
        }
    }
}

struct SyncCell(UnsafeCell<SwarmEcs>);
unsafe impl Sync for SyncCell {}

static ECS: SyncCell = SyncCell(UnsafeCell::new(SwarmEcs::empty()));

#[inline(always)]
fn ecs() -> &'static mut SwarmEcs {
    unsafe { &mut *ECS.0.get() }
}

#[no_mangle]
pub extern "C" fn swarm_ensure(cap: u32) -> u32 {
    let e = ecs();
    e.ensure_cap(cap as usize);
    e.cap as u32
}

#[no_mangle]
pub extern "C" fn swarm_ensure_obs(count: u32) {
    ecs().ensure_obs(count as usize);
}

#[no_mangle]
pub extern "C" fn swarm_ensure_flow(n: u32, cell: f32, half: f32) {
    ecs().ensure_flow(n as usize, cell, half);
}

#[no_mangle]
pub extern "C" fn swarm_step(
    count: u32,
    dt: f32,
    wall_radius: f32,
    wall_sides: u32,
    sep_passes: u32,
    max_neighbors: u32,
) {
    ecs().step(count as usize, dt, wall_radius, wall_sides, sep_passes, max_neighbors);
}

// Column pointer accessors for zero-copy JS TypedArray views over WASM linear memory
#[no_mangle] pub extern "C" fn ptr_pos_x() -> *mut f32 { ecs().pos_x.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_pos_z() -> *mut f32 { ecs().pos_z.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_vel_x() -> *mut f32 { ecs().vel_x.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_vel_z() -> *mut f32 { ecs().vel_z.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_des_x() -> *mut f32 { ecs().des_x.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_des_z() -> *mut f32 { ecs().des_z.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_knock_x() -> *mut f32 { ecs().knock_x.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_knock_z() -> *mut f32 { ecs().knock_z.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_yaw() -> *mut f32 { ecs().yaw.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_target_yaw() -> *mut f32 { ecs().target_yaw.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_phase() -> *mut f32 { ecs().phase.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_speed() -> *mut f32 { ecs().speed.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_radius() -> *mut f32 { ecs().radius.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_mass() -> *mut f32 { ecs().mass.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_gait() -> *mut f32 { ecs().gait.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_turn_rate() -> *mut f32 { ecs().turn_rate.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_flags() -> *mut u32 { ecs().flags.as_mut_ptr() }

#[no_mangle] pub extern "C" fn ptr_obs_x() -> *mut f32 { ecs().obs_x.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_obs_z() -> *mut f32 { ecs().obs_z.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_obs_r() -> *mut f32 { ecs().obs_r.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_obs_flags() -> *mut u32 { ecs().obs_flags.as_mut_ptr() }

#[no_mangle] pub extern "C" fn ptr_flow_dx() -> *mut f32 { ecs().flow_dx.as_mut_ptr() }
#[no_mangle] pub extern "C" fn ptr_flow_dz() -> *mut f32 { ecs().flow_dz.as_mut_ptr() }

#[no_mangle]
pub extern "C" fn wasm_alloc(bytes: usize) -> *mut u8 {
    let layout = Layout::from_size_align(bytes.max(1), 8).unwrap();
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_free(ptr: *mut u8, bytes: usize) {
    let layout = Layout::from_size_align(bytes.max(1), 8).unwrap();
    unsafe { dealloc(ptr, layout) }
}
