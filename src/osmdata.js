// Streets and buildings for an area, read from the same OpenFreeMap vector
// tiles the map draws (OpenMapTiles schema, OpenStreetMap data), at zoom 14
// where every street and building outline is present.
//
// Buildings: OpenMapTiles groups all buildings of one height into a single
// feature, so each feature is split back into its outlines here. When OSM
// has no height or levels for a building, render_height is the default 5 m;
// those are returned as known: false (in Zagreb that is 70–99% of houses).
import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const Z = 14;
const DEFAULT_HEIGHT = 5;
const MAX_TILES = 49;

let urlTemplate = null;
const tileCache = new Map(); // "x/y" -> Promise<decoded>

async function tileUrl(x, y) {
  if (!urlTemplate) {
    const res = await fetch(TILEJSON);
    if (!res.ok) throw new Error(`Map data index failed (${res.status})`);
    urlTemplate = (await res.json()).tiles[0];
  }
  return urlTemplate.replace('{z}', Z).replace('{x}', x).replace('{y}', y);
}

const lonToX = (lon, n) => Math.floor(((lon + 180) / 360) * n);
const latToY = (lat, n) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
};

function clipLine(line, E) {
  // keep only the parts inside this tile (tiles carry a buffer that overlaps
  // the neighbours, which would otherwise double every street at the seams)
  const out = [];
  let cur = [];
  const inside = (p) => p.x >= 0 && p.x <= E && p.y >= 0 && p.y <= E;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1];
    const b = line[k];
    let t0 = 0;
    let t1 = 1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let keep = true;
    for (const [p, q] of [[-dx, a.x], [dx, E - a.x], [-dy, a.y], [dy, E - a.y]]) {
      if (p === 0) {
        if (q < 0) keep = false;
        continue;
      }
      const r = q / p;
      if (p < 0) {
        if (r > t1) keep = false;
        else if (r > t0) t0 = r;
      } else if (r < t0) keep = false;
      else if (r < t1) t1 = r;
    }
    if (!keep) {
      if (cur.length > 1) out.push(cur);
      cur = [];
      continue;
    }
    const p0 = { x: a.x + t0 * dx, y: a.y + t0 * dy };
    const p1 = { x: a.x + t1 * dx, y: a.y + t1 * dy };
    if (!cur.length) cur.push(p0);
    cur.push(p1);
    if (t1 < 1 || !inside(b)) {
      if (cur.length > 1) out.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

async function loadTile(x, y) {
  const n = 2 ** Z;
  const res = await fetch(await tileUrl(x, y));
  if (!res.ok) throw new Error(`Map data tile failed (${res.status})`);
  const vt = new VectorTile(new PbfReader(new Uint8Array(await res.arrayBuffer())));
  const roads = [];
  const buildings = [];
  const toLL = (E) => (p) => {
    const lon = ((x + p.x / E) / n) * 360 - 180;
    const yy = Math.PI * (1 - (2 * (y + p.y / E)) / n);
    return [lon, (Math.atan(Math.sinh(yy)) * 180) / Math.PI];
  };

  const tr = vt.layers.transportation;
  if (tr) {
    const ll = toLL(tr.extent);
    for (let i = 0; i < tr.length; i++) {
      const f = tr.feature(i);
      if (f.type !== 2) continue; // lines only (bridges/piers can be areas)
      const props = { class: f.properties.class, subclass: f.properties.subclass, brunnel: f.properties.brunnel };
      for (const line of f.loadGeometry()) {
        for (const part of clipLine(line, tr.extent)) roads.push({ props, coords: part.map(ll) });
      }
    }
  }

  const bl = vt.layers.building;
  if (bl) {
    const E = bl.extent;
    const ll = toLL(E);
    for (let i = 0; i < bl.length; i++) {
      const f = bl.feature(i);
      if (f.type !== 3) continue;
      const h = Number(f.properties.render_height);
      const known = Number.isFinite(h) && h > 0 && h !== DEFAULT_HEIGHT;
      for (const poly of classifyRings(f.loadGeometry())) {
        const outer = poly[0];
        // buildings across a seam come in both tiles' buffers: keep each
        // piece once, in the tile that holds its centre
        let cx = 0;
        let cy = 0;
        for (const p of outer) {
          cx += p.x;
          cy += p.y;
        }
        cx /= outer.length;
        cy /= outer.length;
        if (cx < 0 || cx >= E || cy < 0 || cy >= E) continue;
        buildings.push({ height: known ? h : DEFAULT_HEIGHT, known, rings: poly.map((r) => r.map(ll)) });
      }
    }
  }
  return { roads, buildings };
}

/** Streets and buildings for a lat/lon box (plus a little margin). */
export async function loadMapData(box, marginM = 30) {
  const n = 2 ** Z;
  const dLat = marginM / 111195;
  const dLon = marginM / (111195 * Math.cos((box.south * Math.PI) / 180));
  const x0 = lonToX(box.west - dLon, n);
  const x1 = lonToX(box.east + dLon, n);
  const y0 = latToY(box.north + dLat, n);
  const y1 = latToY(box.south - dLat, n);
  const count = (x1 - x0 + 1) * (y1 - y0 + 1);
  if (count > MAX_TILES) throw new Error('This tile is too big for street mode. Use tiles of a few km or less.');
  const jobs = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const xx = ((x % n) + n) % n;
      const key = `${xx}/${y}`;
      if (!tileCache.has(key)) {
        const p = loadTile(xx, y);
        p.catch(() => tileCache.delete(key));
        tileCache.set(key, p);
      }
      jobs.push(tileCache.get(key));
    }
  }
  const parts = await Promise.all(jobs);
  return {
    roads: parts.flatMap((p) => p.roads),
    buildings: parts.flatMap((p) => p.buildings),
  };
}
