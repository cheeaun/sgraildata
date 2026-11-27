const { category } = require('./geojson');

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const scriptJson = (value) =>
  JSON.stringify(value).replace(/</g, '\\u003c');

const featureLabel = (feature) =>
  feature.properties.name ||
  feature.properties.station_codes ||
  String(feature.id);

const buildMapData = (before, after, items) => {
  const itemByFeature = new Map();
  for (const item of items) itemByFeature.set(item.feature, item);
  const keyByFeature = new Map();

  const toCollection = (geo, side) => ({
    type: 'FeatureCollection',
    features: geo.features.map((feature, index) => {
      const key = `${side[0]}-${index}`;
      const item = itemByFeature.get(feature);
      keyByFeature.set(feature, key);
      return {
        type: 'Feature',
        id: feature.id,
        properties: {
          ...feature.properties,
          _side: side,
          _key: key,
          _status: item ? item.status : 'unchanged',
          _category: category(feature),
          _label: item ? item.label : featureLabel(feature),
          _detail: item ? item.detail : '',
        },
        geometry: feature.geometry,
      };
    }),
  });

  const beforeCollection = toCollection(before, 'before');
  const afterCollection = toCollection(after, 'after');
  const findings = items
    .map((item) => ({
      key: keyByFeature.get(item.feature),
      status: item.status,
      label: item.label,
      detail: item.detail,
      missing: Boolean(item.missing),
    }))
    .filter((item) => item.key);

  return {
    before: beforeCollection,
    after: afterCollection,
    findings,
  };
};

const buildHtml = ({
  before,
  after,
  items,
  baselineLabel,
  file,
  bbox,
  staticSvgName,
}) => {
  const mapData = buildMapData(before, after, items);
  const rank = { critical: 0, changed: 1, new: 2 };
  const findings = mapData.findings
    .slice()
    .sort(
      (a, b) =>
        rank[a.status] - rank[b.status] || a.label.localeCompare(b.label),
    );
  const counts = {
    critical: findings.filter((item) => item.status === 'critical').length,
    changed: findings.filter((item) => item.status === 'changed').length,
    new: findings.filter((item) => item.status === 'new').length,
  };
  const rows = findings
    .map(
      (item) =>
        `<button class="finding ${item.status}" data-key="${escapeHtml(item.key)}"><span class="dot"></span><span class="finding-copy"><b>${escapeHtml(item.detail)}</b><span>${escapeHtml(item.label)}</span></span></button>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SG Rail Visual Diff</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; display: flex; flex-direction: column; font-family: Arial, sans-serif; background: #f1f5f9; color: #0f172a; }
  header { padding: 10px 14px; background: #fff; border-bottom: 1px solid #e2e8f0; }
  h1 { font-size: 18px; margin: 0 0 3px; }
  .meta { color: #64748b; font-size: 12px; }
  .toolbar { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
  .modes { display: flex; gap: 4px; }
  button.mode, button.action { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 4px; padding: 5px 10px; font: inherit; font-size: 12px; cursor: pointer; }
  button.mode:hover, button.action:hover { background: #f8fafc; }
  button.mode.active { background: #0f172a; border-color: #0f172a; color: #fff; }
  .legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11px; color: #475569; }
  .legend span { display: flex; align-items: center; gap: 5px; }
  .swatch { width: 14px; height: 4px; border-radius: 2px; display: inline-block; }
  .layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; flex: 1; min-height: 0; }
  #map { width: 100%; height: 100%; min-height: 420px; background: #e2e8f0; }
  .leaflet-tile-pane { filter: grayscale(0.65) opacity(0.7); }
  aside { background: #fff; border-left: 1px solid #e2e8f0; overflow: auto; padding: 12px; }
  aside h2 { font-size: 13px; margin: 0 0 8px; }
  .finding { display: flex; gap: 8px; align-items: flex-start; width: 100%; padding: 7px 4px; border: 0; border-bottom: 1px solid #f1f5f9; background: transparent; color: inherit; font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
  .finding:hover { background: #f8fafc; }
  .finding .dot { width: 8px; height: 8px; margin-top: 4px; border-radius: 50%; flex: 0 0 auto; }
  .finding.critical .dot { background: #dc2626; }
  .finding.changed .dot { background: #eab308; }
  .finding.new .dot { background: #16a34a; }
  .finding-copy { display: flex; flex-direction: column; gap: 1px; }
  .finding-copy b { font-weight: 600; }
  .finding-copy span { color: #64748b; }
  .empty { color: #64748b; font-size: 12px; }
  .note { margin: 12px 0 0; color: #64748b; font-size: 11px; line-height: 1.45; }
  .popup { font-size: 12px; line-height: 1.4; }
  .popup b { font-size: 13px; }
  .popup-meta { color: #64748b; margin: 2px 0 4px; }
  .map-error { padding: 20px; color: #b91c1c; font-size: 13px; }
  .static-link { margin-left: auto; font-size: 12px; color: #2563eb; }
  @media (max-width: 720px) {
    html, body { height: auto; min-height: 100%; }
    .layout { display: flex; flex-direction: column; }
    #map { height: 65vh; min-height: 360px; }
    aside { max-height: 35vh; border-left: 0; border-top: 1px solid #e2e8f0; }
  }
</style>
</head>
<body>
  <header>
    <h1>SG Rail Visual Diff</h1>
    <div class="meta">${escapeHtml(file)} · ${escapeHtml(baselineLabel)} → working tree · ${before.features.length} → ${after.features.length} features</div>
    <div class="toolbar">
      <div class="modes">
        <button class="mode active" data-mode="diff">Diff</button>
        <button class="mode" data-mode="before">Before</button>
        <button class="mode" data-mode="after">After</button>
      </div>
      <button class="action" id="fit-all">Fit all</button>
      <div class="legend">
        <span><i class="swatch" style="background:#cbd5e1"></i>baseline</span>
        <span><i class="swatch" style="background:#eab308"></i>changed (${counts.changed})</span>
        <span><i class="swatch" style="background:#dc2626"></i>critical / missing (${counts.critical})</span>
        <span><i class="swatch" style="background:#16a34a"></i>new (${counts.new})</span>
      </div>
      ${staticSvgName ? `<a class="static-link" href="${escapeHtml(staticSvgName)}">Static SVG</a>` : ''}
    </div>
  </header>
  <main class="layout">
    <div id="map"></div>
    <aside>
      <h2>Findings</h2>
      ${rows || '<div class="empty">No visual changes above tolerance.</div>'}
      <p class="note" id="mode-note"></p>
      <p class="note">Zoom and pan the map to inspect geometry. Use Before and After to see the actual states. Changes below ~20 m are ignored; critical: line missing or shifted &gt;100 m, station/exit moved &gt;100 m, building area change &gt;30%.</p>
    </aside>
  </main>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script>
  (function () {
    var mapEl = document.getElementById('map');
    if (!window.L) {
      mapEl.innerHTML = '<div class="map-error">Leaflet failed to load. Open the Static SVG link instead.</div>';
      return;
    }

    var beforeData = ${scriptJson(mapData.before)};
    var afterData = ${scriptJson(mapData.after)};
    var findings = ${scriptJson(findings)};
    var initialBbox = ${scriptJson(bbox && bbox.length === 4 ? bbox : null)};

    var STATUS = {
      unchanged: { color: '#64748b', fillOpacity: 0.12 },
      changed: { color: '#eab308', fillOpacity: 0.35 },
      critical: { color: '#dc2626', fillOpacity: 0.35 },
      new: { color: '#16a34a', fillOpacity: 0.35 }
    };

    function colorFor(feature, mode) {
      var p = feature.properties;
      if (mode === 'before') return '#475569';
      if (mode === 'after') return '#2563eb';
      if (p._side === 'before') {
        return p._status === 'critical' ? STATUS.critical.color : STATUS.unchanged.color;
      }
      return (STATUS[p._status] || STATUS.unchanged).color;
    }

    function styleFor(feature, mode) {
      var p = feature.properties;
      var isLine = p._category === 'lines';
      var isBuilding = p._category === 'buildings';
      var status = mode === 'diff' && p._side === 'after' && p._status !== 'unchanged';
      var color = colorFor(feature, mode);
      return {
        color: color,
        weight: isLine ? (status ? 4 : 2.5) : (isBuilding ? 2 : 1.5),
        opacity: mode === 'diff' && p._side === 'before' ? 0.65 : 0.95,
        fill: isBuilding,
        fillColor: color,
        fillOpacity: isBuilding ? (mode === 'diff' && p._side === 'after' ? 0.35 : 0.12) : 0,
        dashArray: isLine && mode === 'diff' && (p._side === 'before' || p._status === 'critical') ? '3 5' : null
      };
    }

    function pointStyle(feature, mode) {
      var p = feature.properties;
      var radius = 4;
      if (mode === 'diff') {
        if (p._side === 'after' && p._status !== 'unchanged') radius = 7;
        else if (p._side === 'before' && p._status === 'critical') radius = 7;
        else radius = 3;
      }
      return {
        radius: radius,
        color: '#fff',
        weight: 1.2,
        opacity: 1,
        fill: true,
        fillColor: colorFor(feature, mode),
        fillOpacity: 1
      };
    }

    function esc(value) {
      return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function titleFor(feature) {
      var p = feature.properties;
      if (p._category === 'buildings') return (p.station_codes || 'Station') + ' building';
      if (p._category === 'exits') return (p.station_codes || '') + ' exit ' + (p.name || '');
      return (p.name || p.station_codes || 'Feature') + (p.station_codes ? ' (' + p.station_codes + ')' : '');
    }

    function statusText(feature) {
      var p = feature.properties;
      if (p._side === 'before' && p._status === 'unchanged') return 'baseline';
      if (p._side === 'before') return 'missing after';
      return p._status || 'unchanged';
    }

    function popupHtml(feature) {
      var p = feature.properties;
      var html = '<div class="popup"><b>' + esc(titleFor(feature)) + '</b>';
      html += '<div class="popup-meta">' + (p._side === 'before' ? 'Before' : 'After') + ' · ' + esc(statusText(feature)) + '</div>';
      if (p._detail) html += '<div>' + esc(p._detail) + '</div>';
      if (p._category === 'buildings') {
        html += '<div>Station: ' + esc(p.station_codes || '') + '</div>';
        html += '<div>' + (p.underground ? 'Underground' : 'Aboveground') + '</div>';
      }
      if (p._category === 'lines' && p.line_color) {
        html += '<div>Color: ' + esc(p.line_color) + '</div>';
      }
      if (p.name_zh_Hans) html += '<div>' + esc(p.name_zh_Hans) + '</div>';
      return html + '</div>';
    }

    var map = L.map('map', { preferCanvas: true, minZoom: 10, maxZoom: 19 }).setView([1.3521, 103.8198], 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);
    L.control.scale({ imperial: false }).addTo(map);

    var diffLayers = {};
    function bindFeature(feature, layer, target) {
      if (target) target[feature.properties._key] = layer;
      layer.bindPopup(popupHtml(feature), { maxWidth: 280 });
      layer.bindTooltip(feature.properties._label || '', { sticky: true, direction: 'top', opacity: 0.9 });
    }

    function makeLayer(data, mode, target, filter) {
      return L.geoJSON(data, {
        filter: filter,
        style: function (feature) { return styleFor(feature, mode); },
        pointToLayer: function (feature, latlng) { return L.circleMarker(latlng, pointStyle(feature, mode)); },
        onEachFeature: function (feature, layer) { bindFeature(feature, layer, target); }
      });
    }

    var beforeAll = makeLayer(beforeData, 'before');
    var afterAll = makeLayer(afterData, 'after');
    var beforeDiff = makeLayer(beforeData, 'diff', diffLayers);
    var afterDiff = makeLayer(afterData, 'diff', diffLayers, function (feature) {
      return feature.properties._status !== 'unchanged';
    });

    var groups = {
      diff: [beforeDiff, afterDiff],
      before: [beforeAll],
      after: [afterAll]
    };
    var mode = 'diff';
    var notes = {
      diff: 'Diff: gray baseline with highlighted changed, new and missing features.',
      before: 'Before: the baseline geometry only.',
      after: 'After: the current working-tree geometry only.'
    };

    function setMode(next) {
      mode = next;
      Object.keys(groups).forEach(function (key) {
        groups[key].forEach(function (layer) { map.removeLayer(layer); });
      });
      groups[mode].forEach(function (layer) { layer.addTo(map); });
      Array.prototype.forEach.call(document.querySelectorAll('.mode'), function (button) {
        button.classList.toggle('active', button.getAttribute('data-mode') === mode);
      });
      document.getElementById('mode-note').textContent = notes[mode];
    }

    var allLayers = L.featureGroup([beforeAll, afterAll]);
    function fitAll() {
      if (initialBbox) {
        map.fitBounds([[initialBbox[1], initialBbox[0]], [initialBbox[3], initialBbox[2]]], { padding: [30, 30] });
        return;
      }
      var bounds = allLayers.getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30] });
    }

    function fitFindings() {
      if (initialBbox) {
        fitAll();
        return;
      }
      var layers = findings.map(function (finding) { return diffLayers[finding.key]; }).filter(Boolean);
      if (!layers.length) {
        fitAll();
        return;
      }
      var bounds = L.featureGroup(layers).getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [50, 50] });
      else fitAll();
    }

    var findingByKey = {};
    findings.forEach(function (finding) {
      findingByKey[finding.key] = finding;
      var button = document.querySelector('.finding[data-key="' + finding.key + '"]');
      if (!button) return;
      button.addEventListener('click', function () {
        var feature = findingByKey[finding.key];
        if (!feature) return;
        setMode('diff');
        var layer = diffLayers[feature.key];
        if (!layer) return;
        if (layer.getBounds) {
          var bounds = layer.getBounds();
          if (bounds.isValid()) map.fitBounds(bounds, { padding: [50, 50], maxZoom: 18 });
        } else if (layer.getLatLng) {
          map.setView(layer.getLatLng(), 18);
        }
        layer.openPopup();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('.mode'), function (button) {
      button.addEventListener('click', function () { setMode(button.getAttribute('data-mode')); });
    });
    document.getElementById('fit-all').addEventListener('click', fitAll);

    setMode('diff');
    fitFindings();
  })();
  </script>
</body>
</html>`;
};

module.exports = { buildHtml };
