const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const turfArea = require('@turf/area').default;
const turfLength = require('@turf/length').default;
const centerOfMass = require('@turf/center-of-mass').default;
const { meters, category, parts, allPositions } = require('./lib/geojson');
const { maxShift } = require('./lib/geojson-diff');
const { buildHtml } = require('./lib/visual-diff-html');

const FILE =
  process.argv.find((arg) => arg.startsWith('--file='))?.split('=')[1] ||
  'data/v1/sg-rail.geojson';
const BASE = process.argv.find((arg) => arg.startsWith('--base='))?.split('=')[1];
const CATEGORY = process.argv
  .find((arg) => arg.startsWith('--category='))
  ?.split('=')[1];
const MATCH = process.argv.find((arg) => arg.startsWith('--match='))?.split('=')[1];
const BBOX = process.argv
  .find((arg) => arg.startsWith('--bbox='))
  ?.split('=')[1]
  ?.split(',')
  .map(Number);
const OUT = process.argv.find((arg) => arg.startsWith('--out='))?.split('=')[1];
const OUTPUT_DIR = 'reports';
const WIDTH = 1200;
const HEIGHT = 800;
const MARGIN = 36;
const CHANGED_METERS = 20;
const CRITICAL_METERS = 100;
const CHANGED_AREA_RATIO = 0.1;
const CRITICAL_AREA_RATIO = 0.3;

const COLORS = {
  unchanged: '#cbd5e1',
  outline: '#94a3b8',
  new: '#16a34a',
  changed: '#eab308',
  critical: '#dc2626',
};

const featureLabel = (feature) =>
  feature.properties.name ||
  feature.properties.station_codes ||
  String(feature.id);

const featureDetail = (feature) =>
  category(feature) === 'buildings'
    ? `${feature.properties.station_codes} building`
    : featureLabel(feature);

const readBaseline = () => {
  if (BASE) return JSON.parse(fs.readFileSync(BASE, 'utf8'));
  try {
    return JSON.parse(
      execSync(`git show HEAD:${FILE}`, {
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
      }),
    );
  } catch {
    return null;
  }
};

const filterGeo = (geo) => {
  if (!CATEGORY && !MATCH && !BBOX) return geo;
  const pattern = MATCH ? new RegExp(MATCH, 'i') : null;
  const [west, south, east, north] = BBOX || [];
  const inBbox = (coord) =>
    !BBOX ||
    (coord[0] >= west &&
      coord[0] <= east &&
      coord[1] >= south &&
      coord[1] <= north);
  return {
    ...geo,
    features: geo.features.filter(
      (feature) =>
        (!CATEGORY || category(feature) === CATEGORY) &&
        (!pattern || pattern.test(featureLabel(feature))) &&
        (!BBOX ||
          allPositions(feature.geometry.coordinates).some((coord) =>
            inBbox(coord),
          )),
    ),
  };
};

const groupAll = (geo, name, keyFn) => {
  const groups = new Map();
  for (const feature of geo.features.filter((f) => category(f) === name)) {
    const key = keyFn
      ? keyFn(feature)
      : `${feature.properties.station_codes || ''}|${feature.properties.name || ''}|${feature.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(feature);
  }
  return groups;
};

const diffLines = (before, after) => {
  const items = [];
  const previous = new Map(
    before.features
      .filter((f) => category(f) === 'lines')
      .map((f) => [f.properties.name, f]),
  );
  const next = new Map(
    after.features
      .filter((f) => category(f) === 'lines')
      .map((f) => [f.properties.name, f]),
  );

  for (const [name, feature] of next) {
    const old = previous.get(name);
    if (!old) {
      items.push({ status: 'new', kind: 'line', feature, label: name, detail: 'new line' });
      continue;
    }

    const shift = maxShift(old, feature);
    const lengthBefore = turfLength(old, { units: 'kilometers' }) * 1000;
    const lengthAfter = turfLength(feature, { units: 'kilometers' }) * 1000;
    const lengthDelta = lengthAfter - lengthBefore;
    const partsBefore = parts(old).length;
    const partsAfter = parts(feature).length;
    const partsChanged = partsBefore !== partsAfter;
    const critical =
      shift > CRITICAL_METERS ||
      Math.abs(lengthDelta) > Math.max(200, lengthBefore * 0.02) ||
      partsChanged;

    if (
      shift >= CHANGED_METERS ||
      Math.abs(lengthDelta) >= CHANGED_METERS ||
      partsChanged
    ) {
      items.push({
        status: critical ? 'critical' : 'changed',
        kind: 'line',
        feature,
        label: name,
        detail: `${lengthDelta >= 0 ? '+' : ''}${Math.round(lengthDelta)}m, shift ${Math.round(shift)}m`,
      });
    }
  }

  for (const [name, feature] of previous) {
    if (!next.has(name)) {
      items.push({
        status: 'critical',
        kind: 'line',
        feature,
        label: name,
        detail: 'missing line',
        missing: true,
      });
    }
  }

  return items;
};

const diffStations = (before, after) => {
  const items = [];
  const previous = new Map(
    before.features
      .filter((f) => category(f) === 'stations')
      .map((f) => [f.properties.station_codes, f]),
  );
  const next = new Map(
    after.features
      .filter((f) => category(f) === 'stations')
      .map((f) => [f.properties.station_codes, f]),
  );

  for (const [code, feature] of next) {
    const old = previous.get(code);
    if (!old) {
      items.push({ status: 'new', kind: 'station', feature, label: `${feature.properties.name} (${code})`, detail: 'new station' });
      continue;
    }

    const distance = meters(old.geometry.coordinates, feature.geometry.coordinates);
    const renamed = old.properties.name !== feature.properties.name;
    if (distance >= CHANGED_METERS || renamed) {
      const critical = distance > CRITICAL_METERS;
      items.push({
        status: critical ? 'critical' : 'changed',
        kind: 'station',
        feature,
        label: `${feature.properties.name} (${code})`,
        detail: distance >= 1 ? `moved ${Math.round(distance)}m` : 'name changed',
      });
    }
  }

  for (const [code, feature] of previous) {
    if (!next.has(code)) {
      items.push({
        status: 'critical',
        kind: 'station',
        feature,
        label: `${feature.properties.name} (${code})`,
        detail: 'missing station',
        missing: true,
      });
    }
  }

  return items;
};

const diffExits = (before, after) => {
  const items = [];
  const previous = groupAll(before, 'exits');
  const next = groupAll(after, 'exits');

  for (const [key, features] of next) {
    const oldFeatures = previous.get(key) || [];
    const used = new Set();

    for (const feature of features) {
      let nearest = -1;
      let distance = Infinity;
      for (let i = 0; i < oldFeatures.length; i++) {
        if (used.has(i)) continue;
        const d = meters(
          oldFeatures[i].geometry.coordinates,
          feature.geometry.coordinates,
        );
        if (d < distance) {
          distance = d;
          nearest = i;
        }
      }

      const label = `${feature.properties.station_codes} exit ${feature.properties.name}`;
      if (nearest < 0) {
        items.push({
          status: 'new',
          kind: 'exit',
          feature,
          label,
          detail: 'new exit',
        });
        continue;
      }

      used.add(nearest);
      if (distance >= CHANGED_METERS) {
        items.push({
          status: distance > CRITICAL_METERS ? 'critical' : 'changed',
          kind: 'exit',
          feature,
          label,
          detail: `moved ${Math.round(distance)}m`,
        });
      }
    }

    for (let i = 0; i < oldFeatures.length; i++) {
      if (used.has(i)) continue;
      const feature = oldFeatures[i];
      items.push({
        status: 'critical',
        kind: 'exit',
        feature,
        label: `${feature.properties.station_codes} exit ${feature.properties.name}`,
        detail: 'missing exit',
        missing: true,
      });
    }
  }

  for (const [key, features] of previous) {
    if (next.has(key)) continue;
    for (const feature of features) {
      items.push({
        status: 'critical',
        kind: 'exit',
        feature,
        label: `${feature.properties.station_codes} exit ${feature.properties.name}`,
        detail: 'missing exit',
        missing: true,
      });
    }
  }

  return items;
};

const diffBuildings = (before, after) => {
  const items = [];
  const buildingKey = (feature) => feature.properties.station_codes;
  const previous = groupAll(before, 'buildings', buildingKey);
  const next = groupAll(after, 'buildings', buildingKey);

  for (const [key, features] of next) {
    const oldFeatures = previous.get(key) || [];
    const oldCenters = oldFeatures.map((feature) =>
      centerOfMass(feature).geometry.coordinates,
    );
    const used = new Set();

    for (const feature of features) {
      const newCenter = centerOfMass(feature).geometry.coordinates;
      let nearest = -1;
      let shift = Infinity;
      for (let i = 0; i < oldCenters.length; i++) {
        if (used.has(i)) continue;
        const d = meters(oldCenters[i], newCenter);
        if (d < shift) {
          shift = d;
          nearest = i;
        }
      }

      if (nearest < 0 || shift > 300) {
        items.push({
          status: 'new',
          kind: 'building',
          feature,
          label: feature.properties.station_codes,
          detail: 'new building',
        });
        continue;
      }

      used.add(nearest);
      const old = oldFeatures[nearest];
      const oldArea = turfArea(old);
      const newArea = turfArea(feature);
      const areaRatio = Math.abs(newArea - oldArea) / Math.max(oldArea, 1);

      if (shift >= CHANGED_METERS || areaRatio >= CHANGED_AREA_RATIO) {
        const critical =
          shift > CRITICAL_METERS || areaRatio >= CRITICAL_AREA_RATIO;
        items.push({
          status: critical ? 'critical' : 'changed',
          kind: 'building',
          feature,
          label: feature.properties.station_codes,
          detail: `${newArea < oldArea ? 'shrank' : 'grew'} ${Math.round(areaRatio * 100)}%, shift ${Math.round(shift)}m`,
        });
      }
    }

    for (let i = 0; i < oldFeatures.length; i++) {
      if (used.has(i)) continue;
      const feature = oldFeatures[i];
      items.push({
        status: 'critical',
        kind: 'building',
        feature,
        label: feature.properties.station_codes,
        detail: 'missing building',
        missing: true,
      });
    }
  }

  for (const [key, features] of previous) {
    if (next.has(key)) continue;
    for (const feature of features) {
      items.push({
        status: 'critical',
        kind: 'building',
        feature,
        label: feature.properties.station_codes,
        detail: 'missing building',
        missing: true,
      });
    }
  }

  return items;
};

const classify = (before, after) => [
  ...diffLines(before, after),
  ...diffStations(before, after),
  ...diffExits(before, after),
  ...diffBuildings(before, after),
];

const mercator = ([lon, lat]) => [
  (lon * Math.PI) / 180,
  -Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)),
];

const buildProjection = (before, after, bbox) => {
  let minX;
  let maxX;
  let minY;
  let maxY;

  if (bbox && bbox.length === 4) {
    const [west, south, east, north] = bbox;
    [minX, minY] = mercator([west, north]);
    [maxX, maxY] = mercator([east, south]);
  } else {
    const coords = [];
    for (const geo of [before, after]) {
      for (const feature of geo.features) {
        for (const coord of allPositions(feature.geometry.coordinates)) {
          coords.push(mercator(coord));
        }
      }
    }
    const xs = coords.map(([x]) => x);
    const ys = coords.map(([, y]) => y);
    minX = Math.min(...xs);
    maxX = Math.max(...xs);
    minY = Math.min(...ys);
    maxY = Math.max(...ys);
  }

  const dx = maxX - minX || 1;
  const dy = maxY - minY || 1;
  const scale = Math.min(
    (WIDTH - MARGIN * 2) / dx,
    (HEIGHT - MARGIN * 2) / dy,
  );
  const offsetX = (WIDTH - dx * scale) / 2 - minX * scale;
  const offsetY = (HEIGHT - dy * scale) / 2 - minY * scale;
  return (coord) => {
    const [x, y] = mercator(coord);
    return [x * scale + offsetX, y * scale + offsetY];
  };
};

const escapeXml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const pointRadius = (feature) => (category(feature) === 'stations' ? 4 : 3);

const featurePath = (feature, project) => {
  if (feature.geometry.type === 'Point') {
    const [x, y] = project(feature.geometry.coordinates);
    return { x, y };
  }

  const lines = [];
  if (feature.geometry.type === 'LineString') {
    for (const part of [feature.geometry.coordinates]) {
      lines.push(
        `M ${part
          .map((coord) => project(coord).map((v) => v.toFixed(1)).join(' '))
          .join(' L ')}`,
      );
    }
  } else if (feature.geometry.type === 'MultiLineString') {
    for (const part of feature.geometry.coordinates) {
      lines.push(
        `M ${part
          .map((coord) => project(coord).map((v) => v.toFixed(1)).join(' '))
          .join(' L ')}`,
      );
    }
  } else if (feature.geometry.type === 'Polygon') {
    for (const ring of feature.geometry.coordinates) {
      lines.push(
        `M ${ring
          .map((coord) => project(coord).map((v) => v.toFixed(1)).join(' '))
          .join(' L ')} Z`,
      );
    }
  } else if (feature.geometry.type === 'MultiPolygon') {
    for (const polygon of feature.geometry.coordinates) {
      for (const ring of polygon) {
        lines.push(
          `M ${ring
            .map((coord) => project(coord).map((v) => v.toFixed(1)).join(' '))
            .join(' L ')} Z`,
        );
      }
    }
  }
  return { path: lines.join(' ') };
};

const renderFeature = (feature, project, status, missing = false) => {
  const categoryName = category(feature);
  const color = COLORS[status];
  const { x, y, path: d } = featurePath(feature, project);
  const title = `<title>${escapeXml(featureDetail(feature))}: ${status}</title>`;

  if (feature.geometry.type === 'Point') {
    const radius = pointRadius(feature);
    return `<g>${title}<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius}" fill="${color}" stroke="#fff" stroke-width="1.2" /></g>`;
  }

  if (categoryName === 'buildings') {
    return `<g>${title}<path d="${d}" fill="${color}" fill-opacity="0.35" fill-rule="evenodd" stroke="${color}" stroke-width="1.8" /></g>`;
  }

  const dash = missing ? ' stroke-dasharray="5 3"' : '';
  return `<g>${title}<path d="${d}" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.8" /><path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"${dash} /></g>`;
};

const renderBase = (feature, project) => {
  const categoryName = category(feature);
  if (feature.geometry.type === 'Point') {
    const [x, y] = project(feature.geometry.coordinates);
    const radius = categoryName === 'stations' ? 2 : 1.2;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius}" fill="${COLORS.outline}" opacity="0.55" />`;
  }

  const { path: d } = featurePath(feature, project);
  if (categoryName === 'buildings') {
    return `<path d="${d}" fill="#e2e8f0" fill-opacity="0.65" fill-rule="evenodd" stroke="${COLORS.unchanged}" stroke-width="0.6" />`;
  }
  return `<path d="${d}" fill="none" stroke="${COLORS.unchanged}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />`;
};

const labelPosition = (feature, project) => {
  if (feature.geometry.type === 'Point') {
    return project(feature.geometry.coordinates);
  }
  if (feature.geometry.type.includes('Polygon')) {
    return project(centerOfMass(feature).geometry.coordinates);
  }
  const coords = parts(feature).flat();
  const mid = coords[Math.floor(coords.length / 2)];
  return project(mid);
};

const renderLabel = (item, project) => {
  const [x, y] = labelPosition(item.feature, project);
  const color = COLORS[item.status];
  return `<text x="${x.toFixed(1)}" y="${(y - 7).toFixed(1)}" fill="${color}" font-size="11" font-family="Arial, sans-serif" text-anchor="middle" paint-order="stroke" stroke="#fff" stroke-width="3" stroke-linejoin="round">${escapeXml(item.label)}</text>`;
};

const buildSvg = (before, after, items, bbox) => {
  const project = buildProjection(before, after, bbox);
  const base = before.features.map((feature) => renderBase(feature, project));
  const highlights = items.map((item) =>
    renderFeature(item.feature, project, item.status, item.missing),
  );
  const labels = items
    .sort((a, b) => a.status.localeCompare(b.status))
    .map((item) => renderLabel(item, project));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="Singapore rail visual diff">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#f8fafc" />
  <g id="baseline">${base.join('')}</g>
  <g id="diff">${highlights.join('')}</g>
  <g id="labels">${labels.join('')}</g>
</svg>`;
};

function main() {
  const baseline = readBaseline();
  if (!baseline) {
    console.log('Visual diff: no HEAD baseline found, skipped');
    return;
  }
  const before = filterGeo(baseline);
  const after = filterGeo(JSON.parse(fs.readFileSync(FILE, 'utf8')));
  const items = classify(before, after);
  const svg = buildSvg(before, after, items, BBOX);
  const baseHash = execSync('git rev-parse --short HEAD', {
    encoding: 'utf8',
  }).trim();
  const baselineLabel = BASE ? BASE : `HEAD ${baseHash}`;

  const name = OUT || path.basename(FILE, '.geojson');
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const svgFile = path.join(OUTPUT_DIR, `${name}-diff.svg`);
  const htmlFile = path.join(OUTPUT_DIR, `${name}-diff.html`);
  const html = buildHtml({
    items,
    before,
    after,
    baselineLabel,
    file: FILE,
    bbox: BBOX,
    staticSvgName: path.basename(svgFile),
  });
  fs.writeFileSync(svgFile, svg);
  fs.writeFileSync(htmlFile, html);

  console.log(
    `Visual diff: ${htmlFile} (${items.length} findings, ${items.filter((item) => item.status === 'critical').length} critical)`,
  );
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

module.exports = { classify };
