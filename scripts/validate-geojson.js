const fs = require('fs');
const crypto = require('crypto');
const length = require('@turf/length').default;
const pointToLineDistance = require('@turf/point-to-line-distance').default;
const { point, lineString } = require('@turf/helpers');
const { collapseRepeatedLoops } = require('./lib/line-geometry');
const { meters, category, parts, allPositions } = require('./lib/geojson');

const FILE = 'data/v1/sg-rail.geojson';
const MAX_STATION_DISTANCE_M = 300;
const WARN_LINE_JUMP_M = 2000;
const MAX_LINE_JUMP_M = 3000;

const LINE_LENGTH_KM = {
  'Bukit Panjang LRT': [8, 14],
  'Circle Line': [30, 45],
  'Downtown Line': [35, 48],
  'East West Line': [45, 65],
  'North East Line': [18, 25],
  'North South Line': [38, 52],
  'Punggol LRT (East Loop)': [4, 7],
  'Punggol LRT (West Loop)': [3.5, 6],
  'Sengkang LRT (East Loop)': [3.5, 6],
  'Sengkang LRT (West Loop)': [4.5, 8],
  'Thomson-East Coast Line': [35, 48],
};

const sha256 = (value) =>
  crypto.createHash('sha256').update(value).digest('hex');

function addCoordinatesError(coords, addIssue) {
  for (const [lon, lat] of coords) {
    if (typeof lon !== 'number' || typeof lat !== 'number') {
      addIssue('Coordinate is not numeric');
      return;
    }
    if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
      addIssue(`Coordinate out of range: ${lon},${lat}`);
      return;
    }
  }
}

function validate(geo, file = FILE) {
  const issues = [];
  const warnings = [];
  const checks = [];
  const addIssue = (message) => issues.push(message);
  const addWarning = (message) => warnings.push(message);

  if (!geo || geo.type !== 'FeatureCollection' || !Array.isArray(geo.features)) {
    return {
      ok: false,
      file,
      issues: ['Root is not a GeoJSON FeatureCollection'],
      warnings,
      checks,
    };
  }

  const features = geo.features;
  const byCategory = { stations: [], exits: [], lines: [], buildings: [], other: [] };
  for (const feature of features) byCategory[category(feature)].push(feature);
  if (byCategory.other.length) {
    addWarning(`${byCategory.other.length} features have an unknown category`);
  }

  for (const feature of features) {
    if (feature.type !== 'Feature' || !feature.geometry || !feature.properties) {
      addIssue('Malformed feature');
      continue;
    }
    const coords = allPositions(feature.geometry.coordinates);
    addCoordinatesError(coords, addIssue);
  }
  checks.push({ name: 'GeoJSON structure', ok: issues.length === 0 });

  const stationCodes = new Map();
  for (const feature of byCategory.stations) {
    const p = feature.properties;
    if (feature.geometry.type !== 'Point') {
      addIssue(`Station geometry is not Point: ${p.name || '(unnamed)'}`);
      continue;
    }
    if (!p.name || !p.station_codes || !p.network) {
      addIssue(`Station missing required properties: ${p.name || '(unnamed)'}`);
      continue;
    }
    for (const code of p.station_codes.split('-')) {
      if (stationCodes.has(code)) {
        addIssue(`Duplicate station code ${code}`);
      }
      stationCodes.set(code, p.name);
    }
    if (!p['name_zh-Hans'] || !p.name_ta) {
      addWarning(`Missing Chinese/Tamil name: ${p.name} (${p.station_codes})`);
    }
  }
  checks.push({ name: 'Station properties', ok: !issues.some((i) => i.startsWith('Station') || i.startsWith('Duplicate station')) });

  for (const feature of byCategory.exits) {
    const p = feature.properties;
    if (feature.geometry.type !== 'Point') {
      addIssue(`Exit geometry is not Point: ${p.name || '(unnamed)'}`);
      continue;
    }
    if (!p.name || !p.station_codes) {
      addIssue(`Exit missing required properties: ${p.name || '(unnamed)'}`);
      continue;
    }
    for (const code of p.station_codes.split('-')) {
      if (!stationCodes.has(code)) {
        addWarning(`Exit ${p.name} references unknown station code ${code}`);
      }
    }
  }
  checks.push({ name: 'Exit properties', ok: !issues.some((i) => i.startsWith('Exit missing')) });

  const lineNames = new Set();
  for (const feature of byCategory.lines) {
    const p = feature.properties;
    if (!['LineString', 'MultiLineString'].includes(feature.geometry.type)) {
      addIssue(`Line geometry is not a LineString: ${p.name || '(unnamed)'}`);
      continue;
    }
    if (!p.name || !p.line_color || !p.network) {
      addIssue(`Line missing required properties: ${p.name || '(unnamed)'}`);
      continue;
    }
    if (lineNames.has(p.name)) addIssue(`Duplicate line name: ${p.name}`);
    lineNames.add(p.name);

    const km = length(feature, { units: 'kilometers' });
    const limit = LINE_LENGTH_KM[p.name];
    if (!limit) {
      addWarning(`No length rule for line: ${p.name}`);
    } else if (km < limit[0] || km > limit[1]) {
      addIssue(`${p.name} length ${km.toFixed(2)}km outside ${limit[0]}-${limit[1]}km`);
    }

    for (const [partIndex, part] of parts(feature).entries()) {
      if (part.length < 2) addIssue(`${p.name} has a line part with fewer than 2 coordinates`);
      for (let i = 1; i < part.length; i++) {
        const jump = meters(part[i - 1], part[i]);
        if (jump <= WARN_LINE_JUMP_M) continue;

        const from = nearestStation(part[i - 1], byCategory.stations);
        const to = nearestStation(part[i], byCategory.stations);
        const location =
          from && to
            ? ` near ${from} → ${to}`
            : ` at ${part[i - 1].join(',')} → ${part[i].join(',')}`;
        const message = `${p.name} part ${partIndex + 1} has a ${jump.toFixed(0)}m straight segment${location}`;
        if (jump > MAX_LINE_JUMP_M) addIssue(message);
        else addWarning(message);
      }

      const latLng = part.map(([lon, lat]) => [lat, lon]);
      if (collapseRepeatedLoops(latLng).length < latLng.length) {
        addIssue(`${p.name} contains a repeated loop`);
      }
    }
  }
  checks.push({ name: 'Line properties and lengths', ok: !issues.some((i) => i.includes('Line') || i.includes('length') || i.includes('gap') || i.includes('repeated')) });

  const lineFeatures = byCategory.lines;
  let worstStation = { distance: 0, name: '' };
  if (lineFeatures.length) {
    for (const feature of byCategory.stations) {
      const p = feature.properties;
      if (!p.name) continue;
      let nearest = Infinity;
      for (const line of lineFeatures) {
        for (const part of parts(line)) {
          nearest = Math.min(
            nearest,
            pointToLineDistance(point(feature.geometry.coordinates), lineString(part), {
              units: 'kilometers',
            }) * 1000,
          );
        }
      }
      if (nearest > worstStation.distance) worstStation = { distance: nearest, name: p.name };
      if (nearest > MAX_STATION_DISTANCE_M) {
        addIssue(`${p.name} is ${nearest.toFixed(0)}m from the nearest line`);
      }
    }
  } else {
    addIssue('No line features found');
  }
  checks.push({ name: 'Station-line alignment', ok: !issues.some((i) => i.includes('nearest line')) });

  for (const feature of byCategory.buildings) {
    const p = feature.properties;
    if (!['Polygon', 'MultiPolygon'].includes(feature.geometry.type)) {
      addIssue('Building geometry is not a Polygon');
      continue;
    }
    if (!p.station_codes || typeof p.underground !== 'boolean') {
      addIssue('Building missing station_codes or underground');
      continue;
    }
    for (const code of p.station_codes.split('-')) {
      if (!stationCodes.has(code)) {
        addWarning(`Building references unknown station code ${code}`);
      }
    }
    if (feature.geometry.type === 'Polygon') {
      for (const ring of feature.geometry.coordinates) {
        if (ring.length < 4 || ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
          addIssue('Building polygon ring is not closed');
        }
      }
    }
  }
  checks.push({ name: 'Building geometry', ok: !issues.some((i) => i.startsWith('Building')) });

  const counts = Object.fromEntries(
    Object.entries(byCategory).map(([key, value]) => [key, value.length]),
  );
  const json = JSON.stringify(geo, null, '\t');
  const report = {
    file,
    sha256: sha256(json),
    features: features.length,
    counts,
    checks,
    issues,
    warnings,
    worstStation: {
      name: worstStation.name,
      distanceMeters: Math.round(worstStation.distance),
    },
  };

  return { ...report, ok: issues.length === 0 };
}

function printReport(report) {
  const status = report.ok ? 'PASS' : 'FAIL';
  console.log(`SG Rail validation: ${status}`);
  console.log(
    `features ${report.features} | stations ${report.counts.stations} | exits ${report.counts.exits} | lines ${report.counts.lines} | buildings ${report.counts.buildings}`,
  );
  console.log(`sha256 ${report.sha256}`);
  console.log(`worst station-line distance: ${report.worstStation.name} ${report.worstStation.distanceMeters}m`);
  for (const check of report.checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} ${check.name}`);
  }
  for (const warning of report.warnings) console.log(`WARN ${warning}`);
  for (const issue of report.issues) console.log(`FAIL ${issue}`);
  if (!report.ok) process.exitCode = 1;
}

if (require.main === module) {
  const file = process.argv.find((arg) => arg.endsWith('.geojson')) || FILE;
  const geo = JSON.parse(fs.readFileSync(file, 'utf8'));
  const report = validate(geo, file);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
  if (!report.ok) process.exitCode = 1;
}

module.exports = { validate, printReport, LINE_LENGTH_KM };
