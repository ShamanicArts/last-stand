// The Thornwood's floor, grass and light under the Rust engine: `world/forestNodes.ts`'s nodes as WGSL for the
// engine's hooks: the moss tinted over the floor (its pebbles and leaves stood up out of the soil:
// looks/relief.ts), the grass's tufts swaying in the wind, the shafts of light.
import { ClampToEdgeWrapping, DataTexture, LinearFilter, NoColorSpace, RGBAFormat, type Color } from '../api/index.ts';
import type { Sway } from '../../world/forestNodes';
import type { FloorRelief } from '../../core/parallax';
import { movedByNumbers, rustShader, type RustLook, type RustShader } from '../custom';
import { sampleNoiseTable } from './noiseTable';
import { RELIEF, reliefNumbers } from './relief';

const MOSS_SPAN = 112;
const MOSS_SIDE = 512;
let forestMossTex: DataTexture | null = null;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Static Thornwood moss map (512x512 RGBA8 = 1 MB covering [-56, +56] m):
 *  R = moss blend weight (smoothstep(0.4, 0.7, 3-octave patches) * 0.75), G = fine moss tint brightness / 1.3.
 *  Uses the shared deterministic `noiseTable` lattice (`sampleNoiseTable`) instead of 16 GPU fract(sin(...)) calls. */
function forestMossMap(): DataTexture {
  if (forestMossTex) return forestMossTex;
  const data = new Uint8Array(MOSS_SIDE * MOSS_SIDE * 4);
  for (let row = 0; row < MOSS_SIDE; row++) {
    const wz = ((row + 0.5) / MOSS_SIDE - 0.5) * MOSS_SPAN;
    for (let col = 0; col < MOSS_SIDE; col++) {
      const wx = ((col + 0.5) / MOSS_SIDE - 0.5) * MOSS_SPAN;
      const patches = sampleNoiseTable(wx * 0.11, wz * 0.11, 0) * 0.6
        + sampleNoiseTable(wx * 0.37 + 7.0, wz * 0.37 + 7.0, 0) * 0.3
        + sampleNoiseTable(wx * 1.3, wz * 1.3, 0) * 0.1;
      const moss = smoothstep(0.4, 0.7, patches) * 0.75;
      const fine = (sampleNoiseTable(wx * 3.1, wz * 3.1, 0) * 0.6 + 0.7) / 1.3;
      const at = (row * MOSS_SIDE + col) * 4;
      data[at] = Math.round(moss * 255);
      data[at + 1] = Math.round(fine * 255);
      data[at + 3] = 255;
    }
  }
  forestMossTex = new DataTexture(data, MOSS_SIDE, MOSS_SIDE, RGBAFormat);
  forestMossTex.colorSpace = NoColorSpace;
  forestMossTex.minFilter = forestMossTex.magFilter = LinearFilter;
  forestMossTex.wrapS = forestMossTex.wrapT = ClampToEdgeWrapping;
  forestMossTex.generateMipmaps = false;
  forestMossTex.needsUpdate = true;
  return forestMossTex;
}

const MOSS_NOISE = /* wgsl */ `
fn moss_hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn moss_noise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(moss_hash(i), moss_hash(i + vec2f(1.0, 0.0)), f.x),
    mix(moss_hash(i + vec2f(0.0, 1.0)), moss_hash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
`;

const MOSS: RustShader = rustShader({
  name: 'forest-moss',
  hooks: RELIEF + /* wgsl */ `
fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  relief_at(s, in, m.c[0]);
  let moss = textureSampleLevel(t_extra0, samp, in.world.xz / ${MOSS_SPAN.toFixed(1)} + 0.5, 0.0);
  if (moss.r > 0.001) {
    let tint = vec3f(0.045, 0.09, 0.025) * (moss.g * 1.3);
    (*s).base = vec4f(mix((*s).base.rgb, tint, moss.r), (*s).base.a);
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

const SHAFTS: RustShader = rustShader({
  name: 'forest-shafts',
  hooks: MOSS_NOISE + /* wgsl */ `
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
  maps: [forestMossMap()],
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
