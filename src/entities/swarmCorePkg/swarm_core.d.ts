/* tslint:disable */
/* eslint-disable */

export class SwarmCore {
    free(): void;
    [Symbol.dispose](): void;
    alloc_slot(): number;
    capacity(): number;
    clear(): void;
    configure_relief(n: number, half: number, cell: number, has_dais: boolean, dais_half: number, dais_height: number, step_height: number, step_edge: number): void;
    ensure_cap(need: number): number;
    ensure_flow(n: number, cell: number, half: number): void;
    ensure_obstacles(n: number): void;
    featured_count(): number;
    /**
     * O(1) swap-remove of `slot`. Returns the `enemy_id` of the slot that was moved into `slot`
     * (or `0` if `slot` was the last element).
     */
    free_slot(slot: number): number;
    kind_far_count(kind_id: number): number;
    kind_far_ptr(kind_id: number): number;
    kind_mid_count(kind_id: number): number;
    kind_mid_ptr(kind_id: number): number;
    kind_reset_counts(): void;
    kind_set_far_enabled(kind_id: number, enabled: boolean): void;
    len(): number;
    constructor();
    ptr_action_kind(): number;
    ptr_attack_t(): number;
    ptr_cull_r(): number;
    ptr_des_x(): number;
    ptr_des_z(): number;
    ptr_enemy_id(): number;
    ptr_featured_ids(): number;
    ptr_flags(): number;
    ptr_flow_dx(): number;
    ptr_flow_dz(): number;
    ptr_frozen_at(): number;
    ptr_frustum(): number;
    ptr_fx_char(): number;
    ptr_fx_dissolve(): number;
    ptr_fx_frozen(): number;
    ptr_gait(): number;
    ptr_height(): number;
    ptr_hit_t(): number;
    ptr_kind_id(): number;
    ptr_knock_x(): number;
    ptr_knock_z(): number;
    ptr_mass(): number;
    ptr_obs_flags(): number;
    ptr_obs_r(): number;
    ptr_obs_x(): number;
    ptr_obs_z(): number;
    ptr_out_flags(): number;
    ptr_phase(): number;
    ptr_pos_x(): number;
    ptr_pos_z(): number;
    ptr_radius(): number;
    ptr_relief_heights(): number;
    ptr_relief_slope_x(): number;
    ptr_relief_slope_z(): number;
    ptr_scale(): number;
    ptr_speed(): number;
    ptr_swarm_y(): number;
    ptr_target_yaw(): number;
    ptr_turn_rate(): number;
    ptr_vel_x(): number;
    ptr_vel_z(): number;
    ptr_yaw(): number;
    /**
     * Appends one custom swarm instance (e.g., a live-rigged foe that dropped back or a dying foe)
     * into `kind_id`'s mid/far GPU buffer in WASM linear memory so zero-copy reads cover 100% of swarm draws.
     */
    push_kind_instance(kind_id: number, use_far: boolean, x: number, y: number, z: number, yaw: number, scale: number, row_a: number, row_b: number, blend_w: number, dissolve: number, frozen: number, char_v: number, hit: number, slope_x: number, slope_z: number): void;
    rebuild_obstacle_grid(): void;
    register_kind(bank_floats: number): number;
    /**
     * Fused per-frame swarm step:
     * 1. Flow-field steering + velocity/knockback integration + yaw turn + stride phase + O(1) gridded obstacles/wall
     * 2. Contiguous CSR spatial-hash pairwise separation
     * 3. Terrain height damping + 6-plane frustum culling + top-K featured live rig selection (0.72 d^2 hysteresis)
     * 4. Direct zero-copy 16-float GPU instance packing into per-kind mid/far buffers
     */
    step_and_pack(dt: number, time: number, wall_radius: number, wall_sides: number, sep_passes: number, max_neighbors: number, accel: number, knock_decay: number, focus_x: number, focus_z: number, target_live: number, far_start: number, far_end: number, target_x: number, target_z: number, has_target: boolean): number;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_swarmcore_free: (a: number, b: number) => void;
    readonly swarmcore_alloc_slot: (a: number) => number;
    readonly swarmcore_capacity: (a: number) => number;
    readonly swarmcore_clear: (a: number) => void;
    readonly swarmcore_configure_relief: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly swarmcore_ensure_cap: (a: number, b: number) => number;
    readonly swarmcore_ensure_flow: (a: number, b: number, c: number, d: number) => void;
    readonly swarmcore_ensure_obstacles: (a: number, b: number) => void;
    readonly swarmcore_featured_count: (a: number) => number;
    readonly swarmcore_free_slot: (a: number, b: number) => number;
    readonly swarmcore_kind_far_count: (a: number, b: number) => number;
    readonly swarmcore_kind_far_ptr: (a: number, b: number) => number;
    readonly swarmcore_kind_mid_count: (a: number, b: number) => number;
    readonly swarmcore_kind_mid_ptr: (a: number, b: number) => number;
    readonly swarmcore_kind_reset_counts: (a: number) => void;
    readonly swarmcore_kind_set_far_enabled: (a: number, b: number, c: number) => void;
    readonly swarmcore_len: (a: number) => number;
    readonly swarmcore_new: () => number;
    readonly swarmcore_ptr_action_kind: (a: number) => number;
    readonly swarmcore_ptr_attack_t: (a: number) => number;
    readonly swarmcore_ptr_cull_r: (a: number) => number;
    readonly swarmcore_ptr_des_x: (a: number) => number;
    readonly swarmcore_ptr_des_z: (a: number) => number;
    readonly swarmcore_ptr_enemy_id: (a: number) => number;
    readonly swarmcore_ptr_featured_ids: (a: number) => number;
    readonly swarmcore_ptr_flags: (a: number) => number;
    readonly swarmcore_ptr_flow_dx: (a: number) => number;
    readonly swarmcore_ptr_flow_dz: (a: number) => number;
    readonly swarmcore_ptr_frozen_at: (a: number) => number;
    readonly swarmcore_ptr_frustum: (a: number) => number;
    readonly swarmcore_ptr_fx_char: (a: number) => number;
    readonly swarmcore_ptr_fx_dissolve: (a: number) => number;
    readonly swarmcore_ptr_fx_frozen: (a: number) => number;
    readonly swarmcore_ptr_gait: (a: number) => number;
    readonly swarmcore_ptr_height: (a: number) => number;
    readonly swarmcore_ptr_hit_t: (a: number) => number;
    readonly swarmcore_ptr_kind_id: (a: number) => number;
    readonly swarmcore_ptr_knock_x: (a: number) => number;
    readonly swarmcore_ptr_knock_z: (a: number) => number;
    readonly swarmcore_ptr_mass: (a: number) => number;
    readonly swarmcore_ptr_obs_flags: (a: number) => number;
    readonly swarmcore_ptr_obs_r: (a: number) => number;
    readonly swarmcore_ptr_obs_x: (a: number) => number;
    readonly swarmcore_ptr_obs_z: (a: number) => number;
    readonly swarmcore_ptr_out_flags: (a: number) => number;
    readonly swarmcore_ptr_phase: (a: number) => number;
    readonly swarmcore_ptr_pos_x: (a: number) => number;
    readonly swarmcore_ptr_pos_z: (a: number) => number;
    readonly swarmcore_ptr_radius: (a: number) => number;
    readonly swarmcore_ptr_relief_heights: (a: number) => number;
    readonly swarmcore_ptr_relief_slope_x: (a: number) => number;
    readonly swarmcore_ptr_relief_slope_z: (a: number) => number;
    readonly swarmcore_ptr_scale: (a: number) => number;
    readonly swarmcore_ptr_speed: (a: number) => number;
    readonly swarmcore_ptr_swarm_y: (a: number) => number;
    readonly swarmcore_ptr_target_yaw: (a: number) => number;
    readonly swarmcore_ptr_turn_rate: (a: number) => number;
    readonly swarmcore_ptr_vel_x: (a: number) => number;
    readonly swarmcore_ptr_vel_z: (a: number) => number;
    readonly swarmcore_ptr_yaw: (a: number) => number;
    readonly swarmcore_push_kind_instance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number) => void;
    readonly swarmcore_rebuild_obstacle_grid: (a: number) => void;
    readonly swarmcore_register_kind: (a: number, b: number) => number;
    readonly swarmcore_step_and_pack: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number) => number;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
