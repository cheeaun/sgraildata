const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const pointToLineDistance = require('@turf/point-to-line-distance').default;
const { stops } = require('../data/raw/routes.citymapper.json');
const rawExits = require('../data/raw/Train_Station_Exit_Layer.json').features;
const { features } = JSON.parse(fs.readFileSync('data/v1/sg-rail.geojson', 'utf8'));
const stations = features.filter((f) => f.properties.stop_type === 'station');
const exits = features.filter((f) => f.properties.stop_type === 'entrance');
const byName = new Map(stations.map((s) => [s.properties.name.toUpperCase(), s]));

test('every Citymapper stop has a station marker', () => {
  for (const { name } of Object.values(stops)) {
    const marker = byName.get(name.trim().toUpperCase());
    assert.equal(marker?.geometry.type, 'Point', name);
  }
});

test('each mapped LTA exit retains its position, label and full station codes', () => {
  // Match independently of the generator. IDs and exit labels can repeat.
  const remaining = [...exits];
  for (const { properties, geometry } of rawExits) {
    const ref = (properties.STATION_NA ?? properties.stn_name).trim().toUpperCase();
    const name = ref.replace(/\s+[ML]RT STATION$/, '');
    const codes = ref.split(/\s*\/\s*/);
    const station = byName.get(name) ?? stations.find((s) =>
      codes.every((code) => s.properties.station_codes.split('-').includes(code)),
    );
    // LTA lists Marina South ahead of Citymapper.
    if (!station && name === 'MARINA SOUTH') continue;
    assert.ok(station, 'Unknown LTA station ' + ref);

    const label = (properties.EXIT_CODE ?? properties.exit_code)
      .trim().toUpperCase().replace(/^EXIT\s+/, '');
    const index = remaining.findIndex((exit) =>
      exit.properties.station_codes === station.properties.station_codes &&
      exit.properties.name === label &&
      geometry.coordinates.slice(0, 2).every((value, i) =>
        Math.round(value * 1e6) / 1e6 === exit.geometry.coordinates[i],
      ),
    );
    assert.notEqual(index, -1, ref + ' exit ' + label);
    remaining.splice(index, 1);
  }
});

function checkExits(name, codes, labels) {
  assert.equal(byName.get(name.toUpperCase())?.properties.station_codes, codes, name);
  for (const label of labels) {
    assert.ok(exits.some((e) =>
      e.properties.station_codes === codes && e.properties.name === label,
    ), name + ' exit ' + label);
  }
}

test('Paya Lebar exits E and F retain both interchange codes', () => {
  checkExits('Paya Lebar', 'EW8-CC9', ['E', 'F']);
});

const downtown = 'Downtown Line';
const thomson = 'Thomson-East Coast Line';
for (const [name, codes, labels, lines] of [
  ['Xilin', 'DT36', ['1', '2', '3'], [downtown]],
  ['Sungei Bedok', 'DT37-TE31', ['1', '2', '3'], [downtown, thomson]],
  ['Bedok South', 'TE30', ['1', '2', '3', '4', '5'], [thomson]],
]) {
  test(name + ' has its exits, building and a marker on each serving line', () => {
    checkExits(name, codes, labels);
    assert.ok(features.some((f) =>
      f.geometry.type === 'Polygon' && f.properties.station_codes === codes,
    ), name + ' building');

    const marker = byName.get(name.toUpperCase());
    for (const line of lines) {
      const track = features.find((f) => f.properties.name === line);
      assert.ok(track, line);
      const distance = pointToLineDistance(marker, track, { units: 'meters' });
      // Apply the dataset validator's tolerance separately to each line.
      assert.ok(distance <= 300, name + ' is ' + distance + ' m from ' + line);
    }
  });
}
