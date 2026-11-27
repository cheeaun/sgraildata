const path = require('path');
const { simplify } = require('@turf/turf');
const { sortKeys } = require('../utils');
const {
  ROOT,
  hash,
  readJson,
  writeJson,
  buildModel,
  colorName,
  getRoutePath,
  point,
  lineString,
} = require('./lib/rail-other');

const SIMPLIFY_TOLERANCE = {
  'sentosa-express': 0.000005,
  'changi-skytrain': 0.00002,
};

function round(value) {
  return Number(value.toFixed(6));
}

function stationFeature(station, model) {
  const network = model.networks[station.network];
  const properties = {
    name: station.name,
    network: station.network,
    network_count: 1,
    station_codes: station.code,
    station_colors: colorName(network.colour),
    stop_type: 'station',
    mode: 'monorail',
  };
  if (station.nameZh) properties['name_zh-Hans'] = station.nameZh;

  return point(
    [round(station.coord[0]), round(station.coord[1])],
    properties,
    { id: hash(`station:${station.network}:${station.code}`) },
  );
}

function lineFeature(route, model, servicePatterns) {
  const network = model.networks[route.network];
  const routePath = getRoutePath(route, model.osmIndexes.get(route.network));
  const servicePattern = servicePatterns.get(route.id);
  if (route.network === 'changi-skytrain' && !servicePattern) {
    throw new Error(`Missing service_pattern for ${route.id}`);
  }
  const properties = {
    name: route.name,
    network: route.network,
    line_color: colorName(network.colour),
    mode: 'monorail',
  };
  if (servicePattern) properties.service_pattern = servicePattern;

  const tolerance = SIMPLIFY_TOLERANCE[route.network];
  let coordinates = routePath.coordinates;
  if (tolerance) {
    coordinates = simplify(lineString(coordinates), {
      tolerance,
      highQuality: true,
      mutate: true,
    }).geometry.coordinates;
  }
  coordinates = coordinates.map(([lon, lat]) => [round(lon), round(lat)]);

  console.log(
    `  ${route.id}: ${Math.round(routePath.lengthMeters)} m, ${coordinates.length} pts`,
  );
  return lineString(coordinates, properties, {
    id: hash(`line:${route.id}`),
  });
}

function main() {
  const sentosaOsm = readJson(path.join(ROOT, 'data/raw/sentosa-express-osm.json'));
  const changiOsm = readJson(path.join(ROOT, 'data/raw/changi-skytrain-osm.json'));
  const servicePatterns = new Map(
    readJson(
      path.join(ROOT, 'data/raw/changi-skytrain-service-patterns.json'),
    ).map((entry) => [entry.route, entry.service_pattern]),
  );
  const model = buildModel(
    {
      'sentosa-express': sentosaOsm,
      'changi-skytrain': changiOsm,
    },
  );
  const stations = model.stations
    .map((station) => stationFeature(station, model))
    .sort((a, b) => {
      const network = a.properties.network.localeCompare(b.properties.network);
      if (network !== 0) return network;
      return a.properties.name.localeCompare(b.properties.name);
    });

  console.log('Building lines...');
  const lines = model.routes
    .map((route) => lineFeature(route, model, servicePatterns))
    .sort((a, b) => {
      const network = a.properties.network.localeCompare(b.properties.network);
      if (network !== 0) return network;
      return a.properties.name.localeCompare(b.properties.name);
    });

  const buildings = model.buildings.sort(
    (a, b) =>
      a.properties.station_codes.localeCompare(b.properties.station_codes) ||
      a.id - b.id ||
      JSON.stringify(a.geometry.coordinates).localeCompare(
        JSON.stringify(b.geometry.coordinates),
      ),
  );

  const geojson = {
    type: 'FeatureCollection',
    features: [...stations, ...lines, ...buildings],
  };

  writeJson(
    path.join(ROOT, 'data/v1/sg-rail-other.geojson'),
    sortKeys(geojson),
  );

  const counts = {
    stations: stations.length,
    lines: lines.length,
    buildings: buildings.length,
  };
  console.log('Counts:', counts);

  if (counts.stations !== 11) console.warn(`Expected 11 stations, got ${counts.stations}`);
  if (counts.lines !== 6) console.warn(`Expected 6 lines, got ${counts.lines}`);
  if (counts.buildings !== 13) console.warn(`Expected 13 buildings, got ${counts.buildings}`);
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
