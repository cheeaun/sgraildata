const { fetch, readFile, writeFile } = require('../utils');
const cheerio = require('cheerio');

const data = [];
const names = [];

function scrapeTable($, $table, include = () => true) {
  $table.find('tr').each((i, row) => {
    const $th = $(row).find('th').first();
    if (!$th.length) return;

    const $a = $th.find('a');
    const url = $a.length
      ? $a.attr('href').replace(/^\/\/en\.wikipedia\.org/, '')
      : null;
    const title =
      $a.length && $a.attr('title') ? $a.attr('title').trim() : null;
    const name = $a.length ? $a.text().trim() : $th.text().trim();

    if (!name || names.includes(name) || !include(name)) return;

    const $tds = $(row).find('td');
    if ($tds.length < 3) return;

    if ($(row).text().includes('TBA')) return;

    const $codeTd = $tds.eq(2);
    const $codes = $codeTd.find('b');
    if (!$codes.length) return;

    const codes = $codes.map((i, el) => $(el).text().trim()).get();

    const $td0 = $tds.eq(0);
    $td0.find('sup').remove();
    const name_zh_Hans = $td0.text().trim();

    const $td1 = $tds.eq(1);
    $td1.find('sup').remove();
    const name_ta = $td1.text().trim();

    data.push({ codes, name, name_zh_Hans, name_ta, title, url });
    names.push(name);
  });
}

fetch('https://en.wikipedia.org/wiki/List_of_Singapore_MRT_stations', {
  responseType: 'text',
}).then((res) => {
  const $ = cheerio.load(res.body);
  const $inOperation = $('[data-mw-section-id="3"]');
  scrapeTable($, $inOperation.find('table.wikitable').first());

  // Citymapper can publish the tracks/stops just before an opening. Include
  // those stations from Wikipedia's future table, but not unrelated projects.
  const { stops } = readFile('data/raw/routes.citymapper.json');
  const mappedMrtNames = new Set(
    Object.values(stops)
      .filter((stop) => stop.brands.includes('SingaporeMRT'))
      .map((stop) => stop.name.trim().toLowerCase()),
  );
  const $future = $('[data-mw-section-id="5"]');
  scrapeTable($, $future.find('table.wikitable').first(), (name) =>
    mappedMrtNames.has(name.toLowerCase()),
  );

  writeFile('./data/raw/wikipedia-mrt.json', data);
  console.log(`Fetched ${data.length} MRT stations from Wikipedia`);
});
