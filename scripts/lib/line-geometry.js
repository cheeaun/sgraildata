const distance = require('@turf/distance').default;
const { point } = require('@turf/helpers');

const metersBetween = (a, b) =>
  distance(point([a[1], a[0]]), point([b[1], b[0]]), {
    units: 'kilometers',
  }) * 1000;

const pathLengthMeters = (coords) => {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += metersBetween(coords[i - 1], coords[i]);
  }
  return total;
};

const collapseRepeatedLoops = (coords, { toleranceMeters = 150 } = {}) => {
  if (coords.length < 20) return coords;

  const start = coords[0];
  const returns = [];
  for (let i = 8; i < coords.length; i++) {
    const d = metersBetween(coords[i], start);
    if (d > toleranceMeters) continue;

    const last = returns[returns.length - 1];
    if (last && i - last.end <= 3) {
      last.end = i;
      if (d < last.bestDistance) {
        last.best = i;
        last.bestDistance = d;
      }
    } else {
      returns.push({ start: i, end: i, best: i, bestDistance: d });
    }
  }

  if (returns.length < 2) return coords;

  const cut = returns[0].best + 1;
  if (cut >= coords.length - 1) return coords;

  const headLength = pathLengthMeters(coords.slice(0, cut));
  const tailLength = pathLengthMeters(coords.slice(cut));
  if (tailLength < headLength * 0.4) return coords;

  return coords.slice(0, cut);
};

const mergeLoopPatterns = (patterns) => {
  if (patterns.length < 2) return null;

  const loop = patterns.find(
    (p) =>
      p.stop_points.length > 2 &&
      p.stop_points[0].id === p.stop_points[p.stop_points.length - 1].id,
  );
  if (!loop) return null;

  const loopLength = pathLengthMeters(loop.path);
  const junctionId = loop.stop_points[0].id;
  const branches = [];

  for (const p of patterns) {
    if (p === loop) continue;

    let junction = -1;
    for (let i = p.stop_points.length - 1; i >= 0; i--) {
      if (p.stop_points[i].id === junctionId) {
        junction = i;
        break;
      }
    }
    if (junction < 0) continue;

    const index = p.stop_points[junction].path_index;
    const branch = [p.path[index], ...p.path.slice(index + 1)];
    const branchLength = pathLengthMeters(branch);

    if (branchLength > 200 && branchLength < loopLength * 0.5) {
      branches.push(branch);
    }
  }

  return [loop.path, ...branches];
};

module.exports = {
  metersBetween,
  pathLengthMeters,
  collapseRepeatedLoops,
  mergeLoopPatterns,
};
