const fs = require('fs');
const { category, parts, allPositions } = require('./lib/geojson');

const FILE = 'data/v1/sg-rail.geojson';
const CODE_ORDER = ['NS', 'EW', 'NE', 'CC', 'DT', 'CE', 'TE'];
const STATION_COLORS = new Set([
  'red',
  'green',
  'purple',
  'yellow',
  'blue',
  'brown',
  'gray',
]);
const FEATURE_ORDER = { stations: 0, exits: 1, lines: 2, buildings: 3 };
const PROPS = {
  stations: [
    'name',
    'name_zh-Hans',
    'name_ta',
    'network',
    'network_count',
    'station_codes',
    'station_colors',
    'wikipedia',
    'wikipedia_slug',
    'stop_type',
    'mode',
  ],
  exits: ['stop_type', 'network', 'name', 'station_codes'],
  lines: ['name', 'line_color', 'network', 'mode'],
  buildings: ['station_codes', 'underground', 'type'],
};

const codeIndex = (code) => {
  const prefix = code.match(/^[A-Z]+/)?.[0] || '';
  const index = CODE_ORDER.indexOf(prefix);
  return index === -1 ? 99 : index;
};

const decimalPlaces = (value) => {
  const text = String(value);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
};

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
  if (byCategory.other.length) error(`${byCategory.other.length} features have an unknown category`);

  let lastOrder = 0;
  for (const feature of features) {
    const order = FEATURE_ORDER[category(feature)] ?? 99;
    if (order < lastOrder) error('Features are not grouped in canonical order');
    lastOrder = order;
  }

  if (!byCategory.stations.every((f, i, list) => i === 0 || list[i - 1].properties.name.localeCompare(f.properties.name) <= 0)) {
    error('Stations are not sorted by name');
  }
  if (!byCategory.exits.every((f, i, list) => i === 0 || list[i - 1].properties.station_codes.localeCompare(f.properties.station_codes) <= 0)) {
    error('Exits are not sorted by station_codes');
  }
  if (!byCategory.lines.every((f, i, list) => i === 0 || list[i - 1].properties.name.localeCompare(f.properties.name) <= 0)) {
    error('Lines are not sorted by name');
  }
  if (!byCategory.buildings.every((f, i, list) => i === 0 || list[i - 1].properties.station_codes.localeCompare(f.properties.station_codes) <= 0)) {
    error('Buildings are not sorted by station_codes');
  }

  const stationCodes = new Set();
  const stationNames = new Set();
  const stationNameByCodes = new Map();
  for (const feature of byCategory.stations) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.stations) if (!keys.includes(key)) error(`Station ${p.name || '(unnamed)'} missing ${key}`);
    for (const key of keys) if (!PROPS.stations.includes(key)) warn(`Station ${p.name || '(unnamed)'} has unknown property ${key}`);

    if (typeof p.name !== 'string' || !p.name || p.name !== p.name.trim() || hasRepeatedSpaces(p.name)) error(`Station has invalid name: ${JSON.stringify(p.name)}`);
    if (stationNames.has(p.name)) error(`Duplicate station name: ${p.name}`);
    stationNames.add(p.name);

    const codes = String(p.station_codes || '').split('-').filter(Boolean);
    if (!codes.length) error(`Station ${p.name} has no codes`);
    for (const code of codes) {
      if (!/^[A-Z]{2,3}\d*$/.test(code)) error(`Station ${p.name} has invalid code ${code}`);
      if (stationCodes.has(code)) error(`Duplicate station code ${code}`);
      stationCodes.add(code);
    }
    const sorted = [...codes].sort((a, b) => codeIndex(a) - codeIndex(b));
    if (sorted.join('-') !== codes.join('-')) error(`Station ${p.name} codes are not sorted: ${p.station_codes}`);

    const colors = String(p.station_colors || '').split('-').filter(Boolean);
    if (colors.length !== codes.length) error(`Station ${p.name} color count does not match codes`);
    for (const color of colors) {
      if (!STATION_COLORS.has(color)) error(`Station ${p.name} has invalid color ${color}`);
    }
    if (p.network_count !== codes.length) error(`Station ${p.name} network_count does not match codes`);
    if (p.stop_type !== 'station' || p.mode !== 'metro_rail') error(`Station ${p.name} has invalid type/mode`);
    if (!String(p.network || '').split('.').every((n) => ['singapore-mrt', 'singapore-lrt'].includes(n))) {
      error(`Station ${p.name} has invalid network ${p.network}`);
    }
    if (!String(p.wikipedia || '').startsWith('en:')) error(`Station ${p.name} has invalid wikipedia reference`);
    if (!p.wikipedia_slug) error(`Station ${p.name} has no wikipedia_slug`);
    stationNameByCodes.set(p.station_codes, p.name);
  }

  for (const feature of byCategory.exits) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.exits) if (!keys.includes(key)) error(`Exit ${p.name || '(unnamed)'} missing ${key}`);
    for (const key of keys) if (!PROPS.exits.includes(key)) warn(`Exit ${p.name || '(unnamed)'} has unknown property ${key}`);

    if (!/^[A-Z0-9]{1,3}$/.test(p.name || '')) warn(`Exit has non-standard name: ${JSON.stringify(p.name)}`);
    if (p.stop_type !== 'entrance' || p.network !== 'entrance') error(`Exit ${p.name} has invalid type/network`);
    for (const code of String(p.station_codes || '').split('-').filter(Boolean)) {
      if (!stationCodes.has(code)) warn(`Exit ${p.name} references unknown station code ${code}`);
    }
  }

  const exitNamesByStation = new Map();
  for (const feature of byCategory.exits) {
    const { station_codes: codes, name } = feature.properties;
    if (!exitNamesByStation.has(codes)) exitNamesByStation.set(codes, new Map());
    const names = exitNamesByStation.get(codes);
    const key = String(name ?? '(unnamed)');
    names.set(key, (names.get(key) || 0) + 1);
  }
  const duplicateExitStations = [...exitNamesByStation.entries()]
    .map(([codes, names]) => ({
      codes,
      name: stationNameByCodes.get(codes) || codes,
      duplicates: [...names.entries()]
        .filter(([, count]) => count > 1)
        .sort((a, b) => a[0].localeCompare(b[0])),
    }))
    .filter((station) => station.duplicates.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const station of duplicateExitStations) {
    const names = station.duplicates
      .map(([name, count]) => `${name} x${count}`)
      .join(', ');
    warn(`Duplicate exit names at ${station.name} (${station.codes}): ${names}`);
  }

  for (const feature of byCategory.lines) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.lines) if (!keys.includes(key)) error(`Line ${p.name || '(unnamed)'} missing ${key}`);
    for (const key of keys) if (!PROPS.lines.includes(key)) warn(`Line ${p.name || '(unnamed)'} has unknown property ${key}`);

    if (!p.name || p.name !== p.name.trim()) error(`Line has invalid name: ${JSON.stringify(p.name)}`);
    if (!/^[a-z]+$/.test(p.line_color || '')) warn(`Line ${p.name} has non-standard color name: ${p.line_color}`);
    if (p.mode !== 'metro_rail') error(`Line ${p.name} has invalid mode`);
    if (!['singapore-mrt', 'singapore-lrt'].includes(p.network)) error(`Line ${p.name} has invalid network`);

    for (const part of parts(feature)) {
      for (let i = 1; i < part.length; i++) {
        if (part[i][0] === part[i - 1][0] && part[i][1] === part[i - 1][1]) {
          warn(`Line ${p.name} has duplicate consecutive coordinates`);
          break;
        }
      }
    }
  }

  for (const feature of byCategory.buildings) {
    const p = feature.properties;
    const keys = Object.keys(p);
    for (const key of PROPS.buildings) if (!keys.includes(key)) error('Building missing required property');
    for (const key of keys) if (!PROPS.buildings.includes(key)) warn(`Building has unknown property ${key}`);

    if (p.type !== 'subway' || typeof p.underground !== 'boolean') error('Building has invalid type/underground');
    for (const code of String(p.station_codes || '').split('-').filter(Boolean)) {
      if (!stationCodes.has(code)) warn(`Building references unknown station code ${code}`);
    }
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
      if (decimalPlaces(lon) > 8 || decimalPlaces(lat) > 8) {
        warn(`${category(feature)} feature has coordinates with more than 8 decimals`);
        break;
      }
    }
  }

  const counts = Object.fromEntries(
    Object.entries(byCategory).map(([key, value]) => [key, value.length]),
  );
  return { errors, warnings, counts };
}

const hasRepeatedSpaces = (value) => /\s{2,}/.test(value);

if (require.main === module) {
  const file = process.argv.find((arg) => arg.endsWith('.geojson')) || FILE;
  const result = lint(fs.readFileSync(file, 'utf8'));
  const status = result.errors.length ? 'FAIL' : 'PASS';
  console.log(`SG Rail data lint: ${status}`);
  console.log(
    `stations ${result.counts.stations || 0} | exits ${result.counts.exits || 0} | lines ${result.counts.lines || 0} | buildings ${result.counts.buildings || 0}`,
  );
  for (const warning of result.warnings) console.log(`WARN ${warning}`);
  for (const error of result.errors) console.log(`FAIL ${error}`);
  console.log(`Summary: ${result.errors.length} errors, ${result.warnings.length} warnings`);
  if (result.errors.length) process.exitCode = 1;
}

module.exports = { lint };
