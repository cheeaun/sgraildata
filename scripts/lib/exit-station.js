// LTA's exit layer uses both full station names and station codes.
// Resolve codes to the full station record (including any interchange codes).
function resolveExitStation(properties, wikipediaData) {
  const station = properties.STATION_NA ?? properties.stn_name;
  const rawExit = properties.EXIT_CODE ?? properties.exit_code;
  if (typeof station !== 'string' || typeof rawExit !== 'string') return null;

  const exit = rawExit.replace(/exit\s+?/i, '').trim().toUpperCase();
  if (!exit || /^null/i.test(exit)) return null;

  const codeList = station.trim().toUpperCase().split(/\s*\/\s*/);
  const isCode = codeList.every((code) => /^[A-Z]+\d+$/.test(code));
  let record, stationName;
  if (isCode) {
    record = wikipediaData.find((d) =>
      codeList.every((code) => d.codes.includes(code)),
    );
    // Preserve legacy IDs after the source replaces station names with codes.
    if (record) stationName = `${record.name.toUpperCase()} MRT STATION`;
  } else {
    const cleanName = station
      .replace(/(l|m)rt/i, '')
      .replace(/stat?ion/i, '')
      .trim();
    record = wikipediaData.find(
      (d) => d.name.toLowerCase().trim() === cleanName.toLowerCase(),
    );
    stationName = station;
  }
  if (!record) return null;
  return { stationName, exit, codes: record.codes };
}

module.exports = { resolveExitStation };
