const { fetch } = require('../../utils');
const { version } = require('../../package.json');

const OSM_API = 'https://www.openstreetmap.org/api/0.6';
const USER_AGENT = `sgraildata/${version} (https://github.com/cheeaun/sgraildata)`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function refToPath(ref) {
  const [type, id] = ref.split('/');
  if (type === 'node') return `node/${id}.json`;
  if (type === 'way') return `way/${id}/full.json`;
  if (type === 'relation') return `relation/${id}/full.json`;
  throw new Error(`Unsupported OSM ref: ${ref}`);
}

async function fetchOsm(pathname) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { body } = await fetch(`${OSM_API}/${pathname}`, {
        headers: { 'User-Agent': USER_AGENT },
      });
      return body;
    } catch (error) {
      if (attempt === 2) throw error;
      console.warn(`Retrying ${pathname}: ${error.message}`);
      await sleep(1000 * (attempt + 1));
    }
  }
}

async function fetchOsmElement(ref) {
  const body = await fetchOsm(refToPath(ref));
  return body.elements || [];
}

async function fetchOsmMap(bbox) {
  const value = Array.isArray(bbox) ? bbox.join(',') : bbox;
  const body = await fetchOsm(`map.json?bbox=${value}`);
  return body.elements || [];
}

function mergeElements(target, elements) {
  for (const element of elements || []) {
    const key = `${element.type}/${element.id}`;
    const existing = target.get(key);
    if (!existing || (element.version || 0) >= (existing.version || 0)) {
      target.set(key, element);
    }
  }
}

function indexElements(elements) {
  const index = new Map();
  for (const element of elements) index.set(`${element.type}/${element.id}`, element);
  return index;
}

function distanceMeters(a, b) {
  const toRadians = (value) => (value * Math.PI) / 180;
  const lat1 = toRadians(a[1]);
  const lat2 = toRadians(b[1]);
  const deltaLat = toRadians(b[1] - a[1]);
  const deltaLon = toRadians(b[0] - a[0]);
  const h =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

function filterOsmElements(elements, centers = [], radiusMeters = 300) {
  const index = indexElements(elements);
  const keep = new Set();

  const isNear = (way) => {
    if (!centers.length) return true;
    for (const nodeId of way.nodes || []) {
      const node = index.get(`node/${nodeId}`);
      if (!node) continue;
      for (const center of centers) {
        if (distanceMeters([node.lon, node.lat], center) <= radiusMeters) {
          return true;
        }
      }
    }
    return false;
  };

  const add = (element) => {
    if (!element) return;
    const key = `${element.type}/${element.id}`;
    if (keep.has(key)) return;
    keep.add(key);
    if (element.type === 'way' && element.nodes) {
      for (const id of element.nodes) add(index.get(`node/${id}`));
    }
    if (element.type === 'relation' && element.members) {
      for (const member of element.members) {
        add(index.get(`${member.type}/${member.ref}`));
      }
    }
  };

  for (const element of elements) {
    if (!element.tags) continue;
    if (
      element.type === 'way' &&
      (element.tags.aeroway === 'terminal' ||
        element.tags.railway === 'station' ||
        element.tags.public_transport === 'station')
    ) {
      add(element);
    } else if (element.type === 'way' && element.tags.building) {
      if (isNear(element)) add(element);
    } else if (
      element.type === 'node' &&
      (element.tags.railway === 'station' ||
        element.tags.public_transport === 'station')
    ) {
      add(element);
    } else if (
      element.type === 'relation' &&
      (element.tags.type === 'public_transport' ||
        element.tags.public_transport === 'stop_area')
    ) {
      add(element);
    }
  }

  return [...keep].map((key) => index.get(key)).filter(Boolean);
}

function getRouteRelationIds(master) {
  return master.members
    .filter((member) => member.type === 'relation')
    .map((member) => member.ref);
}

function getRouteStopNodes(relations, osmIndex) {
  const nodes = new Map();
  for (const relation of relations) {
    for (const member of relation.members || []) {
      if (member.type !== 'node') continue;
      if (!['stop', 'stop_entry_only', 'stop_exit_only'].includes(member.role)) continue;
      const node = osmIndex.get(`node/${member.ref}`);
      if (!node || !node.tags) continue;
      if (node.tags.railway !== 'stop' && node.tags.public_transport !== 'stop_position') {
        continue;
      }
      nodes.set(node.id, node);
    }
  }
  return [...nodes.values()];
}

function bboxAroundCoords(coords, pad) {
  const lons = coords.map((coord) => coord[0]);
  const lats = coords.map((coord) => coord[1]);
  return [
    Math.min(...lons) - pad,
    Math.min(...lats) - pad,
    Math.max(...lons) + pad,
    Math.max(...lats) + pad,
  ];
}

module.exports = {
  sleep,
  fetchOsmElement,
  fetchOsmMap,
  mergeElements,
  indexElements,
  filterOsmElements,
  getRouteRelationIds,
  getRouteStopNodes,
  bboxAroundCoords,
};
