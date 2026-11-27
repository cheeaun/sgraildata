const { readFile, writeFile, sortKeys } = require('../utils');
const {
  point,
  lineString,
  multiLineString,
  featureCollection,
  feature,
} = require('@turf/helpers');
const truncate = require('@turf/truncate').default;
const centerOfMass = require('@turf/center-of-mass').default;
const nearestPoint = require('@turf/nearest-point').default;
const { rewind, simplify } = require('@turf/turf');
const namer = require('color-namer');
const { chaikin } = require('chaikin');
const {
  collapseRepeatedLoops,
  mergeLoopPatterns,
} = require('./lib/line-geometry');

const routesData = readFile('./data/raw/routes.citymapper.json');
const wikipediaMRTData = readFile('./data/raw/wikipedia-mrt.json');
const wikipediaLRTData = readFile('./data/raw/wikipedia-lrt.json');
const stationData = readFile(
  './data/raw/master-plan-2025-rail-station-layer-geojson.geojson',
);
const exitsData = readFile('./data/raw/Train_Station_Exit_Layer.json');

// https://github.com/darkskyapp/string-hash/
function hash(str) {
  let hash = 5381;
  let i = str.length;
  while (i) hash = (hash * 33) ^ str.charCodeAt(--i);
  return hash >>> 0;
}

function brand2Network(brand) {
  return {
    SingaporeMRT: 'singapore-mrt',
    SingaporeLRT: 'singapore-lrt',
  }[brand];
}

function color2Name(color) {
  return namer(color).html[0].name;
}

function normalizeStationName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(interchange|station|mrt|lrt)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const codesOrder = ['NS', 'EW', 'NE', 'CC', 'DT'];
function sortStationCodes(a, b) {
  const aCode = a.match(/[a-z]+/i)[0];
  const bCode = b.match(/[a-z]+/i)[0];
  let aIndex = codesOrder.indexOf(aCode);
  let bIndex = codesOrder.indexOf(bCode);
  if (aIndex === -1) aIndex = 99;
  if (bIndex === -1) bIndex = 99;
  return aIndex - bIndex;
}
function stationName2Codes(name) {
  const cleanName = name
    .replace(/(l|m)rt/i, '')
    .replace(/stat?ion/i, '')
    .trim();

  const wikipedia = stationName2Wikipedia(cleanName);
  const codes = wikipedia ? filterInvalidCodes(wikipedia.codes) : [];

  codes.sort(sortStationCodes);
  if (!codes.length) {
    console.warn('NO CODES', name);
  }
  return codes;
}

const wikipediaData = [...wikipediaMRTData, ...wikipediaLRTData];
function stationName2Wikipedia(name) {
  return wikipediaData.find((d) => {
    const lowerName = d.name.toLowerCase().trim();
    return lowerName === name.toLowerCase().trim();
  });
}

const colorMap = {
  NE: 'purple',
  DT: 'blue',
  NS: 'red',
  CC: 'yellow',
  CE: 'yellow',
  EW: 'green',
  CG: 'green',
  TE: 'brown',
  BP: 'gray',
  SE: 'gray',
  SW: 'gray',
  PE: 'gray',
  PW: 'gray',
  PTC: 'gray',
  STC: 'gray',
};
const code2Color = (code) =>
  colorMap[code.match(/[a-z]+/i)[0].toUpperCase()] || 'gray';
const validCodes = Object.keys(colorMap);

const filterInvalidCodes = (codes) => {
  return codes.filter((c) =>
    validCodes.includes(c.toUpperCase().replace(/\d+$/, '')),
  );
};

const { stops, routes } = routesData;

// STATIONS
console.log('Generate Stations...');
const stationCodes = [];
const stations = Object.values(stops)
  .map((s) => {
    const name = s.name.trim();
    const { coords, brands } = s;

    const wikipedia = stationName2Wikipedia(name);
    if (!wikipedia) {
      console.warn(`Skipping ${name} — no Wikipedia data`);
      return null;
    }
    const { codes: _codes, title, url } = wikipedia;
    const name_zh_Hans = wikipedia.name_zh_Hans.trim();
    const name_ta = wikipedia.name_ta.trim();
    const codes = filterInvalidCodes(_codes).sort(sortStationCodes);

    const joinedCodes = codes.join('-');
    stationCodes.push(joinedCodes);

    const p = point(
      coords.reverse(),
      {
        name,
        'name_zh-Hans': name_zh_Hans,
        name_ta,
        network: brands.map(brand2Network).join('.'),
        // Custom
        network_count: codes.length,
        station_codes: joinedCodes,
        station_colors: codes
          .map((c) => c.replace(/\d+$/, ''))
          .map(code2Color)
          .join('-'),
        wikipedia: `en:${title}`, // https://wiki.openstreetmap.org/wiki/Key:wikipedia
        wikipedia_slug: url.replace(/^.*\/wiki\//i, ''),
        // Follow Mapbox
        stop_type: 'station',
        mode: 'metro_rail',
      },
      {
        id: hash(joinedCodes),
      },
    );
    return p;
  })
  .filter(Boolean)
  .sort((a, b) => a.properties.name.localeCompare(b.properties.name));

stationCodes.sort((a, b) => a.localeCompare(b));

// LINES
console.log('Generate Lines...');
const lines = routes
  .map((r) => {
    const { live_line_code, color, brand, long_name, patterns } = r;

    // Always get longest one first
    patterns.sort((a, b) => b.stop_points.length - a.stop_points.length);
    const loopPaths = mergeLoopPatterns(patterns);
    let lines = [];

    if (loopPaths) {
      lines = loopPaths.map((path) => path.map((c) => [...c].reverse()));
    } else {
      const diffPatterns = [patterns[0]];
      const diffStopPoints = patterns[0].stop_points.map((p) =>
        p.id.toLowerCase(),
      );

      for (let i = 1, l = patterns.length; i < l; i++) {
        let addPattern = 0;
        let p2;
        for (let j = 0, lj = diffPatterns.length; j < lj; j++) {
          const p1 = diffPatterns[j];
          p2 = patterns[i];
          const sp1 = p1.stop_points.map((p) => p.id.toLowerCase());
          const sp2 = p2.stop_points.map((p) => p.id.toLowerCase());
          if (
            sp1.join().includes(sp2.join()) ||
            sp1.join().includes(sp2.reverse().join()) ||
            p2.stop_points.every((sp) =>
              diffStopPoints.includes(sp.id.toLowerCase()),
            )
          ) {
            // do nothing
          } else {
            ++addPattern;

            // Chop off the path, prevent overlapping with original path
            if (p1.stop_points[0].id === p2.stop_points[0].id) {
              for (let k = 0, lk = p1.stop_points.length; k < lk; k++) {
                if (
                  p2.stop_points[k] &&
                  p1.stop_points[k].id !== p2.stop_points[k].id
                ) {
                  const { path_index } = p2.stop_points[k - 1];
                  p2.stop_points = p2.stop_points.slice(k - 1);
                  p2.path = p2.path.slice(path_index);
                }
              }
              if (!p2.path.length) addPattern--;
            }
          }
        }
        if (addPattern === diffPatterns.length) {
          diffPatterns.push(p2);
          diffStopPoints.push(...p2.stop_points.map((p) => p.id.toLowerCase()));
        }
      }

      // Merge overlapping patterns into a single line
      while (diffPatterns.length > 1) {
        let merged = false;
        for (let i = 0; i < diffPatterns.length && !merged; i++) {
          for (let j = i + 1; j < diffPatterns.length && !merged; j++) {
            const pA = diffPatterns[i];
            const pB = diffPatterns[j];
            const stopsA = pA.stop_points.map((sp) => sp.id.toLowerCase());
            const stopsB = pB.stop_points.map((sp) => sp.id.toLowerCase());

            let best = { len: 0 };
            for (let a = 0; a < stopsA.length; a++) {
              for (let b = 0; b < stopsB.length; b++) {
                let len = 0;
                while (
                  a + len < stopsA.length &&
                  b + len < stopsB.length &&
                  stopsA[a + len] === stopsB[b + len]
                ) {
                  len++;
                }
                if (len > best.len) best = { len, a, b };
              }
            }

            if (best.len >= 2) {
              const { a, b, len } = best;

              const sharedA = pA.stop_points.slice(a, a + len);
              const suffixA = pA.stop_points.slice(a + len);
              const suffixB = pB.stop_points.slice(b + len);

              const prefixAIds = new Set(
                pA.stop_points.slice(0, a).map((sp) => sp.id.toLowerCase()),
              );
              const trimmedSuffixB = [];
              for (const sp of suffixB) {
                if (prefixAIds.has(sp.id.toLowerCase())) break;
                trimmedSuffixB.push(sp);
              }

              const mergedStopPoints = [
                ...pA.stop_points.slice(0, a),
                ...sharedA,
                ...suffixA,
                ...trimmedSuffixB,
              ];

              const pathA = pA.path;
              const pathB = pB.path;

              if (suffixA.length > 0 && trimmedSuffixB.length > 0) {
                const mainLoopCoords = [...pathB];
                const promPathIdxB = pB.stop_points[b + len - 1].path_index;
                const promCoord = pathB[promPathIdxB];
                let nearestIdx = 0;
                let nearestDist = Infinity;
                for (let k = 0; k < mainLoopCoords.length; k++) {
                  const dx = mainLoopCoords[k][0] - promCoord[0];
                  const dy = mainLoopCoords[k][1] - promCoord[1];
                  const d = dx * dx + dy * dy;
                  if (d < nearestDist) {
                    nearestDist = d;
                    nearestIdx = k;
                  }
                }
                const spurSuffixStart =
                  pA.stop_points[a + len - 1].path_index;
                const spurSuffixEnd =
                  pA.stop_points[a + len - 1 + suffixA.length].path_index;
                const spurSuffix = pathA
                  .slice(spurSuffixStart + 1, spurSuffixEnd + 1)
                  .map((c) => [...c]);
                const spurCoords = [
                  [...mainLoopCoords[nearestIdx]],
                  ...spurSuffix,
                ];

                diffPatterns[i] = {
                  ...pA,
                  stop_points: mergedStopPoints,
                  path: mainLoopCoords,
                  _multiLine: [mainLoopCoords, spurCoords],
                };
                diffPatterns.splice(j, 1);
                merged = true;
              } else {
                const pathAEnd =
                  suffixA.length > 0
                    ? pA.stop_points[a + len - 1 + suffixA.length].path_index
                    : pA.stop_points[a + len - 1].path_index;
                const pathASegment = pathA.slice(0, pathAEnd + 1);

                const sharedEndPathIdx = pB.stop_points[b + len - 1].path_index;
                const pathBEnd =
                  trimmedSuffixB.length > 0
                    ? b + len + trimmedSuffixB.length < pB.stop_points.length
                      ? pB.stop_points[b + len + trimmedSuffixB.length].path_index
                      : pathB.length
                    : pathB.length;
                const pathBSegment = pathB.slice(
                  sharedEndPathIdx,
                  pathBEnd + 1,
                );

                const mergedPath = [...pathASegment, ...pathBSegment];

                diffPatterns[i] = {
                  ...pA,
                  stop_points: mergedStopPoints,
                  path: mergedPath,
                };
                diffPatterns.splice(j, 1);
                merged = true;
              }
            }
          }
        }
        if (!merged) break;
      }

      for (const p of diffPatterns) {
        if (p._multiLine) {
          for (const coords of p._multiLine) {
            lines.push(coords.map((c) => [...c].reverse()));
          }
        } else {
          const path =
            diffPatterns.length === 1
              ? collapseRepeatedLoops(p.path)
              : p.path;
          lines.push(path.map((c) => [...c].reverse()));
        }
      }
    }

    const props = {
      name: long_name.trim(),
      line_color: color2Name(color),
      network: brand2Network(brand),
      // Follow Mapbox
      mode: 'metro_rail',
    };
    const opts = {
      id: hash(live_line_code),
    };

    let l;
    // console.log({ long_name, c: lines.length });
    if (lines.length === 1) {
      l = lineString(chaikin(lines[0], 3), props, opts);
    } else {
      let smoothedLines = lines.map((l) => chaikin(l, 3));
      l = multiLineString(smoothedLines, props, opts);
    }
    const result = truncate(
      simplify(l, { tolerance: 0.000005, highQuality: true, mutate: true }),
      { mutate: true },
    );
    // For multi-line: ensure junction coord is shared between main line and spur
    if (result.geometry.type === 'MultiLineString' && result.geometry.coordinates.length > 1) {
      const mainLine = result.geometry.coordinates[0];
      const spurLine = result.geometry.coordinates[1];
      if (mainLine.length > 0 && spurLine.length > 0) {
        const spurStart = spurLine[0];
        let mi = 0, md = Infinity;
        for (let i = 0; i < mainLine.length; i++) {
          const dx = mainLine[i][0] - spurStart[0];
          const dy = mainLine[i][1] - spurStart[1];
          const d = dx * dx + dy * dy;
          if (d < md) { md = d; mi = i; }
        }
        if (md < 0.005) {
          mainLine[mi] = [...spurStart];
        }
      }
    }
    return result;
  })
  .sort((a, b) => a.properties.name.localeCompare(b.properties.name));

// console.log({ lines: lines.map((l) => l.properties) });

// EXITS
console.log('Generate Exits...');
const exitsList = exitsData.features
  .map((f) => {
    const {
      properties: { stn_name, exit_code: _exit_code },
      geometry,
    } = f;
    const exit_code = _exit_code.replace(/exit\s+?/i, '').toUpperCase();
    if (/^null/i.test(exit_code)) return;

    let codes = stationName2Codes(stn_name);
    if (!codes?.length) return;

    // if (codes.includes('NS9') && /[a-z]/i.test(exit_code)) {
    //   // Deprecated in favor of 123s https://landtransportguru.net/woodlands-station/
    //   return;
    // }

    const joinedCodes = codes.join('-');

    const props = {
      stop_type: 'entrance',
      network: 'entrance',
      name: exit_code,
      // Custom
      station_codes: joinedCodes,
    };
    const opts = {
      id: hash(stn_name + exit_code),
    };
    const truncGeometry = truncate(geometry, {
      coordinates: 2,
    });
    const e = feature(truncGeometry, props, opts);
    return e;
  })
  .filter(Boolean)
  .sort(
    (a, b) =>
      a.properties.station_codes.localeCompare(b.properties.station_codes) ||
      a.properties.name.localeCompare(b.properties.name) ||
      a.id - b.id,
  );

const exits = exitsList;

// STATION BUILDINGS
console.log('Generate Station Buildings...');
const exitsCollection = featureCollection(exits);
const stationsCollection = featureCollection(stations);
const buildings = stationData.features
  .map((f) => {
    const {
      properties,
      geometry,
    } = f;

    // Handle both old format (Description with HTML) and new format (structured properties)
    let name, isAboveGround;

    if (properties.Description) {
      // Old format: parse HTML Description
      if (/<Null>/i.test(properties.Description)) return null;
      const nameMatch = properties.Description.match(
        /(NAME|INC_CRC)<\/th>\s+<td>([^<>]*)<\/td/i,
      );
      if (!nameMatch) return null;
      name = nameMatch[2].toLowerCase();
      const groundLevel = properties.Description.match(
        />((under|above)ground)</i,
      );
      isAboveGround = groundLevel ? groundLevel[1].toLowerCase() === 'aboveground' : true;
    } else if (properties.NAME || properties.INC_CRC) {
      // New format: structured properties from data.gov.sg
      // Fall back to INC_CRC when NAME is missing — some polygons in the
      // Master Plan layer (e.g. unnamed entrance boxes) have NAME: null but
      // are still real station buildings; nearestPoint below will assign
      // them to the nearest station by proximity.
      // Skip polygons explicitly marked "<Null>" — these are reserved
      // plots for planned stations that were deferred or cancelled.
      if (properties.NAME === '<Null>') return null;
      name = (properties.NAME || properties.INC_CRC || '').toLowerCase();
      isAboveGround = properties.GRND_LEVEL === 'ABOVEGROUND';
    } else {
      return null;
    }

    const centerPoint = centerOfMass(geometry);
    // nearestPoint retuns value in km unit
    const nearPoint = nearestPoint(centerPoint, exitsCollection);
    const { distanceToPoint: distPoint2Exits } = nearPoint.properties;

    const nearStation = nearestPoint(centerPoint, stationsCollection);
    const { distanceToPoint: distPoint2Station } = nearStation.properties;
    let nearestStation;

    if (distPoint2Exits < 0.2 || distPoint2Station < 0.3) {
      nearestStation = nearStation;
    }

    if (!nearestStation) return null;

    // Do not attach a planned MRT station building to an LRT-only station
    // (e.g. the future CRL Riviera station next to the existing LRT stop).
    if (
      properties.RAIL_TYPE === 'MRT' &&
      !String(nearestStation.properties.network || '').includes('singapore-mrt')
    ) {
      return null;
    }

    // Master Plan can contain named buildings for planned stations near
    // operational ones (e.g. Marina South next to Marina South Pier). Keep
    // close name variants such as interchanges and typos, but reject a
    // mismatched name once it is beyond the exit-marker radius.
    const buildingName = normalizeStationName(name);
    const stationName = normalizeStationName(nearestStation.properties.name);
    if (
      properties.NAME &&
      buildingName !== stationName &&
      distPoint2Station >= 0.2
    ) {
      return null;
    }

    const props = {
      station_codes: nearestStation.properties.station_codes,
      underground: !isAboveGround,
      type: 'subway',
    };
    const opts = {
      id: hash(name),
    };
    const truncGeometry = truncate(geometry, {
      precision: 8,
      coordinates: 2,
    });
    const b = rewind(feature(truncGeometry, props, opts));
    return b;
  })
  .filter(Boolean)
  .sort(
    (a, b) =>
      a.properties.station_codes.localeCompare(b.properties.station_codes) ||
      a.id - b.id ||
      a.geometry.coordinates.flat(2)[0] - b.geometry.coordinates.flat(2)[0] ||
      a.geometry.coordinates.flat(2)[1] - b.geometry.coordinates.flat(2)[1],
  );

const geoJSON = featureCollection([
  ...stations,
  ...exits,
  ...lines,
  ...buildings,
]);

writeFile('data/v1/sg-rail.geojson', sortKeys(geoJSON));
console.log('Stations count', stationCodes.length);
writeFile('data/raw/sg-station-codes.txt', stationCodes.join(' '));
