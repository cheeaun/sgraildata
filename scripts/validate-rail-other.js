const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ROOT, readJson } = require('./lib/rail-other');

const GEOJSON_FILE = path.join(ROOT, 'data/v1/sg-rail-other.geojson');
const SERVICE_PATTERNS = new Set(['bypass_shuttle', 'single_lane_shuttle']);

function main() {
  const errors = [];
  const content = fs.readFileSync(GEOJSON_FILE);
  const geojson = JSON.parse(content);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  if (geojson.type !== 'FeatureCollection') errors.push('GeoJSON is not a FeatureCollection');

  const counts = {
    station: 0,
    entrance: 0,
    line: 0,
    building: 0,
  };
  const zhNamesByNetwork = {
    'sentosa-express': 0,
    'changi-skytrain': 0,
  };
  const ids = new Set();

  for (const feature of geojson.features) {
    if (ids.has(feature.id)) errors.push(`Duplicate feature id: ${feature.id}`);
    ids.add(feature.id);

    if (feature.geometry.type === 'Point' && feature.properties.stop_type === 'station') {
      counts.station++;
      const [lon, lat] = feature.geometry.coordinates;
      if (lon < 103.6 || lon > 104.1 || lat < 1.1 || lat > 1.5) {
        errors.push(`Station outside Singapore bbox: ${feature.properties.name}`);
      }
      if (!feature.properties.network || !feature.properties.station_codes) {
        errors.push(`Station missing network/station_codes: ${feature.properties.name}`);
      }
      if (
        feature.properties['name_zh-Hans'] &&
        feature.properties.network in zhNamesByNetwork
      ) {
        zhNamesByNetwork[feature.properties.network]++;
      }
    } else if (feature.geometry.type === 'Point' && feature.properties.stop_type === 'entrance') {
      counts.entrance++;
    } else if (
      feature.geometry.type === 'LineString' ||
      feature.geometry.type === 'MultiLineString'
    ) {
      counts.line++;
      if (!feature.properties.line_color) {
        errors.push(`Line missing line_color: ${feature.properties.name}`);
      }
      if (feature.properties.network === 'changi-skytrain') {
        if (!feature.properties.service_pattern) {
          errors.push(`Changi line missing service_pattern: ${feature.properties.name}`);
        } else if (!SERVICE_PATTERNS.has(feature.properties.service_pattern)) {
          errors.push(
            `Changi line has unknown service_pattern: ${feature.properties.service_pattern}`,
          );
        }
      }

      const coordinateCount =
        feature.geometry.type === 'LineString'
          ? feature.geometry.coordinates.length
          : feature.geometry.coordinates.reduce((sum, line) => sum + line.length, 0);
      if (coordinateCount < 2) {
        errors.push(`Line has fewer than 2 coordinates: ${feature.properties.name}`);
      }
    } else if (
      feature.geometry.type === 'Polygon' ||
      feature.geometry.type === 'MultiPolygon'
    ) {
      counts.building++;
      if (feature.properties.type !== 'monorail') {
        errors.push(`Building has unexpected type: ${feature.properties.name}`);
      }
      if (!feature.properties.station_codes) {
        errors.push('Building missing station_codes');
      }
      if (typeof feature.properties.underground !== 'boolean') {
        errors.push(`Building missing underground flag: ${feature.properties.station_codes}`);
      }
    }
  }

  if (counts.station !== 11) errors.push(`Expected 11 stations, got ${counts.station}`);
  if (counts.line !== 6) errors.push(`Expected 6 lines, got ${counts.line}`);
  if (counts.building !== 13) errors.push(`Expected 13 buildings, got ${counts.building}`);
  if (counts.entrance !== 0) errors.push(`Expected 0 entrances, got ${counts.entrance}`);
  if (zhNamesByNetwork['sentosa-express'] !== 4) {
    errors.push(
      `Expected 4 Sentosa Express Chinese names, got ${zhNamesByNetwork['sentosa-express']}`,
    );
  }
  if (zhNamesByNetwork['changi-skytrain'] !== 0) {
    errors.push(
      `Expected 0 Changi Skytrain Chinese names, got ${zhNamesByNetwork['changi-skytrain']}`,
    );
  }

  console.log(`sha256 ${sha256}`);
  console.log('GeoJSON counts:', counts);
  console.log('Chinese names:', zhNamesByNetwork);

  if (errors.length) {
    console.error('Errors:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
  } else {
    console.log('Validation passed');
  }
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
