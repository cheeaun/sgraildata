const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveExitStation } = require('../scripts/lib/exit-station');

const stations = [
  { name: 'Paya Lebar', codes: ['EW8', 'CC9'] },
  { name: 'Sungei Bedok', codes: ['DT37', 'TE31'] },
  { name: 'Xilin', codes: ['DT36'] },
];

test('legacy and code-based exit records preserve station identity and exit name', () => {
  const old = resolveExitStation(
    { stn_name: 'PAYA LEBAR MRT STATION', exit_code: 'Exit E' },
    stations,
  );
  assert.deepEqual(
    resolveExitStation({ STATION_NA: 'CC9', EXIT_CODE: 'E' }, stations),
    old,
  );
  assert.deepEqual(old.codes, ['EW8', 'CC9']);
});

test('combined code resolves to the full interchange', () => {
  assert.deepEqual(
    resolveExitStation({ STATION_NA: 'DT37 / TE31', EXIT_CODE: '3' }, stations),
    { stationName: 'SUNGEI BEDOK MRT STATION', exit: '3', codes: ['DT37', 'TE31'] },
  );
});

test('named new-format exits and numeric codes', () => {
  assert.deepEqual(
    resolveExitStation({ STATION_NA: 'XILIN MRT STATION', EXIT_CODE: 'Exit 2' }, stations),
    resolveExitStation({ STATION_NA: 'DT36', EXIT_CODE: '2' }, stations),
  );
});

test('unresolved, mismatched interchange codes and null exits are skipped', () => {
  for (const props of [
    { STATION_NA: 'DT99', EXIT_CODE: '1' },
    { STATION_NA: 'DT36 / TE31', EXIT_CODE: '1' },
    { STATION_NA: 'DT36', EXIT_CODE: 'Null' },
    { STATION_NA: 'DT36', EXIT_CODE: null },
  ]) assert.equal(resolveExitStation(props, stations), null);
});
