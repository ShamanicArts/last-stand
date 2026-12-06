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
 * multiplies into a different number. So each step is as an RTX 4070 Ti takes it, read off it for these cells: the
 * sum is x's product rounded and y's added whole (a fused multiply-add), and its sine counts the sum in turns
 * first, in a 32-bit float cut toward zero, then takes the sine of the part of a turn left. Every one of the
 * 65,536 cells comes within 0.015 of that GPU's hash, counted round the whole number: its sine's own last places
 * are what's left, which land 414 cells the other side of a whole number (`OTHER_SIDE`). So the
 * Thornwood's moss, hashed so in its shader till #1238, keeps its patches where they were on such a GPU, and is
 * one pattern on every device from here on.
 */
function hashAsFloats(x: number, y: number): number {
  const dot = f32(f32(x * f32(127.1)) + y * f32(311.7));
  const turns = f32TowardZero(dot * f32(1 / (2 * Math.PI)));
  const part = turns - Math.floor(turns);
  const scaled = f32(f32(Math.sin(part * 2 * Math.PI)) * f32(43758.5453));
  return scaled - Math.floor(scaled);
}

/** a table's index as the cell it holds for the moss: 0 to 127 themselves, 128 to 255 the cells from -128 to -1,
 *  which the repeat brings a negative cell's read to */
const signedCell = (index: number): number => index < SIDE / 2 ? index : index - SIDE;

/**
 * The table's cells (four hex digits each: `y * 256 + x`) where the RTX 4070 Ti's hash lands the other side of a
 * whole number from `hashAsFloats`: its sine's last places make 0.998 of 0.003, or the other way. The cell is
 * then a whole step out, and a patch of moss a few metres wide turned to litter under the ferns (the coarse
 * octaves read these cells too). Set right, no byte of the table is over 4 of 255 from that GPU's.
 */
const OTHER_SIDE = [
  '016602c603b005d006630668096f0a4c0b6a0d620d6b0e690e710f000f9b105e1293136b139513fc15c71637176f17dd186d1881',
  '18b11a371a481a4d1a821a921ab21ad01b391d211f4f1fb8225622972443256b275027582a1c2a6d2b4b2b542c082e022e2d2e32',
  '2f1e2f6f306d30c43106311431543334339d33af33b7346934713482349f34f1360c363b38283b143b3d3c833e523f3940164037',
  '40d041ce422c42e7430343544452453945eb45f94719479c47e94805484e4856487d48d649894a1a4af14c304c964d584d754e56',
  '4f224ff94ffd509a527d531e541c542454b554fb556f55b3561156cc57395779577f57e858375901591e596a59af59d059fd5bce',
  '5c3b5cbb5ccc5d225e205eff6015608360ea613d615a623b630163076322636e639863d463e26585661c663f666666bf689a68e0',
  '695469986ab16aee6af66b1e6b5e6b646c1c6d036d726d946d9c6de26de66fb370207066706a70b17107720572bb72e474fa7522',
  '753f756876207707775377c77a247a4b7ab57be87cbf7cc57ce67d397f037f437f498016814981b381b781fd841a8437843b84ab',
  '85de86bf86dc872f894389f98af78b4d8b5e8b988bb78bde8e1c8e3b8e6a8eaf8efb8fe2909a90a090e09108914d9266931e9364',
  '93fd94fb952e9598959c95e2964f977f981c9820986698909aa49ac19ae49b0c9b149b7b9c6a9cae9d289d689dde9df99dff9f32',
  '9f439f9c9fc3a07da201a220a22ea294a2e0a3c7a485a4c5a532a5eda703a7e2a8e0a918a981a9c7aa34ac01ac05ac4bacdcace4',
  'ae83ae89aff1aff9b04fb107b1deb328b381b3a8b46ab568b571b605b613b6e6b7acb88db8aab8fbb917b964b9d2b9e7b9ecbb11',
  'bbc7bc70bcc5bdacbdfdbe19c030c038c0c9c0eac1b0c2aec3d6c434c47dc5c3c5ecc65ac6c9c6d2c70dcac5caeacc61cc8fcd49',
  'cd51cd63cdcccdd1cfaccff6d03cd0aad17fd191d199d1e2d2ced2fed41dd56ad56bd595d693d6e4d7bbd819d9a8d9b0daaedab7',
  'db95deaae148e1b1e1b6e1bfe1c7e3dbe5c7e5e5e5f6e630e64ee67ee6b3e84fe87ae87fe893e8e1e923e936eac9eb4beb53ed95',
  'ee4fee6dee93ee9cf165f28ff297f2b4f596f5a4f5acf6b4f791f97df9cafa98fb30fc79fcc6fd50fe3aff55ff9affb0',
].join('');

/** the cells of `OTHER_SIDE`, by their index in the table */
function otherSideCells(): Set<number> {
  const cells = new Set<number>();
  for (let at = 0; at < OTHER_SIDE.length; at += 4) cells.add(parseInt(OTHER_SIDE.slice(at, at + 4), 16));
  return cells;
}

/** The moss's hash of a table cell as a byte: `hashAsFloats`, and the far end of the range where the GPU's own
 *  lands the other side of a whole number. */
function mossByte(x: number, y: number, otherSide: Set<number>): number {
  const hash = hashAsFloats(signedCell(x), signedCell(y));
  if (otherSide.has(y * SIDE + x)) return hash < 0.5 ? 255 : 0;
  return Math.round(hash * 255);
}

let table: DataTexture | null = null;
let tableBytes: Uint8Array | null = null;

/** Build or return the raw 256x256 RGBA hash lattice bytes (R: paving/blades, G: meadow mask, B: the moss). */
function noiseBytes(): Uint8Array {
  if (tableBytes) return tableBytes;
  const data = new Uint8Array(SIDE * SIDE * 4);
  const otherSide = otherSideCells();
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const at = (y * SIDE + x) * 4;
      data[at] = Math.round(hashOf(x, y, 127.1, 311.7) * 255);
      data[at + 1] = Math.round(hashOf(x, y, 269.5, 183.3) * 255);
      data[at + 2] = mossByte(x, y, otherSide);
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
