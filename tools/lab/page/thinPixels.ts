// tools/lab thinPixels: what of a thing on the screen is thinner than a pixel or two, read from the frame drawn with
// it and without it (`lab shimmer`, `shimmer.ts`). How far the two frames differ at a pixel is how much of the thing
// it shows. Along each row and each column, a dip in that difference two pixels wide at most is a slit (what's behind
// showing through a gap in it, as between the palisade's logs), and a peak two pixels wide at most a strand (a pole,
// a twig); each weighed by its depth or its height against the pixels either side. Read as a dip, not as pixels the
// thing covers or doesn't: a thing out of the eye's focus is blurred over its slits, which differ from the frame
// without it then, though they show what's behind it. Thinner than a pixel, a slit or a strand is drawn where it
// covers a pixel's middle and not where it falls between them, so as the camera moves its light pops in and out
// frame by frame. A slit or a strand is a line: a thin pixel counts only where thin pixels run on along it, at least
// `RUN_LEAST` of the `RUN_SPAN` round it (a pixel either side across it allowed, as a slanted line steps); the stair
// of an edge and the point of a notch between two things are thin for a pixel or two alone, and every silhouette has
// them (the palisade's tips, its slits backed, read as much as its slits had). Pure, so its test runs in Node.

/** the least depth of a dip or height of a peak (shares of white): past the frame's own differences where nothing
 *  changed, which two draws of one view have none of */
export const THIN_LEAST = 0.01;
/** the least depth of a dip or height of a peak as a share of the pixels either side: a ripple in what a textured
 *  thing differs by is neither */
export const THIN_SHARE = 0.3;
/** how many pixels along a line round a thin pixel are looked at, and how many of them must be thin too */
export const RUN_SPAN = 7;
export const RUN_LEAST = 5;

/** A box of pixels, from the bottom left as the canvas is read, its right and top past its last pixel. */
export interface ThinBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/** What a frame shows thin of a thing: the light its slits and strands show, and the box round them (null: none). */
export interface Thin {
  light: number;
  box: ThinBox | null;
}

/** Where each slit or strand found goes besides the sum: handed its first pixel (x, y in the frames read) and its
 *  light. */
export type ThinFound = (x: number, y: number, light: number) => void;

/** A frame's luma, a value a pixel, read off its pixels (four floats a pixel, shares of white). */
export function lumaOf(pixels: ArrayLike<number>): Float32Array {
  const luma = new Float32Array(pixels.length / 4);
  for (let at = 0; at < luma.length; at++) {
    const from = at * 4;
    luma[at] = 0.2126 * pixels[from] + 0.7152 * pixels[from + 1] + 0.0722 * pixels[from + 2];
  }
  return luma;
}

/** The light of a dip a pixel wide (`middle` between `before` and `after`), or of a peak; 0 where it's neither. */
function thinOne(before: number, middle: number, after: number): number {
  const low = Math.min(before, after);
  const dip = low - middle;
  if (dip >= THIN_LEAST && dip >= THIN_SHARE * low) return dip;
  const peak = middle - Math.max(before, after);
  if (peak >= THIN_LEAST && peak >= THIN_SHARE * middle) return peak;
  return 0;
}

/** The light of a dip two pixels wide (`first`, `second` between `before` and `after`), or of a peak, each pixel's
 *  depth under the lower side or height over the higher; 0 where it's neither. */
function thinTwo(before: number, first: number, second: number, after: number): number {
  const low = Math.min(before, after);
  const dip = low - Math.max(first, second);
  if (dip >= THIN_LEAST && dip >= THIN_SHARE * low) return 2 * low - first - second;
  const high = Math.max(before, after);
  const least = Math.min(first, second);
  const peak = least - high;
  if (peak >= THIN_LEAST && peak >= THIN_SHARE * least) return first + second - 2 * high;
  return 0;
}

/** The dips and peaks along one line of `apart` (how far the two frames differ, a pixel each): from `start`,
 *  `length` pixels `step` apart, each one's light put on its first pixel in `light` (an index of the frame's) and
 *  its pixels marked in `thin`. */
function thinAlong(apart: Float32Array, start: number, step: number, length: number, light: Float32Array,
  thin: Uint8Array): void {
  let along = 1;
  while (along < length - 1) {
    const at = start + along * step;
    const one = thinOne(apart[at - step], apart[at], apart[at + step]);
    if (one > 0) {
      light[at] = one;
      thin[at] = 1;
      along += 1;
      continue;
    }
    const two = along < length - 2 ? thinTwo(apart[at - step], apart[at], apart[at + step], apart[at + 2 * step]) : 0;
    if (two > 0) {
      light[at] = two;
      thin[at] = 1;
      thin[at + step] = 1;
      along += 2;
      continue;
    }
    along++;
  }
}

/** Whether the thin pixel at (`x`, `y`), found across a line (`acrossX`: found along a row, so a line up the
 *  columns), runs on along it: at least `RUN_LEAST` of the `RUN_SPAN` pixels round it along the line have a thin
 *  pixel within one of it across. */
function runsOn(thin: Uint8Array, width: number, height: number, x: number, y: number, acrossX: boolean): boolean {
  const half = (RUN_SPAN - 1) / 2;
  let count = 0;
  for (let along = -half; along <= half; along++) {
    let any = false;
    for (let across = -1; across <= 1 && !any; across++) {
      const px = acrossX ? x + across : x + along;
      const py = acrossX ? y + along : y + across;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      any = thin[py * width + px] === 1;
    }
    if (any) count++;
  }
  return count >= RUN_LEAST;
}

/** What `shown` (a frame's luma) shows thin of the thing that `hidden` (the same frame drawn without it) lacks, both
 *  `width` by `height`: the light of its slits and strands along every row and column, and the box round them; each
 *  handed to `found` too where it's given. */
export function thinOf(shown: Float32Array, hidden: Float32Array, width: number, height: number,
  found?: ThinFound): Thin {
  const apart = new Float32Array(shown.length);
  for (let at = 0; at < apart.length; at++) apart[at] = Math.abs(shown[at] - hidden[at]);
  const rowLight = new Float32Array(shown.length);
  const rowThin = new Uint8Array(shown.length);
  const columnLight = new Float32Array(shown.length);
  const columnThin = new Uint8Array(shown.length);
  for (let y = 0; y < height; y++) thinAlong(apart, y * width, 1, width, rowLight, rowThin);
  for (let x = 0; x < width; x++) thinAlong(apart, x, width, height, columnLight, columnThin);
  let light = 0;
  let left = width;
  let bottom = height;
  let right = 0;
  let top = 0;
  const take = (x: number, y: number, one: number, across: number, up: number): void => {
    left = Math.min(left, x);
    bottom = Math.min(bottom, y);
    right = Math.max(right, x + across);
    top = Math.max(top, y + up);
    found?.(x, y, one);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (rowLight[at] > 0 && runsOn(rowThin, width, height, x, y, true)) {
        light += rowLight[at];
        take(x, y, rowLight[at], 1 + rowThin[at + 1], 1);
      }
      if (columnLight[at] > 0 && runsOn(columnThin, width, height, x, y, false)) {
        light += columnLight[at];
        take(x, y, columnLight[at], 1, 1 + (columnThin[at + width] ?? 0));
      }
    }
  }
  const box = right > left ? { left, bottom, right, top } : null;
  return { light, box };
}
