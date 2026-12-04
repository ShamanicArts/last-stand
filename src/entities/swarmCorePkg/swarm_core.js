/* @ts-self-types="./swarm_core.d.ts" */

export class SwarmCore {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SwarmCoreFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_swarmcore_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    alloc_slot() {
        const ret = wasm.swarmcore_alloc_slot(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    capacity() {
        const ret = wasm.swarmcore_capacity(this.__wbg_ptr);
        return ret >>> 0;
    }
    clear() {
        wasm.swarmcore_clear(this.__wbg_ptr);
    }
    /**
     * @param {number} n
     * @param {number} half
     * @param {number} cell
     * @param {boolean} has_dais
     * @param {number} dais_half
     * @param {number} dais_height
     * @param {number} step_height
     * @param {number} step_edge
     */
    configure_relief(n, half, cell, has_dais, dais_half, dais_height, step_height, step_edge) {
        wasm.swarmcore_configure_relief(this.__wbg_ptr, n, half, cell, has_dais, dais_half, dais_height, step_height, step_edge);
    }
    /**
     * @param {number} need
     * @returns {number}
     */
    ensure_cap(need) {
        const ret = wasm.swarmcore_ensure_cap(this.__wbg_ptr, need);
        return ret >>> 0;
    }
    /**
     * @param {number} n
     * @param {number} cell
     * @param {number} half
     */
    ensure_flow(n, cell, half) {
        wasm.swarmcore_ensure_flow(this.__wbg_ptr, n, cell, half);
    }
    /**
     * @param {number} n
     */
    ensure_obstacles(n) {
        wasm.swarmcore_ensure_obstacles(this.__wbg_ptr, n);
    }
    /**
     * @returns {number}
     */
    featured_count() {
        const ret = wasm.swarmcore_featured_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * O(1) swap-remove of `slot`. Returns the `enemy_id` of the slot that was moved into `slot`
     * (or `0` if `slot` was the last element).
     * @param {number} slot
     * @returns {number}
     */
    free_slot(slot) {
        const ret = wasm.swarmcore_free_slot(this.__wbg_ptr, slot);
        return ret >>> 0;
    }
    /**
     * @param {number} kind_id
     * @returns {number}
     */
    kind_far_count(kind_id) {
        const ret = wasm.swarmcore_kind_far_count(this.__wbg_ptr, kind_id);
        return ret >>> 0;
    }
    /**
     * @param {number} kind_id
     * @returns {number}
     */
    kind_far_ptr(kind_id) {
        const ret = wasm.swarmcore_kind_far_ptr(this.__wbg_ptr, kind_id);
        return ret >>> 0;
    }
    /**
     * @param {number} kind_id
     * @returns {number}
     */
    kind_mid_count(kind_id) {
        const ret = wasm.swarmcore_kind_mid_count(this.__wbg_ptr, kind_id);
        return ret >>> 0;
    }
    /**
     * @param {number} kind_id
     * @returns {number}
     */
    kind_mid_ptr(kind_id) {
        const ret = wasm.swarmcore_kind_mid_ptr(this.__wbg_ptr, kind_id);
        return ret >>> 0;
    }
    kind_reset_counts() {
        wasm.swarmcore_kind_reset_counts(this.__wbg_ptr);
    }
    /**
     * @param {number} kind_id
     * @param {boolean} enabled
     */
    kind_set_far_enabled(kind_id, enabled) {
        wasm.swarmcore_kind_set_far_enabled(this.__wbg_ptr, kind_id, enabled);
    }
    /**
     * @returns {number}
     */
    len() {
        const ret = wasm.swarmcore_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    constructor() {
        const ret = wasm.swarmcore_new();
        this.__wbg_ptr = ret;
        SwarmCoreFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {number}
     */
    ptr_action_kind() {
        const ret = wasm.swarmcore_ptr_action_kind(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_attack_t() {
        const ret = wasm.swarmcore_ptr_attack_t(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_cull_r() {
        const ret = wasm.swarmcore_ptr_cull_r(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_des_x() {
        const ret = wasm.swarmcore_ptr_des_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_des_z() {
        const ret = wasm.swarmcore_ptr_des_z(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_enemy_id() {
        const ret = wasm.swarmcore_ptr_enemy_id(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_featured_ids() {
        const ret = wasm.swarmcore_ptr_featured_ids(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_flags() {
        const ret = wasm.swarmcore_ptr_flags(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_flow_dx() {
        const ret = wasm.swarmcore_ptr_flow_dx(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_flow_dz() {
        const ret = wasm.swarmcore_ptr_flow_dz(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_frozen_at() {
        const ret = wasm.swarmcore_ptr_frozen_at(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_frustum() {
        const ret = wasm.swarmcore_ptr_frustum(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_fx_char() {
        const ret = wasm.swarmcore_ptr_fx_char(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_fx_dissolve() {
        const ret = wasm.swarmcore_ptr_fx_dissolve(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_fx_frozen() {
        const ret = wasm.swarmcore_ptr_fx_frozen(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_gait() {
        const ret = wasm.swarmcore_ptr_gait(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_height() {
        const ret = wasm.swarmcore_ptr_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_hit_t() {
        const ret = wasm.swarmcore_ptr_hit_t(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_kind_id() {
        const ret = wasm.swarmcore_ptr_kind_id(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_knock_x() {
        const ret = wasm.swarmcore_ptr_knock_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_knock_z() {
        const ret = wasm.swarmcore_ptr_knock_z(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_mass() {
        const ret = wasm.swarmcore_ptr_mass(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_obs_flags() {
        const ret = wasm.swarmcore_ptr_obs_flags(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_obs_r() {
        const ret = wasm.swarmcore_ptr_obs_r(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_obs_x() {
        const ret = wasm.swarmcore_ptr_obs_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_obs_z() {
        const ret = wasm.swarmcore_ptr_obs_z(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_out_flags() {
        const ret = wasm.swarmcore_ptr_out_flags(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_phase() {
        const ret = wasm.swarmcore_ptr_phase(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_pos_x() {
        const ret = wasm.swarmcore_ptr_pos_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_pos_z() {
        const ret = wasm.swarmcore_ptr_pos_z(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_radius() {
        const ret = wasm.swarmcore_ptr_radius(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_relief_heights() {
        const ret = wasm.swarmcore_ptr_relief_heights(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_relief_slope_x() {
        const ret = wasm.swarmcore_ptr_relief_slope_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_relief_slope_z() {
        const ret = wasm.swarmcore_ptr_relief_slope_z(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_scale() {
        const ret = wasm.swarmcore_ptr_scale(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_speed() {
        const ret = wasm.swarmcore_ptr_speed(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_swarm_y() {
        const ret = wasm.swarmcore_ptr_swarm_y(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_target_yaw() {
        const ret = wasm.swarmcore_ptr_target_yaw(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_turn_rate() {
        const ret = wasm.swarmcore_ptr_turn_rate(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_vel_x() {
        const ret = wasm.swarmcore_ptr_vel_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_vel_z() {
        const ret = wasm.swarmcore_ptr_vel_z(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    ptr_yaw() {
        const ret = wasm.swarmcore_ptr_yaw(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Appends one custom swarm instance (e.g., a live-rigged foe that dropped back or a dying foe)
     * into `kind_id`'s mid/far GPU buffer in WASM linear memory so zero-copy reads cover 100% of swarm draws.
     * @param {number} kind_id
     * @param {boolean} use_far
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {number} yaw
     * @param {number} scale
     * @param {number} row_a
     * @param {number} row_b
     * @param {number} blend_w
     * @param {number} dissolve
     * @param {number} frozen
     * @param {number} char_v
     * @param {number} hit
     * @param {number} slope_x
     * @param {number} slope_z
     */
    push_kind_instance(kind_id, use_far, x, y, z, yaw, scale, row_a, row_b, blend_w, dissolve, frozen, char_v, hit, slope_x, slope_z) {
        wasm.swarmcore_push_kind_instance(this.__wbg_ptr, kind_id, use_far, x, y, z, yaw, scale, row_a, row_b, blend_w, dissolve, frozen, char_v, hit, slope_x, slope_z);
    }
    rebuild_obstacle_grid() {
        wasm.swarmcore_rebuild_obstacle_grid(this.__wbg_ptr);
    }
    /**
     * @param {number} bank_floats
     * @returns {number}
     */
    register_kind(bank_floats) {
        const ret = wasm.swarmcore_register_kind(this.__wbg_ptr, bank_floats);
        return ret >>> 0;
    }
    /**
     * Fused per-frame swarm step:
     * 1. Flow-field steering + velocity/knockback integration + yaw turn + stride phase + O(1) gridded obstacles/wall
     * 2. Contiguous CSR spatial-hash pairwise separation
     * 3. Terrain height damping + 6-plane frustum culling + top-K featured live rig selection (0.72 d^2 hysteresis)
     * 4. Direct zero-copy 16-float GPU instance packing into per-kind mid/far buffers
     * @param {number} dt
     * @param {number} time
     * @param {number} wall_radius
     * @param {number} wall_sides
     * @param {number} sep_passes
     * @param {number} max_neighbors
     * @param {number} accel
     * @param {number} knock_decay
     * @param {number} focus_x
     * @param {number} focus_z
     * @param {number} target_live
     * @param {number} far_start
     * @param {number} far_end
     * @param {number} target_x
     * @param {number} target_z
     * @param {boolean} has_target
     * @returns {number}
     */
    step_and_pack(dt, time, wall_radius, wall_sides, sep_passes, max_neighbors, accel, knock_decay, focus_x, focus_z, target_live, far_start, far_end, target_x, target_z, has_target) {
        const ret = wasm.swarmcore_step_and_pack(this.__wbg_ptr, dt, time, wall_radius, wall_sides, sep_passes, max_neighbors, accel, knock_decay, focus_x, focus_z, target_live, far_start, far_end, target_x, target_z, has_target);
        return ret;
    }
}
if (Symbol.dispose) SwarmCore.prototype[Symbol.dispose] = SwarmCore.prototype.free;
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_41e9ee4f547fc59a: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
    };
    return {
        __proto__: null,
        "./swarm_core_bg.js": import0,
    };
}

const SwarmCoreFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_swarmcore_free(ptr, 1));

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedUint8ArrayMemory0 = null;
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('swarm_core_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
