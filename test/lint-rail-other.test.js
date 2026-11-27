const test = require('node:test');
const fs = require('fs');
const assert = require('node:assert/strict');
const { lint } = require('../scripts/lint-rail-other');

test('checked-in rail-other geojson passes lint', () => {
  const file = 'data/v1/sg-rail-other.geojson';
  const result = lint(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(result.errors, []);
  assert.ok(result.counts.stations > 0);
  assert.ok(result.counts.lines > 0);
});
