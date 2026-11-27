const test = require('node:test');
const assert = require('node:assert/strict');
const sortKeys = require('../utils/sortKeys');

test('sortKeys sorts nested object keys but preserves arrays', () => {
  const sorted = sortKeys({ z: 1, a: { y: 2, b: 3 }, list: [{ d: 4, c: 5 }] });
  assert.deepEqual(Object.keys(sorted), ['a', 'list', 'z']);
  assert.deepEqual(Object.keys(sorted.a), ['b', 'y']);
  assert.deepEqual(Object.keys(sorted.list[0]), ['c', 'd']);
  assert.equal(sorted.list.length, 1);
});
