// The ground's value noise read from a table: the village's paving and meadow made their noise of `fract(sin(...))`
// hashes, four a value, 32 a pixel of the sward and 20 of the paving, a phone's lit pass paying each in full (the
// S25 at Very low, SBW3-8M8S: the paving 1.57 ms and the sward 1.51 of a 22 ms frame). Here both hashes are worked
// out once for a 256 by 256 lattice, red the paving's and the blades' (127.1, 311.7), green the meadow's mask's
// (269.5, 183.3), and a value is one gather of its four corners, eased between them as before.
// Its pattern repeats every 256 cells (42 m at the sward's finest, 6.1 a metre), and its corners are a GPU's own
// rounding of the same formula no longer: the same on every device.
// Blue is the Thornwood's moss's lattice (looks/forest.ts): the first hash again, worked out in 32-bit floats as
// its shader worked it out, for the cells from -128 to 127 each way, so the moss lies where it lay.
import { DataTexture, RepeatWrapping, RGBAFormat } from '../api/index.ts';

/** cells a side of the table, which the noise repeats after */
const SIDE = 256;

const hashOf = (x: number, y: number, a: number, b: number): number => {
  const s = Math.sin(x * a + y * b) * 43758.5453;
  return s - Math.floor(s);
};

/** a number as the nearest 32-bit float, a GPU's own */
const f32 = Math.fround;

/** a number as the 32-bit float next to it toward zero, where it isn't one itself */
function f32TowardZero(value: number): number {
  cut[0] = value;
  if (Math.abs(cut[0]) > Math.abs(value)) cutBits[0] -= 1;
  return cut[0];
}
const cut = new Float32Array(1);
const cutBits = new Uint32Array(cut.buffer);

/**
 * `fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453)` at the whole cell (`x`, `y`), in 32-bit floats as a GPU
 * works it out. In 64-bit floats the same formula is another pattern altogether: the sum fed to the sine is in the
 * hundreds to the ten thousands, where a 32-bit float's last place is thousandths of a radian, which the 43758 then
 * multiplies into a different number. A GPU's sine counts that sum in turns first, in a 32-bit float again, and
 * takes the sine of the part of a turn left: this is that, fitted to what an RTX 4070 Ti gives for these cells
 * (three in four its very hash; the rest differ by the turns' last place, and each GPU's sine has its own). So the
 * Thornwood's moss, hashed so in its shader till #1238, keeps most of its patches where they were on such a GPU,
 * and is one pattern on every device from here on.
 */
function hashAsFloats(x: number, y: number): number {
  const dot = f32(f32(x * f32(127.1)) + f32(y * f32(311.7)));
  const turns = f32TowardZero(dot * f32(1 / (2 * Math.PI)));
  const part = turns - Math.floor(turns);
  const scaled = f32(f32(Math.sin(part * 2 * Math.PI)) * f32(43758.5453));
  return scaled - Math.floor(scaled);
}

/** a table's index as the cell it holds for the moss: 0 to 127 themselves, 128 to 255 the cells from -128 to -1,
 *  which the repeat brings a negative cell's read to */
const signedCell = (index: number): number => index < SIDE / 2 ? index : index - SIDE;

let table: DataTexture | null = null;
let tableBytes: Uint8Array | null = null;

/** Build or return the raw 256x256 RGBA hash lattice bytes (R: paving/blades, G: meadow mask, B: the moss). */
function noiseBytes(): Uint8Array {
  if (tableBytes) return tableBytes;
  const data = new Uint8Array(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const at = (y * SIDE + x) * 4;
      data[at] = Math.round(hashOf(x, y, 127.1, 311.7) * 255);
      data[at + 1] = Math.round(hashOf(x, y, 269.5, 183.3) * 255);
      data[at + 2] = Math.round(hashAsFloats(signedCell(x), signedCell(y)) * 255);
      data[at + 3] = 255;
    }
  }
  tableBytes = data;
  return data;
}

/** CPU evaluator matching `noiseWgsl`'s `_r`/`_g` gather+smoothstep lattice to the byte, for static ground bakes. */
export function sampleNoiseTable(x: number, y: number, channel: 0 | 1): number {
  const bytes = noiseBytes();
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = ix & (SIDE - 1);
  const y0 = iy & (SIDE - 1);
  const x1 = (x0 + 1) & (SIDE - 1);
  const y1 = (y0 + 1) & (SIDE - 1);
  const c00 = bytes[(y0 * SIDE + x0) * 4 + channel] / 255;
  const c10 = bytes[(y0 * SIDE + x1) * 4 + channel] / 255;
  const c01 = bytes[(y1 * SIDE + x0) * 4 + channel] / 255;
  const c11 = bytes[(y1 * SIDE + x1) * 4 + channel] / 255;
  const a = c00 + (c10 - c00) * fx;
  const b = c01 + (c11 - c01) * fx;
  return a + (b - a) * fy;
}

/** The table (64 thousand cells, 256 KB as bytes on the GPU), made the first time it's asked for. */
export function noiseTable(): DataTexture {
  if (table) return table;
  table = new DataTexture(noiseBytes(), SIDE, SIDE, RGBAFormat);
  table.wrapS = table.wrapT = RepeatWrapping;
  table.needsUpdate = true;
  return table;
}

/** WGSL: `<name>_r(p)`, `<name>_g(p)` and `<name>_b(p)`, the value noise at `p` of the table's red (the paving's
 *  and the blades' hash), green (the mask's) and blue (the moss's), from the table bound as `map`. One gather a
 *  value brings its four corners as they are, blended here in full precision: the sampler's own blend weighs them
 *  in 256ths, steps the paving's choice between its stones' offsets would show. */
export const noiseWgsl = (name: string, map: string): string => /* wgsl */ `
fn ${name}_mix(c: vec4f, p: vec2f) -> f32 {
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  // (a gather's corners: w at i, z at i + x, x at i + y, y at i + x + y)
  return mix(mix(c.w, c.z, f.x), mix(c.x, c.y, f.x), f.y);
}
fn ${name}_r(p: vec2f) -> f32 {
  return ${name}_mix(textureGather(0, ${map}, samp, (floor(p) + 1.0) / ${SIDE.toFixed(1)}), p);
}
fn ${name}_g(p: vec2f) -> f32 {
  return ${name}_mix(textureGather(1, ${map}, samp, (floor(p) + 1.0) / ${SIDE.toFixed(1)}), p);
}
fn ${name}_b(p: vec2f) -> f32 {
  return ${name}_mix(textureGather(2, ${map}, samp, (floor(p) + 1.0) / ${SIDE.toFixed(1)}), p);
}
`;
