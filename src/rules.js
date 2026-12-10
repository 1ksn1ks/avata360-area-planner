// Where drones may need permission, from OpenStreetMap: airports and
// airfields, heliports, military land, prisons and protected nature. Read
// from the same OpenFreeMap vector tiles the map draws (OpenMapTiles schema).
//
// This is a warning list, not a permission: official drone zones (control
// zones around airports, temporary closures, NOTAMs) are published by each
// country's aviation authority and are not in this data. The distances below
// are rules of thumb, so the wording says "usually" and "check".
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const MAX_TILES = 25;

// how far each kind of place reaches: red = usually needs permission, amber = check
export const REACH = {
  airport: { red: 6000, amber: 15000 }, // control zones are often 5–10 km or more
  military_airfield: { red: 5000, amber: 10000 },
  airfield: { red: 2000, amber: 5000 },
  heliport: { red: 0, amber: 500 },
  military: { red: 100, amber: 500 },
  prison: { red: 200, amber: 500 },
  national_park: { red: 0, amber: 100 }, // inside: red
  protected: { red: -1, amber: 100 }, // inside: amber
};

// park classes that are not about protecting nature
const NOT_PROTECTED = new Set(['game_land']);

let urlTemplate = null;
const tiles = new Map(); // "z/x/y" -> Promise<VectorTile | null>

async function tile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!tiles.has(key)) {
    tiles.set(key, (async () => {
      if (!urlTemplate) {
        const res = await fetch(TILEJSON);
        if (!res.ok) throw new Error(`Map data index failed (${res.status})`);
        urlTemplate = (await res.json()).tiles[0];
      }
      const res = await fetch(urlTemplate.replace('{z}', z).replace('{x}', x).replace('{y}', y));
      if (!res.ok) return null;
      return new VectorTile(new PbfReader(new Uint8Array(await res.arrayBuffer())));
    })().catch((err) => {
      tiles.delete(key);
      throw err;
    }));
  }
  return tiles.get(key);
}

const lonToX = (lon, n) => Math.floor(((lon + 180) / 360) * n);
const latToY = (lat, n) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
};
const M_LAT = 111320;
const grow = (box, m) => {
  const dLat = m / M_LAT;
  const dLon = m / (M_LAT * Math.cos(((box.south + box.north) / 2) * (Math.PI / 180)));
  return { south: box.south - dLat, north: box.north + dLat, west: box.west - dLon, east: box.east + dLon };
};

async function tilesFor(box, z) {
  const n = 2 ** z;
  const xs = [lonToX(box.west, n), lonToX(box.east, n)];
  const ys = [latToY(box.north, n), latToY(box.south, n)];
  if ((xs[1] - xs[0] + 1) * (ys[1] - ys[0] + 1) > MAX_TILES) return [];
  const out = [];
  for (let x = xs[0]; x <= xs[1]; x++) for (let y = ys[0]; y <= ys[1]; y++) out.push(tile(z, x, y).then((t) => t && { t, x, y, z }));
  return (await Promise.all(out)).filter(Boolean);
}

const nameOf = (p) => p['name:latin'] || p.name_int || p.name || p['name:en'] || '';

/** Turn an OpenMapTiles feature into a place, or null when it is not one we warn about. */
export function placeOf(layer, props, geom) {
  const c = props.class;
  const name = nameOf(props);
  if (layer === 'aerodrome_label') {
    const ref = props.icao || props.iata || '';
    const kind = c === 'military' ? 'military_airfield' : c === 'international' || c === 'public' || props.iata ? 'airport' : 'airfield';
    return { kind, name: name || 'An airfield', ref, geom };
  }
  if (layer === 'aeroway' && (c === 'heliport' || c === 'helipad')) return { kind: 'heliport', name: name || 'A helicopter landing site', geom };
  if (layer === 'landuse' && c === 'military') return { kind: 'military', name: name || 'Military area', geom };
  if (layer === 'poi' && (c === 'prison' || props.subclass === 'prison')) return { kind: 'prison', name: name || 'A prison', geom };
  if (layer === 'park' && !NOT_PROTECTED.has(c)) {
    return { kind: c === 'national_park' ? 'national_park' : 'protected', name: name || 'A protected area', protection: c, geom };
  }
  return null;
}

/**
 * The places near an area: airports up to 15 km away, the rest within 1 km.
 * Polygons come in pieces (one per tile); that is fine for "inside" and
 * "how far" tests.
 */
export async function loadPlaces(box) {
  const places = [];
  const add = (layer, f, x, y, z) => {
    const gj = f.toGeoJSON(x, y, z);
    const p = placeOf(layer, f.properties, gj.geometry);
    if (p) places.push(p);
  };
  // airports: low zoom, wide
  for (const { t, x, y, z } of await tilesFor(grow(box, 15000), 10)) {
    const l = t.layers.aerodrome_label;
    if (l) for (let i = 0; i < l.length; i++) add('aerodrome_label', l.feature(i), x, y, z);
  }
  // land use, parks, heliports: close by
  for (const { t, x, y, z } of await tilesFor(grow(box, 1000), 12)) {
    for (const layer of ['landuse', 'park', 'aeroway']) {
      const l = t.layers[layer];
      if (l) for (let i = 0; i < l.length; i++) add(layer, l.feature(i), x, y, z);
    }
  }
  // prisons are only in the most detailed tiles
  for (const { t, x, y, z } of await tilesFor(grow(box, 600), 14)) {
    const l = t.layers.poi;
    if (l) for (let i = 0; i < l.length; i++) add('poi', l.feature(i), x, y, z);
  }
  // the same airport sits in several tiles
  const seen = new Set();
  return places.filter((p) => {
    if (p.geom.type !== 'Point') return true;
    const k = `${p.kind}|${p.name}|${p.geom.coordinates.map((v) => v.toFixed(3)).join(',')}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------- geometry (local metres, fine over a few tens of km) ----------

function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Metres from the route (points along it) to a place; 0 when inside it. */
export function distanceTo(samples, geom) {
  const lat0 = samples[0].lat;
  const kx = M_LAT * Math.cos((lat0 * Math.PI) / 180);
  const X = (lon) => lon * kx;
  const Y = (lat) => lat * M_LAT;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : null;
  const points = geom.type === 'Point' ? [geom.coordinates] : geom.type === 'MultiPoint' ? geom.coordinates : null;
  let best = Infinity;
  if (points) {
    for (const [lon, lat] of points) for (const s of samples) best = Math.min(best, Math.hypot(X(s.lon) - X(lon), Y(s.lat) - Y(lat)));
    return best;
  }
  if (!polys) return Infinity;
  for (const poly of polys) {
    const outer = poly[0];
    for (const s of samples) {
      if (inRing(s.lon, s.lat, outer) && !poly.slice(1).some((h) => inRing(s.lon, s.lat, h))) return 0;
    }
    for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = [X(ring[i - 1][0]), Y(ring[i - 1][1])];
        const [bx, by] = [X(ring[i][0]), Y(ring[i][1])];
        for (const s of samples) best = Math.min(best, segDist(X(s.lon), Y(s.lat), ax, ay, bx, by));
      }
    }
  }
  return best;
}

/** Points every `step` metres along a route (its waypoints included). */
export function routeSamples(waypoints, step = 40) {
  const out = [];
  for (let k = 0; k < waypoints.length; k++) {
    const b = waypoints[k];
    if (k) {
      const a = waypoints[k - 1];
      const d = Math.hypot((b.lat - a.lat) * M_LAT, (b.lon - a.lon) * M_LAT * Math.cos((a.lat * Math.PI) / 180));
      const n = Math.max(1, Math.ceil(d / step));
      for (let i = 1; i < n; i++) out.push({ lat: a.lat + ((b.lat - a.lat) * i) / n, lon: a.lon + ((b.lon - a.lon) * i) / n });
    }
    out.push({ lat: b.lat, lon: b.lon });
  }
  return out;
}

const km = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

/** What one place means for the flight, or null when it is far enough. */
function judge(p, d) {
  const r = REACH[p.kind];
  const label = p.ref ? `${p.name} (${p.ref})` : p.name;
  const inside = d === 0;
  let level = null;
  if (d <= r.red || (inside && r.red >= 0)) level = 'red';
  else if (d <= r.amber) level = 'amber';
  if (!level) return null;
  const at = inside ? 'The route is inside it.' : `${km(d)} from the route.`;
  const text = {
    airport: `${label}: ${at} Airports have a control zone around them (often 5–10 km or more); flying in it needs permission.`,
    military_airfield: `${label} (military airfield): ${at} Usually closed to drones around it.`,
    airfield: `${label} (airfield): ${at} Planes and gliders fly low around it; keep away or ask the airfield.`,
    heliport: `${label}: ${at} Helicopters land here (often a hospital). Watch for them and keep clear.`,
    military: `${label}: ${at} Flying over military land is usually forbidden.`,
    prison: `${label}: ${at} Flying over or near prisons is usually forbidden.`,
    national_park: `${label} (national park): ${at} Drones usually need the park's written permission.`,
    protected: `${label} (protected nature): ${at} Drones may need the park's permission; keep away from wildlife.`,
  }[p.kind];
  return { level, kind: p.kind, name: label, dist: d, text };
}

/**
 * Check a route against the places near it.
 * @returns {{ level: 'red'|'amber'|'clear', items: [{ level, kind, name, dist, text }] }}
 * Items are sorted worst and nearest first; one per place.
 */
export function checkRoute(waypoints, places) {
  if (!waypoints.length) return { level: 'clear', items: [] };
  const samples = routeSamples(waypoints);
  const best = new Map();
  for (const p of places) {
    const item = judge(p, distanceTo(samples, p.geom));
    if (!item) continue;
    const k = `${p.kind}|${item.name}`;
    const old = best.get(k);
    if (!old || item.dist < old.dist) best.set(k, item);
  }
  const rank = { red: 0, amber: 1 };
  const items = [...best.values()].sort((a, b) => rank[a.level] - rank[b.level] || a.dist - b.dist);
  return { level: items.some((i) => i.level === 'red') ? 'red' : items.length ? 'amber' : 'clear', items };
}

/** A circle as a GeoJSON ring (for the airport zones drawn on the map). */
export function circleRing(lon, lat, radiusM, n = 64) {
  const kx = M_LAT * Math.cos((lat * Math.PI) / 180);
  const ring = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * i) / n;
    ring.push([lon + (radiusM * Math.cos(a)) / kx, lat + (radiusM * Math.sin(a)) / M_LAT]);
  }
  return ring;
}

/** Roughly Croatia (a box; near the borders it also matches neighbours, which is fine for a link). */
export const inCroatia = (lat, lon) => lat > 42.35 && lat < 46.56 && lon > 13.48 && lon < 19.46
  && !(lat > 45.6 && lon < 15.3) // Slovenia
  && !(lat < 45.0 && lat > 42.9 && lon > 17.7); // Bosnia and Herzegovina
