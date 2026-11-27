const fs = require('fs');
const { category, allPositions } = require('./lib/geojson');

const FILE = 'data/v1/sg-rail-other.geojson';
const NETWORKS = new Set(['sentosa-express', 'changi-skytrain']);
const SERVICE_PATTERNS = new Set(['bypass_shuttle', 'single_lane_shuttle']);
const ORDER = { stations: 0, lines: 1, buildings: 2 };
const PROPS = {
  stations: ['name', 'network', 'network_count', 'station_codes', 'station_colors', 'stop_type', 'mode'],
  lines: ['name', 'network', 'line_color', 'mode'],
  buildings: ['station_codes', 'underground', 'type'],
};

const sortKey = (feature) =>
  `${feature.properties.network || ''}|${feature.properties.name || feature.properties.station_codes || ''}`;

function lint(content) {
  const errors = [];
  const warnings = [];
  const error = (message) => errors.push(message);
  const warn = (message) => warnings.push(message);

  let geo;
  try {
    geo = JSON.parse(content);
  } catch (e) {
    return { errors: [`Invalid JSON: ${e.message}`], warnings: [], counts: {} };
  }

  if (content !== JSON.stringify(geo, null, '\t')) {
    error('File is not canonical tab-indented JSON');
  }

  const features = geo.features || [];
  const byCategory = { stations: [], exits: [], lines: [], buildings: [], other: [] };
  for (const feature of features) byCategory[category(feature)].push(feature);
  if (byCategory.exits.length) error('Rail-other dataset must not contain exits');
  if (byCategory.other.length) error(`${byCategory.other.length} features have an unknown category`);

  let lastOrder = 0;
  for (const feature of features) {
    const order = ORDER[category(feature)] ?? 99;
    if (order < lastOrder) error('Features are not grouped in canonical order');
    lastOrder = order;
  }

  if (!byCategory.stations.every((f, i, list) => i === 0 || sortKey(list[i - 1]) <= sortKey(f))) {
    error('Stations are not sorted by network then name');
  }
  if (!byCategory.lines.every((f, i, list) => i === 0 || sortKey(list[i - 1]) <= sortKey(f))) {
    error('Lines are not sorted by network then name');
  }
  if (
    !byCategory.buildings.every(
      (f, i, list) =>
        i === 0 ||
        list[i - 1].properties.station_codes.localeCompare(
          f.properties.station_codes,
        ) < 0 ||
        (list[i - 1].properties.station_codes === f.properties.station_codes &&
          list[i - 1].id <= f.id),
    )
  ) {
    error('Buildings are not sorted by station_codes then id');
  }

  const stationCodes = new Set();
  const zhByNetwork = { 'sentosa-express': 0, 'changi-skytrain': 0 };
  for (const feature of byCategory.stations) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.stations) if (!keys.includes(key)) error(`Station ${p.name || '(unnamed)'} missing ${key}`);
    for (const key of keys) if (!PROPS.stations.includes(key) && key !== 'name_zh-Hans') warn(`Station ${p.name || '(unnamed)'} has unknown property ${key}`);

    if (typeof p.name !== 'string' || !p.name || p.name !== p.name.trim()) error(`Station has invalid name: ${JSON.stringify(p.name)}`);
    if (!NETWORKS.has(p.network)) error(`Station ${p.name} has invalid network`);
    if (p.network_count !== 1) error(`Station ${p.name} network_count must be 1`);
    if (p.stop_type !== 'station' || p.mode !== 'monorail') error(`Station ${p.name} has invalid type/mode`);
    if (!p.station_codes || p.station_codes !== p.station_codes.trim()) error(`Station ${p.name} has invalid station_codes`);
    if (stationCodes.has(p.station_codes)) error(`Duplicate station code ${p.station_codes}`);
    stationCodes.add(p.station_codes);
    if (!p.station_colors || !/^[a-z]+$/.test(p.station_colors)) error(`Station ${p.name} has invalid station_colors`);
    if (p['name_zh-Hans']) {
      if (p.network === 'changi-skytrain') error(`Changi Skytrain station must not have Chinese name: ${p.name}`);
      zhByNetwork[p.network]++;
    }
  }

  for (const feature of byCategory.lines) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.lines) if (!keys.includes(key)) error(`Line ${p.name || '(unnamed)'} missing ${key}`);
    for (const key of keys) if (!PROPS.lines.includes(key) && key !== 'service_pattern') warn(`Line ${p.name || '(unnamed)'} has unknown property ${key}`);

    if (typeof p.name !== 'string' || !p.name || p.name !== p.name.trim()) error(`Line has invalid name: ${JSON.stringify(p.name)}`);
    if (!NETWORKS.has(p.network)) error(`Line ${p.name} has invalid network`);
    if (p.mode !== 'monorail') error(`Line ${p.name} has invalid mode`);
    if (!p.line_color || !/^[a-z]+$/.test(p.line_color)) error(`Line ${p.name} has invalid line_color`);
    if (p.network === 'changi-skytrain') {
      if (!SERVICE_PATTERNS.has(p.service_pattern)) error(`Changi line ${p.name} has invalid service_pattern`);
    } else if (p.service_pattern) {
      warn(`Sentosa line ${p.name} has unexpected service_pattern`);
    }
  }

  for (const feature of byCategory.buildings) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.buildings) if (!keys.includes(key)) error('Building missing required property');
    for (const key of keys) if (!PROPS.buildings.includes(key)) warn(`Building has unknown property ${key}`);

    if (p.type !== 'monorail' || typeof p.underground !== 'boolean') error('Building has invalid type/underground');
    if (!stationCodes.has(p.station_codes)) error(`Building references unknown station code ${p.station_codes}`);
    const rings = feature.geometry.type === 'Polygon' ? feature.geometry.coordinates : feature.geometry.coordinates.flat(1);
    for (const ring of rings) {
      if (ring.length < 4 || ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
        error('Building polygon ring is not closed');
      }
    }
  }

  for (const [name, list] of Object.entries(byCategory)) {
    if (!list.length) continue;
    const ids = new Map();
    for (const f of list) ids.set(String(f.id), (ids.get(String(f.id)) || 0) + 1);
    const duplicates = [...ids.values()].filter((n) => n > 1).length;
    if (duplicates) warn(`${duplicates} duplicate ${name} feature ids`);
  }

  for (const feature of features) {
    for (const [lon, lat] of allPositions(feature.geometry.coordinates)) {
      if (lon < 103.6 || lon > 104.1 || lat < 1.1 || lat > 1.5) {
        error(`${category(feature)} feature outside Singapore bounds`);
        break;
      }
    }
  }

  if (zhByNetwork['sentosa-express'] !== 4) {
    error(`Expected 4 Sentosa Express Chinese names, got ${zhByNetwork['sentosa-express']}`);
  }
  if (zhByNetwork['changi-skytrain'] !== 0) {
    error(`Expected 0 Changi Skytrain Chinese names, got ${zhByNetwork['changi-skytrain']}`);
  }

  const counts = Object.fromEntries(
    Object.entries(byCategory).map(([key, value]) => [key, value.length]),
  );
  return { errors, warnings, counts };
}

if (require.main === module) {
  const file = process.argv.find((arg) => arg.endsWith('.geojson')) || FILE;
  const result = lint(fs.readFileSync(file, 'utf8'));
  const status = result.errors.length ? 'FAIL' : 'PASS';
  console.log(`SG Rail Other data lint: ${status}`);
  console.log(
    `stations ${result.counts.stations || 0} | lines ${result.counts.lines || 0} | buildings ${result.counts.buildings || 0}`,
  );
  for (const warning of result.warnings) console.log(`WARN ${warning}`);
  for (const error of result.errors) console.log(`FAIL ${error}`);
  console.log(`Summary: ${result.errors.length} errors, ${result.warnings.length} warnings`);
  if (result.errors.length) process.exitCode = 1;
}

module.exports = { lint };
