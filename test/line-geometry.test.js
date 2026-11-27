const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pathLengthMeters,
  collapseRepeatedLoops,
  mergeLoopPatterns,
} = require('../scripts/lib/line-geometry');

const loopCoords = () => {
  const corners = [
    [1, 103],
    [1, 103.1],
    [1.1, 103.1],
    [1.1, 103],
    [1, 103],
  ];
  const coords = [];
  for (let i = 0; i < corners.length - 1; i++) {
    for (let step = 0; step < 20; step++) {
      const t = step / 20;
      coords.push([
        corners[i][0] + (corners[i + 1][0] - corners[i][0]) * t,
        corners[i][1] + (corners[i + 1][1] - corners[i][1]) * t,
      ]);
    }
  }
  coords.push(corners[corners.length - 1]);
  return coords;
};

test('pathLengthMeters measures a path', () => {
  assert.ok(pathLengthMeters(loopCoords()) > 40000);
});

test('collapseRepeatedLoops keeps one repetition of a repeated loop', () => {
  const once = loopCoords();
  const three = [...once];
  for (let i = 0; i < 2; i++) three.push(...once.slice(1));

  const collapsed = collapseRepeatedLoops(three);
  assert.ok(collapsed.length < three.length / 2);
  assert.deepEqual(collapsed[0], three[0]);
  assert.deepEqual(collapsed[collapsed.length - 1], three[three.length - 1]);
});

test('collapseRepeatedLoops leaves open paths untouched', () => {
  const coords = loopCoords().slice(0, 40);
  assert.deepEqual(collapseRepeatedLoops(coords), coords);
});

test('mergeLoopPatterns returns a loop plus its branch', () => {
  const loopPath = loopCoords();
  const junction = loopPath[0];
  const branchPath = [junction, [0.99, 103.05], [0.98, 103.06]];
  const patterns = [
    {
      stop_points: [
        { id: 'PROM', path_index: 0 },
        { id: 'BAY', path_index: 10 },
        { id: 'PROM', path_index: loopPath.length - 1 },
      ],
      path: loopPath,
    },
    {
      stop_points: [
        { id: 'PROM', path_index: 0 },
        { id: 'ESP', path_index: 1 },
        { id: 'DGH', path_index: 2 },
      ],
      path: branchPath,
    },
  ];

  const merged = mergeLoopPatterns(patterns);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], loopPath);
  assert.deepEqual(merged[1], branchPath);
});

test('mergeLoopPatterns ignores patterns without a closed loop', () => {
  assert.equal(
    mergeLoopPatterns([
      { stop_points: [{ id: 'A', path_index: 0 }, { id: 'B', path_index: 1 }], path: [[1, 103], [2, 104]] },
      { stop_points: [{ id: 'A', path_index: 0 }, { id: 'C', path_index: 1 }], path: [[1, 103], [2, 105]] },
    ]),
    null,
  );
});
