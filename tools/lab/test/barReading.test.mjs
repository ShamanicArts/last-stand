// The bottom bar's readings (src/ui/barReading.ts): never over the most they say, and the most when full.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barReading } from '../../../src/ui/barReading.ts';

test('full health on a fractional most reads its most (from play: 5740 / 5739)', () => {
  assert.equal(barReading(5739.4, 5739.4, 'up'), '5739 / 5739');
});

test('health just under a most rounded down never reads over it', () => {
  assert.equal(barReading(5739.2, 5739.4, 'up'), '5739 / 5739');
});

test('a sliver of health left reads 1, never 0', () => {
  assert.equal(barReading(0.2, 100, 'up'), '1 / 100');
});

test('full energy on a most rounded up reads its most', () => {
  assert.equal(barReading(99.6, 99.6, 'down'), '100 / 100');
});

test('energy under its most rounds down', () => {
  assert.equal(barReading(42.9, 100, 'down'), '42 / 100');
});

test('a value over its most (the most lowered) reads the most', () => {
  assert.equal(barReading(120, 100, 'up'), '100 / 100');
});
