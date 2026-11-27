const test = require('node:test');
const assert = require('node:assert/strict');
const { classify } = require('../scripts/visual-diff');
const { buildHtml } = require('../scripts/lib/visual-diff-html');

const station = (name, code, coordinates) => ({
  type: 'Feature',
  id: code,
  properties: {
    name,
    station_codes: code,
    network: 'singapore-mrt',
    stop_type: 'station',
  },
  geometry: { type: 'Point', coordinates },
});

const collection = (features) => ({ type: 'FeatureCollection', features });

test('classify detects new, moved and missing stations', () => {
  const before = collection([
    station('Admiralty', 'NS10', [103.800959, 1.440637]),
    station('Aljunied', 'EW9', [103.882665, 1.316259]),
  ]);
  const after = collection([
    station('Admiralty', 'NS10', [103.800959, 1.440937]),
    station('Test New', 'ZZ1', [103.85, 1.36]),
  ]);

  const items = classify(before, after);
  const byLabel = new Map(items.map((item) => [item.label, item]));

  assert.equal(byLabel.get('Admiralty (NS10)').status, 'changed');
  assert.equal(byLabel.get('Test New (ZZ1)').status, 'new');
  assert.equal(byLabel.get('Aljunied (EW9)').status, 'critical');
  assert.equal(byLabel.get('Aljunied (EW9)').missing, true);
});

test('interactive report keeps findings linked to map features', () => {
  const before = collection([
    station('Admiralty', 'NS10', [103.800959, 1.440637]),
  ]);
  const after = collection([
    station('Admiralty', 'NS10', [103.800959, 1.440937]),
  ]);
  const items = classify(before, after);
  const html = buildHtml({
    before,
    after,
    items,
    baselineLabel: 'test baseline',
    file: 'test.geojson',
    bbox: null,
    staticSvgName: 'test-diff.svg',
  });

  assert.match(html, /data-key="a-0"/);
  assert.match(html, /var findings = \[\{"key":"a-0"/);
  assert.match(html, /data-mode="before"/);
  assert.match(html, /data-mode="after"/);
});

test('classify flags a missing line as critical', () => {
  const line = {
    type: 'Feature',
    id: 1,
    properties: { name: 'Test Line', network: 'singapore-mrt', line_color: 'red' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [103.8, 1.3],
        [103.81, 1.31],
      ],
    },
  };
  const items = classify(collection([line]), collection([]));
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'critical');
  assert.equal(items[0].detail, 'missing line');
});
