// The Thornwood's floor, grass and light under the Rust engine: `world/forestNodes.ts`'s nodes as WGSL for the
// engine's hooks: the moss tinted over the floor (its pebbles and leaves stood up out of the soil:
// looks/relief.ts), the grass's tufts swaying in the wind, the shafts of light.
import type { Color } from '../api/index.ts';
import type { Sway } from '../../world/forestNodes';
import type { FloorRelief } from '../../core/parallax';
import { movedByNumbers, rustShader, type RustLook, type RustShader } from '../custom';
import { noiseTable, noiseWgsl } from './noiseTable';
import { RELIEF, reliefNumbers } from './relief';

const MOSS: RustShader = rustShader({
  name: 'forest-moss',
  // (the moss's value noise read from the noise table's blue, a gather a value where its shader made four
  // `fract(sin(...))` hashes, 16 a pixel of the floor: the table holds those hashes' own lattice, so the patches
  // lie where they lay. #1238 first baked the whole moss into a map of its own, 1 MB: another pattern (the
  // formula in 64-bit floats), its fine tint blurred in 22 cm texels, held to its edge past 56 m)
  hooks: noiseWgsl('moss_table', 't_extra0') + RELIEF + /* wgsl */ `
fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  relief_at(s, in, m.c[0]);
  let xz = in.world.xz;
  let patches = moss_table_b(xz * 0.11) * 0.6 + moss_table_b(xz * 0.37 + 7.0) * 0.3 + moss_table_b(xz * 1.3) * 0.1;
  let moss = smoothstep(0.4, 0.7, patches);
  // (the tint's own noise read only where there's moss to tint: a gather takes no gradients, so the branch
  // leaves it out)
  if (moss > 0.0) {
    let tint = vec3f(0.045, 0.09, 0.025) * (moss_table_b(xz * 3.1) * 0.6 + 0.7);
    (*s).base = vec4f(mix((*s).base.rgb, tint, moss * 0.75), (*s).base.a);
  }
  return true;
}
`,
});

const GRASS: RustShader = rustShader({
  name: 'forest-grass',
  hooks: /* wgsl */ `
fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {
  // (each tuft out of step with its neighbours by where it stands)
  let tuft_at = (*v).origin.xz;
  let time = g.cam_pos.w;
  let rate = m.c[0].x;
  let height = (*v).position.y;
  let bend = height * height * 4.0;
  let gust = sin(time * rate + tuft_at.x * 0.35 + tuft_at.y * 0.22) * 0.75
    + sin(time * rate * 2.3 + tuft_at.x * 0.9 - tuft_at.y * 0.6) * 0.25;
  let push = vec2f(0.8, 0.6) * (gust * m.c[0].y * bend);
  (*v).position += vec3f(push.x, 0.0, push.y);
}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool { return true; }
`,
});

/** the value noise the shafts' dust drifts by, hashed in the shader (the moss's was this too, till it read the
 *  noise table: the shafts are a few pixels' worth, and their noise moves with the clock) */
const DUST_NOISE = /* wgsl */ `
fn moss_hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn moss_noise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(moss_hash(i), moss_hash(i + vec2f(1.0, 0.0)), f.x),
    mix(moss_hash(i + vec2f(0.0, 1.0)), moss_hash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
`;

const SHAFTS: RustShader = rustShader({
  name: 'forest-shafts',
  hooks: DUST_NOISE + /* wgsl */ `
fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  // brightest along a shaft's axis as seen from the camera, faded in below the canopy and out at the ground
  let facing = abs(dot(normalize(in.normal), normalize(g.cam_pos.xyz - in.world)));
  let along = smoothstep(0.0, 0.08, in.uv.y) * (1.0 - smoothstep(0.55, 1.0, in.uv.y));
  let dust = moss_noise(vec2f(in.uv.x * 6.0, in.uv.y * 14.0 - g.cam_pos.w * 0.15)) * 0.35 + 0.65;
  (*s).base = vec4f(m.c[1].rgb * (pow(facing, 4.0) * along * dust), 1.0);
  (*s).fog = 0.0;
  return true;
}
`,
});

/** The floor's moss, over the material's own colour. */
export const mossLook = (relief: FloorRelief): RustLook => movedByNumbers({
  shader: MOSS,
  casts: true,
  maps: [noiseTable()],
  numbersUsed: 4,
  numbers(out) { reliefNumbers(out, 0, relief); },
});

/** The grass in the wind (`windInGrass`'s numbers); the engine's own clock is the game's. */
export const grassWindLook = ({ rate, reach }: Sway): RustLook => ({
  shader: GRASS,
  static: true,
  numbersUsed: 2,
  numbers(out) { out[0] = rate; out[1] = reach; },
});

/** The shafts of light, driven directly by the engine's frame time (`g.cam_pos.w`). */
export const shaftsLook = (_time: { value: number }, color: Color): RustLook => ({
  shader: SHAFTS,
  static: true,
  numbersUsed: 8,
  numbers(out) { color.toArray(out, 4); },
});
