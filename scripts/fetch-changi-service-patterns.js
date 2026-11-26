const path = require('path');
const { version } = require('../package.json');
const { ROOT, readJson, writeJson, buildModel } = require('./lib/rail-other');

const PAGE = 'Changi Airport Skytrain';
const API = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&titles=${encodeURIComponent(PAGE)}&format=json&formatversion=2`;
const URL = 'https://en.wikipedia.org/wiki/Changi_Airport_Skytrain#System';
const USER_AGENT = `sgraildata/${version} (https://github.com/cheeaun/sgraildata)`;

async function main() {
  const response = await fetch(API, {
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!response.ok) throw new Error(`Wikipedia HTTP ${response.status}`);
  const body = await response.json();
  const page = body.query && body.query.pages && body.query.pages[0];
  const text = page && page.extract;
  if (!text) throw new Error('Wikipedia extract not found');
  if (!/single-lane shuttles for the rest of the system/i.test(text)) {
    throw new Error('Single-lane shuttle statement not found');
  }

  const bypassClause = text.match(
    /bypass shuttle(.*?)and single-lane shuttles/i,
  );
  if (!bypassClause) throw new Error('Bypass shuttle clause not found');
  const bypassStations = [
    ...new Set(
      [...bypassClause[1].matchAll(/Station ([A-Z])/g)].map(
        (match) => match[1],
      ),
    ),
  ].sort();
  if (bypassStations.length !== 2) {
    throw new Error(`Expected 2 bypass stations, got ${bypassStations.length}`);
  }

  const raw = readJson(path.join(ROOT, 'data/raw/changi-skytrain-osm.json'));
  const model = buildModel({ 'changi-skytrain': raw });
  const entries = model.routes.map((route) => {
    const codes = route.stations.slice().sort();
    const isBypass =
      codes.length === 2 &&
      codes[0] === bypassStations[0] &&
      codes[1] === bypassStations[1];
    return {
      route: route.id,
      service_pattern: isBypass ? 'bypass_shuttle' : 'single_lane_shuttle',
      source: `Wikipedia: ${PAGE} (System), citing MHI Technical Review Vol.44 No.2`,
      url: URL,
    };
  });

  writeJson(
    path.join(ROOT, 'data/raw/changi-skytrain-service-patterns.json'),
    entries,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});