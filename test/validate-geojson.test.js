const test = require('node:test');
const fs = require('fs');
const assert = require('node:assert/strict');
const { validate } = require('../scripts/validate-geojson');

test('checked-in geojson passes validation', () => {
  const file = 'data/v1/sg-rail.geojson';
  const geo = JSON.parse(fs.readFileSync(file, 'utf8'));
  const report = validate(geo, file);
  assert.equal(report.ok, true, report.issues.join('\n'));
  assert.ok(report.counts.stations > 0);
  assert.ok(report.counts.lines > 0);
});
