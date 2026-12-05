// The stores' rules (stores.ts): an old save's one store shared out once, and a bank's loot placed. Items here carry
// their value in their id's number, the higher the better, so an order is easy to read off the result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepOverInventory, placeBanked, splitOldStore, type ItemOrder } from './stores.ts';
import type { Item } from '../types';

/** the game's sizes: 40 carried, 40 in the chest */
const SIZES = { inventory: 40, stash: 40 };

/** An item worth `value` (only its id is read by the order). */
const item = (value: number): Item => ({ id: `v${value}` }) as Item;
/** the value an item was made with */
const valueOf = (it: Item): number => Number(it.id.slice(1));
/** the best first, as `byValue` orders */
const best: ItemOrder = (a, b) => valueOf(b) - valueOf(a);
/** `count` items worth 1 to `count`, shuffled so the order isn't the input's */
function store(count: number): Item[] {
  const items = Array.from({ length: count }, (_, i) => item(i + 1));
  return items.sort((a, b) => (valueOf(a) * 7919) % 101 - (valueOf(b) * 7919) % 101);
}
const values = (items: Item[]): number[] => items.map(valueOf);
/** the values `from` down to `to`, the best first */
const range = (from: number, to: number): number[] => Array.from({ length: from - to + 1 }, (_, i) => from - i);

test('an empty old store leaves both stores empty', () => {
  assert.deepEqual(splitOldStore([], best, SIZES), { inventory: [], stash: [] });
});

test('39 old items all go to the inventory, the stash empty', () => {
  const split = splitOldStore(store(39), best, SIZES);
  assert.deepEqual(values(split.inventory), range(39, 1));
  assert.deepEqual(split.stash, []);
});

test('40 old items fill the inventory exactly', () => {
  const split = splitOldStore(store(40), best, SIZES);
  assert.deepEqual(values(split.inventory), range(40, 1));
  assert.deepEqual(split.stash, []);
});

test('a full old store of 60: the best 40 carried, the next 20 in the stash, 20 of its slots free', () => {
  const split = splitOldStore(store(60), best, SIZES);
  assert.deepEqual(values(split.inventory), range(60, 21));
  assert.deepEqual(values(split.stash), range(20, 1));
  assert.equal(SIZES.stash - split.stash.length, 20);
});

test('past 60 (an edited save) the stash takes the rest, up to its 40, and over it nothing is dropped', () => {
  const seventy = splitOldStore(store(70), best, SIZES);
  assert.deepEqual(values(seventy.inventory), range(70, 31));
  assert.deepEqual(values(seventy.stash), range(30, 1));
  const ninety = splitOldStore(store(90), best, SIZES);
  assert.equal(ninety.inventory.length, 40);
  assert.equal(ninety.stash.length, 50);
  assert.deepEqual(values(ninety.stash).slice(0, 2), [50, 49]);
});

test('the split keeps every item once, whatever the count', () => {
  for (const count of [0, 1, 39, 40, 41, 60, 61, 80, 81, 200]) {
    const old = store(count);
    const split = splitOldStore(old, best, SIZES);
    const ids = [...split.inventory, ...split.stash].map((it) => it.id).sort();
    assert.deepEqual(ids, old.map((it) => it.id).sort(), `${count} items`);
  }
});

test('the split leaves the old list as it was', () => {
  const old = store(60);
  const before = values(old);
  splitOldStore(old, best, SIZES);
  assert.deepEqual(values(old), before);
});

test('banked loot goes to the inventory while it has room, the best first', () => {
  const placed = placeBanked({ inventory: store(38), stash: [] }, [item(100), item(300), item(200)], best, SIZES);
  assert.deepEqual(values(placed.inventory), [300, 200]);
  assert.deepEqual(values(placed.stash), [100]);
  assert.equal(placed.over, 0);
});

test('with both stores full, banked loot goes into the stash over its size: every item kept, none for the floor', () => {
  const placed = placeBanked({ inventory: store(40), stash: store(40) }, [item(500), item(400)], best, SIZES);
  assert.deepEqual(placed.inventory, []);
  assert.deepEqual(values(placed.stash), [500, 400]);
  assert.equal(placed.over, 2);
});

test('a co-op bank of 100 into full stores (the report: the whole bag on the floor, lost) keeps all 100', () => {
  const bag = Array.from({ length: 100 }, (_, i) => item(1000 + i));
  const placed = placeBanked({ inventory: store(40), stash: store(40) }, bag, best, SIZES);
  assert.equal(placed.inventory.length + placed.stash.length, 100);
  assert.equal(placed.over, 100);
});

test('an over-full stash (an old build banked into it) takes the rest past its size, nothing dropped', () => {
  const placed = placeBanked({ inventory: store(39), stash: store(55) }, [item(7), item(9)], best, SIZES);
  assert.deepEqual(values(placed.inventory), [9]);
  assert.deepEqual(values(placed.stash), [7]);
  assert.equal(placed.over, 1);
});

test('a bank keeps every item once, whatever room the stores have', () => {
  for (const [carried, chest, count] of [[0, 0, 5], [38, 0, 5], [40, 38, 5], [40, 40, 5], [40, 55, 120], [10, 70, 90]]) {
    const bag = Array.from({ length: count }, (_, i) => item(1000 + i));
    const placed = placeBanked({ inventory: store(carried), stash: store(chest) }, bag, best, SIZES);
    const ids = [...placed.inventory, ...placed.stash].map((it) => it.id).sort();
    assert.deepEqual(ids, bag.map((it) => it.id).sort(), `${carried}+${chest}, ${count} banked`);
  }
});

test('a trade over the inventory moves its newest into the stash, over its size if need be, none lost', () => {
  const stores = { inventory: [item(900), item(901), ...store(40)], stash: store(40) };
  assert.equal(keepOverInventory(stores, SIZES.inventory), 2);
  assert.equal(stores.inventory.length, 40);
  assert.deepEqual(values(stores.stash).slice(0, 2), [900, 901]);
  assert.equal(stores.stash.length, 42);
  assert.equal(keepOverInventory(stores, SIZES.inventory), 0);
});
