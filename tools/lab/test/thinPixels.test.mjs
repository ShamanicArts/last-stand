// What of a thing is thinner than a pixel or two (page/thinPixels.ts): `lab shimmer`'s slits and strands, read from
// a frame drawn with the thing and without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lumaOf, RUN_LEAST, RUN_SPAN, thinOf } from '../page/thinPixels.ts';

/** A frame `width` wide from rows of luma, the first row the bottom one. */
const frame = (rows) => Float32Array.from(rows.flat());
/** the rows a line up the frame is drawn in: past `RUN_SPAN`, so the rows inside it run on */
const TALL = 9;
/** the rows of a line `TALL` high that run on: those with `RUN_LEAST` of the rows round them in the frame */
const RUN_ROWS = TALL - 2 * (RUN_LEAST - (RUN_SPAN - 1) / 2 - 1);
/** A frame of `row` repeated `TALL` times: a line up it wherever the row has a thin run. */
const tall = (row) => frame(Array.from({ length: TALL }, () => row));
/** Whether two numbers agree to a millionth. */
const near = (one, other) => Math.abs(one - other) < 1e-6;

test('a wall with no gap in it has nothing thin', () => {
  const hidden = tall([1, 1, 1, 1, 1, 1]);
  const shown = tall([1, 0, 0, 0, 0, 1]);
  assert.deepEqual(thinOf(shown, hidden, 6, TALL), { light: 0, box: null });
});

test('a slit a pixel wide in a wall shows what is behind it, weighed by its contrast, row by row', () => {
  const hidden = tall([1, 1, 1, 1, 1, 1, 1]);
  const shown = tall([0.2, 0.2, 0.2, 1, 0.2, 0.2, 0.2]);
  const thin = thinOf(shown, hidden, 7, TALL);
  assert.ok(near(thin.light, 0.8 * RUN_ROWS), `light ${thin.light}`);
  assert.deepEqual(thin.box, { left: 3, bottom: 1, right: 4, top: TALL - 1 });
});

test('a slit two rows long is a notch\'s point or an edge\'s stair, not a line: nothing thin', () => {
  const hidden = tall([1, 1, 1, 1, 1, 1, 1]);
  const rows = Array.from({ length: TALL }, (_, y) => (y === 4 || y === 5
    ? [0.2, 0.2, 0.2, 1, 0.2, 0.2, 0.2]
    : [0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2]));
  assert.equal(thinOf(frame(rows), hidden, 7, TALL).light, 0);
});

test('a slanted slit, a pixel aside every other row, still runs on', () => {
  const hidden = tall([1, 1, 1, 1, 1, 1, 1, 1, 1]);
  const rows = Array.from({ length: TALL }, (_, y) => {
    const row = new Array(9).fill(0.2);
    row[2 + Math.floor(y / 2)] = 1;
    return row;
  });
  assert.ok(thinOf(frame(rows), hidden, 9, TALL).light > 0);
});

test('a gap three pixels wide is no slit', () => {
  const hidden = tall([1, 1, 1, 1, 1, 1, 1]);
  const shown = tall([0, 0, 1, 1, 1, 0, 0]);
  assert.equal(thinOf(shown, hidden, 7, TALL).light, 0);
});

test('a strand two pixels wide is weighed by how far it stands apart from what is behind it', () => {
  const hidden = tall([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  const shown = tall([0.5, 0.5, 0.9, 0.8, 0.5, 0.5]);
  const thin = thinOf(shown, hidden, 6, TALL);
  assert.ok(near(thin.light, 0.7 * RUN_ROWS), `light ${thin.light}`);
  assert.deepEqual(thin.box, { left: 2, bottom: 1, right: 4, top: TALL - 1 });
});

test('a run at the frame\'s edge is left: what lies past it is unknown', () => {
  const hidden = tall([1, 1, 1, 1]);
  const shown = tall([1, 0, 0, 0]);
  assert.equal(thinOf(shown, hidden, 4, TALL).light, 0);
});

test('a slit in a blurred board is a dip in how far the frames differ', () => {
  const hidden = tall([1, 1, 1, 1, 1, 1, 1]);
  const shown = tall([0.5, 0.4, 0.4, 0.7, 0.4, 0.4, 0.5]);
  const thin = thinOf(shown, hidden, 7, TALL);
  assert.ok(near(thin.light, 0.3 * RUN_ROWS), `light ${thin.light}`);
  assert.deepEqual(thin.box, { left: 3, bottom: 1, right: 4, top: TALL - 1 });
});

test('a ripple in what a textured thing differs by is no slit', () => {
  const hidden = tall([0, 0, 0, 0, 0, 0, 0]);
  const shown = tall([0.5, 0.52, 0.5, 0.47, 0.5, 0.52, 0.5]);
  assert.equal(thinOf(shown, hidden, 7, TALL).light, 0);
});

test('a strand across the rows is found down the columns', () => {
  const hidden = frame(Array.from({ length: 4 }, () => new Array(TALL).fill(0)));
  const shown = frame(Array.from({ length: 4 }, (_, y) => new Array(TALL).fill(y === 1 ? 1 : 0)));
  const thin = thinOf(shown, hidden, TALL, 4);
  assert.equal(thin.light, RUN_ROWS);
  assert.deepEqual(thin.box, { left: 1, bottom: 1, right: TALL - 1, top: 2 });
});

test('luma weighs the channels as the eye does', () => {
  const luma = lumaOf([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]);
  assert.deepEqual([...luma].map((value) => Number(value.toFixed(4))), [0.2126, 0.7152, 0.0722]);
});
