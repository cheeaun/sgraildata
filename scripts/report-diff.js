const fs = require('fs');
const { execSync } = require('child_process');
const turfLength = require('@turf/length').default;
const { category, parts, meters } = require('./lib/geojson');
const { maxShift } = require('./lib/geojson-diff');

const fileArg = process.argv.find((arg) => arg.startsWith('--file='));
const FILE = fileArg ? fileArg.split('=')[1] : 'data/v1/sg-rail.geojson';
const MOVED_STATION_M = 1;
const MOVED_EXIT_M = 1;
const CRITICAL_STATION_M = 10;
const CRITICAL_LINE_M = 100;
const CRITICAL_EXIT_M = 100;
const CRITICAL_LENGTH_M = 200;

const signed = (value) => `${value > 0 ? '+' : ''}${Math.round(value)}m`;

const featureLength = (feature) =>
  turfLength(feature, { units: 'kilometers' }) * 1000;

const vertexCount = (feature) =>
  parts(feature).reduce((sum, part) => sum + part.length, 0);

const diffProps = (before, after, keys) => {
  const changes = [];
  for (const key of keys) {
    const a = JSON.stringify(before.properties[key]);
    const b = JSON.stringify(after.properties[key]);
    if (a !== b) changes.push(`${key}: ${a} → ${b}`);
  }
  return changes;
};

const readBaseline = () => {
  const baseArg = process.argv.find((arg) => arg.startsWith('--base='));
  if (baseArg) return JSON.parse(fs.readFileSync(baseArg.split('=')[1], 'utf8'));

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

const group = (geo, name) =>
  new Map(
    geo.features
      .filter((f) => category(f) === name)
      .map((f) => [
        name === 'lines' ? f.properties.name : f.properties.station_codes,
        f,
      ]),
  );

const groupAll = (geo, name) => {
  const groups = new Map();
  for (const feature of geo.features.filter((f) => category(f) === name)) {
    const key = `${feature.properties.station_codes || ''}|${feature.properties.name || ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(feature);
  }
  return groups;
};

const diffLines = (before, after) => {
  const b = group(before, 'lines');
  const a = group(after, 'lines');
  const added = [...a.keys()].filter((key) => !b.has(key));
  const removed = [...b.keys()].filter((key) => !a.has(key));
  const changed = [];
  const critical = [];

  for (const [name, next] of a) {
    const prev = b.get(name);
    if (!prev) continue;

    const props = diffProps(prev, next, ['line_color', 'network', 'mode']);
    const geometryChanged =
      prev.geometry.type !== next.geometry.type ||
      JSON.stringify(prev.geometry.coordinates) !==
        JSON.stringify(next.geometry.coordinates);
    if (!geometryChanged && !props.length) continue;

    const lengthBefore = featureLength(prev);
    const lengthAfter = featureLength(next);
    const lengthDelta = lengthAfter - lengthBefore;
    const verticesBefore = vertexCount(prev);
    const verticesAfter = vertexCount(next);
    const shift = geometryChanged ? maxShift(prev, next) : 0;

    changed.push({
      name,
      lengthBefore,
      lengthAfter,
      lengthDelta,
      verticesBefore,
      verticesAfter,
      shift,
      props,
    });

    if (
      Math.abs(lengthDelta) > Math.max(CRITICAL_LENGTH_M, lengthBefore * 0.02) ||
      shift > CRITICAL_LINE_M
    ) {
      critical.push(
        `${name} changed by ${signed(lengthDelta)} (${lengthBefore.toFixed(0)}m → ${lengthAfter.toFixed(0)}m), max shift ${Math.round(shift)}m`,
      );
    }
  }

  for (const name of added) critical.push(`Added line: ${name}`);
  for (const name of removed) critical.push(`Removed line: ${name}`);

  return { added, removed, changed, critical };
};

const diffStations = (before, after) => {
  const b = group(before, 'stations');
  const a = group(after, 'stations');
  const added = [...a.keys()].filter((key) => !b.has(key));
  const removed = [...b.keys()].filter((key) => !a.has(key));
  const moved = [];
  const propChanges = [];
  const critical = [];

  for (const [code, next] of a) {
    const prev = b.get(code);
    if (!prev) continue;

    const distance = meters(
      prev.geometry.coordinates,
      next.geometry.coordinates,
    );
    if (distance >= MOVED_STATION_M) {
      moved.push({ code, name: next.properties.name, distance });
      if (distance > CRITICAL_STATION_M) {
        critical.push(
          `${next.properties.name} (${code}) moved ${Math.round(distance)}m`,
        );
      }
    }

    const props = diffProps(prev, next, [
      'name',
      'name_zh-Hans',
      'name_ta',
      'network',
      'network_count',
      'station_codes',
      'station_colors',
      'wikipedia',
      'wikipedia_slug',
    ]);
    if (props.length) {
      propChanges.push({ code, name: next.properties.name, props });
    }
  }

  for (const code of added) critical.push(`Added station: ${code}`);
  for (const code of removed) critical.push(`Removed station: ${code}`);

  return { added, removed, moved, propChanges, critical };
};

const diffExits = (before, after) => {
  const b = groupAll(before, 'exits');
  const a = groupAll(after, 'exits');
  let added = 0;
  let removed = 0;
  let moved = 0;
  let maxDistance = 0;
  const critical = [];

  for (const key of new Set([...b.keys(), ...a.keys()])) {
    const beforePoints = b.get(key) || [];
    const afterPoints = a.get(key) || [];
    const used = new Set();

    for (const next of afterPoints) {
      let nearest = -1;
      let bestDistance = Infinity;
      for (let i = 0; i < beforePoints.length; i++) {
        if (used.has(i)) continue;
        const distance = meters(
          beforePoints[i].geometry.coordinates,
          next.geometry.coordinates,
        );
        if (distance < bestDistance) {
          bestDistance = distance;
          nearest = i;
        }
      }

      if (nearest < 0) {
        added++;
        continue;
      }

      used.add(nearest);
      if (bestDistance >= MOVED_EXIT_M) {
        moved++;
        maxDistance = Math.max(maxDistance, bestDistance);
        if (bestDistance > CRITICAL_EXIT_M) {
          critical.push(`Exit ${key} moved ${Math.round(bestDistance)}m`);
        }
      }
    }

    removed += beforePoints.length - used.size;
  }

  return { added, removed, moved, maxDistance, critical };
};

const diffBuildings = (before, after) => {
  const countByCode = (geo) => {
    const counts = new Map();
    for (const feature of geo.features.filter((f) => category(f) === 'buildings')) {
      const code = feature.properties.station_codes;
      counts.set(code, (counts.get(code) || 0) + 1);
    }
    return counts;
  };
  const beforeCounts = countByCode(before);
  const afterCounts = countByCode(after);
  const changes = [];

  for (const code of new Set([...beforeCounts.keys(), ...afterCounts.keys()])) {
    const beforeCount = beforeCounts.get(code) || 0;
    const afterCount = afterCounts.get(code) || 0;
    if (beforeCount !== afterCount) {
      changes.push(`${code}: ${beforeCount} → ${afterCount}`);
    }
  }

  return {
    before: before.features.filter((f) => category(f) === 'buildings').length,
    after: after.features.filter((f) => category(f) === 'buildings').length,
    changes,
    critical: changes.map((change) => `Building count changed ${change}`),
  };
};

if (require.main === module) {
  const baseline = readBaseline();
  if (!baseline) {
    console.log('SG Rail diff: no HEAD baseline found, skipped');
    process.exit(0);
  }

  const current = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const lines = diffLines(baseline, current);
  const stations = diffStations(baseline, current);
  const exits = diffExits(baseline, current);
  const buildings = diffBuildings(baseline, current);
  const critical = [
    ...lines.critical,
    ...stations.critical,
    ...exits.critical,
    ...buildings.critical,
  ];

  console.log(`SG Rail diff (${FILE}): HEAD → working tree`);
  console.log(
    `features ${baseline.features.length} → ${current.features.length}`,
  );

  console.log(`\nLines: ${lines.changed.length} changed, ${lines.added.length} added, ${lines.removed.length} removed`);
  for (const line of lines.changed) {
    const delta = signed(line.lengthDelta);
    console.log(
      `  ~ ${line.name}: ${(line.lengthBefore / 1000).toFixed(2)} → ${(line.lengthAfter / 1000).toFixed(2)} km (${delta}), vertices ${line.verticesBefore} → ${line.verticesAfter}, max shift ${Math.round(line.shift)}m`,
    );
    for (const prop of line.props) console.log(`      ${prop}`);
  }
  for (const name of lines.added) console.log(`  + ${name}`);
  for (const name of lines.removed) console.log(`  - ${name}`);

  console.log(
    `\nStations: ${stations.added.length} added, ${stations.removed.length} removed, ${stations.moved.length} moved, ${stations.propChanges.length} with property changes`,
  );
  for (const station of stations.moved) {
    console.log(
      `  ~ ${station.name} (${station.code}) moved ${Math.round(station.distance)}m`,
    );
  }
  for (const station of stations.propChanges) {
    console.log(`  ~ ${station.name} (${station.code})`);
    for (const prop of station.props) console.log(`      ${prop}`);
  }
  for (const code of stations.added) console.log(`  + ${code}`);
  for (const code of stations.removed) console.log(`  - ${code}`);

  console.log(
    `\nExits: ${exits.moved} moved, ${exits.added} added, ${exits.removed} removed${exits.maxDistance ? `, max move ${Math.round(exits.maxDistance)}m` : ''}`,
  );
  console.log(
    `Buildings: ${buildings.before} → ${buildings.after}${buildings.changes.length ? `, ${buildings.changes.length} stations with count changes` : ''}`,
  );
  for (const change of buildings.changes) console.log(`  ~ ${change}`);

  console.log(critical.length ? '\nCRITICAL:' : '\nCritical: none');
  for (const item of critical) console.log(`  ! ${item}`);
}
