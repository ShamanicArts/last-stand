// GPU pose-banked swarm look (Warmap pose_bank architecture adapted for Bulwark's RustLook):
// Skins all material slots of a foe kind in ONE instanced draw call directly in vertex_hook from a
// Dual-Quaternion pose bank packed into `bones[(*v).list + ...]` with Warmap-style sign-matched 2-row
// blending, analytic ground-slope foot conformity, per-slot material palette (base, emissive, rim, nearGlow)
// in m.c[1..45], and full kit surface effects (dissolve, frost, char, hit flash, rim, near-glow).
import type { LitMaterial } from '../api/index.ts';
import { NEAR_GLOW } from '../../core/materials';
import { rustLook, rustShader, type RustLook, type RustShader } from '../custom';

export const SWARM_MAX_SLOTS = 15;

const SWARM_SHADER: RustShader = rustShader({
  name: 'swarm-kit',
  hooks: /* wgsl */ `
fn swarm_hash(start: vec3f) -> f32 {
  var p = fract(start * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
fn swarm_noise3(x: vec3f) -> f32 {
  let i = floor(x);
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(swarm_hash(i), swarm_hash(i + vec3f(1.0, 0.0, 0.0)), f.x),
      mix(swarm_hash(i + vec3f(0.0, 1.0, 0.0)), swarm_hash(i + vec3f(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(swarm_hash(i + vec3f(0.0, 0.0, 1.0)), swarm_hash(i + vec3f(1.0, 0.0, 1.0)), f.x),
      mix(swarm_hash(i + vec3f(0.0, 1.0, 1.0)), swarm_hash(i + vec3f(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}

fn swarm_load_dq(list: u32, row: u32, stride: u32, bone: u32) -> mat2x4<f32> {
  let idx = row * stride + bone;
  let packed = bones[list + (idx >> 1u)];
  let odd = (idx & 1u) != 0u;
  return mat2x4<f32>(select(packed[0], packed[2], odd), select(packed[1], packed[3], odd));
}

fn swarm_blend_row(list: u32, rowA: u32, rowB: u32, w: f32, stride: u32, bone: u32) -> mat2x4<f32> {
  let a = swarm_load_dq(list, rowA, stride, bone);
  let b = swarm_load_dq(list, rowB, stride, bone);
  // Sign-matched rotation blending (Warmap pose_bank POSE_PASS) prevents long-arc flips.
  let s = select(1.0, -1.0, dot(a[0], b[0]) < 0.0);
  return mat2x4<f32>(mix(a[0], b[0] * s, w), mix(a[1], b[1] * s, w));
}

fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {
  let list = (*v).list;
  let bankRows = u32(m.c[0].x + 0.5);
  let stride = u32(m.c[0].y + 0.5);
  let inst = bones[list + bankRows + instance];

  let pos = inst[0].xyz;
  let cy = inst[0].w;
  let scale = inst[1].x;
  let rowA = u32(inst[1].y + 0.5);
  let rowB = u32(inst[1].z + 0.5);
  let blendW = inst[1].w;
  let slope = inst[3].xy;
  let sy = inst[3].z;

  // 2-bone indices and normalized weights packed into vertex color (material.vertexColors = false).
  let skin = (*v).color;
  let b0 = u32(skin.x + 0.5);
  let b1 = u32(skin.y + 0.5);
  let w0 = skin.z;
  let w1 = skin.w;

  let dq0 = swarm_blend_row(list, rowA, rowB, blendW, stride, b0);
  var qr = dq0[0] * w0;
  var qd = dq0[1] * w0;
  if (w1 > 0.001) {
    let dq1 = swarm_blend_row(list, rowA, rowB, blendW, stride, b1);
    let s1 = select(1.0, -1.0, dot(dq0[0], dq1[0]) < 0.0);
    qr += dq1[0] * (s1 * w1);
    qd += dq1[1] * (s1 * w1);
  }
  let invLen = inverseSqrt(max(dot(qr, qr), 1e-12));
  qr *= invLen;
  qd *= invLen;

  let p = (*v).rest;
  let n = (*v).rest_normal;
  let qv = qr.xyz;
  let qw = qr.w;
  let sn = n + 2.0 * cross(qv, cross(qv, n) + qw * n);
  let sp = p + 2.0 * cross(qv, cross(qv, p) + qw * p) + 2.0 * (qw * qd.xyz - qd.w * qv + cross(qv, qd.xyz));

  let rx = (sp.x * cy + sp.z * sy) * scale;
  let rz = (-sp.x * sy + sp.z * cy) * scale;
  let ry = sp.y * scale;
  // Analytic ground-slope foot conformity: feet track local terrain grade while torso stays upright.
  let footWeight = smoothstep(0.75, 0.0, p.y);
  let slopeShift = (slope.x * rx + slope.y * rz) * footWeight;

  (*v).position = vec3f(pos.x + rx, pos.y + ry + slopeShift, pos.z + rz);
  (*v).normal = normalize(vec3f(sn.x * cy + sn.z * sy, sn.y, -sn.x * sy + sn.z * cy));
  (*v).c0 = vec4f(p, (*v).uv.x);
  (*v).c1 = inst[3];
  (*v).c2 = inst[2];
}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  let dissolve = in.c2.x;
  let frozen = in.c2.y;
  let char = in.c2.z;
  let hit = in.c2.w;
  let at = in.c0.xyz;
  var dn = 0.0;
  if (max(dissolve, char) > 0.0) { dn = swarm_noise3(at * 7.0) * 0.65 + swarm_noise3(at * 19.0) * 0.35; }
  if (dissolve > 0.0 && dn < dissolve) { return false; }

  let slot = min(u32(in.c0.w + 0.5), ${SWARM_MAX_SLOTS - 1}u);
  let pal0 = m.c[1u + slot * 3u];
  let pal1 = m.c[2u + slot * 3u];
  let pal2 = m.c[3u + slot * 3u];
  let frost = mix(pal0.rgb, vec3f(0.55, 0.8, 1.0), frozen * 0.75);
  (*s).base = vec4f(mix(frost, vec3f(0.045, 0.035, 0.03), char * 0.9), 1.0);
  (*s).roughness = pal0.w;
  (*s).metalness = pal1.w;

  var edge = 0.0;
  if (dissolve > 0.0) { edge = 1.0 - smoothstep(dissolve, dissolve + 0.09, dn); }
  let facing = clamp(dot((*s).normal, normalize(g.cam_pos.xyz - in.world)), 0.0, 1.0);
  let near = clamp(pow(in.depth / ${NEAR_GLOW.ref.toFixed(1)}, ${NEAR_GLOW.pow.toFixed(2)}), ${NEAR_GLOW.min.toFixed(2)}, 1.0);
  let glowScale = in.c1.w;
  (*s).emissive = (pal1.rgb * glowScale * mix(1.0, near, pal2.w) + pal2.rgb * pow(1.0 - facing, 3.0)
      + vec3f(0.49, 1.0, 0.82) * edge * 3.0 + vec3f(0.25, 0.55, 0.9) * frozen * 0.35) * (1.0 - 0.7 * char)
    + vec3f(1.0, 0.32, 0.06) * char * smoothstep(0.6, 0.78, dn) * 1.6 * near
    + vec3f(1.0, 0.9, 0.85) * hit * 0.45 * near;
  return true;
}
`,
});

export interface SwarmPaletteEntry {
  baseR: number;
  baseG: number;
  baseB: number;
  roughness: number;
  emissiveR: number;
  emissiveG: number;
  emissiveB: number;
  metalness: number;
  rimR: number;
  rimG: number;
  rimB: number;
  nearGlow: number;
}

export interface SwarmLookConfig {
  bankMatRows: number;
  boneStride: number;
  palette: readonly SwarmPaletteEntry[];
  paletteVersion: () => number;
  list: () => Float32Array;
}

/** Attaches the single-draw GPU pose-banked swarm look (only re-describes if a deferred PBR map mean arrives). */
export function attachSwarmLook(material: LitMaterial, cfg: SwarmLookConfig): RustLook {
  const numbersUsed = 4 + Math.min(cfg.palette.length, SWARM_MAX_SLOTS) * 12;
  let lastVersion = cfg.paletteVersion();
  const look: RustLook = {
    shader: SWARM_SHADER,
    casts: false,
    static: true,
    numbersUsed,
    moved() {
      const v = cfg.paletteVersion();
      if (v === lastVersion) return false;
      lastVersion = v;
      return true;
    },
    numbers(out) {
      out[0] = cfg.bankMatRows;
      out[1] = cfg.boneStride;
      out[2] = 0;
      out[3] = 0;
      const n = Math.min(cfg.palette.length, SWARM_MAX_SLOTS);
      for (let i = 0; i < n; i++) {
        const p = cfg.palette[i];
        const at = 4 + i * 12;
        out[at] = p.baseR;
        out[at + 1] = p.baseG;
        out[at + 2] = p.baseB;
        out[at + 3] = p.roughness;
        out[at + 4] = p.emissiveR;
        out[at + 5] = p.emissiveG;
        out[at + 6] = p.emissiveB;
        out[at + 7] = p.metalness;
        out[at + 8] = p.rimR;
        out[at + 9] = p.rimG;
        out[at + 10] = p.rimB;
        out[at + 11] = p.nearGlow;
      }
    },
    list: cfg.list,
  };
  rustLook(material, look);
  return look;
}
