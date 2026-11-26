const path = require('path');
const {
  fetchOsmElement,
  fetchOsmMap,
  mergeElements,
  indexElements,
  filterOsmElements,
  getRouteRelationIds,
  getRouteStopNodes,
  bboxAroundCoords,
  sleep,
} = require('./lib/osm-api');
const { ROOT, writeJson } = require('./lib/rail-other');

const NETWORKS = {
  'sentosa-express': { routeMasterOsm: 9663250, padding: 0.0025 },
  'changi-skytrain': { routeMasterOsm: 2313372, padding: 0.003 },
};

async function fetchNetwork(networkId, { routeMasterOsm, padding }) {
  const elements = new Map();

  const masterElements = await fetchOsmElement(`relation/${routeMasterOsm}`);
  mergeElements(elements, masterElements);
  const master = masterElements.find(
    (element) => element.type === 'relation' && element.id === routeMasterOsm,
  );
  if (!master) throw new Error(`${networkId} route master not found`);

  const relationIds = getRouteRelationIds(master);
  if (!relationIds.length) throw new Error(`${networkId} route relations not found`);
  console.log(`Fetching ${relationIds.length} ${networkId} route relations...`);
  for (const id of relationIds) {
    const routeElements = await fetchOsmElement(`relation/${id}`);
    mergeElements(elements, routeElements);
    await sleep(250);
  }

  let index = indexElements([...elements.values()]);
  const relations = relationIds
    .map((id) => index.get(`relation/${id}`))
    .filter(Boolean);
  if (relations.length !== relationIds.length) {
    throw new Error(`Missing ${networkId} route relations`);
  }

  const stops = getRouteStopNodes(relations, index);
  if (!stops.length) throw new Error(`No stops found for ${networkId}`);
  const bbox = bboxAroundCoords(
    stops.map((stop) => [stop.lon, stop.lat]),
    padding,
  );

  console.log(`Fetching OSM map data for bbox ${bbox.join(',')}...`);
  mergeElements(
    elements,
    filterOsmElements(
      await fetchOsmMap(bbox),
      stops.map((stop) => [stop.lon, stop.lat]),
    ),
  );
  index = indexElements([...elements.values()]);

  const output = {
    source: 'https://www.openstreetmap.org/api/0.6',
    network: networkId,
    routeMasterOsm,
    bbox,
    elements: [...index.values()].sort((a, b) => {
      if (a.type !== b.type) return a.type.localeCompare(b.type);
      return a.id - b.id;
    }),
  };
  writeJson(path.join(ROOT, `data/raw/${networkId}-osm.json`), output);
  console.log(`Fetched ${output.elements.length} OSM elements`);
}

async function main() {
  for (const [networkId, config] of Object.entries(NETWORKS)) {
    await fetchNetwork(networkId, config);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
