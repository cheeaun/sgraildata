const { writeFile } = require('../utils');

const DATASET = 'd_6f5107a8cf6c9a32439cffbfa9013423';
const POLL_URL = `https://api-open.data.gov.sg/v1/public/api/datasets/${DATASET}/poll-download`;
const OUTPUT = 'data/raw/master-plan-2025-rail-station-layer-geojson.geojson';
const USER_AGENT = 'sgraildata (https://github.com/cheeaun/sgraildata)';

async function main() {
  const poll = await fetch(POLL_URL, { headers: { 'User-Agent': USER_AGENT } });
  const pollBody = await poll.json();
  const url = pollBody?.data?.url;
  if (!url) throw new Error('Master Plan download URL not found');

  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok) throw new Error(`Master Plan HTTP ${response.status}`);
  const geo = await response.json();
  if (!Array.isArray(geo.features)) {
    throw new Error('Master Plan response is not a GeoJSON FeatureCollection');
  }

  writeFile(OUTPUT, geo);
  console.log(`Fetched ${geo.features.length} Master Plan features`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
