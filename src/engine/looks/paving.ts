// The village's paving under the Rust engine: once three's node material (`unrepeatedNodes`, gone with three, #973),
// as WGSL for the engine's surface hook. Every map is read twice, shifted by one of six offsets and the next as a slow
// noise over the world picks them, and blended over a narrow band; broad patches of shade and stain lie over it.
// With the maps read as they repeat, the square's stones came round every metre and a half in rows (from play, "too
// obvious texture pieces (tiling is visible)", #819).
import { ClampToEdgeWrapping, DataTexture, LinearFilter, NoColorSpace, RGBAFormat } from '../api/index.ts';
import { rustShader, type RustLook, type RustShader } from '../custom';
import { noiseTable, noiseWgsl, sampleNoiseTable } from './noiseTable';

/** Static village paving variation map (512x512 RGBA8 = 1 MB covering [-56, +56] m):
 *  RGB = combined 3-octave broad shade * stain tint divided by 1.25, replacing 4 textureGather fetches per pixel. */
const PAVING_SPAN = 112;
const PAVING_SIDE = 512;
const PAVING_SCALE = 1.25;
let pavingTintTex: DataTexture | null = null;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function pavingTintMap(): DataTexture {
  if (pavingTintTex) return pavingTintTex;
  const data = new Uint8Array(PAVING_SIDE * PAVING_SIDE * 4);
  for (let row = 0; row < PAVING_SIDE; row++) {
    const wz = ((row + 0.5) / PAVING_SIDE - 0.5) * PAVING_SPAN;
    for (let col = 0; col < PAVING_SIDE; col++) {
      const wx = ((col + 0.5) / PAVING_SIDE - 0.5) * PAVING_SPAN;
      const broad = sampleNoiseTable(wx * 0.11, wz * 0.11, 0) * 0.55
        + sampleNoiseTable(wx * 0.37 + 4.0, wz * 0.37 + 4.0, 0) * 0.3
        + sampleNoiseTable(wx * 1.3 + 9.0, wz * 1.3 + 9.0, 0) * 0.15;
      const stained = smoothstep(0.55, 0.85, sampleNoiseTable(wx * 0.21 + 17.0, wz * 0.21 + 17.0, 0));
      const shade = 0.72 + (1.18 - 0.72) * broad;
      const s = stained * 0.6;
      const at = (row * PAVING_SIDE + col) * 4;
      data[at] = Math.min(255, Math.round((shade * (1 - s + 0.78 * s) / PAVING_SCALE) * 255));
      data[at + 1] = Math.min(255, Math.round((shade * (1 - s + 0.74 * s) / PAVING_SCALE) * 255));
      data[at + 2] = Math.min(255, Math.round((shade * (1 - s + 0.66 * s) / PAVING_SCALE) * 255));
      data[at + 3] = 255;
    }
  }
  pavingTintTex = new DataTexture(data, PAVING_SIDE, PAVING_SIDE, RGBAFormat);
  pavingTintTex.colorSpace = NoColorSpace;
  pavingTintTex.minFilter = pavingTintTex.magFilter = LinearFilter;
  pavingTintTex.wrapS = pavingTintTex.wrapT = ClampToEdgeWrapping;
  pavingTintTex.generateMipmaps = false;
  pavingTintTex.needsUpdate = true;
  return pavingTintTex;
}

const PAVING: RustShader = rustShader({
  name: 'paving-unrepeated',
  hooks: /* wgsl */ `
${noiseWgsl('ground_noise', 't_extra0')}
// (the table's red: the paving's hash, noiseTable.ts)
fn pave_noise(p: vec2f) -> f32 { return ground_noise_r(p); }

fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  let xz = in.world.xz;
  let pick = pave_noise(xz * 0.12) * 6.0;
  let k = floor(pick);
  let fpick = fract(pick);
  let between = smoothstep(0.35, 0.65, fpick);
  let dx = dpdx(in.uv);
  let dy = dpdy(in.uv);
  // 70% of paving pixels lie outside the [0.35, 0.65] blend seam (~8 m coherent patches): sample once instead of twice.
  let single = between <= 0.0 || between >= 1.0;
  let a = sin(vec2f(3.0, 7.0) * (k + select(0.0, 1.0, between >= 1.0)));
  let b = sin(vec2f(3.0, 7.0) * (k + 1.0));
  var stone: vec4f;
  if (single) {
    stone = textureSampleGrad(t_base, samp, in.uv + a, dx, dy);
  } else {
    stone = mix(textureSampleGrad(t_base, samp, in.uv + a, dx, dy), textureSampleGrad(t_base, samp, in.uv + b, dx, dy), between);
  }
  // (the barest level, the level's fraction in shelter_lit.z: its stones unrepeated still, their broad shade
  // by the noise that picks them and no stains)
  if (fract(g.shelter_lit.z) > 0.1) {
    (*s).base = vec4f(stone.rgb * m.base.rgb * in.color.rgb * mix(0.8, 1.1, fpick), (*s).base.a);
    return true;
  }
  // Static 3-octave broad shade + stain tint baked into t_extra1 (1 sample instead of 4 textureGather calls).
  let tint = textureSampleLevel(t_extra1, samp, xz / ${PAVING_SPAN.toFixed(1)} + 0.5, 0.0).rgb * ${PAVING_SCALE.toFixed(2)};
  (*s).base = vec4f(stone.rgb * m.base.rgb * in.color.rgb * tint, (*s).base.a);
  // (the plain levels read no surface map, as the engine's own reads: Low and Very low)
  if (g.shelter_lit.z > 1.5) { return true; }
  if (m.flags.w % 2.0 > 0.5) {
    var rough: vec4f;
    if (single) {
      rough = textureSampleGrad(t_orm, samp, in.uv + a, dx, dy);
    } else {
      rough = mix(textureSampleGrad(t_orm, samp, in.uv + a, dx, dy), textureSampleGrad(t_orm, samp, in.uv + b, dx, dy), between);
    }
    (*s).roughness = m.params.x * rough.g;
  }
  if (m.flags.z > 0.5) {
    var bent: vec4f;
    if (single) {
      bent = textureSampleGrad(t_normal, samp, in.uv + a, dx, dy);
    } else {
      bent = mix(textureSampleGrad(t_normal, samp, in.uv + a, dx, dy), textureSampleGrad(t_normal, samp, in.uv + b, dx, dy), between);
    }
    (*s).normal = mapped_normal(normalize(in.normal), in.world, in.uv, bent.xyz);
  }
  return true;
}
`,
});

/** The paving's look: its maps read unrepeated, its vertices where its mesh has them. */
export const pavingLook = (): RustLook => ({
  shader: PAVING, maps: [noiseTable(), pavingTintMap()], casts: true, static: true, numbersUsed: 0, numbers() {},
});
