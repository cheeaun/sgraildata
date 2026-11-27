const distance = require('@turf/distance').default;
const { point } = require('@turf/helpers');

const meters = (a, b) =>
  distance(point(a), point(b), { units: 'kilometers' }) * 1000;

const category = (feature) => {
  const p = feature.properties || {};
  if (p.stop_type === 'station') return 'stations';
  if (p.stop_type === 'entrance') return 'exits';
  if (p.type === 'subway' || p.type === 'monorail') return 'buildings';
  if (p.line_color) return 'lines';
  return 'other';
};

const parts = (feature) =>
  feature.geometry.type === 'LineString'
    ? [feature.geometry.coordinates]
    : feature.geometry.coordinates;

function allPositions(node, positions = []) {
  if (typeof node[0] === 'number') {
    positions.push(node);
  } else {
    for (const child of node) allPositions(child, positions);
  }
  return positions;
}

module.exports = { meters, category, parts, allPositions };
