const fs = require('fs');
const path = require('path');

const RAW_DIR = 'data/raw';
const BUILD_SCRIPTS = [
  'scripts/build-geojson.js',
  'scripts/build-rail-other-geojson.js',
];
const GENERATED_RAW = new Set(['sg-station-codes.txt']);

const SOURCES = {
  'routes.citymapper.json': 'scripts/fetch-routes-citymapper.js',
  'wikipedia-mrt.json': 'scripts/fetch-mrt-wikipedia.js',
  'wikipedia-lrt.json': 'scripts/fetch-lrt-wikipedia.js',
  'master-plan-2025-rail-station-layer-geojson.geojson': 'scripts/fetch-master-plan.js',
  'Train_Station_Exit_Layer.json': 'scripts/fetch-exit-layer.js',
  'sentosa-express-osm.json': 'scripts/fetch-rail-other-osm.js',
  'changi-skytrain-osm.json': 'scripts/fetch-rail-other-osm.js',
  'changi-skytrain-service-patterns.json': 'scripts/fetch-changi-service-patterns.js',
};

const rawFiles = fs
  .readdirSync(RAW_DIR)
  .filter((file) => fs.statSync(path.join(RAW_DIR, file)).isFile());
const packageScripts = Object.values(require('../package.json').scripts).join('\n');
const buildInputs = new Set();
for (const script of BUILD_SCRIPTS) {
  const source = fs.readFileSync(script, 'utf8');
  for (const match of source.matchAll(/data\/raw\/([A-Za-z0-9._-]+)/g)) {
    buildInputs.add(match[1]);
  }
}

const errors = new Set();

for (const file of rawFiles) {
  if (GENERATED_RAW.has(file)) continue;
  if (!SOURCES[file]) errors.add(`No fetch script declared for ${RAW_DIR}/${file}`);
}

for (const [file, script] of Object.entries(SOURCES)) {
  if (!fs.existsSync(path.join(RAW_DIR, file))) {
    errors.add(`Missing source file ${RAW_DIR}/${file}`);
  }
  if (!fs.existsSync(script)) {
    errors.add(`Missing fetch script ${script}`);
  } else {
    const name = path.basename(script, '.js');
    if (!packageScripts.includes(name)) {
      errors.add(`${script} is not wired into an npm fetch script`);
    }
  }
}

for (const input of buildInputs) {
  if (GENERATED_RAW.has(input)) continue;
  if (!SOURCES[input]) errors.add(`Build reads undeclared raw file ${RAW_DIR}/${input}`);
}

const coordinateLiteral =
  /\[\s*(?:1\.\d{3,}|10[34]\.\d{3,})\s*,\s*(?:1\.\d{3,}|10[34]\.\d{3,})\s*\]/;
for (const file of fs.readdirSync('scripts')) {
  if (!file.endsWith('.js')) continue;
  const source = fs.readFileSync(path.join('scripts', file), 'utf8');
  if (coordinateLiteral.test(source)) {
    errors.add(`${file} contains a hard-coded coordinate literal`);
  }
}

console.log(`SG Rail source check: ${errors.size ? 'FAIL' : 'PASS'}`);
console.log(`raw sources ${Object.keys(SOURCES).length} | build inputs ${buildInputs.size}`);
for (const error of errors) console.log(`FAIL ${error}`);
if (errors.size) process.exitCode = 1;
