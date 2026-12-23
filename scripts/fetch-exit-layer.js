const { fetch, writeFile } = require('../utils');

const DATASET = 'd_b39d3a0871985372d7e1637193335da5';
const POLL_URL = `https://api-open.data.gov.sg/v1/public/api/datasets/${DATASET}/poll-download`;
const OUTPUT = 'data/raw/Train_Station_Exit_Layer.json';

async function main() {
  const { body: poll } = await fetch(POLL_URL);
  const url = poll?.data?.url;
  if (!url) throw new Error('MRT exit download URL not found');

  const { body: geo } = await fetch(url);
  if (
    geo.type !== 'FeatureCollection' ||
    !Array.isArray(geo.features) ||
    !geo.features.length ||
    geo.features.some(
      (f) =>
        f.geometry?.type !== 'Point' ||
        !Array.isArray(f.geometry.coordinates) ||
        f.geometry.coordinates.length < 2 ||
        !f.geometry.coordinates.slice(0, 2).every(Number.isFinite) ||
        typeof f.properties?.STATION_NA !== 'string' ||
        typeof f.properties?.EXIT_CODE !== 'string',
    )
  ) {
    throw new Error('Invalid MRT exit GeoJSON');
  }

  writeFile(OUTPUT, geo);
  console.log(`Fetched ${geo.features.length} MRT exit features`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
