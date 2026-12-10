import { createGlobe } from './globe.js';
import { makeGrid, nextTile, inSquare, distanceM, wrapLon, M_PER_DEG } from './grid.js';
import { planRoute, ROUTE_DEFAULTS } from './route.js';
import { kmzFromTemplate, inspectTemplate, genericKmz, routeKml } from './wpml.js';

const STORE = 'avata-tiles:v1';
const MAX_DRAWN = 3000;

// ---------- state ----------
const defaults = () => ({
  grid: null, // { lat, lon, size, anchor, limit }
  route: { ...ROUTE_DEFAULTS, battery: 15, maxWaypoints: 200 },
  done: {}, // gridKey -> [tile ids]
  selected: null,
  view: null,
  template: null, // { name, b64 }
});

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s && typeof s === 'object') {
      const d = defaults();
      return { ...d, ...s, route: { ...d.route, ...(s.route || {}) }, done: s.done || {} };
    }
  } catch {
    // fall through to defaults
  }
  return defaults();
}
let state = load();
const save = () => {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch (err) {
    toast('Could not save in this browser: ' + err.message, true);
  }
};

const gridKey = (g) => `${g.lat.toFixed(7)}|${g.lon.toFixed(7)}|${g.size}|${g.anchor}`;
let grid = null;
let userLoc = null;
let currentRoute = null;

function doneSet() {
  return new Set(grid ? state.done[gridKey(state.grid)] || [] : []);
}

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
let toastTimer = 0;
function toast(msg, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', error);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), error ? 5000 : 2500);
}
const fmtM = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
const fmtT = (s) => `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
const num = (id) => Number($(id).value);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ESC[c]);

function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function bytesToB64(bytes) {
  let s = '';
  for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(s);
}

// ---------- map ----------
const { map, geolocate, maplibregl } = createGlobe('map', state.view);
let startMarker = null;
let picking = false;

geolocate.on('geolocate', (e) => {
  userLoc = { lat: e.coords.latitude, lon: e.coords.longitude };
  refreshRoute();
});

function tileFeature(t, status) {
  return {
    type: 'Feature',
    properties: { id: t.id, label: t.label, status },
    geometry: {
      type: 'Polygon',
      coordinates: [[[t.west, t.south], [t.east, t.south], [t.east, t.north], [t.west, t.north], [t.west, t.south]]],
    },
  };
}

function limitSquare() {
  const g = state.grid;
  if (!g || !(g.limit > 0)) return { type: 'FeatureCollection', features: [] };
  const dLat = g.limit / M_PER_DEG;
  const ring = [];
  const steps = 32;
  // densify the east/west edges so the square follows the meridian spacing at each latitude
  const pt = (lat, sx) => [g.lon + (sx * g.limit) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)), lat];
  for (let k = 0; k <= steps; k++) ring.push(pt(g.lat - dLat + (2 * dLat * k) / steps, 1));
  for (let k = steps; k >= 0; k--) ring.push(pt(g.lat - dLat + (2 * dLat * k) / steps, -1));
  ring.push(ring[0]);
  return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } }] };
}

function viewBox() {
  const b = map.getBounds();
  let west = b.getWest();
  let east = b.getEast();
  if (east - west >= 360) return { south: b.getSouth(), north: b.getNorth(), west: -180, east: 180 };
  return { south: Math.max(-90, b.getSouth()), north: Math.min(90, b.getNorth()), west: wrapLon(west), east: wrapLon(east) };
}

function drawTiles() {
  const src = map.getSource('tiles');
  if (!src) return;
  if (!grid) {
    src.setData({ type: 'FeatureCollection', features: [] });
    $('zoom-hint').hidden = true;
    return;
  }
  const g = state.grid;
  const done = doneSet();
  let tiles = null;
  if (g.limit > 0) {
    const side = Math.ceil((2 * g.limit) / g.size) + 2;
    if (side * side <= MAX_DRAWN) {
      const dLat = g.limit / M_PER_DEG + grid.dLat;
      const dLon = Math.min(180, (g.limit + g.size * 2) / (M_PER_DEG * Math.cos((Math.min(89, Math.abs(g.lat) + dLat) * Math.PI) / 180)));
      tiles = grid.tilesInBox({ south: g.lat - dLat, north: g.lat + dLat, west: wrapLon(g.lon - dLon), east: wrapLon(g.lon + dLon) }, MAX_DRAWN * 2);
    }
  }
  if (!tiles) tiles = grid.tilesInBox(viewBox(), MAX_DRAWN);
  $('zoom-hint').hidden = !!tiles;
  const feats = [];
  for (const t of tiles || []) {
    if (g.limit > 0 && !inSquare(g, t.center, g.limit)) continue;
    feats.push(tileFeature(t, t.id === state.selected ? 2 : done.has(t.id) ? 1 : 0));
  }
  // the selected and flown tiles stay visible when the full grid is too dense to draw
  if (!tiles) {
    for (const id of done) {
      const t = grid.tileById(id);
      if (t) feats.push(tileFeature(t, id === state.selected ? 2 : 1));
    }
    if (state.selected && !done.has(state.selected)) {
      const t = grid.tileById(state.selected);
      if (t) feats.push(tileFeature(t, 2));
    }
  }
  src.setData({ type: 'FeatureCollection', features: feats });
  // one label point per tile (a polygon label repeats on every vector tile it crosses)
  map.getSource('tile-labels').setData({
    type: 'FeatureCollection',
    features: feats.map((f) => {
      const t = grid.tileById(f.properties.id);
      return { type: 'Feature', properties: f.properties, geometry: { type: 'Point', coordinates: [t.center.lon, t.center.lat] } };
    }),
  });
  map.getSource('limit').setData(limitSquare());
}

function drawRoute() {
  const src = map.getSource('route');
  if (!src) return;
  const feats = [];
  if (currentRoute) {
    const coords = currentRoute.waypoints.map((w) => [w.lon, w.lat]);
    // keep the line continuous across the antimeridian
    for (let k = 1; k < coords.length; k++) {
      while (coords[k][0] - coords[k - 1][0] > 180) coords[k][0] -= 360;
      while (coords[k][0] - coords[k - 1][0] < -180) coords[k][0] += 360;
    }
    feats.push({ type: 'Feature', properties: { kind: 'line' }, geometry: { type: 'LineString', coordinates: coords } });
    coords.forEach((c, k) => feats.push({ type: 'Feature', properties: { kind: k === 0 ? 'start' : k === coords.length - 1 ? 'end' : 'wp', n: k + 1 }, geometry: { type: 'Point', coordinates: c } }));
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}

map.on('load', () => {
  map.addSource('tiles', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('tile-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('limit', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'tiles-fill', type: 'fill', source: 'tiles',
    paint: {
      'fill-color': ['match', ['get', 'status'], 1, '#3ecf8e', 2, '#3fb6ff', '#ffffff'],
      'fill-opacity': ['match', ['get', 'status'], 1, 0.35, 2, 0.25, 0.04],
    },
  });
  map.addLayer({
    id: 'tiles-line', type: 'line', source: 'tiles',
    paint: {
      'line-color': ['match', ['get', 'status'], 1, '#3ecf8e', 2, '#3fb6ff', '#1d2a3a'],
      'line-width': ['match', ['get', 'status'], 2, 2.5, 1],
      'line-opacity': 0.85,
    },
  });
  map.addLayer({
    id: 'tiles-label', type: 'symbol', source: 'tile-labels', minzoom: 13,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
    paint: { 'text-color': '#1d2a3a', 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
  });
  map.addLayer({
    id: 'limit-line', type: 'line', source: 'limit',
    paint: { 'line-color': '#ff3b7f', 'line-width': 2, 'line-dasharray': [3, 2] },
  });
  map.addLayer({
    id: 'route-line', type: 'line', source: 'route', filter: ['==', ['get', 'kind'], 'line'],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#ffcc00', 'line-width': 2.5 },
  });
  map.addLayer({
    id: 'route-points', type: 'circle', source: 'route', filter: ['!=', ['get', 'kind'], 'line'],
    paint: {
      'circle-radius': ['match', ['get', 'kind'], 'start', 7, 'end', 6, 3.5],
      'circle-color': ['match', ['get', 'kind'], 'start', '#22c55e', 'end', '#ef4444', '#ffcc00'],
      'circle-stroke-color': '#000', 'circle-stroke-width': 1,
    },
  });
  drawTiles();
  drawRoute();
});

map.on('moveend', () => {
  const c = map.getCenter();
  state.view = { lat: c.lat, lon: c.lng, zoom: map.getZoom() };
  save();
  drawTiles();
});

map.on('click', (e) => {
  if (picking) {
    setPicking(false);
    $('g-lat').value = e.lngLat.lat.toFixed(7);
    $('g-lon').value = wrapLon(e.lngLat.lng).toFixed(7);
    toast('Start point set. Press Make grid.');
    return;
  }
  if (!grid) return;
  const t = grid.tileAt(e.lngLat.lat, e.lngLat.lng);
  if (!t) return;
  if (state.grid.limit > 0 && !inSquare(state.grid, t.center, state.grid.limit)) {
    toast('That tile is outside the area limit.');
    return;
  }
  selectTile(t.id, false);
});

function setPicking(on) {
  picking = on;
  $('g-pick').classList.toggle('active', on);
  $('g-pick').textContent = on ? 'Tap the map…' : 'Pick on map';
  document.body.classList.toggle('picking', on);
}

function placeStartMarker() {
  if (startMarker) startMarker.remove();
  startMarker = null;
  if (!state.grid) return;
  const el = document.createElement('div');
  el.className = 'start-marker';
  el.title = 'Start point';
  startMarker = new maplibregl.Marker({ element: el }).setLngLat([state.grid.lon, state.grid.lat]).addTo(map);
}

// Frame the tile and everything its route flies over (the edge overlap goes past the tile).
function fitTile(t) {
  const desktop = window.innerWidth > 700;
  let { south, north, west, east } = t;
  if (currentRoute) {
    for (const w of currentRoute.waypoints) {
      let lon = w.lon;
      while (lon - t.west > 180) lon -= 360;
      while (lon - t.west < -180) lon += 360;
      south = Math.min(south, w.lat);
      north = Math.max(north, w.lat);
      west = Math.min(west, lon);
      east = Math.max(east, lon);
    }
  }
  map.fitBounds([[west, south], [east, north]], {
    padding: desktop ? { top: 70, bottom: 70, left: 400, right: 80 } : { top: 50, bottom: window.innerHeight * 0.55 + 40, left: 40, right: 40 },
    maxZoom: 18,
    duration: 900,
  });
}

// ---------- grid ----------
function applyGrid(cfg, { quiet = false } = {}) {
  try {
    grid = makeGrid(cfg);
  } catch (err) {
    grid = null;
    toast(err.message, true);
    return false;
  }
  state.grid = { lat: cfg.lat, lon: cfg.lon, size: grid.cfg.size, anchor: grid.cfg.anchor, limit: Math.max(0, Number(cfg.limit) || 0) };
  if (state.selected && !grid.tileById(state.selected)) state.selected = null;
  save();
  placeStartMarker();
  gridNote();
  drawTiles();
  refreshRoute();
  if (!quiet) toast('Grid ready. Press Next tile.');
  return true;
}

function gridNote() {
  const g = state.grid;
  const n = doneSet().size;
  if (!g) {
    $('g-note').textContent = 'Pick a start point, choose the tile size, then Make grid.';
    $('t-progress').textContent = '';
    return;
  }
  const area = g.limit > 0 ? `a ${fmtM(2 * g.limit)} square` : 'the whole globe';
  $('g-note').textContent = `${g.size} m tiles over ${area}. Tiles are ${g.size} m north–south and a little wider east–west, so each row closes around the globe.`;
  $('t-progress').textContent = n ? `${n} tile${n === 1 ? '' : 's'} flown in this grid.` : 'No tiles flown yet in this grid.';
}

$('g-pick').addEventListener('click', () => setPicking(!picking));
$('g-here').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('This browser has no location.', true);
  navigator.geolocation.getCurrentPosition(
    (p) => {
      $('g-lat').value = p.coords.latitude.toFixed(7);
      $('g-lon').value = p.coords.longitude.toFixed(7);
      userLoc = { lat: p.coords.latitude, lon: p.coords.longitude };
      map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 15 });
    },
    (err) => toast('Location failed: ' + err.message, true),
    { enableHighAccuracy: true, timeout: 15000 },
  );
});
$('g-apply').addEventListener('click', () => {
  const cfg = { lat: num('g-lat'), lon: num('g-lon'), size: num('g-size'), anchor: $('g-anchor').value, limit: num('g-limit') };
  if ($('g-lat').value === '' || $('g-lon').value === '' || !Number.isFinite(cfg.lat) || !Number.isFinite(cfg.lon)) {
    return toast('Set a start point first (Pick on map, My location, or type it).', true);
  }
  const prev = state.grid;
  const changed = prev && gridKey(prev) !== gridKey({ ...cfg, lat: cfg.lat, lon: cfg.lon, size: cfg.size, anchor: cfg.anchor === 'corner' ? 'corner' : 'center' });
  if (applyGrid(cfg, { quiet: true })) {
    const flownBefore = prev ? (state.done[gridKey(prev)] || []).length : 0;
    toast(changed && flownBefore ? `New grid. The old one (${flownBefore} flown) is kept and comes back if you set it again.` : 'Grid ready. Press Next tile.');
    const t = grid.tile(0, 0);
    if (t) fitTile(t);
  }
});

// ---------- tile + route ----------
function routeOpts() {
  const r = state.route;
  return {
    altitude: r.altitude, spacing: r.spacing, speed: r.speed, margin: r.margin,
    direction: r.direction, crosshatch: r.crosshatch, turnSeconds: r.turnSeconds,
    startNear: userLoc || (state.grid ? { lat: state.grid.lat, lon: state.grid.lon } : null),
  };
}

function selectTile(id, fit = true) {
  state.selected = id;
  save();
  drawTiles();
  refreshRoute();
  const t = grid && grid.tileById(id);
  if (t && fit) fitTile(t);
}

function refreshRoute() {
  const t = grid && state.selected ? grid.tileById(state.selected) : null;
  if (!t) {
    currentRoute = null;
    $('t-info').hidden = true;
    drawRoute();
    return;
  }
  try {
    currentRoute = planRoute(t, routeOpts());
  } catch (err) {
    currentRoute = null;
    toast(err.message, true);
  }
  drawRoute();
  renderTileInfo(t);
}

function renderTileInfo(t) {
  const r = currentRoute;
  const s = state.route;
  const flown = doneSet().has(t.id);
  $('t-info').hidden = false;
  $('t-label').textContent = `Tile ${t.label}`;
  $('t-status').textContent = flown ? 'flown' : 'not flown';
  $('t-status').className = 'pill' + (flown ? ' flown' : '');
  $('t-done').textContent = flown ? 'Mark not flown' : 'Mark flown';
  if (!r) return;

  const rows = [
    ['Tile', `${Math.round(t.widthM)} × ${Math.round(t.heightM)} m`],
    ['Centre', `${t.center.lat.toFixed(6)}, ${t.center.lon.toFixed(6)}`],
    ['Lines', `${r.dir === 'ew' ? 'east–west' : 'north–south'}${s.crosshatch ? ' + crosshatch' : ''}`],
    ['Waypoints', String(r.waypoints.length)],
    ['Route length', fmtM(r.lengthM)],
  ];
  if (userLoc) rows.push(['To and from you', fmtM(r.approachM)]);
  rows.push(['Flight time (est.)', fmtT(r.seconds)]);
  $('t-stats').innerHTML = rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');

  const warn = [];
  if (r.waypoints.length > s.maxWaypoints) {
    warn.push(['bad', `${r.waypoints.length} waypoints, over your max of ${s.maxWaypoints}. Widen the line spacing or use smaller tiles.`]);
  }
  if (r.seconds > s.battery * 60) {
    warn.push(['bad', `About ${Math.ceil(r.seconds / 60)} min, over the ${s.battery} min battery budget. Use smaller tiles, wider spacing or more speed.`]);
  }
  if (s.altitude > 120) warn.push(['', 'Above 120 m: over the legal limit in the EU and most countries.']);
  if (userLoc) {
    const far = Math.max(...r.waypoints.map((w) => distanceM(userLoc, w)));
    if (far > 500) warn.push(['', `The route goes ${fmtM(far)} from you. Keep the drone in sight.`]);
  } else {
    warn.push(['', 'Turn on location (top right) so the route starts at the corner nearest you and the distance is checked.']);
  }
  if (!state.template) warn.push(['', 'No DJI Fly template loaded. The KMZ will be generic WPML, and DJI Fly will probably not open it.']);
  $('t-warn').innerHTML = warn.map(([cls, msg]) => `<li class="${cls}">${msg}</li>`).join('');
}

$('t-next').addEventListener('click', () => {
  if (!grid) return toast('Make a grid first.', true);
  const t = nextTile(grid, doneSet(), state.grid.limit);
  if (!t) return toast('Every tile in the area limit is flown.');
  selectTile(t.id);
});

$('t-done').addEventListener('click', () => {
  if (!grid || !state.selected) return;
  const key = gridKey(state.grid);
  const set = doneSet();
  if (set.has(state.selected)) set.delete(state.selected);
  else set.add(state.selected);
  state.done[key] = [...set];
  save();
  gridNote();
  drawTiles();
  refreshRoute();
});

$('t-kmz').addEventListener('click', () => {
  if (!currentRoute) return;
  const t = grid.tileById(state.selected);
  try {
    if (state.template) {
      const bytes = kmzFromTemplate(b64ToBytes(state.template.b64), currentRoute, state.route.speed);
      download(state.template.name, new Blob([bytes], { type: 'application/vnd.google-earth.kmz' }));
      toast(`Saved as ${state.template.name}. Copy it over the original on the controller.`);
    } else {
      const bytes = genericKmz(currentRoute, state.route.speed, null);
      download(`avata_${t.label.replace(/\s+/g, '_')}.kmz`, new Blob([bytes], { type: 'application/vnd.google-earth.kmz' }));
      toast('Generic KMZ saved. Load a DJI Fly template for one the drone will take.');
    }
  } catch (err) {
    toast(err.message, true);
  }
});

$('t-kml').addEventListener('click', () => {
  if (!currentRoute) return;
  const t = grid.tileById(state.selected);
  download(`tile_${t.label.replace(/\s+/g, '_')}.kml`, routeKml(t, currentRoute), 'application/vnd.google-earth.kml+xml');
});

// ---------- route settings ----------
const ROUTE_INPUTS = {
  'r-alt': 'altitude', 'r-spacing': 'spacing', 'r-speed': 'speed', 'r-margin': 'margin',
  'r-battery': 'battery', 'r-maxwp': 'maxWaypoints',
};
for (const [id, key] of Object.entries(ROUTE_INPUTS)) {
  $(id).value = state.route[key];
  $(id).addEventListener('change', () => {
    const v = num(id);
    if (!Number.isFinite(v) || v < Number($(id).min || 0)) {
      $(id).value = state.route[key];
      return toast('That value is not allowed.', true);
    }
    state.route[key] = v;
    save();
    refreshRoute();
  });
}
$('r-dir').value = state.route.direction;
$('r-dir').addEventListener('change', () => {
  state.route.direction = $('r-dir').value;
  save();
  refreshRoute();
});
$('r-cross').checked = !!state.route.crosshatch;
$('r-cross').addEventListener('change', () => {
  state.route.crosshatch = $('r-cross').checked;
  save();
  refreshRoute();
});

// ---------- template ----------
function renderTemplate() {
  const box = $('tpl-info');
  if (!state.template) {
    box.hidden = true;
    $('tpl-clear').hidden = true;
    return;
  }
  try {
    const info = inspectTemplate(b64ToBytes(state.template.b64));
    box.innerHTML = `<dl>
      <dt>File</dt><dd><code>${esc(state.template.name)}</code></dd>
      <dt>Drone model id</dt><dd>${esc(info.droneEnumValue ?? '—')}${info.droneSubEnumValue != null ? ' / ' + esc(info.droneSubEnumValue) : ''}</dd>
      <dt>Waypoints in it</dt><dd>${info.waypointCount}</dd>
      <dt>Height mode</dt><dd>${esc(info.heightMode ?? '—')}</dd>
      <dt>At the end</dt><dd>${esc(info.finishAction ?? '—')}</dd>
    </dl>`;
  } catch (err) {
    box.textContent = err.message;
  }
  box.hidden = false;
  $('tpl-clear').hidden = false;
}

$('tpl-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = inspectTemplate(bytes);
    if (info.waypointCount < 1) throw new Error('That mission has no waypoints.');
    state.template = { name: file.name, b64: bytesToB64(bytes) };
    save();
    renderTemplate();
    refreshRoute();
    toast('Template loaded.');
  } catch (err) {
    toast(err.message, true);
  }
});
$('tpl-clear').addEventListener('click', () => {
  state.template = null;
  save();
  renderTemplate();
  refreshRoute();
});

// ---------- progress file ----------
$('io-export').addEventListener('click', () => {
  download(`avata-tiles-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(state, null, 2), 'application/json');
});
$('io-import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const s = JSON.parse(await file.text());
    if (!s || typeof s !== 'object' || typeof s.done !== 'object') throw new Error('Not an Avata Tiles progress file.');
    const d = defaults();
    state = { ...d, ...s, route: { ...d.route, ...(s.route || {}) } };
    save();
    location.reload();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- panel ----------
$('panel-toggle').addEventListener('click', () => {
  const closed = $('panel').classList.toggle('closed');
  $('panel-toggle').setAttribute('aria-expanded', String(!closed));
  $('panel-toggle').textContent = closed ? 'Plan' : 'Map';
});

// ---------- start ----------
if (state.grid) {
  $('g-lat').value = state.grid.lat;
  $('g-lon').value = state.grid.lon;
  $('g-size').value = state.grid.size;
  $('g-anchor').value = state.grid.anchor;
  $('g-limit').value = state.grid.limit;
  applyGrid(state.grid, { quiet: true });
} else {
  gridNote();
}
renderTemplate();
