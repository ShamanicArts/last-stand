use std::f32::consts::{FRAC_1_SQRT_2, PI, TAU};
use wasm_bindgen::prelude::*;

// Input per-slot bit flags (kept aligned with src/entities/swarmWasm.ts)
const FLAG_MOVES: u32 = 1 << 1;
const FLAG_STANDS: u32 = 1 << 2;
const FLAG_FROZEN: u32 = 1 << 3;
const FLAG_ROOTED: u32 = 1 << 4;
const FLAG_TRAMPLES: u32 = 1 << 5;
const FLAG_CHILL: u32 = 1 << 6;
const FLAG_FLOW_STEER: u32 = 1 << 7;
const FLAG_INTEGRATE: u32 = 1 << 8;
const FLAG_ELIGIBLE_FEATURED: u32 = 1 << 10;
const FLAG_PACK_SWARM: u32 = 1 << 11;
const FLAG_DAMP_GROUND_Y: u32 = 1 << 12;
const FLAG_PARTICIPATE_SEP: u32 = 1 << 13;

// Output per-slot bit flags written by `step_and_pack`
const OUT_IN_VIEW: u8 = 1 << 0;
const OUT_FEATURED: u8 = 1 << 1;
const OUT_PACKED: u8 = 1 << 2;
const OUT_HIT_PROP: u8 = 1 << 3;

// Obstacle flags
const OBS_BROKEN: u32 = 1 << 0;
const OBS_PROP: u32 = 1 << 1;

// Pose-bank clip layout (must match src/entities/models/swarmBank.ts)
const IDLE_FRAMES: f32 = 8.0;
const WALK_FRAMES: f32 = 12.0;
const ATTACK_FRAMES: f32 = 8.0;
const SLAM_FRAMES: f32 = 8.0;
const THROW_FRAMES: f32 = 8.0;
const DEAD_FRAMES: f32 = 6.0;
const IDLE_START: u32 = 0;
const WALK_START: u32 = 8;
const ATTACK_START: u32 = 20;
const SLAM_START: u32 = 28;
const THROW_START: u32 = 36;
const DEAD_START: u32 = 44;

// Static obstacle uniform grid (covers [-36..+36] m at 2.25 m cells)
const OBS_GRID_N: usize = 32;
const OBS_GRID_HALF: f32 = 36.0;
const OBS_GRID_INV_CELL: f32 = (OBS_GRID_N as f32) / (OBS_GRID_HALF * 2.0);
const OBS_GRID_CELLS: usize = OBS_GRID_N * OBS_GRID_N;

// Contiguous CSR spatial hash for foe separation (64x64 buckets)
const SEP_BUCKETS: usize = 4096;
const SEP_MASK: usize = SEP_BUCKETS - 1;

struct KindBuffers {
    bank_floats: usize,
    far_enabled: bool,
    mid_buf: Vec<f32>,
    far_buf: Vec<f32>,
    mid_count: usize,
    far_count: usize,
}

impl KindBuffers {
    fn new(bank_floats: usize) -> Self {
        let init_cap = 64usize;
        Self {
            bank_floats,
            far_enabled: false,
            mid_buf: vec![0.0; bank_floats + init_cap * 16],
            far_buf: vec![0.0; bank_floats + init_cap * 16],
            mid_count: 0,
            far_count: 0,
        }
    }

    #[inline]
    fn push_mid(&mut self, inst: &[f32; 16]) {
        let need = self.bank_floats + (self.mid_count + 1) * 16;
        if need > self.mid_buf.len() {
            let next_cap = ((self.mid_buf.len() - self.bank_floats) / 16).max(64) * 2;
            self.mid_buf.resize(self.bank_floats + next_cap * 16, 0.0);
        }
        let off = self.bank_floats + self.mid_count * 16;
        self.mid_buf[off..off + 16].copy_from_slice(inst);
        self.mid_count += 1;
    }

    #[inline]
    fn push_far(&mut self, inst: &[f32; 16]) {
        let need = self.bank_floats + (self.far_count + 1) * 16;
        if need > self.far_buf.len() {
            let next_cap = ((self.far_buf.len() - self.bank_floats) / 16).max(64) * 2;
            self.far_buf.resize(self.bank_floats + next_cap * 16, 0.0);
        }
        let off = self.bank_floats + self.far_count * 16;
        self.far_buf[off..off + 16].copy_from_slice(inst);
        self.far_count += 1;
    }
}

#[wasm_bindgen]
pub struct SwarmCore {
    count: usize,
    cap: usize,

    // Persistent slot-indexed SoA columns
    enemy_id: Vec<u32>,
    kind_id: Vec<u32>,
    pos_x: Vec<f32>,
    pos_z: Vec<f32>,
    swarm_y: Vec<f32>,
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
    scale: Vec<f32>,
    height: Vec<f32>,
    cull_r: Vec<f32>,
    flags: Vec<u32>,

    // Compact per-slot FX / action inputs for direct GPU packing
    fx_dissolve: Vec<f32>,
    fx_frozen: Vec<f32>,
    fx_char: Vec<f32>,
    hit_t: Vec<f32>,
    action_kind: Vec<u8>,
    attack_t: Vec<f32>,
    frozen_at: Vec<f32>,

    // Output flags per slot
    out_flags: Vec<u8>,

    // Arena obstacles + static 32x32 uniform grid
    obs_x: Vec<f32>,
    obs_z: Vec<f32>,
    obs_r: Vec<f32>,
    obs_flags: Vec<u32>,
    obs_cell_start: Vec<u32>,
    obs_cell_count: Vec<u32>,
    obs_indices: Vec<u32>,

    // Flow field
    flow_n: usize,
    flow_cell: f32,
    flow_half: f32,
    flow_dx: Vec<f32>,
    flow_dz: Vec<f32>,

    // Static arena relief (height + prebaked slopes)
    relief_n: usize,
    relief_half: f32,
    relief_cell: f32,
    relief_inv_cell: f32,
    relief_has_dais: bool,
    dais_half: f32,
    dais_height: f32,
    step_height: f32,
    step_edge: f32,
    relief_heights: Vec<f32>,
    relief_slope_x: Vec<f32>,
    relief_slope_z: Vec<f32>,

    // Contiguous CSR spatial hash scratch buffers
    cell_counts: Vec<u32>,
    cell_offsets: Vec<u32>,
    cell_cursor: Vec<u32>,
    slot_cx: Vec<i32>,
    slot_cz: Vec<i32>,
    slot_bucket: Vec<u32>,
    sorted_slots: Vec<u32>,
    sep_active: Vec<u32>,
    sep_moved: Vec<u8>,
    orig_pos_x: Vec<f32>,
    orig_pos_z: Vec<f32>,

    // Featured live rig selection (top-K with 0.72 d^2 hysteresis; O(1) slot mask kept across swap-remove)
    prev_featured_mask: Vec<u8>,
    featured_ids: Vec<u32>,
    featured_slots: Vec<u32>,
    featured_d2: Vec<f32>,

    // Camera frustum planes (6 * 4 = 24 floats: nx, ny, nz, constant)
    frustum: [f32; 24],

    // Per-kind GPU pose-bank + instance buffers
    kinds: Vec<KindBuffers>,
}

#[inline]
fn hash_bucket(cx: i32, cz: i32) -> usize {
    ((cx.wrapping_mul(73856093) ^ cz.wrapping_mul(19349663)) as usize) & SEP_MASK
}

#[inline]
fn wrap_angle(mut a: f32) -> f32 {
    a = (a + PI).rem_euclid(TAU) - PI;
    a
}

#[inline]
fn angle_damp(cur: f32, target: f32, lambda: f32, dt: f32) -> f32 {
    let diff = wrap_angle(target - cur);
    cur + diff * (1.0 - (-lambda * dt).exp())
}

#[inline]
fn turn_at_most(cur: f32, target: f32, max_step: f32) -> f32 {
    let diff = wrap_angle(target - cur);
    if diff.abs() <= max_step {
        target
    } else {
        cur + diff.signum() * max_step
    }
}

#[wasm_bindgen]
impl SwarmCore {
    #[wasm_bindgen(constructor)]
    pub fn new() -> SwarmCore {
        let mut core = SwarmCore {
            count: 0,
            cap: 0,
            enemy_id: Vec::new(),
            kind_id: Vec::new(),
            pos_x: Vec::new(),
            pos_z: Vec::new(),
            swarm_y: Vec::new(),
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
            scale: Vec::new(),
            height: Vec::new(),
            cull_r: Vec::new(),
            flags: Vec::new(),
            fx_dissolve: Vec::new(),
            fx_frozen: Vec::new(),
            fx_char: Vec::new(),
            hit_t: Vec::new(),
            action_kind: Vec::new(),
            attack_t: Vec::new(),
            frozen_at: Vec::new(),
            out_flags: Vec::new(),
            obs_x: Vec::new(),
            obs_z: Vec::new(),
            obs_r: Vec::new(),
            obs_flags: Vec::new(),
            obs_cell_start: vec![0; OBS_GRID_CELLS],
            obs_cell_count: vec![0; OBS_GRID_CELLS],
            obs_indices: Vec::new(),
            flow_n: 0,
            flow_cell: 1.0,
            flow_half: 1.0,
            flow_dx: Vec::new(),
            flow_dz: Vec::new(),
            relief_n: 0,
            relief_half: 0.0,
            relief_cell: 0.1,
            relief_inv_cell: 10.0,
            relief_has_dais: true,
            dais_half: 5.9,
            dais_height: 0.36,
            step_height: 0.18,
            step_edge: 6.6,
            relief_heights: Vec::new(),
            relief_slope_x: Vec::new(),
            relief_slope_z: Vec::new(),
            cell_counts: vec![0; SEP_BUCKETS],
            cell_offsets: vec![0; SEP_BUCKETS + 1],
            cell_cursor: vec![0; SEP_BUCKETS],
            slot_cx: Vec::new(),
            slot_cz: Vec::new(),
            slot_bucket: Vec::new(),
            sorted_slots: Vec::new(),
            sep_active: Vec::new(),
            sep_moved: Vec::new(),
            orig_pos_x: Vec::new(),
            orig_pos_z: Vec::new(),
            prev_featured_mask: Vec::new(),
            featured_ids: Vec::with_capacity(64),
            featured_slots: Vec::with_capacity(64),
            featured_d2: Vec::with_capacity(64),
            frustum: [0.0; 24],
            kinds: Vec::new(),
        };
        core.ensure_cap(256);
        core
    }

    pub fn len(&self) -> u32 {
        self.count as u32
    }

    pub fn capacity(&self) -> u32 {
        self.cap as u32
    }

    pub fn ensure_cap(&mut self, need: usize) -> u32 {
        if need <= self.cap {
            return self.cap as u32;
        }
        let mut next = self.cap.max(256);
        while next < need {
            next *= 2;
        }
        self.cap = next;
        self.enemy_id.resize(next, 0);
        self.kind_id.resize(next, u32::MAX);
        self.pos_x.resize(next, 0.0);
        self.pos_z.resize(next, 0.0);
        self.swarm_y.resize(next, 0.0);
        self.vel_x.resize(next, 0.0);
        self.vel_z.resize(next, 0.0);
        self.des_x.resize(next, 0.0);
        self.des_z.resize(next, 0.0);
        self.knock_x.resize(next, 0.0);
        self.knock_z.resize(next, 0.0);
        self.yaw.resize(next, 0.0);
        self.target_yaw.resize(next, 0.0);
        self.phase.resize(next, 0.0);
        self.speed.resize(next, 0.0);
        self.radius.resize(next, 0.5);
        self.mass.resize(next, 1.0);
        self.gait.resize(next, 1.0);
        self.turn_rate.resize(next, -9.0);
        self.scale.resize(next, 1.0);
        self.height.resize(next, 1.8);
        self.cull_r.resize(next, 1.8);
        self.flags.resize(next, 0);
        self.fx_dissolve.resize(next, 0.0);
        self.fx_frozen.resize(next, 0.0);
        self.fx_char.resize(next, 0.0);
        self.hit_t.resize(next, 0.0);
        self.action_kind.resize(next, 0);
        self.attack_t.resize(next, -1.0);
        self.frozen_at.resize(next, 0.0);
        self.out_flags.resize(next, 0);
        self.slot_cx.resize(next, 0);
        self.slot_cz.resize(next, 0);
        self.slot_bucket.resize(next, 0);
        self.sorted_slots.resize(next, 0);
        self.sep_active.reserve(next);
        self.sep_moved.resize(next, 0);
        self.orig_pos_x.resize(next, 0.0);
        self.orig_pos_z.resize(next, 0.0);
        self.prev_featured_mask.resize(next, 0);
        next as u32
    }

    pub fn alloc_slot(&mut self) -> u32 {
        let slot = self.count;
        if slot >= self.cap {
            self.ensure_cap(slot + 1);
        }
        self.count += 1;
        self.flags[slot] = 0;
        self.out_flags[slot] = 0;
        self.action_kind[slot] = 0;
        self.attack_t[slot] = -1.0;
        self.fx_dissolve[slot] = 0.0;
        self.fx_frozen[slot] = 0.0;
        self.fx_char[slot] = 0.0;
        self.hit_t[slot] = 0.0;
        self.prev_featured_mask[slot] = 0;
        slot as u32
    }

    /// O(1) swap-remove of `slot`. Returns the `enemy_id` of the slot that was moved into `slot`
    /// (or `0` if `slot` was the last element).
    pub fn free_slot(&mut self, slot: u32) -> u32 {
        let s = slot as usize;
        if s >= self.count {
            return 0;
        }
        let last = self.count - 1;
        self.count = last;
        if s == last {
            return 0;
        }
        let moved_id = self.enemy_id[last];
        self.enemy_id[s] = moved_id;
        self.kind_id[s] = self.kind_id[last];
        self.pos_x[s] = self.pos_x[last];
        self.pos_z[s] = self.pos_z[last];
        self.swarm_y[s] = self.swarm_y[last];
        self.vel_x[s] = self.vel_x[last];
        self.vel_z[s] = self.vel_z[last];
        self.des_x[s] = self.des_x[last];
        self.des_z[s] = self.des_z[last];
        self.knock_x[s] = self.knock_x[last];
        self.knock_z[s] = self.knock_z[last];
        self.yaw[s] = self.yaw[last];
        self.target_yaw[s] = self.target_yaw[last];
        self.phase[s] = self.phase[last];
        self.speed[s] = self.speed[last];
        self.radius[s] = self.radius[last];
        self.mass[s] = self.mass[last];
        self.gait[s] = self.gait[last];
        self.turn_rate[s] = self.turn_rate[last];
        self.scale[s] = self.scale[last];
        self.height[s] = self.height[last];
        self.cull_r[s] = self.cull_r[last];
        self.flags[s] = self.flags[last];
        self.fx_dissolve[s] = self.fx_dissolve[last];
        self.fx_frozen[s] = self.fx_frozen[last];
        self.fx_char[s] = self.fx_char[last];
        self.hit_t[s] = self.hit_t[last];
        self.action_kind[s] = self.action_kind[last];
        self.attack_t[s] = self.attack_t[last];
        self.frozen_at[s] = self.frozen_at[last];
        self.out_flags[s] = self.out_flags[last];
        self.prev_featured_mask[s] = self.prev_featured_mask[last];
        moved_id
    }

    pub fn clear(&mut self) {
        self.count = 0;
        self.prev_featured_mask.fill(0);
        self.featured_ids.clear();
        for k in &mut self.kinds {
            k.mid_count = 0;
            k.far_count = 0;
        }
    }

    // --- Direct column pointers into persistent WASM linear memory ---
    pub fn ptr_enemy_id(&self) -> *const u32 { self.enemy_id.as_ptr() }
    pub fn ptr_kind_id(&self) -> *const u32 { self.kind_id.as_ptr() }
    pub fn ptr_pos_x(&self) -> *const f32 { self.pos_x.as_ptr() }
    pub fn ptr_pos_z(&self) -> *const f32 { self.pos_z.as_ptr() }
    pub fn ptr_swarm_y(&self) -> *const f32 { self.swarm_y.as_ptr() }
    pub fn ptr_vel_x(&self) -> *const f32 { self.vel_x.as_ptr() }
    pub fn ptr_vel_z(&self) -> *const f32 { self.vel_z.as_ptr() }
    pub fn ptr_des_x(&self) -> *const f32 { self.des_x.as_ptr() }
    pub fn ptr_des_z(&self) -> *const f32 { self.des_z.as_ptr() }
    pub fn ptr_knock_x(&self) -> *const f32 { self.knock_x.as_ptr() }
    pub fn ptr_knock_z(&self) -> *const f32 { self.knock_z.as_ptr() }
    pub fn ptr_yaw(&self) -> *const f32 { self.yaw.as_ptr() }
    pub fn ptr_target_yaw(&self) -> *const f32 { self.target_yaw.as_ptr() }
    pub fn ptr_phase(&self) -> *const f32 { self.phase.as_ptr() }
    pub fn ptr_speed(&self) -> *const f32 { self.speed.as_ptr() }
    pub fn ptr_radius(&self) -> *const f32 { self.radius.as_ptr() }
    pub fn ptr_mass(&self) -> *const f32 { self.mass.as_ptr() }
    pub fn ptr_gait(&self) -> *const f32 { self.gait.as_ptr() }
    pub fn ptr_turn_rate(&self) -> *const f32 { self.turn_rate.as_ptr() }
    pub fn ptr_scale(&self) -> *const f32 { self.scale.as_ptr() }
    pub fn ptr_height(&self) -> *const f32 { self.height.as_ptr() }
    pub fn ptr_cull_r(&self) -> *const f32 { self.cull_r.as_ptr() }
    pub fn ptr_flags(&self) -> *const u32 { self.flags.as_ptr() }
    pub fn ptr_fx_dissolve(&self) -> *const f32 { self.fx_dissolve.as_ptr() }
    pub fn ptr_fx_frozen(&self) -> *const f32 { self.fx_frozen.as_ptr() }
    pub fn ptr_fx_char(&self) -> *const f32 { self.fx_char.as_ptr() }
    pub fn ptr_hit_t(&self) -> *const f32 { self.hit_t.as_ptr() }
    pub fn ptr_action_kind(&self) -> *const u8 { self.action_kind.as_ptr() }
    pub fn ptr_attack_t(&self) -> *const f32 { self.attack_t.as_ptr() }
    pub fn ptr_frozen_at(&self) -> *const f32 { self.frozen_at.as_ptr() }
    pub fn ptr_out_flags(&self) -> *const u8 { self.out_flags.as_ptr() }
    pub fn ptr_frustum(&self) -> *const f32 { self.frustum.as_ptr() }
    pub fn ptr_featured_ids(&self) -> *const u32 { self.featured_ids.as_ptr() }
    pub fn featured_count(&self) -> u32 { self.featured_ids.len() as u32 }

    // --- Static Arena Obstacles + 32x32 uniform spatial grid ---
    pub fn ensure_obstacles(&mut self, n: usize) {
        self.obs_x.resize(n, 0.0);
        self.obs_z.resize(n, 0.0);
        self.obs_r.resize(n, 0.0);
        self.obs_flags.resize(n, 0);
    }
    pub fn ptr_obs_x(&self) -> *const f32 { self.obs_x.as_ptr() }
    pub fn ptr_obs_z(&self) -> *const f32 { self.obs_z.as_ptr() }
    pub fn ptr_obs_r(&self) -> *const f32 { self.obs_r.as_ptr() }
    pub fn ptr_obs_flags(&self) -> *const u32 { self.obs_flags.as_ptr() }

    pub fn rebuild_obstacle_grid(&mut self) {
        self.obs_cell_count.fill(0);
        let n = self.obs_x.len();
        let max_pad = 1.6f32; // covers largest non-boss foe radius
        for i in 0..n {
            if (self.obs_flags[i] & OBS_BROKEN) != 0 {
                continue;
            }
            let r = self.obs_r[i] + max_pad;
            let x0 = ((self.obs_x[i] - r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let x1 = ((self.obs_x[i] + r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let z0 = ((self.obs_z[i] - r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let z1 = ((self.obs_z[i] + r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            for cz in z0..=z1 {
                let row = cz * OBS_GRID_N;
                for cx in x0..=x1 {
                    self.obs_cell_count[row + cx] += 1;
                }
            }
        }
        let mut total = 0u32;
        for c in 0..OBS_GRID_CELLS {
            self.obs_cell_start[c] = total;
            total += self.obs_cell_count[c];
        }
        self.obs_indices.resize(total as usize, 0);
        let mut cursor = self.obs_cell_start.clone();
        for i in 0..n {
            if (self.obs_flags[i] & OBS_BROKEN) != 0 {
                continue;
            }
            let r = self.obs_r[i] + max_pad;
            let x0 = ((self.obs_x[i] - r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let x1 = ((self.obs_x[i] + r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let z0 = ((self.obs_z[i] - r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let z1 = ((self.obs_z[i] + r + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            for cz in z0..=z1 {
                let row = cz * OBS_GRID_N;
                for cx in x0..=x1 {
                    let cell = row + cx;
                    let idx = cursor[cell] as usize;
                    self.obs_indices[idx] = i as u32;
                    cursor[cell] += 1;
                }
            }
        }
    }

    // --- Flow Field ---
    pub fn ensure_flow(&mut self, n: usize, cell: f32, half: f32) {
        self.flow_n = n;
        self.flow_cell = cell.max(1e-4);
        self.flow_half = half;
        let len = n * n;
        self.flow_dx.resize(len, 0.0);
        self.flow_dz.resize(len, 0.0);
    }
    pub fn ptr_flow_dx(&self) -> *const f32 { self.flow_dx.as_ptr() }
    pub fn ptr_flow_dz(&self) -> *const f32 { self.flow_dz.as_ptr() }

    // --- Static Arena Relief ---
    pub fn configure_relief(
        &mut self,
        n: usize,
        half: f32,
        cell: f32,
        has_dais: bool,
        dais_half: f32,
        dais_height: f32,
        step_height: f32,
        step_edge: f32,
    ) {
        self.relief_n = n;
        self.relief_half = half;
        self.relief_cell = cell.max(1e-4);
        self.relief_inv_cell = 1.0 / self.relief_cell;
        self.relief_has_dais = has_dais;
        self.dais_half = dais_half;
        self.dais_height = dais_height;
        self.step_height = step_height;
        self.step_edge = step_edge;
        let len = n * n;
        self.relief_heights.resize(len, 0.0);
        self.relief_slope_x.resize(len, 0.0);
        self.relief_slope_z.resize(len, 0.0);
    }
    pub fn ptr_relief_heights(&self) -> *const f32 { self.relief_heights.as_ptr() }
    pub fn ptr_relief_slope_x(&self) -> *const f32 { self.relief_slope_x.as_ptr() }
    pub fn ptr_relief_slope_z(&self) -> *const f32 { self.relief_slope_z.as_ptr() }

    // --- Per-Kind Zero-Copy GPU Instance Buffers ---
    pub fn register_kind(&mut self, bank_floats: usize) -> u32 {
        let id = self.kinds.len() as u32;
        self.kinds.push(KindBuffers::new(bank_floats));
        id
    }

    pub fn kind_set_far_enabled(&mut self, kind_id: u32, enabled: bool) {
        if let Some(k) = self.kinds.get_mut(kind_id as usize) {
            k.far_enabled = enabled;
        }
    }

    pub fn kind_mid_ptr(&self, kind_id: u32) -> *const f32 {
        self.kinds[kind_id as usize].mid_buf.as_ptr()
    }
    pub fn kind_far_ptr(&self, kind_id: u32) -> *const f32 {
        self.kinds[kind_id as usize].far_buf.as_ptr()
    }
    pub fn kind_mid_count(&self, kind_id: u32) -> u32 {
        self.kinds[kind_id as usize].mid_count as u32
    }
    pub fn kind_far_count(&self, kind_id: u32) -> u32 {
        self.kinds[kind_id as usize].far_count as u32
    }
    pub fn kind_reset_counts(&mut self) {
        for k in &mut self.kinds {
            k.mid_count = 0;
            k.far_count = 0;
        }
    }

    /// Appends one custom swarm instance (e.g., a live-rigged foe that dropped back or a dying foe)
    /// into `kind_id`'s mid/far GPU buffer in WASM linear memory so zero-copy reads cover 100% of swarm draws.
    #[allow(clippy::too_many_arguments)]
    pub fn push_kind_instance(
        &mut self,
        kind_id: u32,
        use_far: bool,
        x: f32,
        y: f32,
        z: f32,
        yaw: f32,
        scale: f32,
        row_a: f32,
        row_b: f32,
        blend_w: f32,
        dissolve: f32,
        frozen: f32,
        char_v: f32,
        hit: f32,
        slope_x: f32,
        slope_z: f32,
    ) {
        if let Some(k) = self.kinds.get_mut(kind_id as usize) {
            let (sy, cy) = yaw.sin_cos();
            let inst = [
                x, y, z, cy,
                scale, row_a, row_b, blend_w,
                dissolve, frozen, char_v, hit,
                slope_x, slope_z, sy, 1.0,
            ];
            if use_far && k.far_enabled {
                k.push_far(&inst);
            } else {
                k.push_mid(&inst);
            }
        }
    }

    #[inline]
    fn ground_height(&self, x: f32, z: f32) -> f32 {
        let mut h = 0.0f32;
        if self.relief_has_dais {
            let m = x.abs().max(z.abs());
            if m < self.dais_half {
                h = self.dais_height;
            } else if m < self.step_edge {
                h = self.step_height;
            }
        }
        let n = self.relief_n;
        if n > 1 {
            let fx = (x + self.relief_half) * self.relief_inv_cell;
            let fz = (z + self.relief_half) * self.relief_inv_cell;
            if fx >= 0.0 && fz >= 0.0 && fx < (n - 1) as f32 && fz < (n - 1) as f32 {
                let i = fx as usize;
                let j = fz as usize;
                let u = fx - i as f32;
                let v = fz - j as f32;
                let at = j * n + i;
                let h00 = self.relief_heights[at];
                let h10 = self.relief_heights[at + 1];
                let h01 = self.relief_heights[at + n];
                let h11 = self.relief_heights[at + n + 1];
                let near = h00 + (h10 - h00) * u;
                let far = h01 + (h11 - h01) * u;
                let rh = near + (far - near) * v;
                if rh > h {
                    h = rh;
                }
            }
        }
        h
    }

    #[inline]
    fn ground_slope(&self, x: f32, z: f32) -> (f32, f32) {
        let n = self.relief_n;
        if n == 0 {
            return (0.0, 0.0);
        }
        let i = ((x + self.relief_half) * self.relief_inv_cell).floor() as isize;
        let j = ((z + self.relief_half) * self.relief_inv_cell).floor() as isize;
        if i < 0 || j < 0 || i >= n as isize || j >= n as isize {
            return (0.0, 0.0);
        }
        let at = (j as usize) * n + (i as usize);
        (self.relief_slope_x[at], self.relief_slope_z[at])
    }

    #[inline]
    fn sample_flow(&self, x: f32, z: f32) -> (f32, f32) {
        let n = self.flow_n;
        if n == 0 {
            return (0.0, 0.0);
        }
        let fx = (x + self.flow_half) / self.flow_cell - 0.5;
        let fz = (z + self.flow_half) / self.flow_cell - 0.5;
        let max_i = (n - 1) as isize;
        let ix = (fx.floor() as isize).clamp(0, max_i) as usize;
        let iz = (fz.floor() as isize).clamp(0, max_i) as usize;
        let ix1 = (ix + 1).min(n - 1);
        let iz1 = (iz + 1).min(n - 1);
        let tx = (fx - ix as f32).clamp(0.0, 1.0);
        let tz = (fz - iz as f32).clamp(0.0, 1.0);
        let i00 = iz * n + ix;
        let i10 = iz * n + ix1;
        let i01 = iz1 * n + ix;
        let i11 = iz1 * n + ix1;
        let dx0 = self.flow_dx[i00] + (self.flow_dx[i10] - self.flow_dx[i00]) * tx;
        let dx1 = self.flow_dx[i01] + (self.flow_dx[i11] - self.flow_dx[i01]) * tx;
        let dz0 = self.flow_dz[i00] + (self.flow_dz[i10] - self.flow_dz[i00]) * tx;
        let dz1 = self.flow_dz[i01] + (self.flow_dz[i11] - self.flow_dz[i01]) * tx;
        let vx = dx0 + (dx1 - dx0) * tz;
        let vz = dz0 + (dz1 - dz0) * tz;
        let l2 = vx * vx + vz * vz;
        if l2 > 1e-6 {
            let inv = l2.sqrt().recip();
            (vx * inv, vz * inv)
        } else {
            (0.0, 0.0)
        }
    }

    #[inline]
    fn resolve_obstacles_and_wall(
        &mut self,
        x: &mut f32,
        z: &mut f32,
        r: f32,
        tramples: bool,
        wall_radius: f32,
        wall_sides: u32,
    ) -> bool {
        let mut hit_prop = false;
        if !self.obs_indices.is_empty() {
            let cx = ((*x + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let cz = ((*z + OBS_GRID_HALF) * OBS_GRID_INV_CELL)
                .floor()
                .clamp(0.0, (OBS_GRID_N - 1) as f32) as usize;
            let cell = cz * OBS_GRID_N + cx;
            let start = self.obs_cell_start[cell] as usize;
            let end = start + self.obs_cell_count[cell] as usize;
            for k in start..end {
                let oi = self.obs_indices[k] as usize;
                let of = self.obs_flags[oi];
                if (of & OBS_BROKEN) != 0 {
                    continue;
                }
                let min_d = r + self.obs_r[oi];
                let dx = *x - self.obs_x[oi];
                let dz = *z - self.obs_z[oi];
                let d2 = dx * dx + dz * dz;
                if d2 < min_d * min_d {
                    if tramples && (of & OBS_PROP) != 0 {
                        hit_prop = true;
                        continue;
                    }
                    let d = d2.sqrt().max(1e-4);
                    let push = (min_d - d) / d;
                    *x += dx * push;
                    *z += dz * push;
                }
            }
        }

        // Fast branchless wall clamp (circle or symmetric octagon)
        let lim = (wall_radius - r).max(1.0);
        if wall_sides == 0 {
            let r2 = *x * *x + *z * *z;
            if r2 > lim * lim {
                let s = lim / r2.sqrt();
                *x *= s;
                *z *= s;
            }
        } else {
            // Octagon with 8 faces at normals k * PI/4
            if *x > lim { *x = lim; } else if *x < -lim { *x = -lim; }
            if *z > lim { *z = lim; } else if *z < -lim { *z = -lim; }
            let diag_lim = lim;
            let p1 = (*x + *z) * FRAC_1_SQRT_2;
            if p1 > diag_lim {
                let over = (p1 - diag_lim) * FRAC_1_SQRT_2;
                *x -= over;
                *z -= over;
            } else if p1 < -diag_lim {
                let over = (p1 + diag_lim) * FRAC_1_SQRT_2;
                *x -= over;
                *z -= over;
            }
            let p2 = (*x - *z) * FRAC_1_SQRT_2;
            if p2 > diag_lim {
                let over = (p2 - diag_lim) * FRAC_1_SQRT_2;
                *x -= over;
                *z += over;
            } else if p2 < -diag_lim {
                let over = (p2 + diag_lim) * FRAC_1_SQRT_2;
                *x -= over;
                *z += over;
            }
        }
        hit_prop
    }

    #[inline]
    fn in_frustum(&self, x: f32, y: f32, z: f32, r: f32) -> bool {
        let f = &self.frustum;
        for p in 0..6 {
            let o = p * 4;
            if f[o] * x + f[o + 1] * y + f[o + 2] * z + f[o + 3] < -r {
                return false;
            }
        }
        true
    }

    /// Fused per-frame swarm step:
    /// 1. Flow-field steering + velocity/knockback integration + yaw turn + stride phase + O(1) gridded obstacles/wall
    /// 2. Contiguous CSR spatial-hash pairwise separation
    /// 3. Terrain height damping + 6-plane frustum culling + top-K featured live rig selection (0.72 d^2 hysteresis)
    /// 4. Direct zero-copy 16-float GPU instance packing into per-kind mid/far buffers
    #[allow(clippy::too_many_arguments)]
    pub fn step_and_pack(
        &mut self,
        dt: f32,
        time: f32,
        wall_radius: f32,
        wall_sides: u32,
        sep_passes: u32,
        max_neighbors: u32,
        accel: f32,
        knock_decay: f32,
        focus_x: f32,
        focus_z: f32,
        target_live: u32,
        far_start: f32,
        far_end: f32,
        target_x: f32,
        target_z: f32,
        has_target: bool,
    ) -> f32 {
        let n = self.count;
        if n == 0 {
            self.featured_ids.clear();
            return 0.0;
        }

        let knock_factor = (-knock_decay * dt).exp();
        let vel_factor = 1.0 - (-accel * dt).exp();
        let y_factor = 1.0 - (-12.0 * dt).exp();
        let mut max_drift = 0.0f32;
        let mut max_r = 0.5f32;

        // Clear output flags and collect separation-eligible slots
        self.sep_active.clear();

        // --- Pass 1: Integration + Flow Steering + O(1) Gridded Obstacle/Wall Resolve ---
        for i in 0..n {
            self.out_flags[i] = 0;
            self.orig_pos_x[i] = self.pos_x[i];
            self.orig_pos_z[i] = self.pos_z[i];
            let f = self.flags[i];
            if (f & FLAG_PARTICIPATE_SEP) != 0 {
                self.sep_active.push(i as u32);
                let r = self.radius[i];
                if r > max_r {
                    max_r = r;
                }
            }
            if (f & FLAG_INTEGRATE) == 0 {
                continue;
            }
            let frozen = (f & FLAG_FROZEN) != 0;
            let rooted = (f & FLAG_ROOTED) != 0;
            let slow = if (f & FLAG_CHILL) != 0 { 0.6 } else { 1.0 };

            let mut px = self.pos_x[i];
            let mut pz = self.pos_z[i];

            if (f & FLAG_FLOW_STEER) != 0 && !frozen {
                let (fdx, fdz) = self.sample_flow(px, pz);
                if fdx != 0.0 || fdz != 0.0 {
                    let spd = self.speed[i];
                    self.des_x[i] = fdx * spd;
                    self.des_z[i] = fdz * spd;
                }
                if has_target {
                    self.target_yaw[i] = (target_x - px).atan2(target_z - pz);
                }
            }

            let mut vx = self.vel_x[i];
            let mut vz = self.vel_z[i];
            let mut kx = self.knock_x[i];
            let mut kz = self.knock_z[i];

            if frozen {
                vx = 0.0;
                vz = 0.0;
            } else {
                vx += (self.des_x[i] * slow - vx) * vel_factor;
                vz += (self.des_z[i] * slow - vz) * vel_factor;
            }
            if rooted {
                vx = 0.0;
                vz = 0.0;
                kx = 0.0;
                kz = 0.0;
            }

            px += (vx + kx) * dt;
            pz += (vz + kz) * dt;
            kx *= knock_factor;
            kz *= knock_factor;

            let r = self.radius[i];
            let tramples = (f & FLAG_TRAMPLES) != 0;
            if self.resolve_obstacles_and_wall(&mut px, &mut pz, r, tramples, wall_radius, wall_sides) {
                self.out_flags[i] |= OUT_HIT_PROP;
            }

            self.pos_x[i] = px;
            self.pos_z[i] = pz;
            self.vel_x[i] = vx;
            self.vel_z[i] = vz;
            self.knock_x[i] = kx;
            self.knock_z[i] = kz;

            if !frozen {
                let tr = self.turn_rate[i];
                let cur_yaw = self.yaw[i];
                let ty = self.target_yaw[i];
                self.yaw[i] = if tr > 0.0 {
                    turn_at_most(cur_yaw, ty, tr * dt)
                } else {
                    angle_damp(cur_yaw, ty, -tr, dt)
                };
                let sp2 = vx * vx + vz * vz;
                if sp2 > 1e-8 {
                    self.phase[i] += dt * sp2.sqrt() * self.gait[i];
                }
                self.frozen_at[i] = time;
            }
        }

        // --- Pass 2: Contiguous CSR Spatial-Hash Pairwise Separation ---
        let sep_n = self.sep_active.len();
        if sep_n >= 2 && sep_passes > 0 {
            // Fine cell size (~2x max radius, min 1.5m) keeps dense packs to ~10-15 foes/cell instead of 60+.
            let cell_size = (max_r * 2.05).max(1.5);
            let inv_cell = 1.0 / cell_size;
            let max_nb = max_neighbors as usize;
            let max_checks = max_nb * 3;
            self.sep_moved[..n].fill(0);

            for _pass in 0..sep_passes {
                self.cell_counts.fill(0);
                for k in 0..sep_n {
                    let s = self.sep_active[k] as usize;
                    let cx = (self.pos_x[s] * inv_cell).floor() as i32;
                    let cz = (self.pos_z[s] * inv_cell).floor() as i32;
                    let b = hash_bucket(cx, cz);
                    self.slot_cx[s] = cx;
                    self.slot_cz[s] = cz;
                    self.slot_bucket[s] = b as u32;
                    self.cell_counts[b] += 1;
                }
                let mut sum = 0u32;
                for b in 0..SEP_BUCKETS {
                    self.cell_offsets[b] = sum;
                    self.cell_cursor[b] = sum;
                    sum += self.cell_counts[b];
                }
                self.cell_offsets[SEP_BUCKETS] = sum;

                for k in 0..sep_n {
                    let s = self.sep_active[k] as usize;
                    let b = self.slot_bucket[s] as usize;
                    let dst = self.cell_cursor[b] as usize;
                    self.sorted_slots[dst] = s as u32;
                    self.cell_cursor[b] += 1;
                }

                // Iterate in bucket-sorted order for hot L1 locality across neighboring cells.
                for k in 0..sep_n {
                    let a = self.sorted_slots[k] as usize;
                    let mut ax = self.pos_x[a];
                    let mut az = self.pos_z[a];
                    let orig_ax = ax;
                    let orig_az = az;
                    let ar = self.radius[a];
                    let a_mass = self.mass[a];
                    let a_flags = self.flags[a];
                    let a_moves = (a_flags & FLAG_MOVES) != 0;
                    let a_stands = (a_flags & FLAG_STANDS) != 0;
                    let cx = self.slot_cx[a];
                    let cz = self.slot_cz[a];
                    let mut resolved = 0usize;
                    let mut checked = 0usize;

                    'outer: for dz in -1..=1 {
                        let ncz = cz + dz;
                        for dx in -1..=1 {
                            let ncx = cx + dx;
                            let bucket = hash_bucket(ncx, ncz);
                            let start = self.cell_offsets[bucket] as usize;
                            let end = self.cell_offsets[bucket + 1] as usize;
                            for idx in start..end {
                                let b = self.sorted_slots[idx] as usize;
                                if b <= a || self.slot_cx[b] != ncx || self.slot_cz[b] != ncz {
                                    continue;
                                }
                                checked += 1;
                                if checked > max_checks {
                                    break 'outer;
                                }
                                let b_flags = self.flags[b];
                                let b_moves = (b_flags & FLAG_MOVES) != 0;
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
                                if resolved > max_nb {
                                    break 'outer;
                                }
                                let d = if d2 > 1e-8 { d2.sqrt() } else { 0.001 };
                                let ov = min_d - d;
                                let inv_d = 1.0 / d;
                                let nx = ddx * inv_d;
                                let nz = ddz * inv_d;
                                let b_stands = (b_flags & FLAG_STANDS) != 0;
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
                                    let sb = 1.0 - sa;
                                    self.pos_x[b] += nx * ov * sb;
                                    self.pos_z[b] += nz * ov * sb;
                                    self.sep_moved[b] = 1;
                                }
                            }
                        }
                    }
                    if ax != orig_ax || az != orig_az {
                        self.pos_x[a] = ax;
                        self.pos_z[a] = az;
                        self.sep_moved[a] = 1;
                    }
                }
            }

            // Re-enforce static obstacle & wall bounds only on foes actually pushed by separation.
            for k in 0..sep_n {
                let s = self.sep_active[k] as usize;
                if self.sep_moved[s] == 0 {
                    continue;
                }
                let f = self.flags[s];
                if (f & FLAG_MOVES) == 0 {
                    continue;
                }
                let mut px = self.pos_x[s];
                let mut pz = self.pos_z[s];
                let r = self.radius[s];
                let tramples = (f & FLAG_TRAMPLES) != 0;
                if self.resolve_obstacles_and_wall(&mut px, &mut pz, r, tramples, wall_radius, wall_sides) {
                    self.out_flags[s] |= OUT_HIT_PROP;
                }
                self.pos_x[s] = px;
                self.pos_z[s] = pz;
            }
        }

        // --- Pass 3: Max Drift + Ground Y Damp + 6-Plane Frustum Cull + Top-K Featured Live Selection ---
        self.featured_ids.clear();
        self.featured_slots.clear();
        self.featured_d2.clear();
        let cap_live = (target_live as usize).min(64);
        let mut worst_idx = 0usize;
        let mut worst_d2 = -1.0f32;

        for i in 0..n {
            let f = self.flags[i];
            let px = self.pos_x[i];
            let pz = self.pos_z[i];
            if (f & (FLAG_INTEGRATE | FLAG_PARTICIPATE_SEP)) != 0 {
                let ddx = (px - self.orig_pos_x[i]).abs();
                let ddz = (pz - self.orig_pos_z[i]).abs();
                if ddx > max_drift { max_drift = ddx; }
                if ddz > max_drift { max_drift = ddz; }
            }
            let mut py = self.swarm_y[i];

            if (f & FLAG_DAMP_GROUND_Y) != 0 {
                let g = self.ground_height(px, pz);
                py += (g - py) * y_factor;
                self.swarm_y[i] = py;
            }

            let vis = self.in_frustum(px, py + self.height[i] * 0.5, pz, self.cull_r[i]);
            if !vis {
                continue;
            }
            self.out_flags[i] |= OUT_IN_VIEW;

            if cap_live > 0 && (f & FLAG_ELIGIBLE_FEATURED) != 0 {
                let id = self.enemy_id[i];
                let dx = px - focus_x;
                let dz = pz - focus_z;
                let raw_d2 = dx * dx + dz * dz;
                let d2 = if self.prev_featured_mask[i] != 0 { raw_d2 * 0.72 } else { raw_d2 };
                let cur_len = self.featured_ids.len();
                if cur_len < cap_live {
                    self.featured_ids.push(id);
                    self.featured_slots.push(i as u32);
                    self.featured_d2.push(d2);
                    if d2 > worst_d2 {
                        worst_d2 = d2;
                        worst_idx = cur_len;
                    }
                } else if d2 < worst_d2 {
                    self.featured_ids[worst_idx] = id;
                    self.featured_slots[worst_idx] = i as u32;
                    self.featured_d2[worst_idx] = d2;
                    worst_d2 = -1.0;
                    for j in 0..cap_live {
                        if self.featured_d2[j] > worst_d2 {
                            worst_d2 = self.featured_d2[j];
                            worst_idx = j;
                        }
                    }
                }
            }
        }

        self.prev_featured_mask[..n].fill(0);
        for &slot in &self.featured_slots {
            let s = slot as usize;
            self.out_flags[s] |= OUT_FEATURED;
            self.prev_featured_mask[s] = 1;
        }

        // --- Pass 4: Direct Zero-Copy 16-Float GPU Instance Buffer Packing ---
        // Note: counts were reset at frame start (`kind_reset_counts`), preserving rising/dying instances pushed
        // earlier in `updatePreWasm` before `step_and_pack` runs.
        let far_start_sq = far_start * far_start;
        let far_end_sq = far_end * far_end;
        let inv_far_span = 1.0 / (far_end - far_start).max(0.01);
        let has_relief = self.relief_n > 0;
        for i in 0..n {
            let of = self.out_flags[i];
            if (of & OUT_IN_VIEW) == 0 || (of & OUT_FEATURED) != 0 {
                continue;
            }
            let f = self.flags[i];
            if (f & FLAG_PACK_SWARM) == 0 {
                continue;
            }
            let kid = self.kind_id[i] as usize;
            if kid >= self.kinds.len() {
                continue;
            }

            let px = self.pos_x[i];
            let py = self.swarm_y[i];
            let pz = self.pos_z[i];
            let yaw = self.yaw[i];
            let (sy, cy) = yaw.sin_cos();

            let ak = self.action_kind[i];
            let at = self.attack_t[i];
            let (row_a, row_b, blend_w) = if at >= 0.0 && ak > 0 {
                let (start, frames) = match ak {
                    2 => (SLAM_START, SLAM_FRAMES),
                    3 => (THROW_START, THROW_FRAMES),
                    4 => (DEAD_START, DEAD_FRAMES),
                    _ => (ATTACK_START, ATTACK_FRAMES),
                };
                let pos = at.clamp(0.0, 1.0) * (frames - 1.0);
                let i0 = pos.floor() as u32;
                let i1 = (i0 + 1).min((frames as u32) - 1);
                ((start + i0) as f32, (start + i1) as f32, pos - i0 as f32)
            } else {
                let frozen = (f & FLAG_FROZEN) != 0;
                let spd = self.speed[i].max(1e-3);
                let move_k = if frozen {
                    0.0
                } else {
                    (self.vel_x[i] * self.vel_x[i] + self.vel_z[i] * self.vel_z[i]).sqrt() / spd
                };
                if move_k > 0.15 {
                    let wrapped = (self.phase[i] / TAU).rem_euclid(1.0);
                    let pos = wrapped * WALK_FRAMES;
                    let pf = pos.floor();
                    let i0 = (pf as u32) % (WALK_FRAMES as u32);
                    let i1 = (i0 + 1) % (WALK_FRAMES as u32);
                    ((WALK_START + i0) as f32, (WALK_START + i1) as f32, pos - pf)
                } else {
                    let t_use = if frozen { self.frozen_at[i] } else { time };
                    let wrapped = (t_use / 2.5).rem_euclid(1.0);
                    let pos = wrapped * IDLE_FRAMES;
                    let pf = pos.floor();
                    let i0 = (pf as u32) % (IDLE_FRAMES as u32);
                    let i1 = (i0 + 1) % (IDLE_FRAMES as u32);
                    ((IDLE_START + i0) as f32, (IDLE_START + i1) as f32, pos - pf)
                }
            };

            let (slope_x, slope_z) = if has_relief { self.ground_slope(px, pz) } else { (0.0, 0.0) };
            let inst = [
                px,
                py,
                pz,
                cy,
                self.scale[i],
                row_a,
                row_b,
                blend_w,
                self.fx_dissolve[i],
                self.fx_frozen[i],
                self.fx_char[i],
                self.hit_t[i],
                slope_x,
                slope_z,
                sy,
                1.0,
            ];

            let dx = px - focus_x;
            let dz = pz - focus_z;
            let d2 = dx * dx + dz * dz;
            let kind = &mut self.kinds[kid];
            let mut use_far = false;
            if kind.far_enabled {
                if d2 >= far_end_sq {
                    use_far = true;
                } else if d2 > far_start_sq {
                    let t = ((d2.sqrt() - far_start) * inv_far_span).clamp(0.0, 1.0);
                    let smooth = t * t * (3.0 - 2.0 * t);
                    let h = ((self.enemy_id[i].wrapping_mul(2654435761) >> 8) as f32) * (1.0 / 16777216.0);
                    use_far = h < smooth;
                }
            }
            if use_far {
                kind.push_far(&inst);
            } else {
                kind.push_mid(&inst);
            }
            self.out_flags[i] |= OUT_PACKED;
        }

        max_drift
    }
}
