const pointToLineDistance = require('@turf/point-to-line-distance').default;
const { point, lineString } = require('@turf/helpers');
const { parts } = require('./geojson');

const maxPointToLine = (from, to) => {
  const targets = parts(to).map((part) => lineString(part));
  let max = 0;
  for (const part of parts(from)) {
    for (const coord of part) {
      const p = point(coord);
      let nearest = Infinity;
      for (const target of targets) {
        nearest = Math.min(
          nearest,
          pointToLineDistance(p, target, { units: 'kilometers' }),
        );
      }
      if (nearest * 1000 > max) max = nearest * 1000;
    }
  }
  return max;
};

const maxShift = (before, after) =>
  Math.max(maxPointToLine(before, after), maxPointToLine(after, before));

module.exports = { maxShift };
