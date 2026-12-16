import { createGlobe } from './globe.js';
import { makeGrid, nextTile, distanceM, wrapLon, M_PER_DEG, foldRotation, boxAround, areaPlane } from './grid.js';
import { planArea } from './area.js';
import { ringSelfCrosses, ringArea, pointInRing } from './geom.js';
import { planRoute, ROUTE_DEFAULTS, fitGridSize, groundOfTile, levelOverLowest, followGround, reverseRoute } from './route.js';
import { planStreetRoute, STREET_DEFAULTS, streetRotation } from './streets.js';
import { loadMapData } from './osmdata.js';
import { loadGround } from './elevation.js';
import { migrate, logEvent, nextAreaName, checkRing, exportProject, readProject, mergeProjects, areasToGeoJSON, areasToKML, shapesFromText, newId, categoryList, addCategory, renameCategory, deleteCategory, viewAreas, SORTS, MY_COLORS_MAX, ringKey } from './project.js';
import { kmzFromTemplate, inspectTemplate, genericKmz, routeKml } from './wpml.js';
import { loadPlaces, checkRoute, placeOf, circleRing, REACH, inCroatia } from './rules.js';
import { parsePlace, recoverNearest, decodeCode, encodeCode, addressTries } from './goto.js';

const STORE = 'avata-tiles:v1';
const MAX_DRAWN = 3000;

// ---------- state ----------
const defaults = () => ({
  grid: null, // { lat, lon, size, anchor, limit }
  route: {
    ...ROUTE_DEFAULTS,
    pattern: 'grid', // 'grid' (back-and-forth lines) | 'streets'
    streetHeight: STREET_DEFAULTS.streetHeight,
    houseHeight: STREET_DEFAULTS.houseHeight,
    clearance: STREET_DEFAULTS.clearance,
    roofDistance: STREET_DEFAULTS.roofDistance,
    mainRoads: STREET_DEFAULTS.mainRoads,
    serviceRoads: STREET_DEFAULTS.serviceRoads,
    pedestrian: STREET_DEFAULTS.pedestrian,
    gardens: STREET_DEFAULTS.gardens,
    gardenHeight: STREET_DEFAULTS.gardenHeight,
    terrain: true,
    takeoff: 'start', // 'start' | 'here'
    speed: 6,
    battery: 8, // leaves time to reach the first waypoint (~2 min from the middle) and to land safely
    maxWaypoints: 200,
    rev: 6, // settings revision: 2 = grid lines 100 m apart; 3 = grid follows the ground; 4 = 8 min battery; 5 = 40 m heights; 6 = back-and-forth lines
  },
  done: {}, // gridKey -> [tile ids]
  colors: {}, // gridKey -> { tile id: '#rrggbb' }: tile colours the user picks, to sort tiles for a team
  myColors: [], // custom colours kept as one-click swatches (oldest first, at most MY_COLORS_MAX)
  reversed: {}, // flight key -> true: start and finish swapped (fly it the other way round)
  showGrid: true, // the grid tiles on the map (hide them to work with a drawn area)
  showRules: true, // where drones may need permission: on the map and in the Flight card
  // drawn areas, all kept: { id, name, ring: [[lon, lat], ...], flights, done: [flight numbers], areaM2, created, updated }
  areas: [],
  activeArea: null, // the id of the area being planned
  trash: [], // deleted areas, restorable from the history
  history: [], // { id, t, kind, text, data }: what was done, oldest first
  grids: {}, // gridKey -> grid settings, for every grid made (to bring one back)
  marks: [], // flown tiles, each its own polygon: they stay where they were marked, whatever the grid does next
  projectName: 'My project',
  categories: [], // category names the user made (areas carry theirs in area.category)
  areaView: { cat: '*', sort: 'new', closed: [] }, // the area list: category shown ('*' all, '' none), order, folded groups
  selected: null, // a grid tile id, or 'area:N' for flight N of the drawn area
  view: null,
  template: null, // { name, b64 }
});

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s && typeof s === 'object') {
      const d = defaults();
      // the old 40 m line spacing default becomes 100 m (the 360 camera sees far to the sides)
      if (s.route && (s.route.rev || 1) < 2 && s.route.spacing === 40) s.route.spacing = 100;
      // the grid's default height reference became "follow the ground"
      if (s.route && (s.route.rev || 1) < 3 && (s.route.groundRef || 'lowest') === 'lowest') s.route.groundRef = 'follow';
      // the old 15 min battery default becomes 8 min (~2 min to reach the first waypoint, plus a safe landing)
      if (s.route && (s.route.rev || 1) < 4 && s.route.battery === 15) s.route.battery = 8;
      // the old height defaults (grid 60 m, streets 15 m, garden lines 30 m) all become 40 m
      if (s.route && (s.route.rev || 1) < 5) {
        if (s.route.altitude === 60) s.route.altitude = 40;
        if (s.route.streetHeight === 15) s.route.streetHeight = 40;
        if (s.route.gardenHeight === 30) s.route.gardenHeight = 40;
      }
      // the grid's default route was streets; it is back-and-forth lines now
      if (s.route && (s.route.rev || 1) < 6 && (s.route.pattern || 'streets') === 'streets') s.route.pattern = 'grid';
      // stamp the current revision so each change above runs only once
      return migrate({ ...d, ...s, route: { ...d.route, ...(s.route || {}), rev: d.route.rev }, done: s.done || {}, areaView: { ...d.areaView, ...(s.areaView || {}) } });
    }
  } catch {
    // fall through to defaults
  }
  return defaults();
}
let state = load();
/** The drawn area being planned (one of the saved areas), or null. */
const curArea = () => (state.activeArea && state.areas.find((a) => a.id === state.activeArea)) || null;
const save = () => {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch (err) {
    toast('Could not save in this browser: ' + err.message, true);
  }
  renderSummaries();
};

// ---------- collapsible panel sections ----------
// Each card's title becomes a button that opens and closes it. Closed, the
// title shows a one-line summary of the settings inside.
function setupCards() {
  for (const card of document.querySelectorAll('#panel .card')) {
    const h2 = card.querySelector(':scope > h2');
    if (!h2) continue;
    const body = document.createElement('div');
    body.className = 'card-body';
    while (h2.nextSibling) body.appendChild(h2.nextSibling);
    card.appendChild(body);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card-head';
    const step = card.dataset.step ? `<span class="step-n" aria-hidden="true">${card.dataset.step}</span>` : '';
    btn.innerHTML = `${step}<span class="card-title">${h2.textContent}</span><span class="card-sum"></span><span class="chev" aria-hidden="true"></span>`;
    h2.textContent = '';
    h2.appendChild(btn);
    btn.addEventListener('click', () => setCardOpen(card, card.classList.contains('collapsed')));
  }
}
function setCardOpen(card, open) {
  card.classList.toggle('collapsed', !open);
  const btn = card.querySelector('.card-head');
  if (btn) btn.setAttribute('aria-expanded', String(open));
}
function renderSummaries() {
  const sum = (id, text) => {
    const el = document.querySelector(`#${id} .card-sum`);
    if (el) el.textContent = text;
  };
  const g = state.grid;
  const rot = g ? foldRotation(g.rotation) : 0;
  const flownN = (state.marks || []).length;
  sum('sec-grid', g ? `${g.size} m tiles${rot ? ` · ${rot}°` : ''} · ${flownN} flown${state.showGrid === false ? ' · hidden' : ''}` : 'no grid yet');
  const r = state.route;
  sum('sec-route', r.pattern === 'grid'
    ? `Grid · ${r.altitude} m · ${r.spacing} m apart · ${r.battery} min`
    : `Streets ${r.streetHeight} m${r.gardens ? ` + gardens ${r.gardenHeight} m` : ''} · ${r.battery} min`);
  const slot = rcSlot();
  sum('sec-template', slot ? `mission ${slot.slice(0, 8)}…` : state.template ? `ready · ${state.template.name}` : 'not set up yet');
  document.getElementById('sec-template').classList.toggle('todo', !state.template && !slot);
  const ca = curArea();
  const nA = state.areas.length;
  sum('sec-area', !nA ? 'none yet' : `${nA} saved${ca ? ` · ${ca.name}${areaPlan && areaPlan.ok ? ` · ${areaPlan.pieces.length === 1 ? '1 flight' : `${areaPlan.pieces.length} flights`}` : ''}` : ''}`);
  sum('sec-data', state.projectName || 'My project');
}

// rotation 0 keeps the old key, so progress saved before rotation existed still matches
const gridKey = (g) => `${g.lat.toFixed(7)}|${g.lon.toFixed(7)}|${g.size}|${g.anchor}${foldRotation(g.rotation) ? `|${foldRotation(g.rotation)}` : ''}`;
let grid = null;
let userLoc = null;
let currentRoute = null;
let currentData = null; // street mode: { roads, buildings } for the selected tile
let routeNote = null; // street mode: why there is no route / ground problems

const isAreaId = (id) => typeof id === 'string' && id.startsWith('area:');
const areaNum = (id) => Number(String(id).slice(5));

/** The selected tile: a grid tile, or one flight of the drawn area. */
// ---------- start and finish: fly a flight the other way round ----------
// So the drone ends (or starts) on the side nearer you: if the battery or the
// link gets weak late in the flight, it is already close. Kept per flight.
function flightKey(id = state.selected) {
  if (!id) return null;
  if (isAreaId(id)) return curArea() ? `area|${curArea().id}|${areaNum(id)}` : null;
  return state.grid ? `${gridKey(state.grid)}|${id}` : null;
}
const isReversed = (id = state.selected) => !!state.reversed[flightKey(id)];
// heights are re-measured from the new first waypoint only when you take off there
const rebaseOnSwap = () => !(state.route.takeoff === 'here' && userLoc);
const directed = (route) => (route && isReversed() ? reverseRoute(route, rebaseOnSwap()) : route);
let infoTile = null; // the flight the Flight card shows

function selectedTile() {
  if (!state.selected) return null;
  if (isAreaId(state.selected)) return areaPlan && areaPlan.ok ? areaPlan.pieces[areaNum(state.selected) - 1] || null : null;
  return grid ? grid.tileById(state.selected) : null;
}

function isFlown(id) {
  if (isAreaId(id)) return !!curArea() && curArea().done.includes(areaNum(id));
  if (doneSet().has(id)) return true;
  const t = grid && grid.tileById(id);
  return !!(t && markCovers(t.center.lat, t.center.lon));
}

/** A flown spot covers this point. The spot is its own shape, not a flag on the current grid. */
function markCovers(lat, lon) {
  return (state.marks || []).some((m) => m.ring && pointInRing([lon, lat], m.ring));
}

function doneSet() {
  return new Set(grid ? state.done[gridKey(state.grid)] || [] : []);
}

/** The colours of this grid's tiles: { tile id: '#rrggbb' }. */
function tileColors() {
  return (grid && state.colors[gridKey(state.grid)]) || {};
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
// no saved map position (e.g. a project file just opened): show the open area, or the grid
if (!state.view) {
  map.once('load', () => {
    const a = curArea();
    if (a) fitTile(ringBounds(a.ring));
    else if (state.grid) map.jumpTo({ center: [state.grid.lon, state.grid.lat], zoom: 15 });
  });
}
let startMarker = null;
let picking = false;

geolocate.on('geolocate', (e) => {
  userLoc = { lat: e.coords.latitude, lon: e.coords.longitude };
  refreshRoute();
});

function tileFeature(t, status, color = null, extra = null) {
  const properties = color ? { id: t.id, label: t.label, status, color } : { id: t.id, label: t.label, status };
  if (extra) Object.assign(properties, extra);
  return {
    type: 'Feature',
    properties,
    geometry: {
      type: 'Polygon',
      coordinates: [[...t.corners, t.corners[0]]],
    },
  };
}

// Flown spots, drawn on their own like a saved area. The grid can move; these stay.
function drawMarks() {
  const src = map.getSource('marks');
  if (!src) return;
  src.setData({
    type: 'FeatureCollection',
    features: (state.marks || []).map((m) => ({
      type: 'Feature',
      properties: { id: m.id, label: m.label || '' },
      geometry: { type: 'Polygon', coordinates: [[...m.ring, m.ring[0]]] },
    })),
  });
}

function limitSquare() {
  const g = state.grid;
  if (!g || !(g.limit > 0) || !grid) return { type: 'FeatureCollection', features: [] };
  if (grid.turned) {
    const L = g.limit;
    const ring = [[-L, -L], [L, -L], [L, L], [-L, L], [-L, -L]].map(([u, v]) => {
      const p = grid.toLL(u, v);
      return [p.lon, p.lat];
    });
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } }] };
  }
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
    const labels = map.getSource('tile-labels');
    if (labels) labels.setData({ type: 'FeatureCollection', features: [] });
    drawMarks();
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
  $('zoom-hint').hidden = !!tiles || state.showGrid === false || currentMode() !== 'tiles';
  const cols = tileColors();
  const status = (id) => (id === state.selected ? 2 : done.has(id) ? 1 : 0);
  const feats = [];
  for (const t of tiles || []) {
    if (!grid.inLimit(t.center, g.limit)) continue;
    feats.push(tileFeature(t, status(t.id), cols[t.id]));
  }
  // the selected, flown and coloured tiles stay visible when the full grid is too dense to draw
  if (!tiles) {
    for (const id of new Set([...done, ...Object.keys(cols), ...(state.selected ? [state.selected] : [])])) {
      const t = grid.tileById(id);
      if (t) feats.push(tileFeature(t, status(id), cols[id]));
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
  drawMarks();
  map.getSource('limit').setData(limitSquare());
}

function drawRoute() {
  const src = map.getSource('route');
  if (!src) return;
  const feats = [];
  if (currentRoute && currentRoute.waypoints.length) {
    const coords = currentRoute.waypoints.map((w) => [w.lon, w.lat]);
    // keep the line continuous across the antimeridian
    for (let k = 1; k < coords.length; k++) {
      while (coords[k][0] - coords[k - 1][0] > 180) coords[k][0] -= 360;
      while (coords[k][0] - coords[k - 1][0] < -180) coords[k][0] += 360;
    }
    // one line per run of street / hop segments (hops are drawn dashed)
    const kinds = currentRoute.legKinds || [];
    let run = [coords[0]];
    let kind = kinds[0] || 'street';
    for (let k = 1; k < coords.length; k++) {
      const kk = kinds[k - 1] || 'street';
      if (kk !== kind) {
        feats.push({ type: 'Feature', properties: { kind: 'line', leg: kind }, geometry: { type: 'LineString', coordinates: run } });
        run = [coords[k - 1]];
        kind = kk;
      }
      run.push(coords[k]);
    }
    feats.push({ type: 'Feature', properties: { kind: 'line', leg: kind }, geometry: { type: 'LineString', coordinates: run } });
    const streets = currentRoute.pattern === 'streets';
    coords.forEach((c, k) => feats.push({
      type: 'Feature',
      properties: {
        kind: k === 0 ? 'start' : k === coords.length - 1 ? 'end' : 'wp',
        // height above the ground below, then the number DJI Fly shows (above take-off)
        alt: currentRoute.waypoints[k].agl != null ? `${Math.round(currentRoute.waypoints[k].agl)} m · DJI ${Math.round(currentRoute.waypoints[k].alt)}` : '',
      },
      geometry: { type: 'Point', coordinates: c },
    }));
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}

// The houses street mode looked at, coloured by how much of their walls the
// 360 camera sees: green = all sides, yellow = partly, red = poorly. Orange
// outline = the house lifted the route. Grey = outside the tile (not scored).
function drawHouses() {
  const src = map.getSource('houses');
  if (!src) return;
  const feats = [];
  if (currentRoute && currentRoute.pattern === 'streets' && currentData) {
    const t = selectedTile();
    const raised = new Set(currentRoute.raised || []);
    const frac = new Map((currentRoute.cover ? currentRoute.cover.perHouse : []).map((c) => [c.idx, c.frac]));
    currentData.buildings.forEach((b, i) => {
      const [lon, lat] = b.rings[0][0];
      if (t && (lat < t.south - 0.0005 || lat > t.north + 0.0005 || lon < t.west - 0.0007 || lon > t.east + 0.0007)) return;
      feats.push({
        type: 'Feature',
        properties: {
          cover: !frac.has(i) ? 'out' : frac.get(i) >= 0.9 ? 'good' : frac.get(i) >= 0.6 ? 'part' : 'poor',
          raised: raised.has(i),
          h: b.known ? `${Math.round(b.height)} m` : '',
        },
        geometry: { type: 'Polygon', coordinates: b.rings },
      });
    });
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}

map.on('load', () => {
  map.addSource('tiles', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('tile-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('limit', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('houses', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  addRuleLayers();
  map.addLayer({
    id: 'tiles-fill', type: 'fill', source: 'tiles',
    // a tile the user coloured shows its colour; its outline still says selected (blue) or flown (green)
    paint: {
      'fill-color': ['coalesce', ['get', 'color'], ['match', ['get', 'status'], 1, '#3ecf8e', 2, '#3fb6ff', '#ffffff']],
      'fill-opacity': ['case', ['has', 'color'], ['match', ['get', 'status'], 2, 0.55, 0.45], ['match', ['get', 'status'], 1, 0.35, 2, 0.25, 0.04]],
    },
  });
  map.addLayer({
    id: 'tiles-line', type: 'line', source: 'tiles',
    paint: {
      'line-color': ['match', ['get', 'status'], 1, '#3ecf8e', 2, '#3fb6ff', ['coalesce', ['get', 'color'], '#1d2a3a']],
      'line-width': ['match', ['get', 'status'], 2, 2.5, ['case', ['has', 'color'], 2, 1]],
      'line-opacity': 0.85,
    },
  });
  map.addSource('marks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'marks-fill', type: 'fill', source: 'marks',
    paint: { 'fill-color': '#3ecf8e', 'fill-opacity': 0.42 },
  });
  map.addLayer({
    id: 'marks-line', type: 'line', source: 'marks',
    paint: { 'line-color': '#1f8a58', 'line-width': 2, 'line-opacity': 0.95 },
  });
  map.addLayer({
    id: 'tiles-label', type: 'symbol', source: 'tile-labels', minzoom: 13,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
    paint: { 'text-color': '#1d2a3a', 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
  });
  // when the grid is hidden (My areas, or the grid button), the flown and coloured tiles stay as a faint trace
  const FLOWN = ['any', ['==', ['get', 'status'], 1], ['has', 'color']];
  map.addLayer({
    id: 'tiles-ghost-fill', type: 'fill', source: 'tiles', filter: FLOWN, layout: { visibility: 'none' },
    paint: { 'fill-color': ['coalesce', ['get', 'color'], '#3ecf8e'], 'fill-opacity': ['case', ['has', 'color'], 0.18, 0.1] },
  });
  map.addLayer({
    id: 'tiles-ghost-line', type: 'line', source: 'tiles', filter: FLOWN, layout: { visibility: 'none' },
    paint: { 'line-color': ['coalesce', ['get', 'color'], '#3ecf8e'], 'line-width': 1.2, 'line-opacity': 0.55, 'line-dasharray': [3, 2] },
  });
  map.addLayer({
    id: 'limit-line', type: 'line', source: 'limit',
    paint: { 'line-color': '#ff3b7f', 'line-width': 2, 'line-dasharray': [3, 2] },
  });
  map.addSource('area', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('area-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('draft', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'area-fill', type: 'fill', source: 'area',
    paint: {
      'fill-color': ['case', ['get', 'flown'], '#3ecf8e', '#b47cff'],
      'fill-opacity': ['case', ['get', 'selected'], 0.2, ['==', ['get', 'other'], true], 0.04, 0.08],
    },
  });
  map.addLayer({
    id: 'area-line', type: 'line', source: 'area', filter: ['!=', ['get', 'other'], true],
    paint: { 'line-color': ['case', ['get', 'flown'], '#3ecf8e', '#b47cff'], 'line-width': ['case', ['get', 'selected'], 3, 1.5] },
  });
  // the other saved areas: dashed and faint (tap one to open it)
  map.addLayer({
    id: 'area-others-line', type: 'line', source: 'area', filter: ['==', ['get', 'other'], true],
    paint: { 'line-color': ['case', ['get', 'flown'], '#3ecf8e', '#b47cff'], 'line-width': 1.5, 'line-opacity': 0.6, 'line-dasharray': [3, 2] },
  });
  map.addLayer({
    id: 'area-label', type: 'symbol', source: 'area-labels', minzoom: 12,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12 },
    paint: { 'text-color': '#4a1d8a', 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 },
  });
  map.addLayer({
    id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#b47cff', 'fill-opacity': 0.12 },
  });
  map.addLayer({
    id: 'draft-line', type: 'line', source: 'draft', filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': '#b47cff', 'line-width': 2.5, 'line-dasharray': [2, 1.5] },
  });
  map.addLayer({
    id: 'draft-points', type: 'circle', source: 'draft', filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': ['case', ['get', 'first'], 8, 5],
      'circle-color': ['case', ['get', 'first'], '#ffffff', '#b47cff'],
      'circle-stroke-color': '#4a1d8a', 'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'houses-fill', type: 'fill', source: 'houses', minzoom: 14,
    paint: {
      'fill-color': ['match', ['get', 'cover'], 'good', '#3ecf8e', 'part', '#ffc531', 'poor', '#ff5c5c', '#8a94a3'],
      'fill-opacity': ['match', ['get', 'cover'], 'out', 0.12, 0.45],
    },
  });
  map.addLayer({
    id: 'houses-line', type: 'line', source: 'houses', minzoom: 14,
    paint: {
      'line-color': ['case', ['get', 'raised'], '#ff6a00', ['match', ['get', 'cover'], 'good', '#3ecf8e', 'part', '#ffc531', 'poor', '#ff5c5c', '#6b7585']],
      'line-width': ['case', ['get', 'raised'], 2, 1],
    },
  });
  map.addLayer({
    id: 'houses-label', type: 'symbol', source: 'houses', minzoom: 17,
    filter: ['!=', ['get', 'h'], ''],
    layout: { 'text-field': ['get', 'h'], 'text-font': ['Noto Sans Regular'], 'text-size': 10 },
    paint: { 'text-color': '#3a2200', 'text-halo-color': '#ffffff', 'text-halo-width': 1 },
  });
  map.addLayer({
    id: 'route-line', type: 'line', source: 'route',
    filter: ['all', ['==', ['get', 'kind'], 'line'], ['!=', ['get', 'leg'], 'transit']],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['match', ['get', 'leg'], 'garden', '#5ab0ff', '#ffcc00'], 'line-width': 3 },
  });
  map.addLayer({
    id: 'route-hop', type: 'line', source: 'route',
    filter: ['all', ['==', ['get', 'kind'], 'line'], ['==', ['get', 'leg'], 'transit']],
    paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [2, 2] },
  });
  map.addLayer({
    id: 'route-points', type: 'circle', source: 'route', filter: ['!=', ['get', 'kind'], 'line'],
    paint: {
      'circle-radius': ['match', ['get', 'kind'], 'start', 7, 'end', 6, 3.5],
      'circle-color': ['match', ['get', 'kind'], 'start', '#22c55e', 'end', '#ef4444', '#ffcc00'],
      'circle-stroke-color': '#000', 'circle-stroke-width': 1,
    },
  });
  map.addLayer({
    id: 'route-alt', type: 'symbol', source: 'route', minzoom: 16.5,
    filter: ['all', ['!=', ['get', 'kind'], 'line'], ['!=', ['get', 'alt'], '']],
    layout: {
      'text-field': ['get', 'alt'], 'text-font': ['Noto Sans Regular'], 'text-size': 11,
      'text-offset': [0, -1.1], 'text-allow-overlap': false,
    },
    paint: { 'text-color': '#000', 'text-halo-color': '#ffcc00', 'text-halo-width': 1.5 },
  });
  drawTiles();
  drawArea();
  drawDraft();
  drawRoute();
  drawHouses();
  applyGridVisibility();
  applyRulesVisibility();
});

map.on('moveend', () => {
  const c = map.getCenter();
  state.view = { lat: c.lat, lon: c.lng, zoom: map.getZoom() };
  save();
  drawTiles();
  drawZones();
});

map.on('click', (e) => {
  if (picking) {
    setPicking(false);
    $('g-lat').value = e.lngLat.lat.toFixed(7);
    $('g-lon').value = wrapLon(e.lngLat.lng).toFixed(7);
    toast('Start point set. Press Make grid.');
    return;
  }
  if (drawing) return addDraftPoint(e);
  // each mode answers only for its own things, so clicks never land on the other:
  // Tiles picks grid tiles, My areas picks areas and their flights
  if (currentMode() === 'areas') {
    if (areaPlan && areaPlan.ok) {
      const q = areaPlan.plane.toXY(e.lngLat.lng, e.lngLat.lat);
      const n = areaPlan.pieces.findIndex((p) => pointInRing(q, p.area.ring));
      if (n >= 0) return selectTile(`area:${n + 1}`, false);
    }
    // another saved area: open it
    const shown = visibleAreaIds();
    for (const o of state.areas) {
      if (o.id === state.activeArea || !shown.has(o.id)) continue;
      const plane = areaPlane(o.ring);
      if (pointInRing(plane.toXY(e.lngLat.lng, e.lngLat.lat), o.ring.map(([lon, lat]) => plane.toXY(lon, lat)))) return openArea(o.id, false);
    }
    return;
  }
  if (!grid || state.showGrid === false) return;
  const t = grid.tileAt(e.lngLat.lat, e.lngLat.lng);
  if (!t) return;
  if (!grid.inLimit(t.center, state.grid.limit)) {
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

// ---------- show / hide the grid ----------
// A map button (under the location button) and a checkbox in the Tiles card (More grid options).
const GRID_LAYERS = ['tiles-fill', 'tiles-line', 'tiles-label', 'limit-line'];
class GridToggle {
  onAdd() {
    this.el = document.createElement('div');
    this.el.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'grid-toggle';
    this.btn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M3 3h14v14H3zM3 7.7h14M3 12.3h14M7.7 3v14M12.3 3v14" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
    this.btn.addEventListener('click', () => {
      if (currentMode() !== 'tiles') {
        setMode('tiles');
        if (state.showGrid === false) setShowGrid(true);
        return;
      }
      setShowGrid(!state.showGrid);
    });
    this.el.appendChild(this.btn);
    return this.el;
  }
  onRemove() {
    this.el.remove();
  }
}
const gridToggle = new GridToggle();
map.addControl(gridToggle, 'top-right');

function setShowGrid(on) {
  state.showGrid = on;
  save();
  applyGridVisibility();
  toast(on ? 'Grid shown.' : 'Grid hidden. The grid button (top right) brings it back.');
}

function applyGridVisibility() {
  const on = state.showGrid !== false && currentMode() === 'tiles';
  for (const id of GRID_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  for (const id of ['tiles-ghost-fill', 'tiles-ghost-line']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'none' : 'visible');
  if (!on) $('zoom-hint').hidden = true;
  if (startMarker) startMarker.getElement().style.display = on ? '' : 'none';
  $('g-show').checked = state.showGrid !== false;
  if (gridToggle.btn) {
    gridToggle.btn.classList.toggle('off', !on);
    gridToggle.btn.title = on ? 'Hide the grid' : 'Show the grid';
    gridToggle.btn.setAttribute('aria-pressed', String(on));
  }
}

// ---------- where drones may need permission (rules.js) ----------
// From OpenStreetMap: airports (with rule-of-thumb zones), heliports, military
// land, prisons, national parks and protected nature. Shown on the map and as
// a "Can I fly here?" check in the Flight card; one switch hides both.
const RULE_LAYERS = ['rules-park', 'rules-park-line', 'rules-military', 'rules-aeroway', 'rules-zone-fill', 'rules-zone-line', 'rules-zone-label', 'rules-heli'];
const RULE_RED = '#e5484d';
const RULE_AMBER = '#f5a524';
function addRuleLayers() {
  if (!map.getSource('openmaptiles')) return;
  const omt = { source: 'openmaptiles' };
  map.addSource('rules-zones', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'rules-park', type: 'fill', ...omt, 'source-layer': 'park', filter: ['!=', ['get', 'class'], 'game_land'],
    paint: { 'fill-color': ['match', ['get', 'class'], 'national_park', RULE_RED, RULE_AMBER], 'fill-opacity': ['match', ['get', 'class'], 'national_park', 0.14, 0.1] },
  });
  map.addLayer({
    id: 'rules-park-line', type: 'line', ...omt, 'source-layer': 'park', filter: ['!=', ['get', 'class'], 'game_land'],
    paint: { 'line-color': ['match', ['get', 'class'], 'national_park', RULE_RED, RULE_AMBER], 'line-width': 1.5, 'line-opacity': 0.7 },
  });
  map.addLayer({
    id: 'rules-military', type: 'fill', ...omt, 'source-layer': 'landuse', filter: ['==', ['get', 'class'], 'military'],
    paint: { 'fill-color': RULE_RED, 'fill-opacity': 0.22, 'fill-outline-color': RULE_RED },
  });
  map.addLayer({
    id: 'rules-aeroway', type: 'fill', ...omt, 'source-layer': 'aeroway',
    filter: ['all', ['==', ['geometry-type'], 'Polygon'], ['match', ['get', 'class'], ['aerodrome', 'heliport'], true, false]],
    paint: { 'fill-color': RULE_RED, 'fill-opacity': 0.18, 'fill-outline-color': RULE_RED },
  });
  map.addLayer({
    id: 'rules-zone-fill', type: 'fill', source: 'rules-zones', filter: ['==', ['get', 'level'], 'red'],
    paint: { 'fill-color': RULE_RED, 'fill-opacity': 0.05 },
  });
  map.addLayer({
    id: 'rules-zone-line', type: 'line', source: 'rules-zones',
    paint: { 'line-color': ['match', ['get', 'level'], 'red', RULE_RED, RULE_AMBER], 'line-width': 1.5, 'line-opacity': 0.8, 'line-dasharray': [4, 3] },
  });
  map.addLayer({
    id: 'rules-zone-label', type: 'symbol', source: 'rules-zones', minzoom: 8,
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
    paint: { 'text-color': ['match', ['get', 'level'], 'red', '#a3191e', '#8a5a00'], 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 },
  });
  map.addLayer({
    id: 'rules-heli', type: 'circle', ...omt, 'source-layer': 'aeroway', minzoom: 11,
    filter: ['all', ['==', ['geometry-type'], 'Point'], ['match', ['get', 'class'], ['helipad', 'heliport'], true, false]],
    paint: { 'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': RULE_RED, 'circle-stroke-width': 2 },
  });
  drawZones();
}

let rulePlaces = []; // places near the current route (they add zones the view may not have loaded)
// the rule-of-thumb circles around airports in view
function drawZones() {
  const src = map.getSource('rules-zones');
  if (!src) return;
  const feats = [];
  if (state.showRules !== false && map.getZoom() >= 7) {
    const seen = new Set();
    const pts = [];
    for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'aerodrome_label' })) {
      if (f.geometry.type !== 'Point') continue;
      const p = placeOf('aerodrome_label', f.properties, f.geometry);
      if (p) pts.push(p);
    }
    for (const p of rulePlaces) if (p.geom.type === 'Point' && REACH[p.kind].red > 500) pts.push(p);
    for (const p of pts) {
      const [lon, lat] = p.geom.coordinates;
      const k = `${p.name}|${lon.toFixed(2)}|${lat.toFixed(2)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const r = REACH[p.kind];
      const who = p.ref || p.name;
      feats.push({ type: 'Feature', properties: { level: 'red', label: `${who}: permission needed` }, geometry: { type: 'Polygon', coordinates: [circleRing(lon, lat, r.red)] } });
      feats.push({ type: 'Feature', properties: { level: 'amber', label: `${who}: check` }, geometry: { type: 'Polygon', coordinates: [circleRing(lon, lat, r.amber)] } });
    }
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}
let zoneTimer = 0;
map.on('sourcedata', (e) => {
  if (e.sourceId !== 'openmaptiles' || !e.isSourceLoaded) return;
  clearTimeout(zoneTimer);
  zoneTimer = setTimeout(drawZones, 300);
});

class RulesToggle {
  onAdd() {
    this.el = document.createElement('div');
    this.el.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'grid-toggle rules-toggle';
    this.btn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5.2 14.8 14.8 5.2" stroke="currentColor" stroke-width="1.8"/></svg>';
    this.btn.addEventListener('click', () => setShowRules(state.showRules === false));
    this.el.appendChild(this.btn);
    return this.el;
  }
  onRemove() {
    this.el.remove();
  }
}
const rulesToggle = new RulesToggle();
map.addControl(rulesToggle, 'top-right');

function setShowRules(on) {
  state.showRules = on;
  save();
  applyRulesVisibility();
  renderRules();
  toast(on ? 'No-fly info shown.' : 'No-fly info hidden. The crossed-circle button (top right) brings it back.');
}

function applyRulesVisibility() {
  const on = state.showRules !== false;
  for (const id of RULE_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  drawZones();
  if (rulesToggle.btn) {
    rulesToggle.btn.classList.toggle('off', !on);
    rulesToggle.btn.title = on ? 'Hide no-fly info' : 'Show no-fly info (airports, military, parks)';
    rulesToggle.btn.setAttribute('aria-pressed', String(on));
  }
}

const placeCache = new Map(); // box key -> Promise<places>
function placesFor(box) {
  const k = [box.south, box.west, box.north, box.east].map((v) => v.toFixed(3)).join(',');
  if (!placeCache.has(k)) {
    placeCache.set(k, loadPlaces(box).catch((err) => {
      placeCache.delete(k);
      throw err;
    }));
  }
  return placeCache.get(k);
}

const VERDICT = {
  red: 'Probably not without permission',
  amber: 'Maybe: check before you fly',
  clear: 'Nothing found nearby',
};
let rulesToken = 0;
// the "Can I fly here?" check for the route in the Flight card
async function renderRules() {
  const box = $('t-rules');
  box.className = 'rules';
  const token = ++rulesToken;
  const r = currentRoute;
  if (state.showRules === false) {
    box.innerHTML = '<p class="rules-off">No-fly check is off. <button type="button" class="linkbtn" data-rules="on">Show it</button></p>';
    return;
  }
  if (!r || r.waypoints.length < 2) {
    box.innerHTML = '';
    return;
  }
  const wps = r.waypoints;
  const lats = wps.map((w) => w.lat);
  const lons = wps.map((w) => w.lon);
  const b = { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
  const mid = { lat: (b.south + b.north) / 2, lon: (b.west + b.east) / 2 };
  const official = inCroatia(mid.lat, mid.lon)
    ? 'Official drone zones: <a href="https://amc-en.crocontrol.hr/" target="_blank" rel="noopener">Croatia Control map (AMC)</a>. Check it before every flight.'
    : 'Official drone zones: your country\'s aviation authority drone map. Check it before every flight.';
  box.innerHTML = '<div class="rules-head">Can I fly here? <span class="muted">checking…</span></div>';
  let res;
  try {
    const places = await placesFor(b);
    if (token !== rulesToken) return;
    rulePlaces = places;
    drawZones();
    res = checkRoute(wps, places);
  } catch (err) {
    if (token !== rulesToken) return;
    box.innerHTML = `<div class="rules-head">Can I fly here? <span class="muted">could not check (${esc(err.message)})</span></div><p class="rules-small">${official}</p>`;
    return;
  }
  const nTop = res.level === 'red' ? 2 : 1; // the rest fold away
  const top = res.items.slice(0, nTop);
  const rest = res.items.slice(nTop);
  box.className = `rules lvl-${res.level}`;
  const li = (i) => `<li class="${i.level === 'red' ? 'bad' : ''}">${esc(i.text)}</li>`;
  box.innerHTML = `
    <div class="rules-head lvl-${res.level}">Can I fly here? <b>${VERDICT[res.level]}</b></div>
    ${top.length ? `<ul class="warn">${top.map(li).join('')}</ul>` : '<p class="rules-small">No airports, military land, prisons or protected nature near this route in the map data. That is not a permission.</p>'}
    <p class="rules-small">${official}</p>
    <details class="more rules-more">
      <summary>${rest.length ? `${rest.length} more and how this works` : 'How this works'}</summary>
      ${rest.length ? `<ul class="warn">${rest.map(li).join('')}</ul>` : ''}
      <p class="rules-small">From OpenStreetMap: airports and airfields up to 15 km away, heliports, military land, prisons and protected nature near the route. The distances are rules of thumb, not the real zones. Temporary closures (events, VIP visits) and NOTAMs are not here.</p>
      <p class="rules-small">In the EU (open category, A1–A3): stay under 120 m above the ground, keep the drone in sight, don't fly over crowds, and register as an operator.</p>
      <button type="button" class="linkbtn" data-rules="off">Hide no-fly info (map and here)</button>
    </details>`;
}
$('t-rules').addEventListener('click', (e) => {
  const b = e.target.closest('[data-rules]');
  if (b) setShowRules(b.dataset.rules === 'on');
});

// The start point pin: drag it and the grid moves with it, live.
let dragging = false;
function placeStartMarker() {
  if (!state.grid) {
    if (startMarker) startMarker.remove();
    startMarker = null;
    return;
  }
  if (!startMarker) {
    const el = document.createElement('div');
    el.className = 'start-marker';
    el.title = 'Start point: drag to move the grid';
    startMarker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([state.grid.lon, state.grid.lat]).addTo(map);
    let gridBefore = null;
    let frame = 0;
    const follow = () => {
      frame = 0;
      const p = startMarker.getLngLat();
      $('g-lat').value = p.lat.toFixed(7);
      $('g-lon').value = wrapLon(p.lng).toFixed(7);
      regrid({ ...state.grid, lat: p.lat, lon: wrapLon(p.lng) }, { live: true });
    };
    startMarker.on('dragstart', () => {
      dragging = true;
      gridBefore = state.grid;
    });
    startMarker.on('drag', () => {
      if (!frame) frame = requestAnimationFrame(follow);
    });
    startMarker.on('dragend', () => {
      dragging = false;
      if (frame) cancelAnimationFrame(frame);
      follow();
      announceGrid(gridBefore);
    });
  }
  if (!dragging) startMarker.setLngLat([state.grid.lon, state.grid.lat]);
  startMarker.getElement().style.display = state.showGrid !== false ? '' : 'none';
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
    padding: desktop ? { top: 70, bottom: 70, left: $('panel').offsetWidth + 60, right: 80 } : { top: 50, bottom: window.innerHeight * 0.55 + 40, left: 40, right: 40 },
    maxZoom: 18,
    duration: 900,
  });
}

// ---------- grid ----------
// Keep the grid's settings under its key before the origin changes, so flown
// tiles can be drawn again on the ground they were marked on.
function rememberGrid(g = state.grid) {
  if (!g || !Number.isFinite(g.lat) || !Number.isFinite(g.lon)) return;
  const key = gridKey(g);
  if (state.grids[key]) return;
  // only a grid that has flown tiles needs keeping; drag frames would otherwise fill this list
  const flown = state.done[key];
  if (!Array.isArray(flown) || !flown.length) return;
  state.grids[key] = { lat: g.lat, lon: g.lon, size: g.size, anchor: g.anchor, rotation: foldRotation(g.rotation), limit: Math.max(0, Number(g.limit) || 0) };
}

function applyGrid(cfg, { quiet = false } = {}) {
  rememberGrid();
  try {
    grid = makeGrid(cfg);
  } catch (err) {
    grid = null;
    toast(err.message, true);
    return false;
  }
  const before = state.grid ? gridKey(state.grid) : null;
  state.grid = { lat: cfg.lat, lon: cfg.lon, size: grid.cfg.size, anchor: grid.cfg.anchor, rotation: grid.cfg.rotation, limit: Math.max(0, Number(cfg.limit) || 0) };
  // a tile id means a different place in a different grid
  if (state.selected && !isAreaId(state.selected) && (!grid.tileById(state.selected) || (before && before !== gridKey(state.grid)))) state.selected = null;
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
  $('g-ready').hidden = !g;
  if (!g) {
    const size = $('g-size').value;
    $('g-note').textContent = `Tile size starts at ${size} m: the biggest back-and-forth flight that fits your ${state.route.battery} min battery. Pick a start point, then Make grid.`;
    $('g-setup').open = true;
    $('t-progress').textContent = '';
    return;
  }
  if (grid && grid.turned) {
    const area = g.limit > 0 ? `a ${fmtM(2 * g.limit)} square` : `up to ${fmtM(100000)} from the start point`;
    $('g-note').textContent = `${g.size} m square tiles turned ${g.rotation}°, over ${area}. Drag the pink pin to move the grid.`;
  } else {
    const area = g.limit > 0 ? `a ${fmtM(2 * g.limit)} square` : 'the whole globe';
    $('g-note').textContent = `${g.size} m tiles over ${area}. Drag the pink pin to move the grid.`;
  }
  const spots = (state.marks || []).length;
  $('t-progress').textContent = spots
    ? `${spots} spot${spots === 1 ? '' : 's'} marked flown. They stay on the map, wherever the grid moves.`
    : n
      ? `${n} tile${n === 1 ? '' : 's'} flown in this grid.`
      : 'No tiles flown yet in this grid.';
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
// The lawnmower time depends only on the settings, not the map. 5% is kept
// for flying to the tile from where you really take off.
const GRID_FIT = 0.95;
let sizeEdited = false; // the user typed a tile size: leave it alone
$('g-size').addEventListener('input', () => { sizeEdited = true; });

function fittedGridSize() {
  return fitGridSize(
    { lat: 45, lon: 15, anchor: $('g-anchor').value || 'center', rotation: num('g-rot') || 0 },
    { ...routeOpts(), startNear: null },
    GRID_FIT * state.route.battery * 60,
  );
}

// A new grid is sized for the battery (8 min by default) with back-and-forth lines.
function suggestTileSize() {
  if (state.grid || sizeEdited || state.route.pattern !== 'grid') return;
  let fit = null;
  try {
    fit = fittedGridSize();
  } catch {
    return;
  }
  if (!fit || String($('g-size').value) === String(fit.size)) return;
  $('g-size').value = fit.size;
  gridNote();
}

// Try tile sizes around the start point and pick the biggest whose flights
// fit the battery: fewer flights for the same area. Tested on the start tile
// and its neighbours to the east, north and north-east.
const FIT_SIZES = [150, 200, 250, 300, 350, 400, 500, 600];
$('g-fit').addEventListener('click', async () => {
  const lat = num('g-lat');
  const lon = num('g-lon');
  if ($('g-lat').value === '' || $('g-lon').value === '' || !Number.isFinite(lat) || !Number.isFinite(lon)) return toast('Set the start point first.', true);
  const budget = state.route.battery * 60;
  if (state.route.pattern === 'grid') {
    // the lawnmower's time depends only on the settings, not the map: fit it
    // exactly, keeping 5% for flying to the tile from where you really take off
    let fit = null;
    try {
      fit = fitGridSize({ lat, lon, anchor: $('g-anchor').value, rotation: num('g-rot') }, { ...routeOpts(), startNear: null }, GRID_FIT * budget);
    } catch (err) {
      return toast(err.message, true);
    }
    if (!fit) {
      $('g-note').textContent = `Even 20 m tiles take longer than ${state.route.battery} min with these settings. Widen the line spacing or raise the speed.`;
      return;
    }
    const s = state.route;
    $('g-size').value = fit.size;
    $('g-note').textContent = `${fit.size} m tiles fit your ${s.battery} min battery: about ${fmtT(fit.seconds)} per flight at ${s.altitude} m, lines ${s.spacing} m apart${s.crosshatch ? ', crosshatched' : ''}, ${s.speed} m/s, taking off in the middle of the tile. Press Make grid to use it. Tiles you marked flown stay with the old tile size.`;
    return;
  }
  const target = 0.9 * budget; // most tiles fit whole; the busiest ones drop a few garden lines
  const btn = $('g-fit');
  btn.disabled = true;
  const tried = [];
  try {
    for (const size of FIT_SIZES) {
      $('g-note').textContent = `Testing ${size} m tiles around the start point…`;
      const g = makeGrid({ lat, lon, size, anchor: $('g-anchor').value, rotation: num('g-rot') });
      const t0 = g.tileAt(lat, lon);
      const sample = [t0, g.tile(t0.j, t0.i + 1), g.tile(t0.j + 1, t0.i), g.tile(t0.j + 1, t0.i + 1)].filter(Boolean);
      let sum = 0;
      let n = 0;
      for (const t of sample) {
        const data = await loadMapData(t, 80);
        const r = planStreetRoute(t, data, { ...streetOpts(), takeoff: 'start', startNear: null, budgetSeconds: 0, coverage: false }, null);
        if (r.waypoints.length) {
          sum += r.seconds;
          n++;
        }
      }
      tried.push([size, n ? sum / n : 0]);
      if (n && sum / n > target) break;
    }
  } catch (err) {
    toast(`Could not load the map data: ${err.message}`, true);
    gridNote();
    btn.disabled = false;
    return;
  }
  btn.disabled = false;
  const list = tried.filter(([, m]) => m).map(([z, m]) => `${z} m: ${Math.round(m / 60)} min`).join(' · ');
  const fit = tried.filter(([, m]) => m && m <= target).pop();
  if (!fit) {
    $('g-note').textContent = tried.some(([, m]) => m) ? `Even ${FIT_SIZES[0]} m tiles take longer than ${state.route.battery} min here (${list}). Raise the speed or turn off garden lines.` : 'No streets around the start point to test with.';
    return;
  }
  $('g-size').value = fit[0];
  $('g-note').textContent = `${fit[0]} m tiles fit your ${state.route.battery} min battery here: about ${Math.round(fit[1] / 60)} min per flight (${list}). Press Make grid to use it. Tiles you marked flown stay with the old tile size.`;
});

// Move, turn or resize the grid. live: while dragging the pin or the
// rotation slider (no route planning, no messages).
let liveTimer = 0;
function regrid(cfg, { live = false } = {}) {
  if (!live) return applyGrid(cfg, { quiet: true });
  rememberGrid();
  try {
    grid = makeGrid(cfg);
  } catch {
    return false;
  }
  const before = state.grid ? gridKey(state.grid) : null;
  state.grid = { ...state.grid, lat: cfg.lat, lon: cfg.lon, rotation: grid.cfg.rotation };
  if (before !== gridKey(state.grid) && !isAreaId(state.selected)) state.selected = null;
  drawTiles();
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    save();
    gridNote();
    refreshRoute();
  }, 250);
  return true;
}

function announceGrid(prev) {
  const changed = prev && gridKey(prev) !== gridKey(state.grid);
  const flownBefore = prev ? (state.done[gridKey(prev)] || []).length : 0;
  if (changed && (flownBefore || (state.marks || []).length)) toast('Grid moved. Flown spots stay where you marked them.');
}

$('g-apply').addEventListener('click', () => {
  const cfg = { lat: num('g-lat'), lon: num('g-lon'), size: num('g-size'), anchor: $('g-anchor').value, limit: num('g-limit'), rotation: num('g-rot') };
  if ($('g-lat').value === '' || $('g-lon').value === '' || !Number.isFinite(cfg.lat) || !Number.isFinite(cfg.lon)) {
    return toast('Set a start point first (Pick on map, My location, or type it).', true);
  }
  const prev = state.grid;
  if (regrid(cfg)) {
    const changed = prev && gridKey(prev) !== gridKey(state.grid);
    if (!(changed && (state.done[gridKey(prev)] || []).length)) toast('Grid ready. Press Next tile.');
    announceGrid(prev);
    const key = gridKey(state.grid);
    if (!prev || gridKey(prev) !== key) {
      state.grids[key] = { ...state.grid };
      const rot = foldRotation(state.grid.rotation);
      logEvent(state, 'grid', `Made a ${state.grid.size} m grid at ${state.grid.lat.toFixed(5)}, ${state.grid.lon.toFixed(5)}${rot ? `, turned ${rot}°` : ''}`, { grid: key });
      save();
      renderData();
    }
    $('g-setup').open = false; // the grid is ready: Next tile is what matters now
    // the map stays where it is (the user asked): no zoom to the first tile
  }
});

/** Bring back a grid from the history: same start point, size, anchor, limit and rotation. */
function useGrid(key) {
  const g = state.grids[key];
  if (!g) return toast('That grid is not saved.', true);
  $('g-lat').value = g.lat;
  $('g-lon').value = g.lon;
  $('g-size').value = g.size;
  $('g-anchor').value = g.anchor;
  $('g-limit').value = g.limit || 0;
  showRotation(foldRotation(g.rotation || 0));
  $('g-apply').click();
  setShowGrid(true);
  // an old grid may be anywhere: show it (Make grid itself leaves the map alone)
  const t = grid && state.grid && state.grid.lat === g.lat && state.grid.lon === g.lon ? grid.tile(0, 0) : null;
  if (t) fitTile(t);
}

// Rotation: the slider turns the grid live once there is one.
function showRotation(v) {
  $('g-rot').value = v;
  $('g-rot-v').textContent = `${v}°`;
}
let rotBefore = null;
$('g-rot').addEventListener('input', () => {
  const v = foldRotation(num('g-rot'));
  $('g-rot-v').textContent = `${v}°`;
  if (!state.grid) {
    suggestTileSize();
    return;
  }
  if (!rotBefore) rotBefore = state.grid;
  regrid({ ...state.grid, rotation: v }, { live: true });
});
$('g-rot').addEventListener('change', () => {
  if (rotBefore) announceGrid(rotBefore);
  rotBefore = null;
});

// Match streets: turn the grid to the main street direction around the start point.
$('g-align').addEventListener('click', async () => {
  const lat = num('g-lat');
  const lon = num('g-lon');
  if ($('g-lat').value === '' || !Number.isFinite(lat) || !Number.isFinite(lon)) return toast('Set the start point first.', true);
  const btn = $('g-align');
  btn.disabled = true;
  try {
    const data = await loadMapData(boxAround({ lat, lon }, 500), 0);
    const rot = streetRotation(data.roads, { lat, lon }, 500, streetOpts());
    if (rot === null) return toast('No streets near the start point.', true);
    showRotation(rot);
    if (state.grid) {
      const prev = state.grid;
      regrid({ ...state.grid, lat, lon, rotation: rot });
      announceGrid(prev);
    }
    toast(rot ? `Turned ${rot}° to match the streets.` : 'The streets already run north–south and east–west.');
  } catch (err) {
    toast(`Could not load the streets: ${err.message}`, true);
  } finally {
    btn.disabled = false;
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

// Grid pattern: the ground under the tile, when heights are measured from its lowest point.
async function gridGround(box) {
  const r = state.route;
  if (r.groundRef === 'takeoff') return { ground: null, note: null };
  const here = r.takeoff === 'here' && userLoc;
  try {
    const pad = 0.0006;
    const ground = await loadGround({ south: box.south - pad, north: box.north + pad, west: box.west - pad, east: box.east + pad }, here ? [userLoc] : []);
    return { ground, note: null };
  } catch (err) {
    return { ground: null, note: `Ground heights failed (${err.message}). The height is above the take-off spot instead.` };
  }
}

// One lawnmower flight. With ground heights it starts at the line end nearest
// the tile's lowest spot, and either follows the ground (the set height above
// the ground all along) or flies level, the set height over that lowest spot.
function gridPlan(t, ground) {
  const r = state.route;
  const here = r.takeoff === 'here' && userLoc;
  const opts = routeOpts();
  const byGround = r.groundRef !== 'takeoff';
  const g = ground && byGround ? groundOfTile(t, ground, r.margin) : null;
  if (g && !here) opts.startNear = g.at;
  const route = { ...planRoute(t, opts), pattern: 'grid' };
  if (!g) return { ...route, noGround: byGround };
  if (r.groundRef === 'follow') {
    // straight-through waypoints cost little when the drone flies through them, a stop when it stops
    const passSeconds = templateFliesThrough() ? 0.5 : 3;
    const fol = followGround(route, ground, here ? userLoc : route.waypoints[0], r.altitude, { passSeconds });
    return fol ? { ...fol, pattern: 'grid' } : { ...route, noGround: true };
  }
  const level = levelOverLowest(route, ground, g, here ? userLoc : route.waypoints[0], r.altitude);
  return level ? { ...level, pattern: 'grid' } : { ...route, noGround: true };
}

function selectTile(id, fit = true) {
  // a grid tile belongs to Tiles, an area flight to My areas
  const want = id && isAreaId(id) ? 'areas' : id ? 'tiles' : currentMode();
  if (want !== currentMode()) {
    state.mode = want;
    applyMode();
  }
  state.selected = id;
  if (id && !isAreaId(id)) state.lastTile = id; // to come back to after My areas
  save();
  drawTiles();
  drawArea();
  renderAreaCard();
  refreshRoute();
  const t = selectedTile();
  if (t && fit) fitTile(t);
}

// Does the drone fly through waypoints (curves) or stop at each? Read from the
// DJI Fly template; the generic KMZ (no template) stops at each.
let tplTurn = { key: null, through: false, mode: null };
function templateFliesThrough() {
  const key = state.template ? state.template.name + state.template.b64.length : null;
  if (key !== tplTurn.key) {
    let mode = null;
    try {
      mode = key ? inspectTemplate(b64ToBytes(state.template.b64)).turnMode : null;
    } catch {}
    tplTurn = { key, mode, through: !!mode && !/stop/i.test(mode) };
  }
  return tplTurn.through;
}

function streetOpts() {
  const r = state.route;
  const here = r.takeoff === 'here' && userLoc;
  return {
    streetHeight: r.streetHeight, houseHeight: r.houseHeight, clearance: r.clearance,
    roofDistance: r.roofDistance, mainRoads: r.mainRoads, serviceRoads: r.serviceRoads,
    pedestrian: r.pedestrian, gardens: r.gardens, gardenHeight: r.gardenHeight, speed: r.speed,
    startNear: userLoc || (state.grid ? { lat: state.grid.lat, lon: state.grid.lon } : null),
    takeoff: here ? userLoc : 'start',
    // a stop costs ~3 s (brake, accelerate); a curve through the point ~1 s
    turnSeconds: templateFliesThrough() ? 1 : 3,
    // fit the flight to the battery: garden lines are left out if needed
    budgetSeconds: r.battery * 60,
  };
}

let routeToken = 0;
async function refreshRoute() {
  const token = ++routeToken;
  routeNote = null;
  if (isAreaId(state.selected)) return refreshAreaRoute(token);
  const t = grid && state.selected ? grid.tileById(state.selected) : null;
  if (!t) {
    currentRoute = null;
    currentData = null;
    $('t-info').hidden = true;
    const fsum = document.querySelector('#sec-flight .card-sum');
    if (fsum) fsum.textContent = 'nothing picked';
    drawRoute();
    drawHouses();
    return;
  }

  if (state.route.pattern === 'grid') {
    currentData = null;
    let gg = { ground: null, note: null };
    if (state.route.groundRef !== 'takeoff') {
      currentRoute = null;
      drawRoute();
      renderTileInfo(t, 'Loading ground heights…');
      gg = await gridGround(t);
      if (token !== routeToken) return;
    }
    try {
      currentRoute = directed(gridPlan(t, gg.ground));
      routeNote = gg.note || (currentRoute.noGround ? 'No ground heights for this place. The height is above the take-off spot instead.' : null);
    } catch (err) {
      currentRoute = null;
      toast(err.message, true);
    }
    drawRoute();
    drawHouses();
    renderTileInfo(t);
    return;
  }

  // streets: needs the map data (and ground heights) for this tile first
  currentRoute = null;
  drawRoute();
  renderTileInfo(t, 'Loading streets and houses…');
  try {
    const data = await loadMapData(t, 80); // margin: garden lines need the streets around the tile
    if (token !== routeToken) return;
    const opts = streetOpts();
    let ground = null;
    if (state.route.terrain) {
      try {
        const pad = 0.0006;
        ground = await loadGround(
          { south: t.south - pad, north: t.north + pad, west: t.west - pad, east: t.east + pad },
          opts.takeoff !== 'start' ? [opts.takeoff] : [],
        );
      } catch (err) {
        routeNote = `Ground heights failed (${err.message}). Flat ground assumed.`;
      }
      if (token !== routeToken) return;
    }
    currentData = data;
    currentRoute = directed({ ...planStreetRoute(t, data, opts, ground), pattern: 'streets' });
    if (state.route.terrain && !currentRoute.stats.terrain && currentRoute.waypoints.length && !routeNote) {
      routeNote = 'No ground heights for this place. Flat ground assumed.';
    }
  } catch (err) {
    if (token !== routeToken) return;
    currentRoute = null;
    currentData = null;
    routeNote = err.message;
  }
  drawRoute();
  drawHouses();
  renderTileInfo(t);
}

// The coverage score: how much of the house walls in the tile the 360 camera sees.
function renderCover(r) {
  const c = r && r.pattern === 'streets' && r.waypoints.length ? r.cover : null;
  $('t-cover').hidden = !c || !c.houses;
  if (!c || !c.houses) return;
  $('t-cover-pct').textContent = `${Math.round(c.score * 100)}%`;
  const bar = $('t-cover').querySelectorAll('.cover-bar span');
  [c.good, c.part, c.poor].forEach((n, k) => { bar[k].style.width = `${(100 * n) / c.houses}%`; });
  $('t-good').textContent = c.good;
  $('t-part').textContent = c.part;
  $('t-poor').textContent = c.poor;
}

// "Tile R2 C5", or the area's own name ("Park", "Park, flight 2 of 3")
function flightLabel(t) {
  if (!t.area) return `Tile ${t.label}`;
  const a = curArea();
  if (!a) return t.label;
  const m = /flight (\d+) of (\d+)/.exec(t.label || '');
  return m ? `${a.name}, flight ${m[1]} of ${m[2]}` : a.name;
}

const TOP_ROWS = ['Flight time (est.)', 'Route length', 'DJI Fly height', 'Above the ground'];

// ---------- tile colours: sort tiles into groups (a team, a day, a client) ----------
const TILE_COLORS = [
  ['#ff5c5c', 'Red'], ['#ff9f43', 'Orange'], ['#ffd23f', 'Yellow'], ['#a3e635', 'Lime'],
  ['#2dd4bf', 'Teal'], ['#6366f1', 'Indigo'], ['#c084fc', 'Violet'], ['#ff6ac1', 'Pink'], ['#a47148', 'Brown'],
];
const colorName = (c) => (TILE_COLORS.find(([h]) => h === c) || [c, c])[1];

/** Keep a colour picked from the wheel as a one-click swatch; the oldest drops off past MY_COLORS_MAX. */
function keepMyColor(c) {
  if (TILE_COLORS.some(([h]) => h === c) || state.myColors.includes(c)) return;
  state.myColors = [...state.myColors, c].slice(-MY_COLORS_MAX);
}

function forgetMyColor(c) {
  state.myColors = state.myColors.filter((x) => x !== c);
  save();
  const t = selectedTile();
  if (t) renderTileColor(t);
  toast('Removed from your colours. Tiles that have it keep it.');
}

function setTileColor(color) {
  if (!grid || !state.selected || isAreaId(state.selected)) return;
  const key = gridKey(state.grid);
  const cols = { ...(state.colors[key] || {}) };
  const was = cols[state.selected] || null;
  if (was === color) return;
  if (color) cols[state.selected] = color;
  else delete cols[state.selected];
  if (Object.keys(cols).length) state.colors[key] = cols;
  else delete state.colors[key];
  state.grids[key] = { ...state.grid };
  const tl = grid.tileById(state.selected);
  const name = tl ? tl.label : state.selected;
  logEvent(state, 'colour', color ? `Coloured tile ${name} ${colorName(color).toLowerCase()}` : `Took the colour off tile ${name}`, { grid: key, tile: state.selected, color });
  save();
  drawTiles();
  if (tl) renderTileColor(tl);
  renderData();
}

function renderTileColor(t) {
  const box = $('t-color');
  box.hidden = !t || isAreaId(t.id);
  if (box.hidden) return;
  const cur = tileColors()[t.id] || null;
  const wrap = $('t-swatches');
  wrap.textContent = '';
  const none = document.createElement('button');
  none.type = 'button';
  none.className = 'swatch none' + (cur ? '' : ' on');
  none.textContent = '×';
  none.title = 'No colour';
  none.addEventListener('click', () => setTileColor(null));
  wrap.append(none);
  const swatch = (hex, title) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (cur === hex ? ' on' : '');
    b.style.background = hex;
    b.title = title;
    b.setAttribute('aria-pressed', cur === hex);
    b.addEventListener('click', () => setTileColor(hex));
    wrap.append(b);
    return b;
  };
  for (const [hex, name] of TILE_COLORS) swatch(hex, name);
  // your own colours, kept from the wheel: right-click (long-press on a phone) removes one
  for (const hex of state.myColors) {
    const b = swatch(hex, `Your colour ${hex}. Right-click or long-press to remove it from this list`);
    b.classList.add('mine');
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      forgetMyColor(hex);
    });
  }
  // any other colour: the system colour picker (what you pick there joins your colours)
  const custom = !!cur && !TILE_COLORS.some(([h]) => h === cur) && !state.myColors.includes(cur);
  const lab = document.createElement('label');
  lab.className = 'swatch custom' + (custom ? ' on' : '');
  lab.title = `Pick any colour. It is kept here for one click next time (up to ${MY_COLORS_MAX})`;
  if (custom) lab.style.background = cur;
  const inp = document.createElement('input');
  inp.type = 'color';
  inp.value = cur || '#3fb6ff';
  inp.addEventListener('change', () => {
    const c = inp.value.toLowerCase();
    keepMyColor(c);
    save();
    if (cur === c) renderTileColor(t);
    setTileColor(c);
  });
  lab.append(inp);
  wrap.append(lab);
}

function renderTileInfo(t, loading = null) {
  const r = currentRoute;
  const s = state.route;
  infoTile = t;
  renderDirection(loading ? null : r);
  const flown = isFlown(t.id);
  $('t-info').hidden = false;
  $('t-label').textContent = flightLabel(t);
  $('t-status').textContent = flown ? 'flown' : 'not flown';
  $('t-status').className = 'pill' + (flown ? ' flown' : '');
  $('t-done').textContent = flown ? 'Mark not flown' : 'Mark flown';
  renderTileColor(t);
  const canExport = !!(r && r.waypoints.length >= 2);
  $('t-kmz').disabled = !canExport;
  $('t-kml').disabled = !canExport;
  renderCover(loading ? null : r);
  if (loading || !r) {
    $('t-stats').innerHTML = `<div class="stat wide"><dt>${esc(loading || 'No route')}</dt></div>`;
    $('t-setup').hidden = true;
    $('t-warn').innerHTML = routeNote && !loading ? `<li class="bad">${esc(routeNote)}</li>` : '';
    renderRules();
    return;
  }

  const warn = [];
  let rows;
  if (r.pattern === 'streets') {
    const st = r.stats;
    if (!r.waypoints.length) {
      $('t-stats').innerHTML = '<div class="stat wide"><dt>No streets of the chosen kinds in this tile.</dt></div>';
      $('t-setup').hidden = true;
      $('t-warn').innerHTML = '<li>Try main roads, service roads or pedestrian streets, or pick another tile.</li>';
      $('t-kmz').disabled = true;
      $('t-kml').disabled = true;
      renderRules();
      return;
    }
    rows = [
      tileRow(t),
      ['Streets flown', fmtM(r.streetM)],
      ...(r.gardenM ? [['Garden lines', fmtM(r.gardenM)]] : []),
      ['Route length', fmtM(r.lengthM)],
      ['Waypoints', String(r.waypoints.length)],
      ['Above the ground', `${Math.round(st.aglMin)}–${Math.round(st.aglMax)} m`],
      ['DJI Fly height', st.altMin === st.altMax ? `${st.altMin} m` : `${st.altMin}–${st.altMax} m`],
      ...(r.cover && r.cover.roofs ? [['Roofs seen', `${r.cover.roofsSeen} of ${r.cover.roofs}`]] : []),
      ['Houses', `${st.buildings} (${st.knownHeights} with a known height)`],
      ['Lifted over', `${st.raisedBy} house${st.raisedBy === 1 ? '' : 's'}`],
      ['Ground', st.terrain ? `varies ${st.groundRange.toFixed(1)} m` : 'flat (assumed)'],
      ['Take off at', s.takeoff === 'here' && userLoc ? 'where you are now' : 'the green start point'],
      ['Flight time (est.)', `${fmtT(r.seconds)} of your ${s.battery} min`],
    ];
    if (r.dropped && r.dropped.lines) {
      warn.push(['', `To fit ${s.battery} min, ${r.dropped.lines} short garden line${r.dropped.lines === 1 ? '' : 's'} (${fmtM(r.dropped.metres)}) were left out, so some backs of houses show yellow or red. Smaller tiles or more speed would keep them.`]);
    }
    if (st.buildings && st.knownHeights / st.buildings < 0.5) {
      warn.push(['', `Only ${st.knownHeights} of ${st.buildings} houses have a known height. The rest count as ${s.houseHeight} m. Look for taller buildings on the map before flying.`]);
    }
    if (r.cover && r.cover.poor) {
      warn.push(['', `${r.cover.poor} house${r.cover.poor === 1 ? ' is' : 's are'} poorly seen (red). Usually backs of houses in a closed block, or tall houses hiding small ones.`]);
    }
    if (st.transits) warn.push(['', `${st.transits} straight hop${st.transits === 1 ? '' : 's'} (dashed) over houses, where that is shorter than flying back along a street.`]);
    if (st.altMax > 120) warn.push(['bad', `Up to ${st.altMax} m above take-off: over the 120 m limit in the EU and most countries.`]);
    if (r.reversed && rebaseOnSwap() && st.altMin < 2) {
      warn.push(['bad', `With start and finish swapped, the green start point is on higher ground: some waypoints are ${st.altMin < 0 ? `${Math.round(-st.altMin)} m below` : 'level with'} the take-off spot and DJI Fly may refuse them. Swap back, or take off where you are now.`]);
    }
    if (routeNote) warn.push(['bad', routeNote]);
    if (s.takeoff === 'here') {
      if (!userLoc) warn.push(['bad', 'Take off "where I am now" needs location on (top right). Using the green start point.']);
      else if (distanceM(userLoc, t.center) > 1000) warn.push(['bad', `You are ${fmtM(distanceM(userLoc, t.center))} from this tile. Heights are measured from where you are now: switch to "the green start point" unless you are flying from here.`]);
    }
    warn.push(['', 'Trees, wires, lamp posts and cranes are not in the map data. Look along the streets before flying.']);
  } else {
    rows = [
      tileRow(t),
      ['Centre', `${t.center.lat.toFixed(6)}, ${t.center.lon.toFixed(6)}`],
      ['Lines', `${r.dir === 'ew' ? 'east–west' : 'north–south'}${s.crosshatch ? ' + crosshatch' : ''}`],
      ['Waypoints', String(r.waypoints.length)],
      ['Route length', fmtM(r.lengthM)],
    ];
    const gr = r.ground;
    if (gr) {
      rows.push(
        ['Above the ground', `${Math.round(gr.aglMin)}–${Math.round(gr.aglMax)} m`],
        ['DJI Fly height', gr.altMin != null && Math.round(gr.altMin) !== Math.round(gr.altMax) ? `${Math.round(gr.altMin)}–${Math.round(gr.altMax)} m` : `${Math.round(gr.alt)} m`],
        ...(gr.follow ? [['Follows the ground', gr.added ? `${gr.added} extra waypoint${gr.added === 1 ? '' : 's'}` : 'no extra waypoints needed']] : []),
        ['Ground', `rises ${Math.round(gr.max - gr.min)} m across ${t.area ? 'this flight' : 'the tile'}`],
      );
    } else {
      rows.push(['DJI Fly height', `${s.altitude} m (above take-off)`]);
    }
    rows.push(['Take off at', s.takeoff === 'here' && userLoc ? 'where you are now' : 'the green start point']);
    if (userLoc && s.takeoff === 'here') rows.push(['To and from you', fmtM(r.approachM)]);
    rows.push(['Flight time (est.)', `${fmtT(r.seconds)} of your ${s.battery} min`]);
    const low = s.houseHeight + s.clearance;
    if (gr && gr.aglMin < low) {
      warn.push(['bad', gr.follow
        ? `Only ${Math.max(0, Math.round(gr.aglMin))} m above the ground in places (houses ${s.houseHeight} m + ${s.clearance} m clearance = ${low} m). Raise the height.`
        : `The ground rises ${Math.round(gr.max - gr.min)} m across this ${t.area ? 'flight' : 'tile'}: over its highest point the drone is only ${Math.max(0, Math.round(gr.aglMin))} m up (houses ${s.houseHeight} m + ${s.clearance} m clearance = ${low} m). Raise the height, follow the ground, or use smaller tiles.`]);
    }
    if (gr && gr.altMin != null && gr.altMin < 2) {
      warn.push(['bad', `Some waypoints are ${gr.altMin < 0 ? `${Math.round(-gr.altMin)} m below` : 'level with'} the take-off spot: DJI Fly may refuse them. ${r.reversed ? 'Swap start and finish back: the green start point is now on the high side.' : 'Take off at the green start point (the low side).'}`]);
    }
    if (gr ? gr.aglMax > 120 : s.altitude > 120) warn.push(['', 'More than 120 m above the ground: over the legal limit in the EU and most countries.']);
    if (routeNote) warn.push(['bad', routeNote]);
    if (s.takeoff === 'here' && !userLoc) warn.push(['bad', 'Take off "where I am now" needs location on (top right). Using the green start point.']);
  }
  // the few numbers that matter first; the rest under Details
  const top = TOP_ROWS.map((k) => rows.find(([a]) => a === k)).filter(Boolean);
  const rest = rows.filter((r) => !top.includes(r));
  const dl = (list) => list.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join('');
  // big numbers in tiles: "7 min 24 s" over "of your 15 min"
  const tile = ([a, b]) => {
    const m = /^(.*?)\s*((?:of your|\().*)$/.exec(b);
    const main = m ? m[1] : b;
    const sub = m ? m[2].replace(/^\((.*)\)$/, '$1') : '';
    return `<div class="stat"><dt>${a.replace(' (est.)', '')}</dt><dd>${esc(main)}${sub ? `<small>${esc(sub)}</small>` : ''}</dd></div>`;
  };
  $('t-stats').innerHTML = top.map(tile).join('');
  $('t-stats-more').innerHTML = dl(rest);
  const fsum = document.querySelector('#sec-flight .card-sum');
  if (fsum) fsum.textContent = `${flightLabel(t)} · ${fmtT(r.seconds)}`;

  if (r.waypoints.length > s.maxWaypoints) {
    warn.unshift(['bad', `${r.waypoints.length} waypoints, over your max of ${s.maxWaypoints}. Use smaller tiles${r.pattern === 'grid' ? ' or wider line spacing' : ''}.`]);
  }
  if (r.seconds > s.battery * 60) {
    warn.unshift(['bad', `About ${Math.ceil(r.seconds / 60)} min, over the ${s.battery} min battery budget. Use smaller tiles or more speed.`]);
  }
  if (userLoc) {
    const far = Math.max(...r.waypoints.map((w) => distanceM(userLoc, w)));
    if (far > 500 && distanceM(userLoc, t.center) < 2000) warn.push(['', `The route goes ${fmtM(far)} from you. Keep the drone in sight.`]);
  } else if (!(r.pattern === 'grid' && r.ground)) {
    // (a grid levelled over the lowest ground starts next to that spot instead)
    warn.push(['', 'Turn on location (top right) so the route starts nearest you.']);
  }
  $('t-setup').hidden = !!(state.template || rcSlot()); // sending to the drone is not set up yet
  // problems stay in view; the rest are notes under Details
  const bad = warn.filter(([cls]) => cls === 'bad');
  const notes = warn.filter(([cls]) => cls !== 'bad');
  $('t-warn').innerHTML = bad.map(([cls, msg]) => `<li class="${cls}">${esc(msg)}</li>`).join('');
  $('t-notes').innerHTML = notes.map(([cls, msg]) => `<li class="${cls}">${esc(msg)}</li>`).join('');
  $('t-more-sum').textContent = notes.length ? `Details and ${notes.length} note${notes.length === 1 ? '' : 's'}` : 'Details';
  renderRules();
}

$('t-next').addEventListener('click', () => {
  if (!grid) return toast('Make a grid first.', true);
  if (state.showGrid === false) {
    state.showGrid = true;
    applyGridVisibility();
  }
  const t = nextTile(grid, doneSet(), state.grid.limit, null, (tile) => markCovers(tile.center.lat, tile.center.lon));
  if (!t) return toast('Every tile in the area limit is flown.');
  selectTile(t.id);
});

$('t-done').addEventListener('click', () => {
  if (isAreaId(state.selected)) {
    if (!curArea()) return;
    const n = areaNum(state.selected);
    const a = curArea();
    const done = new Set(a.done);
    const was = done.has(n);
    if (was) done.delete(n);
    else done.add(n);
    a.done = [...done].sort((x, y) => x - y);
    a.updated = new Date().toISOString();
    const what = a.flights > 1 ? `${a.name}, flight ${n} of ${a.flights}` : a.name;
    logEvent(state, was ? 'unflown' : 'flown', `${was ? 'Unmarked' : 'Flew'} ${what}`, { area: a.id, flight: n });
    save();
    renderData();
    drawArea();
    renderAreaCard();
    refreshRoute();
    return;
  }
  if (!grid || !state.selected) return;
  const key = gridKey(state.grid);
  const set = doneSet();
  const tl = grid.tileById(state.selected);
  const was = set.has(state.selected) || (tl && markCovers(tl.center.lat, tl.center.lon));
  if (was) {
    set.delete(state.selected);
    if (tl) state.marks = state.marks.filter((m) => !(m.ring && pointInRing([tl.center.lon, tl.center.lat], m.ring)));
  } else if (tl) {
    set.add(state.selected);
    const ring = tl.corners.map(([lon, lat]) => [lon, lat]);
    const k = ringKey(ring);
    if (!state.marks.some((m) => ringKey(m.ring) === k)) {
      state.marks.push({ id: newId(), ring, label: tl.label, created: new Date().toISOString() });
    }
  }
  state.done[key] = [...set];
  state.grids[key] = { ...state.grid };
  logEvent(state, was ? 'unflown' : 'flown', `${was ? 'Unmarked' : 'Flew'} tile ${tl ? tl.label : state.selected} (${state.grid.size} m grid)`, { grid: key, tile: state.selected });
  save();
  renderData();
  gridNote();
  drawTiles();
  refreshRoute();
});

$('t-kmz').addEventListener('click', () => {
  if (!currentRoute) return;
  const t = selectedTile();
  try {
    const name = kmzName(t);
    download(name, new Blob([routeKmz(currentRoute)], { type: 'application/vnd.google-earth.kmz' }));
    toast(rcSlot()
      ? `Saved as ${name}. Paste it into the mission's folder on the controller and replace the old file (Send to drone: Copy folder path).`
      : `Saved as ${name}. Set the mission in Send to drone so the file gets its name, or rename it by hand.`);
  } catch (err) {
    toast(err.message, true);
  }
});

$('t-setup').addEventListener('click', () => {
  const card = $('sec-template');
  setCardOpen(card, true);
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
});

$('t-kml').addEventListener('click', () => {
  if (!currentRoute) return;
  const t = selectedTile();
  download(`tile_${t.label.replace(/\s+/g, '_')}.kml`, routeKml(t, currentRoute), 'application/vnd.google-earth.kml+xml');
});

// ---------- drawn area ----------
// Tap points on the map until the loop closes; the area is then planned as
// one flight, or cut into as few flights as fit the battery (area.js).
const fmtHa = (m2) => (m2 >= 1e6 ? `${(m2 / 1e6).toFixed(2)} km²` : `${(m2 / 1e4).toFixed(1)} ha`);
const tileRow = (t) => (t.area ? ['Area', `${fmtHa(t.areaM2)}`] : ['Tile', `${Math.round(t.widthM)} × ${Math.round(t.heightM)} m`]);

let drawing = null; // { pts: [[lon, lat], ...], cursor }
let areaPlan = null; // { key, ok, pieces, routes, data, areaM2, fits, note, error }
let areaJob = null; // { key, promise } while planning

function areaKey() {
  if (!curArea()) return null;
  const here = state.route.takeoff === 'here' && userLoc;
  return JSON.stringify([curArea().ring, state.route, templateFliesThrough(), here ? userLoc : null]);
}

async function computeArea(key) {
  const ring = curArea().ring;
  const lats = ring.map((q) => q[1]);
  const lons = ring.map((q) => q[0]);
  const box = { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
  const budget = 0.95 * state.route.battery * 60; // a little kept for reaching the start
  try {
    if (state.route.pattern === 'grid') {
      const gg = await gridGround(box);
      const found = planArea(ring, (t) => gridPlan(t, gg.ground), budget);
      const noGround = found.routes.some((r) => r.noGround);
      return { ...found, key, ok: true, data: null, note: gg.note || (noGround ? 'No ground heights for this place. The height is above the take-off spot instead.' : null) };
    }
    const data = await loadMapData(box, 80);
    const opts = streetOpts();
    let ground = null;
    let note = null;
    if (state.route.terrain) {
      try {
        const pad = 0.0006;
        ground = await loadGround({ south: box.south - pad, north: box.north + pad, west: box.west - pad, east: box.east + pad }, opts.takeoff !== 'start' ? [opts.takeoff] : []);
      } catch (err) {
        note = `Ground heights failed (${err.message}). Flat ground assumed.`;
      }
    }
    // find the split fast (whole garden lines, no coverage check), then plan the chosen flights fully
    const found = planArea(ring, (t) => planStreetRoute(t, data, { ...opts, budgetSeconds: 0, coverage: false }, ground), budget);
    const routes = found.pieces.map((t) => ({ ...planStreetRoute(t, data, opts, ground), pattern: 'streets' }));
    return { ...found, routes, key, ok: true, data, note };
  } catch (err) {
    return { key, ok: false, error: err.message, pieces: [], routes: [] };
  }
}

/** The plan for the drawn area under the current settings (planned once, then kept). */
async function ensureAreaPlan() {
  const key = areaKey();
  if (!key) {
    areaPlan = null;
    return null;
  }
  if (areaPlan && areaPlan.key === key) return areaPlan;
  if (!areaJob || areaJob.key !== key) {
    areaJob = { key, promise: computeArea(key) };
    renderAreaCard('Planning the area…');
  }
  const job = areaJob;
  const res = await job.promise;
  if (areaJob === job) areaJob = null;
  if (areaKey() !== key) return ensureAreaPlan(); // the settings changed meanwhile
  if (!areaPlan || areaPlan.key !== key) {
    areaPlan = res;
    if (res.ok) {
      curArea().areaM2 = res.areaM2;
      // a different number of flights: the old flown marks no longer match
      if (curArea().flights !== res.pieces.length) {
        const a = curArea();
        if (a.done.length) logEvent(state, 'area-split', `${a.name} is now ${res.pieces.length} flights (was ${a.flights}): its flown marks were reset`, { area: a.id, was: a.done });
        a.flights = res.pieces.length;
        a.done = [];
      }
      save();
    }
    drawArea();
    renderAreaCard();
  }
  return areaPlan;
}

async function refreshAreaRoute(token) {
  const placeholder = { id: state.selected, label: 'Area', area: true };
  if (!curArea()) {
    state.selected = null;
    return refreshRoute();
  }
  currentRoute = null;
  drawRoute();
  renderTileInfo(placeholder, state.route.pattern === 'grid' ? 'Planning the area…' : 'Loading streets and houses, planning the area…');
  const plan = await ensureAreaPlan();
  if (token !== routeToken) return;
  if (!plan || !plan.ok) {
    currentRoute = null;
    currentData = null;
    routeNote = plan ? plan.error : null;
    drawRoute();
    drawHouses();
    renderTileInfo(placeholder);
    return;
  }
  const n = Math.min(Math.max(1, areaNum(state.selected)), plan.pieces.length);
  if (`area:${n}` !== state.selected) {
    state.selected = `area:${n}`;
    save();
  }
  const t = plan.pieces[n - 1];
  currentRoute = directed(plan.routes[n - 1]);
  currentData = plan.data;
  routeNote = plan.note;
  if (!plan.fits && plan.pieces.length) routeNote = `Even split into ${plan.pieces.length} flights, some take longer than the battery. Draw a smaller area, or raise the speed.`;
  drawRoute();
  drawHouses();
  drawArea();
  renderTileInfo(t);
}

function drawArea() {
  const src = map.getSource('area');
  if (!src) return;
  const feats = [];
  const labels = [];
  // the other saved areas: faint, with their names; tap one to open it
  const shown = visibleAreaIds();
  for (const o of state.areas) {
    if (o.id === state.activeArea || !shown.has(o.id)) continue;
    const allFlown = o.flights > 0 && o.done.length >= o.flights;
    feats.push({ type: 'Feature', properties: { selected: false, flown: allFlown, other: true }, geometry: { type: 'Polygon', coordinates: [[...o.ring, o.ring[0]]] } });
    const b = ringBounds(o.ring);
    labels.push({ type: 'Feature', properties: { label: o.name }, geometry: { type: 'Point', coordinates: [(b.west + b.east) / 2, (b.south + b.north) / 2] } });
  }
  if (curArea()) {
    if (areaPlan && areaPlan.ok && areaPlan.pieces.length) {
      const many = areaPlan.pieces.length > 1;
      areaPlan.pieces.forEach((t, i) => {
        const id = `area:${i + 1}`;
        const props = { selected: state.selected === id, flown: isFlown(id) };
        feats.push({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[...t.corners, t.corners[0]]] } });
        labels.push({ type: 'Feature', properties: { label: many ? `${curArea().name} · ${i + 1}` : curArea().name }, geometry: { type: 'Point', coordinates: [t.center.lon, t.center.lat] } });
      });
    } else {
      const ca = curArea();
      const ring = ca.ring;
      feats.push({ type: 'Feature', properties: { selected: false, flown: ca.flights > 0 && ca.done.length >= ca.flights }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } });
      labels.push({ type: 'Feature', properties: { label: ca.name }, geometry: { type: 'Point', coordinates: [(ringBounds(ring).west + ringBounds(ring).east) / 2, (ringBounds(ring).south + ringBounds(ring).north) / 2] } });
    }
  }
  src.setData({ type: 'FeatureCollection', features: feats });
  map.getSource('area-labels').setData({ type: 'FeatureCollection', features: labels });
}

function drawDraft() {
  const src = map.getSource('draft');
  if (!src) return;
  const feats = [];
  if (drawing) {
    const pts = drawing.pts;
    const line = drawing.cursor ? [...pts, drawing.cursor] : pts;
    if (pts.length >= 3) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...line, pts[0]]] } });
    if (line.length >= 2) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } });
    pts.forEach((p, i) => feats.push({ type: 'Feature', properties: { first: i === 0 && pts.length >= 3 }, geometry: { type: 'Point', coordinates: p } }));
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}

function renderAreaCard(busy = null) {
  const a = curArea();
  const d = !!drawing;
  $('a-draw').hidden = d;
  $('a-draw').textContent = a ? 'Draw a new area' : 'Draw area';
  for (const id of ['a-undo', 'a-finish', 'a-cancel']) $(id).hidden = !d;
  $('a-undo').disabled = !d || !drawing.pts.length;
  $('a-finish').disabled = !d || drawing.pts.length < 3;
  $('a-clear').hidden = d || !a;
  renderAreaList();
  let note = '';
  let plan = '';
  if (d) {
    const n = drawing.pts.length;
    note = n < 3 ? `Tap the map to add points (${n} so far, at least 3).` : `${n} points. Keep tapping, or tap the first point (white) or Close shape to finish.`;
  } else if (!state.areas.length) note = 'Tap Draw area, then tap points on the map around the place you want to fly.';
  if (!d && busy) plan = busy;
  else if (!d && a && areaPlan && areaPlan.key === areaKey()) {
    if (!areaPlan.ok) plan = areaPlan.error;
    else {
      const k = areaPlan.pieces.length;
      plan = `${a.name}: ${fmtHa(areaPlan.areaM2)}, ${k === 1 ? 'one flight' : `${k} flights`} of up to ${state.route.battery} min.${k > 1 ? ' Tap a flight to see its route.' : ''}`;
    }
  } else if (!d && a) plan = `${a.name}: plan its flights with the current settings.`;
  $('a-plan').textContent = plan;
  $('a-note').textContent = note;
  const chips = $('a-flights');
  chips.innerHTML = '';
  if (!d && a && areaPlan && areaPlan.ok && areaPlan.key === areaKey()) {
    areaPlan.routes.forEach((r, i) => {
      const id = `area:${i + 1}`;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (state.selected === id ? ' selected' : '') + (isFlown(id) ? ' flown' : '');
      b.textContent = `${areaPlan.routes.length === 1 ? 'Flight' : `Flight ${i + 1}`} · ${Math.round(r.seconds / 60)} min${isFlown(id) ? ' ✓' : ''}`;
      b.addEventListener('click', () => selectTile(id));
      chips.appendChild(b);
    });
  } else if (!d && a && !busy) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = 'Plan the flights';
    b.addEventListener('click', () => selectTile('area:1', false));
    chips.appendChild(b);
  }
  renderSummaries();
}

let areaQuery = ''; // the area search (not saved)

/** The saved areas the list and the map show now (search + category). */
function visibleAreaIds() {
  return new Set(viewAreas(state.areas, { q: areaQuery, cat: state.areaView.cat }).map((a) => a.id));
}

function fillSelect(sel, options, value) {
  sel.innerHTML = '';
  for (const [v, label] of options) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = label;
    sel.appendChild(o);
  }
  sel.value = value;
}

function areaRow(a) {
  const row = document.createElement('div');
  row.className = 'arow' + (a.id === state.activeArea ? ' active' : '');
  const name = document.createElement('input');
  name.type = 'text';
  name.value = a.name;
  name.maxLength = 80;
  name.title = 'Rename';
  name.addEventListener('click', (e) => e.stopPropagation());
  name.addEventListener('change', () => renameArea(a.id, name.value));
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
  const meta = document.createElement('span');
  const allFlown = a.flights > 0 && a.done.length >= a.flights;
  meta.className = 'ameta' + (allFlown ? ' flown' : '');
  meta.textContent = `${fmtHa(a.areaM2 || 0)}${a.flights ? ` · ${a.done.length}/${a.flights} flown` : ''}`;
  row.append(name, meta);
  row.addEventListener('click', () => openArea(a.id));
  return row;
}

// a name being typed in this box: don't redraw it under the user's fingers
// (a focused button, e.g. a group title just tapped, must not block the redraw)
const typingIn = (box) => box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';

function renderAreaList() {
  const v = state.areaView;
  const cats = categoryList(state);
  const loose = state.areas.filter((a) => !a.category).length;
  if (v.cat !== '*' && v.cat !== '' && !cats.some((c) => c.name === v.cat)) v.cat = '*';
  $('a-tools').hidden = state.areas.length < 2 && !cats.length;
  fillSelect($('a-cat'), [['*', `All categories (${state.areas.length})`], ...cats.map((c) => [c.name, `${c.name} (${c.count})`]), ...(cats.length ? [['', `Uncategorised (${loose})`]] : [])], v.cat);
  fillSelect($('a-sort'), Object.entries(SORTS), v.sort);
  renderCategoryBits(cats);
  const list = $('a-list');
  if (typingIn(list)) return;
  list.innerHTML = '';
  const shown = viewAreas(state.areas, { q: areaQuery, cat: v.cat, sort: v.sort });
  const filtered = !!areaQuery.trim() || v.cat !== '*';
  $('a-count').hidden = !state.areas.length || !filtered;
  $('a-count').textContent = shown.length ? `Showing ${shown.length} of ${state.areas.length} areas.` : 'No areas match.';
  if (v.cat !== '*' || !cats.length) {
    for (const a of shown) list.appendChild(areaRow(a));
    return;
  }
  // all categories: grouped; tap a group's title to fold or unfold it (searching unfolds all)
  const groups = [...cats.map((c) => [c.name, c.name]), ['', 'Uncategorised']]
    .map(([key, label]) => ({ key, label, items: shown.filter((a) => (a.category || '') === key) }))
    .filter((g) => g.items.length);
  const searching = !!areaQuery.trim();
  if (groups.length > 1 && !searching) {
    const allClosed = groups.every((g) => v.closed.includes(g.key));
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'linkbtn foldall';
    all.textContent = allClosed ? 'Unfold all' : 'Fold all';
    all.addEventListener('click', () => {
      const keys = groups.map((g) => g.key);
      v.closed = allClosed ? v.closed.filter((k) => !keys.includes(k)) : [...new Set([...v.closed, ...keys])];
      save();
      renderAreaList();
    });
    list.appendChild(all);
  }
  for (const { key, label, items } of groups) {
    const closed = !searching && v.closed.includes(key);
    const flown = items.filter((a) => a.flights > 0 && a.done.length >= a.flights).length;
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'agroup' + (closed ? ' closed' : '');
    head.title = closed ? 'Show these areas' : 'Hide these areas';
    head.setAttribute('aria-expanded', String(!closed));
    head.innerHTML = `<span class="gchev">${closed ? '▸' : '▾'}</span><span class="gname">${esc(label)}</span><span class="n">${items.length} area${items.length === 1 ? '' : 's'}${flown ? ` · ${flown} flown` : ''}</span>`;
    head.addEventListener('click', () => {
      v.closed = v.closed.includes(key) ? v.closed.filter((k) => k !== key) : [...v.closed, key];
      save();
      renderAreaList();
    });
    list.appendChild(head);
    if (!closed) for (const a of items) list.appendChild(areaRow(a));
  }
}

// the open area's category picker and the category manager
function renderCategoryBits(cats) {
  const a = curArea();
  $('a-catrow').hidden = !a || !!drawing;
  if (a) fillSelect($('a-setcat'), [['', 'None'], ...cats.map((c) => [c.name, c.name]), ['+new', 'New category…']], a.category || '');
  const box = $('a-catlist');
  if (typingIn(box)) return;
  box.innerHTML = '';
  for (const c of cats) {
    const row = document.createElement('div');
    row.className = 'catrow';
    const name = document.createElement('input');
    name.type = 'text';
    name.value = c.name;
    name.maxLength = 40;
    name.title = 'Rename';
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    name.addEventListener('change', () => {
      try {
        const to = renameCategory(state, c.name, name.value);
        if (to !== c.name) {
          if (state.areaView.cat === c.name) state.areaView.cat = to;
          const cl = state.areaView.closed;
          if (cl.includes(c.name)) state.areaView.closed = [...new Set(cl.map((k) => (k === c.name ? to : k)))];
          logEvent(state, 'category', `Renamed the category ${c.name} to ${to}`);
        }
      } catch (err) {
        toast(err.message, true);
      }
      afterCategoryChange();
    });
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = `${c.count} area${c.count === 1 ? '' : 's'}`;
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = 'Delete';
    del.title = 'Delete the category (its areas stay, uncategorised)';
    del.addEventListener('click', () => {
      if (c.count && !confirm(`Delete the category ${c.name}? Its ${c.count} area${c.count === 1 ? '' : 's'} stay, without a category.`)) return;
      deleteCategory(state, c.name);
      if (state.areaView.cat === c.name) state.areaView.cat = '*';
      logEvent(state, 'category', `Deleted the category ${c.name}${c.count ? ` (${c.count} area${c.count === 1 ? '' : 's'} now uncategorised)` : ''}`);
      afterCategoryChange();
    });
    row.append(name, n, del);
    box.appendChild(row);
  }
}

function afterCategoryChange() {
  save();
  drawArea();
  renderAreaCard();
  renderData();
}

function setAreaCategory(a, cat) {
  if ((a.category || '') === cat) return;
  const was = a.category;
  a.category = cat;
  a.updated = new Date().toISOString();
  logEvent(state, 'area-category', cat ? `Put ${a.name} in ${cat}` : `Took ${a.name} out of ${was}`, { area: a.id });
  afterCategoryChange();
}

$('a-setcat').addEventListener('change', () => {
  const a = curArea();
  if (!a) return;
  let v = $('a-setcat').value;
  if (v === '+new') {
    const n = prompt('Name of the new category:');
    if (!n || !n.trim()) return renderAreaCard();
    try {
      v = addCategory(state, n);
    } catch (err) {
      toast(err.message, true);
      return renderAreaCard();
    }
    logEvent(state, 'category', `Made the category ${v}`);
  }
  setAreaCategory(a, v);
});
$('a-addcat').addEventListener('click', () => {
  const n = $('a-newcat').value;
  try {
    const before = state.categories.length;
    const name = addCategory(state, n);
    if (state.categories.length > before) logEvent(state, 'category', `Made the category ${name}`);
    else toast(`There is already a category called ${name}.`);
    $('a-newcat').value = '';
    afterCategoryChange();
  } catch (err) {
    toast(err.message, true);
  }
});
$('a-newcat').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('a-addcat').click(); });
$('a-search').addEventListener('input', () => {
  areaQuery = $('a-search').value;
  renderAreaList();
  drawArea();
});
$('a-cat').addEventListener('change', () => {
  state.areaView.cat = $('a-cat').value;
  save();
  renderAreaList();
  drawArea();
});
$('a-sort').addEventListener('change', () => {
  state.areaView.sort = $('a-sort').value;
  save();
  renderAreaList();
});

function startDrawing() {
  setPicking(false);
  drawing = { pts: [], cursor: null };
  map.doubleClickZoom.disable();
  document.body.classList.add('picking');
  drawDraft();
  renderAreaCard();
}

function stopDrawing() {
  drawing = null;
  map.doubleClickZoom.enable();
  document.body.classList.remove('picking');
  drawDraft();
  renderAreaCard();
}

function addDraftPoint(e) {
  const pts = drawing.pts;
  if (pts.length >= 3) {
    const first = map.project(pts[0]);
    if (Math.hypot(first.x - e.point.x, first.y - e.point.y) < 16) return finishDrawing();
  }
  let lon = e.lngLat.lng;
  if (pts.length) {
    // keep the outline continuous across the antimeridian
    while (lon - pts[pts.length - 1][0] > 180) lon -= 360;
    while (lon - pts[pts.length - 1][0] < -180) lon += 360;
  }
  pts.push([lon, e.lngLat.lat]);
  drawDraft();
  renderAreaCard();
}

function finishDrawing() {
  if (!drawing || drawing.pts.length < 3) return toast('An area needs at least 3 points.', true);
  const ring = drawing.pts.slice();
  const plane = areaPlane(ring);
  const xy = ring.map(([lon, lat]) => plane.toXY(lon, lat));
  if (ringSelfCrosses(xy)) return toast('The outline crosses itself. Undo back to before the crossing and go round the other way.', true);
  const m2 = Math.abs(ringArea(xy));
  if (m2 < 400) return toast('That area is too small to plan.', true);
  stopDrawing();
  addArea(ring, m2);
}

/** Save a new area (all areas are kept) and open it. */
function addArea(ring, m2, name = null, how = 'Drew', category = null) {
  const t = new Date().toISOString();
  // a new drawing goes into the category being shown, if one is
  const shown = state.areaView.cat;
  const cat = category ? addCategory(state, category) : shown !== '*' ? shown : '';
  const a = { id: newId(), name: name || nextAreaName(state), category: cat, ring, flights: 0, done: [], areaM2: m2, created: t, updated: t };
  state.areas.push(a);
  logEvent(state, 'area-add', `${how} ${a.name} (${fmtHa(m2)})${cat ? ` in ${cat}` : ''}`, { area: a.id });
  openArea(a.id);
  renderData();
  return a;
}

const ringBounds = (ring) => {
  const lats = ring.map((q) => q[1]);
  const lons = ring.map((q) => q[0]);
  return { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
};

/** Make a saved area the one being planned, and show it. */
function openArea(id, fit = true) {
  const a = state.areas.find((x) => x.id === id);
  if (!a) return;
  if (state.activeArea !== id) areaPlan = null;
  state.activeArea = id;
  save();
  drawArea();
  selectTile('area:1', false);
  if (fit) fitTile(ringBounds(a.ring));
}

/** Delete an area: it goes to the trash and can be restored from the history. */
function deleteArea(id) {
  const a = state.areas.find((x) => x.id === id);
  if (!a) return;
  const flown = a.done.length;
  if (flown && !confirm(`Delete ${a.name}? ${flown} of its flights are marked flown. You can restore it from the history.`)) return;
  state.areas = state.areas.filter((x) => x.id !== id);
  state.trash.push({ ...a, deleted: new Date().toISOString() });
  logEvent(state, 'area-delete', `Deleted ${a.name}`, { area: a.id });
  if (state.activeArea === id) {
    state.activeArea = null;
    areaPlan = null;
    if (isAreaId(state.selected)) state.selected = null;
  }
  save();
  drawArea();
  renderAreaCard();
  renderData();
  refreshRoute();
}

function restoreArea(id) {
  const a = state.trash.find((x) => x.id === id);
  if (!a) return toast('That area is no longer in the trash.', true);
  state.trash = state.trash.filter((x) => x.id !== id);
  const { deleted, ...back } = a;
  state.areas.push(back);
  logEvent(state, 'area-restore', `Restored ${a.name}`, { area: a.id });
  openArea(a.id);
  renderData();
}

function renameArea(id, name) {
  const a = state.areas.find((x) => x.id === id);
  const n = name.trim().slice(0, 80);
  if (!a || !n || n === a.name) return;
  logEvent(state, 'area-rename', `Renamed ${a.name} to ${n}`, { area: a.id });
  a.name = n;
  a.updated = new Date().toISOString();
  save();
  drawArea();
  renderAreaCard();
  renderData();
}

$('a-draw').addEventListener('click', startDrawing);
$('a-cancel').addEventListener('click', stopDrawing);
$('a-finish').addEventListener('click', finishDrawing);
$('a-undo').addEventListener('click', () => {
  if (!drawing) return;
  drawing.pts.pop();
  drawDraft();
  renderAreaCard();
});
$('a-clear').addEventListener('click', () => {
  if (curArea()) deleteArea(curArea().id);
});
map.on('mousemove', (e) => {
  if (!drawing) return;
  drawing.cursor = [e.lngLat.lng, e.lngLat.lat];
  drawDraft();
});
document.addEventListener('keydown', (e) => {
  if (!drawing || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.key === 'Escape') stopDrawing();
  else if (e.key === 'Enter') finishDrawing();
  else if (e.key === 'Backspace' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) {
    e.preventDefault();
    drawing.pts.pop();
    drawDraft();
    renderAreaCard();
  }
});

// ---------- route settings ----------
const ROUTE_INPUTS = {
  'r-alt': 'altitude', 'r-spacing': 'spacing', 'r-speed': 'speed', 'r-margin': 'margin',
  'r-battery': 'battery', 'r-maxwp': 'maxWaypoints',
  's-height': 'streetHeight', 's-house': 'houseHeight', 's-clear': 'clearance', 's-roofdist': 'roofDistance',
  's-garden-h': 'gardenHeight',
};
for (const [id, key] of Object.entries(ROUTE_INPUTS)) {
  $(id).value = state.route[key];
  $(id).addEventListener('change', () => {
    const v = num(id);
    const max = $(id).max === '' ? Infinity : Number($(id).max);
    if ($(id).value === '' || !Number.isFinite(v) || v < Number($(id).min || 0) || v > max) {
      $(id).value = state.route[key];
      return toast('That value is not allowed.', true);
    }
    state.route[key] = v;
    save();
    suggestTileSize();
    refreshRoute();
  });
}
$('r-dir').value = state.route.direction;
$('r-dir').addEventListener('change', () => {
  state.route.direction = $('r-dir').value;
  save();
  suggestTileSize();
  refreshRoute();
});
const ROUTE_CHECKS = {
  'r-cross': 'crosshatch', 's-main': 'mainRoads', 's-service': 'serviceRoads', 's-ped': 'pedestrian', 's-terrain': 'terrain', 's-gardens': 'gardens',
};
for (const [id, key] of Object.entries(ROUTE_CHECKS)) {
  $(id).checked = !!state.route[key];
  $(id).addEventListener('change', () => {
    state.route[key] = $(id).checked;
    save();
    suggestTileSize();
    refreshRoute();
  });
}

function showPattern() {
  const streets = state.route.pattern === 'streets';
  $('opts-streets').hidden = !streets;
  $('opts-grid').hidden = streets;
  document.querySelector('.opts-streets-more').hidden = !streets;
  document.querySelector('.opts-grid-more').hidden = streets;
  $('r-alt-label').textContent = { follow: 'Height above the ground (m)', lowest: 'Height over lowest ground (m)', takeoff: 'Height above take-off (m)' }[state.route.groundRef] || 'Height (m)';
}
$('r-ref').value = state.route.groundRef;
$('r-ref').addEventListener('change', () => {
  state.route.groundRef = $('r-ref').value;
  save();
  showPattern();
  refreshRoute();
});
$('r-pattern').value = state.route.pattern;
showPattern();
$('r-pattern').addEventListener('change', () => {
  state.route.pattern = $('r-pattern').value;
  save();
  showPattern();
  suggestTileSize();
  refreshRoute();
});
$('s-takeoff').value = state.route.takeoff;
$('s-takeoff').addEventListener('change', () => {
  state.route.takeoff = $('s-takeoff').value;
  save();
  if (state.route.takeoff === 'here' && !userLoc) toast('Turn on location (top right) first.');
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
    const foreign = !info.droneEnumValue
      ? '<p class="rules-small bad-note">This file was not made by DJI Fly (no drone model id), so it adds nothing. Remove it: the mission ID is enough.</p>'
      : '';
    box.innerHTML = `${foreign}<dl>
      <dt>File</dt><dd><code>${esc(state.template.name)}</code></dd>
      <dt>Drone model id</dt><dd>${esc(info.droneEnumValue ?? '—')}${info.droneSubEnumValue != null ? ' / ' + esc(info.droneSubEnumValue) : ''}</dd>
      <dt>Waypoints in it</dt><dd>${info.waypointCount}</dd>
      <dt>Height mode</dt><dd>${esc(info.heightMode ?? '—')}</dd>
      <dt>At the end</dt><dd>${esc(info.finishAction ?? '—')}</dd>
      <dt>At waypoints</dt><dd>${info.turnMode ? (/stop/i.test(info.turnMode) ? 'stops at each (slower)' : 'flies through in curves') : '—'}</dd>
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
    if (!info.droneEnumValue) {
      throw new Error('That file was not made by DJI Fly (it has no drone model id: it looks like a route from this app). You need no template: the mission ID is enough.');
    }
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

// ---------- the DJI Fly mission the routes go into ----------
// DJI Fly opens a KMZ when it has the name of one of its own missions. So the
// downloaded file is named after the mission, and the folder path and file
// name can be copied for pasting in File Explorer (a web page cannot reach the
// controller itself).
const MISSION_ID = /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/;
function rcSlot() {
  return state.rcMission || (state.template && MISSION_ID.exec(state.template.name)?.[0].toUpperCase()) || null;
}
// the computer the controller is plugged into: each reaches it its own way
const OSES = {
  windows: {
    name: 'Windows',
    help: "Paste it into File Explorer's address bar and press Enter. (Another controller or a phone: put its name in place of DJI RC 2.)",
  },
  linux: {
    name: 'Linux',
    help: 'Open the controller in your file manager (on the controller, choose File transfer if it asks). Press Ctrl+L and paste this at the end of the address that shows, then press Enter.',
  },
  mac: {
    name: 'macOS',
    help: 'Finder cannot open the controller: use the free OpenMTP app (openmtp.ganeshrvel.com). Pick the controller, open these folders one by one, then drag the KMZ in.',
  },
};
function detectOs() {
  const p = String((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent).toLowerCase();
  if (p.includes('mac')) return 'mac';
  if (p.includes('linux') || p.includes('x11') || p.includes('cros')) return 'linux';
  return 'windows';
}
const rcOs = () => (OSES[state.rcOs] ? state.rcOs : detectOs());
function rcPath() {
  const inside = ['Internal shared storage', 'Android', 'data', 'dji.go.v5', 'files', 'waypoint', ...(rcSlot() ? [rcSlot()] : [])];
  const os = rcOs();
  if (os === 'windows') return ['This PC', 'DJI RC 2', ...inside].join('\\');
  if (os === 'linux') return `/${inside.join('/')}`; // after mtp://<controller>
  return `/${inside.slice(1).join('/')}`; // OpenMTP shows the storage separately
}

function renderMission() {
  const slot = rcSlot();
  if (document.activeElement !== $('rc-id')) $('rc-id').value = slot || '';
  $('rc-copy-name').disabled = !slot;
  $('rc-path').textContent = rcPath();
  const os = rcOs();
  for (const b of document.querySelectorAll('#rc-os button')) {
    b.classList.toggle('on', b.dataset.os === os);
    b.setAttribute('aria-pressed', String(b.dataset.os === os));
  }
  $('rc-os-help').textContent = OSES[os].help;
  renderSummaries();
}

// the KMZ for a route: written into the template when there is one, plain otherwise
function routeKmz(r) {
  return state.template ? kmzFromTemplate(b64ToBytes(state.template.b64), r, state.route.speed) : genericKmz(r, state.route.speed, null);
}
// the downloaded file's name: the mission's, so it goes straight over the old one
function kmzName(t) {
  const id = rcSlot();
  if (id) return `${id}.kmz`;
  if (state.template) return state.template.name;
  return `avata_${t.label.replace(/\s+/g, '_')}.kmz`;
}

async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied: ${text}`);
  } catch {
    window.prompt(`Copy the ${what.toLowerCase()}:`, text);
  }
}

$('rc-id').addEventListener('input', () => {
  const m = MISSION_ID.exec($('rc-id').value); // a pasted path or file name works too
  state.rcMission = m ? m[0].toUpperCase() : null;
  save();
  renderMission();
  refreshRoute(); // the "setup not done" warning
});
$('rc-id').addEventListener('change', () => {
  const typed = $('rc-id').value.trim();
  $('rc-id').value = rcSlot() || '';
  if (typed && !state.rcMission) toast('That is not a mission ID (like B49B8958-457C-471D-A1C0-33102378E186).', true);
});
$('rc-copy-path').addEventListener('click', () => copyText(rcPath(), 'Folder path'));
$('rc-os').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-os]');
  if (!b) return;
  state.rcOs = b.dataset.os;
  save();
  renderMission();
});
$('rc-copy-name').addEventListener('click', () => rcSlot() && copyText(`${rcSlot()}.kmz`, 'File name'));

// ---------- project files, shapes, history ----------
const BACKUP = 'avata-tiles:backup'; // the data from before the last open / merge
const FLASH = 'avata-tiles:flash'; // a message to show after a reload
const slug = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'avata-tiles';
const stamp = () => new Date().toISOString().slice(0, 10);
let historyAll = false;

function renderData() {
  if (document.activeElement !== $('d-name')) $('d-name').value = state.projectName || '';
  let backup = null;
  try {
    backup = JSON.parse(localStorage.getItem(BACKUP));
  } catch {}
  $('d-undo').hidden = !backup;
  if (backup) $('d-undo').textContent = `Undo the ${backup.what} of ${new Date(backup.t).toLocaleString()} (bring back the data from before)`;
  const list = $('d-history');
  list.innerHTML = '';
  const items = state.history.slice().reverse();
  const shown = historyAll ? items : items.slice(0, 40);
  const curKey = state.grid ? gridKey(state.grid) : null;
  for (const e of shown) {
    const li = document.createElement('li');
    li.className = `k-${e.kind}`;
    const when = new Date(e.t);
    li.innerHTML = `<time datetime="${esc(e.t)}" title="${esc(when.toLocaleString())}">${esc(when.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))} ${esc(when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</time><span class="txt">${esc(e.text)}</span>`;
    const d = e.data || {};
    let action = null;
    if (d.area && state.trash.some((a) => a.id === d.area) && e.kind === 'area-delete') action = ['Restore', () => restoreArea(d.area)];
    else if (d.area && state.areas.some((a) => a.id === d.area) && state.activeArea !== d.area) action = ['Open', () => openArea(d.area)];
    else if (d.grid && d.grid !== curKey && state.grids[d.grid]) action = ['Use grid', () => useGrid(d.grid)];
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = action[0];
      b.addEventListener('click', action[1]);
      li.appendChild(b);
    }
    list.appendChild(li);
  }
  $('d-hist-sum').textContent = `History (${items.length})`;
  $('d-more').hidden = items.length <= 40;
  $('d-more').textContent = historyAll ? 'Show the latest 40' : `Show all ${items.length}`;
  renderSummaries();
}

$('d-more').addEventListener('click', () => {
  historyAll = !historyAll;
  renderData();
});
$('d-name').addEventListener('change', () => {
  const n = $('d-name').value.trim().slice(0, 80);
  if (!n || n === state.projectName) return renderData();
  logEvent(state, 'project', `Renamed the project to ${n}`);
  state.projectName = n;
  save();
  renderData();
});

$('d-save').addEventListener('click', () => {
  const p = exportProject(state);
  download(`${slug(p.name)}-${stamp()}.json`, JSON.stringify(p, null, 2), 'application/json');
});

async function readFileInput(e) {
  const file = e.target.files[0];
  e.target.value = '';
  return file ? { name: file.name, text: await file.text() } : null;
}

function keepBackup(what) {
  const { template, ...data } = state;
  localStorage.setItem(BACKUP, JSON.stringify({ t: new Date().toISOString(), what, state: data }));
}

function reloadWith(message) {
  sessionStorage.setItem(FLASH, message);
  location.reload();
}

$('d-open').addEventListener('change', async (e) => {
  const f = await readFileInput(e);
  if (!f) return;
  try {
    const obj = JSON.parse(f.text);
    const data = readProject(obj);
    const name = obj.name || data.projectName || f.name;
    if (!confirm(`Open "${name}"? It replaces your areas, flown tiles, grid, settings and history. Yours are backed up first: "Undo" in Save & share brings them back.`)) return;
    keepBackup('open');
    const d = defaults();
    const template = state.template;
    state = migrate({ ...d, ...data, route: { ...d.route, ...(data.route || {}) }, done: data.done || {}, template });
    if (obj.name) state.projectName = obj.name;
    logEvent(state, 'open', `Opened the project file ${f.name}`);
    save();
    reloadWith(`Opened "${state.projectName}".`);
  } catch (err) {
    toast(err instanceof SyntaxError ? 'That file is not a project file (not JSON).' : err.message, true);
  }
});

$('d-merge').addEventListener('change', async (e) => {
  const f = await readFileInput(e);
  if (!f) return;
  try {
    const obj = JSON.parse(f.text);
    const theirs = readProject(obj);
    keepBackup('merge');
    const res = mergeProjects(state, theirs);
    const template = state.template;
    state = { ...res.state, template };
    const parts = [`${res.added} new area${res.added === 1 ? '' : 's'}`, `${res.updated} updated`, `${res.flownAdded} flown tile${res.flownAdded === 1 ? '' : 's'} added`];
    logEvent(state, 'merge', `Merged ${obj.name ? `"${obj.name}"` : f.name}: ${parts.join(', ')}`);
    save();
    reloadWith(`Merged: ${parts.join(', ')}.`);
  } catch (err) {
    toast(err instanceof SyntaxError ? 'That file is not a project file (not JSON).' : err.message, true);
  }
});

$('d-undo').addEventListener('click', () => {
  let backup = null;
  try {
    backup = JSON.parse(localStorage.getItem(BACKUP));
  } catch {}
  if (!backup) return;
  if (!confirm(`Bring back your data from before the ${backup.what}? What changed since then is lost (save a project file first to keep it).`)) return;
  const d = defaults();
  const template = state.template;
  const data = migrate(backup.state);
  state = migrate({ ...d, ...data, route: { ...d.route, ...(data.route || {}) }, template });
  logEvent(state, 'undo', `Undid the ${backup.what} of ${new Date(backup.t).toLocaleString()}`);
  localStorage.removeItem(BACKUP);
  save();
  reloadWith('Your data from before is back.');
});

$('d-geojson').addEventListener('click', () => {
  // the drawn areas, plus the flown tiles of the current grid
  const tiles = [];
  if (grid) {
    for (const id of doneSet()) {
      const t = grid.tileById(id);
      if (t && t.corners) tiles.push({ type: 'Feature', properties: { kind: 'tile', id, name: `Tile ${t.label}`, flown: true, size: state.grid.size }, geometry: { type: 'Polygon', coordinates: [[...t.corners, t.corners[0]].map((c) => [c[0], c[1]])] } });
    }
  }
  for (const m of state.marks || []) {
    if (tiles.some((f) => ringKey(f.geometry.coordinates[0].slice(0, -1)) === ringKey(m.ring))) continue;
    tiles.push({ type: 'Feature', properties: { kind: 'flown', id: m.id, name: m.label || 'Flown', flown: true }, geometry: { type: 'Polygon', coordinates: [[...m.ring, m.ring[0]]] } });
  }
  if (!state.areas.length && !tiles.length) return toast('No areas or flown tiles to export yet.', true);
  download(`${slug(state.projectName)}-areas-${stamp()}.geojson`, JSON.stringify(areasToGeoJSON(state.areas, tiles), null, 1), 'application/geo+json');
});

$('d-kml').addEventListener('click', () => {
  if (!state.areas.length) return toast('No areas to export yet.', true);
  download(`${slug(state.projectName)}-areas-${stamp()}.kml`, areasToKML(state.areas, state.projectName), 'application/vnd.google-earth.kml+xml');
});

$('d-shapes').addEventListener('change', async (e) => {
  const f = await readFileInput(e);
  if (!f) return;
  let shapes;
  try {
    shapes = shapesFromText(f.text, f.name.replace(/\.[^.]+$/, ''));
  } catch (err) {
    return toast(err instanceof SyntaxError ? 'That file is not valid GeoJSON.' : err.message, true);
  }
  const bad = [];
  let added = 0;
  for (const sh of shapes.slice(0, 50)) {
    try {
      const { ring, areaM2 } = checkRing(sh.ring);
      addArea(ring, areaM2, sh.name, 'Imported', sh.category || null);
      added++;
    } catch (err) {
      bad.push(`${sh.name}: ${err.message}`);
    }
  }
  renderData();
  if (shapes.length > 50) bad.push(`only the first 50 of ${shapes.length} shapes were taken`);
  toast(`Imported ${added} area${added === 1 ? '' : 's'}.${bad.length ? ` Skipped: ${bad.join('; ')}` : ''}`, !added);
});

// ---------- panel ----------
$('panel-toggle').addEventListener('click', () => {
  const closed = $('panel').classList.toggle('closed');
  $('panel-toggle').setAttribute('aria-expanded', String(!closed));
  $('panel-toggle').textContent = closed ? 'Plan' : 'Map';
});

// ---------- Tiles or My areas ----------
function currentMode() {
  return state.mode === 'areas' ? 'areas' : 'tiles';
}
function applyMode() {
  const areas = currentMode() === 'areas';
  $('sec-grid').hidden = areas;
  $('sec-area').hidden = !areas;
  for (const [id, on] of [['mode-tiles', !areas], ['mode-areas', areas]]) {
    $(id).classList.toggle('on', on);
    $(id).setAttribute('aria-selected', String(on));
  }
  applyGridVisibility();
}
function setMode(m) {
  if (m === currentMode()) return;
  state.mode = m;
  if (m === 'tiles' && drawing) stopDrawing();
  applyMode();
  // keep what is picked only if it belongs here: in My areas, open the area's first flight
  if (m === 'areas' && !isAreaId(state.selected)) {
    if (curArea()) return selectTile('area:1', false);
    state.selected = null;
  } else if (m === 'tiles' && isAreaId(state.selected)) {
    if (grid && state.lastTile && grid.tileById(state.lastTile)) return selectTile(state.lastTile, false);
    state.selected = null;
  }
  save();
  drawTiles();
  drawArea();
  renderAreaCard();
  refreshRoute();
}
$('mode-tiles').addEventListener('click', () => setMode('tiles'));
$('mode-areas').addEventListener('click', () => setMode('areas'));

$('help-btn').addEventListener('click', () => {
  $('intro').hidden = !$('intro').hidden;
});
$('intro-close').addEventListener('click', () => {
  state.introSeen = true;
  save();
  $('intro').hidden = true;
});

// ---------- start ----------
setupCards();
// the phone layout's Map/Plan button sits just above the panel, whatever its height
new ResizeObserver(() => document.documentElement.style.setProperty('--panel-h', `${$('panel').offsetHeight}px`)).observe($('panel'));
for (const id of ['sec-route', 'sec-template', 'sec-data']) setCardOpen($(id), false);
$('g-setup').open = !state.grid;
renderSummaries();
if (state.grid) {
  $('g-lat').value = state.grid.lat;
  $('g-lon').value = state.grid.lon;
  $('g-size').value = state.grid.size;
  $('g-anchor').value = state.grid.anchor;
  $('g-limit').value = state.grid.limit;
  showRotation(foldRotation(state.grid.rotation));
  applyGrid(state.grid, { quiet: true });
} else {
  showRotation(0);
  suggestTileSize();
  gridNote();
}
renderTemplate();
$('g-show').addEventListener('change', () => setShowGrid($('g-show').checked));
applyGridVisibility();
renderMission();
if (state.grid && !state.grids[gridKey(state.grid)]) state.grids[gridKey(state.grid)] = { ...state.grid };
if (!state.mode) state.mode = (state.areas.length && !state.grid) || isAreaId(state.selected) ? 'areas' : 'tiles';
applyMode();
$('intro').hidden = !!state.introSeen;
renderAreaCard(); // the saved areas list, also when no flight is selected
renderData();
{
  const flash = sessionStorage.getItem(FLASH);
  if (flash) {
    sessionStorage.removeItem(FLASH);
    toast(flash);
  }
}

// ---------- go to a place ----------
// A search bar on the map: paste coordinates, a plus code (MGR9+QW Dol), a
// Google Maps link or an address, and the map flies there. The grid stays as
// it is (it covers the whole globe, so there are tiles wherever you go).
// Addresses and the town after a short plus code are looked up on
// OpenStreetMap's Nominatim: one request at a time, a second apart (their rule).
let gotoMarker = null;
let gotoRun = 0; // a newer search cancels an older one
let gotoChoices = [];
let gotoPick = 0;
let gotoAltsOpen = false; // the "other matches" list stays open while you try them
let lastNominatim = 0;

const fmtLL = (lat, lon) => `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
const shortName = (r) => (r.display_name || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4).join(', ');

async function nominatim(q) {
  const wait = lastNominatim + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  // prefer places in or near the view (results elsewhere still come, just later)
  const c = map.getCenter();
  let w = c.lng - 2, e = c.lng + 2, s = c.lat - 1.5, n = c.lat + 1.5;
  if (map.getZoom() >= 7) {
    const b = map.getBounds();
    w = b.getWest(); e = b.getEast(); s = b.getSouth(); n = b.getNorth();
  }
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&addressdetails=1'
    + `&viewbox=${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)},${s.toFixed(4)}&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`address search answered ${res.status}`);
  return res.json();
}

/** Look an address up; when the full one isn't found, drop its first part ("Dol 2, …" → "10454, Dol"). */
async function findAddress(text, run) {
  const pc = (text.match(/\b\d{4,6}\b/) || [])[0]; // a postcode: results with another one are other places
  const tries = addressTries(text);
  for (let i = 0; i < tries.length; i++) {
    if (run !== gotoRun) return null;
    let found = await nominatim(tries[i]);
    if (pc) found = found.filter((r) => !r.address?.postcode || r.address.postcode.replace(/\s/g, '') === pc);
    // a place named exactly as typed ("Dol") before ones that only contain it ("Šestinski dol")
    const plain = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
    const words = new Set(tries[i].split(',').map(plain));
    found = found.map((r, k) => ({ r, k, named: words.has(plain(r.name)) }))
      .sort((a, b) => (b.named - a.named) || (a.k - b.k)).map((x) => x.r);
    if (found.length) return { found, used: tries[i], exact: i === 0 };
  }
  return { found: [], used: null, exact: false };
}

function gotoShow(html, error = false) {
  const out = $('goto-out');
  out.innerHTML = html;
  out.classList.toggle('error', error);
  out.hidden = !html;
}

function gotoClear() {
  gotoRun++;
  gotoAltsOpen = false;
  gotoChoices = [];
  gotoShow('');
  if (gotoMarker) gotoMarker.remove();
  gotoMarker = null;
}

function gotoRender(note = '') {
  const p = gotoChoices[gotoPick];
  const code = p.code || encodeCode(p.lat, p.lon);
  let html = `<div class="goto-head"><div><b>${esc(p.label)}</b>
    <span class="goto-coords">${fmtLL(p.lat, p.lon)} · ${esc(code)}</span></div>
    <button type="button" class="goto-x" data-goto="copy" title="Copy the coordinates">Copy</button>
    <button type="button" class="goto-x" data-goto="clear" title="Remove the pin">✕</button></div>`;
  if (note) html += `<div class="goto-note">${esc(note)}</div>`;
  if (gotoChoices.length > 1) {
    // folded, so on a phone the list doesn't cover the map
    html += `<details class="goto-alts"${gotoAltsOpen ? ' open' : ''}><summary>Not this one? ${gotoChoices.length - 1} other match${gotoChoices.length === 2 ? '' : 'es'}</summary>`
      + gotoChoices.map((c, i) => `<button type="button" data-goto="${i}" class="${i === gotoPick ? 'on' : ''}">${esc(c.label)}</button>`).join('')
      + '</details>';
  }
  if (p.osm) html += '<div class="goto-attr">Search: <a href="https://nominatim.openstreetmap.org/" target="_blank" rel="noopener">Nominatim</a> · © OpenStreetMap contributors</div>';
  gotoShow(html);
}

function gotoFly(i, note = '') {
  gotoPick = i;
  const p = gotoChoices[i];
  if (!gotoMarker) {
    const el = document.createElement('div');
    el.className = 'goto-marker';
    el.title = 'The place you searched for';
    gotoMarker = new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -4] });
  }
  gotoMarker.setLngLat([p.lon, p.lat]).addTo(map);
  gotoRender(note);
  // land the pin in the part of the map the panel and this box don't cover
  const panel = $('panel');
  const open = panel.getClientRects().length > 0; // shown (offsetParent is always null for a fixed box)
  const pr = open ? panel.getBoundingClientRect() : null;
  const top = $('goto').getBoundingClientRect().bottom;
  const left = pr && window.innerWidth > 700 ? pr.right : 0;
  const bottom = pr && window.innerWidth <= 700 ? window.innerHeight - pr.top : 0;
  map.flyTo({
    center: [p.lon, p.lat],
    zoom: Math.max(16, Math.min(17, map.getZoom() + 4)),
    offset: [left / 2, (top - bottom) / 2],
    maxDuration: 4000, // across a continent, don't make them wait
    essential: true,
  });
}

async function gotoSearch(text) {
  const run = ++gotoRun;
  gotoAltsOpen = false;
  const what = parsePlace(text);
  if (what.kind === 'error') return gotoShow(esc(what.message), true);
  if (what.kind === 'point') {
    gotoChoices = [{ lat: what.lat, lon: what.lon, code: what.code || null, label: what.code ? `Plus code ${what.code}` : (what.how === 'coordinates' ? 'Coordinates' : what.how) }];
    return gotoFly(0);
  }
  gotoShow('<span class="goto-coords">Searching…</span>');
  try {
    if (what.kind === 'short') {
      // a short code is only unique within ~50 km: place it near the town, or near the map's centre
      let refs = [];
      let note = '';
      if (what.locality) {
        const r = await findAddress(what.locality, run);
        if (!r || run !== gotoRun) return;
        refs = r.found.map((f) => ({ lat: +f.lat, lon: +f.lon, name: shortName(f) }));
        if (!refs.length) note = `“${what.locality}” wasn't found, so the code is read near the map's centre.`;
      }
      if (!refs.length) {
        const c = map.getCenter();
        refs = [{ lat: c.lat, lon: c.lng, name: null }];
        if (!what.locality) note = 'A short plus code is read near the map’s centre. If this isn’t the place, add the town after the code, as Google shows it (MGR9+QW Dol).';
      }
      const seen = new Set();
      gotoChoices = [];
      for (const ref of refs) {
        const full = recoverNearest(what.code, ref.lat, ref.lon);
        if (seen.has(full)) continue;
        seen.add(full);
        const d = decodeCode(full);
        gotoChoices.push({ lat: d.lat, lon: d.lon, code: full, osm: !!ref.name, label: ref.name ? `${what.code} · ${ref.name}` : `Plus code ${full}` });
      }
      return gotoFly(0, note);
    }
    // an address
    const r = await findAddress(what.text, run);
    if (!r || run !== gotoRun) return;
    if (!r.found.length) {
      return gotoShow(`Nothing found for “${esc(what.text)}”. Try the plus code or the coordinates from Google Maps: they always work.`, true);
    }
    gotoChoices = r.found.map((f) => ({ lat: +f.lat, lon: +f.lon, code: null, osm: true, label: shortName(f) }));
    const note = r.exact ? '' : `The full address isn't on OpenStreetMap, so this is “${r.used}”. For the exact spot, paste the plus code or the coordinates.`;
    gotoFly(0, note);
  } catch (err) {
    if (run === gotoRun) gotoShow(`Search failed: ${esc(err.message)}. Coordinates and plus codes work without it.`, true);
  }
}

$('goto').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('goto-q').value.trim();
  if (q) gotoSearch(q);
});
$('goto-q').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('goto-q').value = ''; gotoClear(); }
});
$('goto-q').addEventListener('search', () => { if (!$('goto-q').value) gotoClear(); }); // the field's own ✕
$('goto-out').addEventListener('click', (e) => {
  const b = e.target.closest('[data-goto]');
  if (!b) return;
  const act = b.dataset.goto;
  if (act === 'clear') { $('goto-q').value = ''; gotoClear(); return; }
  if (act === 'copy') {
    const p = gotoChoices[gotoPick];
    navigator.clipboard.writeText(fmtLL(p.lat, p.lon)).then(() => toast('Coordinates copied'), () => toast('Copy failed', true));
    return;
  }
  gotoAltsOpen = true;
  gotoFly(Number(act));
});

function renderDirection(r) {
  const row = $('t-dir-row');
  row.hidden = !(r && r.waypoints && r.waypoints.length >= 2);
  if (row.hidden) return;
  const a = r.waypoints[0];
  const b = r.waypoints[r.waypoints.length - 1];
  let text;
  if (userLoc && distanceM(userLoc, a) < 5000) {
    text = `Starts ${fmtM(distanceM(userLoc, a))} from you, finishes ${fmtM(distanceM(userLoc, b))} from you.`;
  } else {
    text = 'Starts at the green dot, finishes at the red one.';
  }
  if (r.reversed && rebaseOnSwap()) text += ' Take off at the new green start: heights are measured from there.';
  $('t-dir').textContent = text;
  const btn = $('t-reverse');
  btn.textContent = r.reversed ? '⇄ Swap back' : '⇄ Swap start and finish';
  btn.classList.toggle('on', !!r.reversed);
  btn.setAttribute('aria-pressed', r.reversed ? 'true' : 'false');
}

$('t-reverse').addEventListener('click', () => {
  const key = flightKey();
  if (!key || !currentRoute || currentRoute.waypoints.length < 2) return;
  if (state.reversed[key]) delete state.reversed[key];
  else state.reversed[key] = true;
  save();
  // the same path the other way: no need to plan it again (twice reversed is the original)
  currentRoute = reverseRoute(currentRoute, rebaseOnSwap());
  if (!state.reversed[key]) delete currentRoute.reversed;
  drawRoute();
  if (infoTile) renderTileInfo(infoTile);
  toast(state.reversed[key] ? 'Start and finish swapped for this flight.' : 'Back to the planned direction.');
});
