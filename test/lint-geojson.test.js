const test = require('node:test');
const fs = require('fs');
const assert = require('node:assert/strict');
const { lint } = require('../scripts/lint-geojson');

test('checked-in geojson reports duplicate exit names', () => {
  const file = 'data/v1/sg-rail.geojson';
  const result = lint(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(result.errors, []);

  const duplicateWarnings = result.warnings.filter((warning) =>
    warning.startsWith('Duplicate exit names at '),
  );
  assert.ok(
    duplicateWarnings.some((warning) =>
      warning.includes('HarbourFront (NE1-CC29): A x2'),
    ),
  );
  assert.ok(
    duplicateWarnings.some((warning) =>
      warning.includes('Bukit Panjang (DT1-BP6): A x4, B x2'),
    ),
  );
});
