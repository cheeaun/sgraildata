const fs = require('fs');
const path = require('path');
const distance = require('@turf/distance').default;
const centerOfMass = require('@turf/center-of-mass').default;
const booleanPointInPolygon = require('@turf/boolean-point-in-polygon').default;
const { point, lineString, polygon } = require('@turf/helpers');
const turf = require('@turf/turf');
const namer = require('color-namer');
const {
  indexElements,
  getRouteRelationIds,
} = require('./osm-api');

const ROOT = path.resolve(__dirname, '../..');

function hash(str) {
  let hash = 5381;
  let i = str.length;
  while (i) hash = (hash * 33) ^ str.charCodeAt(--i);
  return hash >>> 0;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, '\t'));
  console.log(`File written: ${file}`);
}

function getElement(index, ref) {
  const element = index.get(ref);
  if (!element) throw new Error(`Missing OSM element: ${ref}`);
  return element;
}

function haversineMeters(a, b) {
  return distance(point(a), point(b), { units: 'kilometers' }) * 1000;
}

function colorName(hex) {
  try {
    return namer(hex).html[0].name.toLowerCase();
  } catch (error) {
    return 'gray';
  }
}

function normalizeToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function naturalCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'en', {
    numeric: true,
    sensitivity: 'base',
  });
}

function getWayCoords(way, osmIndex) {
  if (!way || way.type !== 'way') return [];
  return way.nodes
    .map((nodeId) => osmIndex.get(`node/${nodeId}`))
    .filter(Boolean)
    .map((node) => [node.lon, node.lat]);
}

function getElementCoord(element, osmIndex) {
  if (element.type === 'node') return [element.lon, element.lat];
  if (element.type === 'way') {
    const coords = getWayCoords(element, osmIndex);
    if (coords.length < 3) throw new Error(`Way has too few nodes: ${element.id}`);
    const ring = coords.slice();
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
    return centerOfMass(polygon([ring])).geometry.coordinates;
  }
  throw new Error(`Unsupported element type: ${element.type}`);
}

function getStopNodes(element, osmIndex) {
  if (!element || !element.members) return [];
  return element.members
    .filter((member) => member.type === 'node')
    .map((member) => osmIndex.get(`node/${member.ref}`))
    .filter((node) => {
      if (!node || !node.tags) return false;
      return node.tags.railway === 'stop' || node.tags.public_transport === 'stop_position';
    });
}

function stationKey(element) {
  return `${element.type}/${element.id}`;
}

function buildStopAreaMap(osmIndex) {
  const map = new Map();
  for (const element of osmIndex.values()) {
    if (element.type !== 'relation' || !element.members || !element.tags) continue;
    if (
      element.tags.type !== 'public_transport' &&
      element.tags.public_transport !== 'stop_area'
    ) {
      continue;
    }
    for (const member of element.members) {
      if (member.type !== 'node') continue;
      if (!map.has(member.ref)) map.set(member.ref, element);
    }
  }
  return map;
}

function isStationElement(element) {
  if (!element || !element.tags) return false;
  if (element.tags.public_transport === 'stop_position') return false;
  return (
    element.tags.railway === 'station' ||
    element.tags.public_transport === 'station'
  );
}

function findStationForStop(stopNode, osmIndex, stopAreaByNode) {
  const stopArea = stopAreaByNode.get(stopNode.id);
  if (stopArea) {
    for (const member of stopArea.members) {
      if (member.type === 'node' && member.ref === stopNode.id) continue;
      const element = osmIndex.get(`${member.type}/${member.ref}`);
      if (isStationElement(element)) return element;
    }
  }

  let best = null;
  for (const element of osmIndex.values()) {
    if (!isStationElement(element)) continue;
    if (element.type !== 'node' && element.type !== 'way') continue;
    let coord;
    try {
      coord = getElementCoord(element, osmIndex);
    } catch (error) {
      continue;
    }
    const d = haversineMeters([stopNode.lon, stopNode.lat], coord);
    if (d <= 150 && (!best || d < best.distance)) best = { element, distance: d };
  }
  return best ? best.element : null;
}

function getNameMatch(name, station) {
  const value = normalizeToken(name);
  if (!value) return false;
  const tokens = [station.code, station.name]
    .map(normalizeToken)
    .filter(Boolean);
  for (const token of tokens) {
    if (value === token) return true;
    if (value === `station${token}`) return true;
    if (value === `${token}station`) return true;
  }
  return false;
}

function isStationTaggedBuilding(tags) {
  return (
    tags.railway === 'station' ||
    tags.public_transport === 'station' ||
    tags.building === 'train_station' ||
    tags.building === 'transportation'
  );
}

function discoverBuildings(stations, osmIndex) {
  const candidates = [];
  for (const element of osmIndex.values()) {
    if (element.type !== 'way' || !element.tags) continue;
    if (!element.tags.building && !isStationTaggedBuilding(element.tags)) continue;
    if (element.tags.aeroway === 'terminal') continue;
    candidates.push(element);
  }

  const buildings = [];
  for (const station of stations) {
    const stationCandidates = [];
    for (const way of candidates) {
      const coords = getWayCoords(way, osmIndex);
      if (coords.length < 3) continue;
      const ring = coords.slice();
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
      let center;
      let contains = false;
      try {
        center = centerOfMass(polygon([ring])).geometry.coordinates;
        contains = booleanPointInPolygon(point(station.coord), polygon([ring]));
      } catch (error) {
        continue;
      }
      const d = haversineMeters(station.coord, center);
      if (d > 300) continue;
      stationCandidates.push({
        way,
        ring,
        contains,
        distance: d,
        stationTagged: isStationTaggedBuilding(way.tags),
        nameMatch: getNameMatch(way.tags.name, station),
        isRoof: way.tags.building === 'roof',
      });
    }

    const specific = stationCandidates.filter(
      (candidate) =>
        candidate.nameMatch ||
        (candidate.stationTagged &&
          (candidate.contains ||
            (!candidate.way.tags.name && candidate.distance <= 250))),
    );
    const containing = stationCandidates.filter(
      (candidate) => candidate.contains && !candidate.isRoof,
    );
    const selected = specific.length
      ? specific.concat(
          containing.filter((candidate) =>
            /depot|station|skytrain|monorail|transport/i.test(
              candidate.way.tags.name || '',
            ),
          ),
        )
      : containing;

    const selectedByName = new Map();
    for (const candidate of selected) {
      const nameKey = normalizeToken(candidate.way.tags.name);
      const key = nameKey || `way/${candidate.way.id}`;
      const existing = selectedByName.get(key);
      if (!existing) {
        selectedByName.set(key, candidate);
        continue;
      }
      if (!existing.contains && candidate.contains) {
        selectedByName.set(key, candidate);
      } else if (
        existing.contains === candidate.contains &&
        candidate.distance < existing.distance
      ) {
        selectedByName.set(key, candidate);
      }
    }

    const seen = new Set();
    for (const candidate of selectedByName.values()) {
      const way = candidate.way;
      if (seen.has(way.id)) continue;
      seen.add(way.id);
      const level = Number(way.tags.level);
      buildings.push({
        type: 'Feature',
        id: hash(`building:${station.network}:${way.id}`),
        properties: {
          station_codes: station.code,
          underground: Number.isFinite(level) && level < 0,
          type: 'monorail',
        },
        geometry: polygon([candidate.ring]).geometry,
      });
    }
  }
  return buildings;
}

function buildNetwork(systemId, master) {
  const tags = master.tags || {};
  return {
    id: systemId,
    name: tags.name || tags['name:en'] || systemId,
    colour: tags.colour || '#757575',
  };
}

function buildSystem(systemId, raw) {
  const osmIndex = indexElements(raw.elements);
  const master = getElement(osmIndex, `relation/${raw.routeMasterOsm}`);
  const network = buildNetwork(systemId, master);
  const stopAreaByNode = buildStopAreaMap(osmIndex);
  const routeIds = getRouteRelationIds(master);
  const routeRelations = routeIds.map((id) => getElement(osmIndex, `relation/${id}`));

  const rawRoutes = [];
  for (const relation of routeRelations) {
    const stops = getStopNodes(relation, osmIndex);
    const stationKeys = [];
    const stationByKey = new Map();
    for (const stop of stops) {
      const station = findStationForStop(stop, osmIndex, stopAreaByNode);
      if (!station) {
        console.warn(`Cannot map stop ${stop.id} to a station in ${systemId}`);
        continue;
      }
      const key = stationKey(station);
      if (!stationByKey.has(key)) {
        stationByKey.set(key, { station, stops: [] });
        stationKeys.push(key);
      }
      stationByKey.get(key).stops.push(stop);
    }
    rawRoutes.push({
      relation,
      stationKeys,
      stationByKey,
    });
  }

  const stationElements = new Map();
  for (const route of rawRoutes) {
    for (const [key, value] of route.stationByKey) {
      if (!stationElements.has(key)) stationElements.set(key, value.station);
    }
  }

  const stations = [];
  for (const [key, element] of stationElements) {
    const tags = element.tags || {};
    const name = tags.name || tags['name:en'] || tags.ref || String(element.id);
    const code = tags.asset_ref || tags.ref || name;
    const coord = getElementCoord(element, osmIndex);
    stations.push({
      key,
      id: code,
      network: systemId,
      name,
      code,
      nameZh: tags['name:zh'] || null,
      coord,
      osm: key,
    });
  }
  stations.sort((a, b) => naturalCompare(a.code, b.code));
  const stationByKey = new Map(stations.map((station) => [station.key, station]));

  const groups = new Map();
  for (const route of rawRoutes) {
    const sortedKeys = route.stationKeys
      .slice()
      .sort((a, b) => naturalCompare(stationByKey.get(a).code, stationByKey.get(b).code));
    const groupKey = sortedKeys.join('|');
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push({ ...route, sortedKeys });
  }

  const routeCount = groups.size;
  const routes = [];
  for (const entries of groups.values()) {
    const representative = entries
      .slice()
      .sort((a, b) => {
        const waysA = a.relation.members.filter((member) => member.type === 'way').length;
        const waysB = b.relation.members.filter((member) => member.type === 'way').length;
        return waysB - waysA || a.relation.id - b.relation.id;
      })[0];
    const stationKeys = representative.sortedKeys;
    const routeStations = stationKeys.map((key) => stationByKey.get(key));
    const stopNodesByStation = {};
    for (const station of routeStations) {
      let stop = representative.stationByKey.get(station.key);
      if (!stop) {
        for (const entry of entries) {
          stop = entry.stationByKey.get(station.key);
          if (stop) break;
        }
      }
      stopNodesByStation[station.id] = stop ? stop.stops[0] : null;
    }
    const first = routeStations[0];
    const last = routeStations[routeStations.length - 1];
    const id =
      routeCount === 1
        ? network.id
        : `${network.id}-${slugify(first.code)}-${slugify(last.code)}`;
    const name =
      routeCount === 1
        ? network.name
        : `Skytrain ${first.code}–${last.code}`;
    const osmRelations = entries.map((entry) => entry.relation.id);
    routes.push({
      id,
      network: systemId,
      name,
      stations: routeStations.map((station) => station.id),
      stopNodesByStation,
      osmRelations,
    });
  }
  routes.sort((a, b) => naturalCompare(a.name, b.name));

  const buildings = discoverBuildings(stations, osmIndex);
  return { network, stations, routes, buildings, osmIndex };
}

function getRouteRelations(route, osmIndex) {
  return route.osmRelations.map((id) => getElement(osmIndex, `relation/${id}`));
}

function getRouteWays(route, osmIndex) {
  const ways = new Map();
  for (const relation of getRouteRelations(route, osmIndex)) {
    for (const member of relation.members) {
      if (member.type !== 'way') continue;
      const way = osmIndex.get(`way/${member.ref}`);
      if (way) ways.set(way.id, way);
    }
  }
  return [...ways.values()];
}

function buildGraph(ways, osmIndex) {
  const nodes = new Map();
  const adjacency = new Map();

  const addEdge = (from, to) => {
    const fromNode = nodes.get(from);
    const toNode = nodes.get(to);
    if (!fromNode || !toNode) return;
    const weight = haversineMeters(
      [fromNode.lon, fromNode.lat],
      [toNode.lon, toNode.lat],
    );
    if (!adjacency.has(from)) adjacency.set(from, []);
    if (!adjacency.has(to)) adjacency.set(to, []);
    adjacency.get(from).push({ to, weight });
    adjacency.get(to).push({ to: from, weight });
  };

  for (const way of ways) {
    const nodeIds = way.nodes.filter((nodeId) => osmIndex.has(`node/${nodeId}`));
    for (const nodeId of nodeIds) {
      const id = String(nodeId);
      if (!nodes.has(id)) nodes.set(id, osmIndex.get(`node/${nodeId}`));
    }
    for (let i = 1; i < nodeIds.length; i++) {
      addEdge(String(nodeIds[i - 1]), String(nodeIds[i]));
    }
  }

  return { nodes, adjacency };
}

function shortestPath(graph, sourceId, targetId) {
  if (sourceId === targetId) return [sourceId];
  const distances = new Map([[sourceId, 0]]);
  const previous = new Map();
  const visited = new Set();
  const queue = [{ id: sourceId, distance: 0 }];

  while (queue.length) {
    queue.sort((a, b) => a.distance - b.distance);
    const current = queue.shift();
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    if (current.id === targetId) break;

    for (const edge of graph.adjacency.get(current.id) || []) {
      if (visited.has(edge.to)) continue;
      const nextDistance = current.distance + edge.weight;
      if (nextDistance < (distances.get(edge.to) ?? Infinity)) {
        distances.set(edge.to, nextDistance);
        previous.set(edge.to, current.id);
        queue.push({ id: edge.to, distance: nextDistance });
      }
    }
  }

  if (!distances.has(targetId)) return null;

  const result = [targetId];
  let current = targetId;
  while (current !== sourceId) {
    current = previous.get(current);
    if (!current) return null;
    result.push(current);
  }
  return result.reverse();
}

function nearestGraphNode(graph, coord, maxMeters = 25) {
  let best = null;
  for (const [id, node] of graph.nodes) {
    const d = haversineMeters(coord, [node.lon, node.lat]);
    if (d <= maxMeters && (!best || d < best.distance)) {
      best = { id, distance: d };
    }
  }
  return best ? best.id : null;
}

function dedupeCoords(coords) {
  return coords.filter((coord, index) => {
    if (index === 0) return true;
    const previous = coords[index - 1];
    return coord[0] !== previous[0] || coord[1] !== previous[1];
  });
}

function getRoutePath(route, osmIndex) {
  const ways = getRouteWays(route, osmIndex);
  if (!ways.length) throw new Error(`No ways found for route ${route.id}`);

  const graph = buildGraph(ways, osmIndex);
  const firstStation = route.stations[0];
  const lastStation = route.stations[route.stations.length - 1];
  const sourceStop = route.stopNodesByStation[firstStation];
  const targetStop = route.stopNodesByStation[lastStation];
  if (!sourceStop || !targetStop) {
    throw new Error(`Missing endpoint stop for route ${route.id}`);
  }

  let sourceId = String(sourceStop.id);
  let targetId = String(targetStop.id);
  let path = shortestPath(graph, sourceId, targetId);

  if (!path) {
    sourceId = nearestGraphNode(graph, [sourceStop.lon, sourceStop.lat]);
    targetId = nearestGraphNode(graph, [targetStop.lon, targetStop.lat]);
    if (sourceId && targetId) path = shortestPath(graph, sourceId, targetId);
  }

  let coordinates;
  if (path) {
    coordinates = path.map((id) => {
      const node = graph.nodes.get(id);
      return [node.lon, node.lat];
    });
  } else {
    coordinates = [];
    for (const way of ways) coordinates.push(...getWayCoords(way, osmIndex));
    console.warn(`No connected path for ${route.id}; falling back to member way union`);
  }

  coordinates = dedupeCoords(coordinates);
  if (coordinates.length < 2) throw new Error(`Route ${route.id} has fewer than 2 coordinates`);

  const lengthMeters = turf.length(lineString(coordinates), {
    units: 'kilometers',
  }) * 1000;

  return { coordinates, lengthMeters };
}

function buildModel(raws) {
  const networks = {};
  const stations = [];
  const routes = [];
  const buildings = [];
  const osmIndexes = new Map();

  for (const [systemId, raw] of Object.entries(raws)) {
    if (!raw) throw new Error(`Missing raw OSM data for ${systemId}`);
    const system = buildSystem(systemId, raw);
    networks[systemId] = system.network;
    stations.push(...system.stations);
    routes.push(...system.routes);
    buildings.push(...system.buildings);
    osmIndexes.set(systemId, system.osmIndex);
  }

  const networkOrder = new Map(Object.keys(raws).map((id, index) => [id, index]));
  stations.sort((a, b) => {
    const network = networkOrder.get(a.network) - networkOrder.get(b.network);
    if (network !== 0) return network;
    return naturalCompare(a.code, b.code);
  });
  routes.sort((a, b) => {
    const network = networkOrder.get(a.network) - networkOrder.get(b.network);
    if (network !== 0) return network;
    return naturalCompare(a.name, b.name);
  });
  const stationOrder = new Map(
    stations.map((station, index) => [station.code, index]),
  );
  buildings.sort((a, b) => {
    const stationA = stationOrder.get(a.properties.station_codes) ?? 0;
    const stationB = stationOrder.get(b.properties.station_codes) ?? 0;
    return stationA - stationB;
  });

  const model = { networks, stations, routes, buildings, osmIndexes };
  return model;
}

module.exports = {
  ROOT,
  hash,
  readJson,
  writeJson,
  colorName,
  buildModel,
  getRoutePath,
  point,
  lineString,
};
