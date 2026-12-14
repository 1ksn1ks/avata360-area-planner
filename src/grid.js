// A grid of square-ish tiles that covers the whole globe, anchored on one
// point the pilot picks. Nothing is precomputed: any tile is found from its
// (row, col) id or from a lat/lon in constant time, so "the whole globe" costs
// nothing until a tile is drawn.
//
// Rows are bands of equal latitude height (size metres north-south). Each row
// is cut into a whole number of columns, so it closes around the globe with
// no seam; a tile is therefore `size` metres tall and at least `size` metres
// wide (a little wider, at most one tile's worth spread around the row).
// Rows do not line up column-for-column with their neighbours: like bricks.
//
// A turned grid (rotation not 0) cannot close around the globe, so it is laid
// on a flat local map around the start point instead: exact squares, turned
// to line up with the streets, out to TURNED_MAX metres from the start point.
// Within that the flat map is off by well under 1%.

export const EARTH_R = 6371008.8; // mean Earth radius, metres
export const M_PER_DEG = (Math.PI * EARTH_R) / 180; // ~111 195 m per degree of latitude
export const MAX_LAT = 84; // no tiles past this: columns collapse near the poles
export const TURNED_MAX = 100000; // m: how far a turned grid reaches from its start point

const toRad = (d) => (d * Math.PI) / 180;
import { clipSegment, clipSegmentToRing, pointInRing, ringBox, ringArea } from './geom.js';

export function wrapLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  if (x === -180 && lon > 0) x = 180;
  return x;
}

/** Rotation in degrees, folded into (-45, 45]: a square grid repeats every 90°. */
export function foldRotation(deg) {
  const r = Number(deg) || 0;
  let x = ((((r + 45) % 90) + 90) % 90) - 45;
  if (x === -45) x = 45;
  return Math.round(x * 10) / 10 || 0;
}

/**
 * @param {{lat:number, lon:number, size:number, anchor?:'center'|'corner', rotation?:number}} cfg
 *   lat/lon: the start point. size: tile edge in metres.
 *   anchor 'center' puts the start point in the middle of tile (0,0);
 *   'corner' makes it the south-west corner of tile (0,0).
 */
export function makeGrid(cfg) {
  const size = Number(cfg.size);
  if (!(size >= 10)) throw new Error('Tile size must be at least 10 m');
  if (!(Math.abs(cfg.lat) < MAX_LAT)) throw new Error(`Start point must be within ±${MAX_LAT}° latitude`);
  const dLat = size / M_PER_DEG;
  const anchor = cfg.anchor === 'corner' ? 'corner' : 'center';
  const rotation = foldRotation(cfg.rotation);
  if (rotation) return makeTurnedGrid(cfg, size, anchor, rotation);

  const lat0 = anchor === 'center' ? cfg.lat - dLat / 2 : cfg.lat;
  const rowCols = (j) => {
    const c = lat0 + (j + 0.5) * dLat;
    return Math.max(1, Math.floor((360 * M_PER_DEG * Math.cos(toRad(c))) / size));
  };
  const lon0 = anchor === 'center' ? wrapLon(cfg.lon - 360 / rowCols(0) / 2) : wrapLon(cfg.lon);

  const rowMin = Math.ceil((-MAX_LAT - lat0) / dLat);
  const rowMax = Math.floor((MAX_LAT - lat0) / dLat) - 1;

  function row(j) {
    const south = lat0 + j * dLat;
    const n = rowCols(j);
    return { j, south, north: south + dLat, center: south + dLat / 2, n, dLon: 360 / n };
  }

  function normCol(j, i) {
    const n = rowCols(j);
    return ((i % n) + n) % n;
  }

  /** Tile by row/col. Col wraps around the globe. Returns null outside the rows. */
  function tile(j, i) {
    if (j < rowMin || j > rowMax) return null;
    const r = row(j);
    const col = normCol(j, i);
    const west = wrapLon(lon0 + col * r.dLon);
    const east = west + r.dLon; // may exceed 180: kept continuous for drawing
    const signed = col > r.n / 2 ? col - r.n : col;
    return {
      id: `${j}_${col}`,
      j,
      i: col,
      label: `R${j} C${signed}`,
      south: r.south,
      north: r.north,
      west,
      east,
      center: { lat: r.center, lon: wrapLon(west + r.dLon / 2) },
      widthM: r.dLon * M_PER_DEG * Math.cos(toRad(r.center)),
      heightM: size,
      corners: [[west, r.south], [east, r.south], [east, r.north], [west, r.north]],
    };
  }

  function tileAt(lat, lon) {
    const j = Math.floor((lat - lat0) / dLat);
    if (j < rowMin || j > rowMax) return null;
    const r = row(j);
    const off = (((lon - lon0) % 360) + 360) % 360;
    return tile(j, Math.floor(off / r.dLon));
  }

  function tileById(id) {
    const m = /^(-?\d+)_(\d+)$/.exec(String(id));
    return m ? tile(Number(m[1]), Number(m[2])) : null;
  }

  /**
   * Every tile touching a lat/lon box. `west` may be greater than `east`
   * when the box crosses the antimeridian. Stops (returns null) past `limit`
   * tiles so a zoomed-out view never builds millions of polygons.
   */
  function tilesInBox(box, limit = 4000) {
    const out = [];
    const j0 = Math.max(rowMin, Math.floor((box.south - lat0) / dLat));
    const j1 = Math.min(rowMax, Math.floor((box.north - lat0) / dLat));
    let span = box.east - box.west;
    if (span < 0) span += 360;
    const whole = span >= 359.999;
    for (let j = j0; j <= j1; j++) {
      const r = row(j);
      if (whole) {
        if (out.length + r.n > limit) return null;
        for (let i = 0; i < r.n; i++) out.push(tile(j, i));
        continue;
      }
      const off = (((box.west - lon0) % 360) + 360) % 360;
      const first = Math.floor(off / r.dLon);
      const count = Math.min(r.n, Math.floor((off + span) / r.dLon) - first + 1);
      if (out.length + count > limit) return null;
      for (let k = 0; k < count; k++) out.push(tile(j, first + k));
    }
    return out;
  }

  const inLimit = (p, halfM) => inSquare(cfg, p, halfM);
  return { cfg: { lat: cfg.lat, lon: cfg.lon, size, anchor, rotation: 0 }, dLat, lat0, lon0, rowMin, rowMax, row, tile, tileAt, tileById, tilesInBox, inLimit };
}

// The turned grid: u runs along the tiles' rows, v up their columns; v points
// `rotation` degrees clockwise from north. Tile (j, i) spans
// u in [(i + off) size, (i + off + 1) size], v likewise with j.
function makeTurnedGrid(cfg, size, anchor, rotation) {
  const lat0 = cfg.lat;
  const lon0 = cfg.lon;
  const k = M_PER_DEG * Math.cos(toRad(lat0));
  const c = Math.cos(toRad(rotation));
  const s = Math.sin(toRad(rotation));
  const off = anchor === 'center' ? -0.5 : 0;
  const toUV = (lat, lon) => {
    const x = wrapLon(lon - lon0) * k;
    const y = (lat - lat0) * M_PER_DEG;
    return [x * c - y * s, x * s + y * c];
  };
  // lon is left unwrapped so tile outlines stay continuous for drawing
  const toLLraw = (u, v) => ({ lat: lat0 + (-u * s + v * c) / M_PER_DEG, lon: lon0 + (u * c + v * s) / k });
  const toLL = (u, v) => {
    const p = toLLraw(u, v);
    return { lat: p.lat, lon: wrapLon(p.lon) };
  };
  const reach = Math.floor(TURNED_MAX / size);

  function tile(j, i) {
    if (!Number.isInteger(j) || !Number.isInteger(i) || Math.abs(j) > reach || Math.abs(i) > reach) return null;
    const u0 = (i + off) * size;
    const v0 = (j + off) * size;
    const corners = [[u0, v0], [u0 + size, v0], [u0 + size, v0 + size], [u0, v0 + size]].map(([u, v]) => {
      const p = toLLraw(u, v);
      return [p.lon, p.lat];
    });
    const lats = corners.map((q) => q[1]);
    const lons = corners.map((q) => q[0]);
    const cu = u0 + size / 2;
    const cv = v0 + size / 2;
    return {
      id: `${j}_${i}`,
      j,
      i,
      label: `R${j} C${i}`,
      south: Math.min(...lats),
      north: Math.max(...lats),
      west: Math.min(...lons),
      east: Math.max(...lons),
      center: toLL(cu, cv),
      widthM: size,
      heightM: size,
      corners,
      rotation,
      plane: { lat0, lon0, k, c, s, cu, cv, half: size / 2 },
    };
  }

  function tileAt(lat, lon) {
    const [u, v] = toUV(lat, lon);
    return tile(Math.floor(v / size - off), Math.floor(u / size - off));
  }

  function tileById(id) {
    const m = /^(-?\d+)_(-?\d+)$/.exec(String(id));
    return m ? tile(Number(m[1]), Number(m[2])) : null;
  }

  // The lat/lon box is a rectangle on the flat map, so its corners bound it.
  function tilesInBox(box, limit = 4000) {
    let east = box.east;
    if (east < box.west) east += 360;
    const uv = [[box.south, box.west], [box.south, east], [box.north, box.west], [box.north, east]].map(([la, lo]) => {
      const x = (lo - lon0) * k;
      const y = (la - lat0) * M_PER_DEG;
      return [x * c - y * s, x * s + y * c];
    });
    const us = uv.map((q) => q[0]);
    const vs = uv.map((q) => q[1]);
    const i0 = Math.max(-reach, Math.floor(Math.min(...us) / size - off));
    const i1 = Math.min(reach, Math.floor(Math.max(...us) / size - off));
    const j0 = Math.max(-reach, Math.floor(Math.min(...vs) / size - off));
    const j1 = Math.min(reach, Math.floor(Math.max(...vs) / size - off));
    if (i1 < i0 || j1 < j0) return [];
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > limit) return null;
    const out = [];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out.push(tile(j, i));
    return out;
  }

  /** Inside the turned square of half-side halfM around the start point? */
  function inLimit(p, halfM) {
    const [u, v] = toUV(p.lat, p.lon);
    const h = halfM > 0 ? halfM : TURNED_MAX;
    return Math.abs(u) <= h && Math.abs(v) <= h;
  }

  return { cfg: { lat: cfg.lat, lon: cfg.lon, size, anchor, rotation }, dLat: size / M_PER_DEG, turned: true, toUV, toLL, tile, tileAt, tileById, tilesInBox, inLimit };
}

/**
 * Local metres for one tile: x, y with the tile's centre at 0 and its edges at
 * box. For a turned tile x runs along its rows and y up its columns.
 */
export function tileFrame(tile) {
  return withShape(baseFrame(tile), tile);
}

// every frame can clip a segment to the tile and tell what is inside it
function withShape(f, tile) {
  if (tile.area) {
    const ring = tile.area.ring;
    return { ...f, ring, clip: (a, b) => clipSegmentToRing(a, b, ring), inside: (q) => pointInRing(q, ring) };
  }
  const b = f.box;
  return {
    ...f,
    clip: (a, c) => {
      const s = clipSegment(a, c, b);
      return s ? [s] : [];
    },
    inside: (q) => q[0] >= b.x0 && q[0] < b.x1 && q[1] >= b.y0 && q[1] < b.y1,
  };
}

function baseFrame(tile) {
  if (tile.area) {
    const { lat0, lon0, k, ring } = tile.area;
    return {
      toXY: (lon, lat) => [wrapLon(lon - lon0) * k, (lat - lat0) * M_PER_DEG],
      toLL: (x, y) => ({ lat: lat0 + y / M_PER_DEG, lon: wrapLon(lon0 + x / k) }),
      box: ringBox(ring),
    };
  }
  if (tile.plane) {
    const { lat0, lon0, k, c, s, cu, cv, half } = tile.plane;
    return {
      toXY: (lon, lat) => {
        const x = wrapLon(lon - lon0) * k;
        const y = (lat - lat0) * M_PER_DEG;
        return [x * c - y * s - cu, x * s + y * c - cv];
      },
      toLL: (u, v) => {
        const uu = u + cu;
        const vv = v + cv;
        return { lat: lat0 + (-uu * s + vv * c) / M_PER_DEG, lon: wrapLon(lon0 + (uu * c + vv * s) / k) };
      },
      box: { x0: -half, x1: half, y0: -half, y1: half },
    };
  }
  const lat0 = tile.center.lat;
  const lon0 = tile.center.lon;
  const k = M_PER_DEG * Math.cos(toRad(lat0));
  return {
    toXY: (lon, lat) => [wrapLon(lon - lon0) * k, (lat - lat0) * M_PER_DEG],
    toLL: (x, y) => ({ lat: lat0 + y / M_PER_DEG, lon: wrapLon(lon0 + x / k) }),
    box: {
      x0: -((tile.east - tile.west) / 2) * k,
      x1: ((tile.east - tile.west) / 2) * k,
      y0: (tile.south - lat0) * M_PER_DEG,
      y1: (tile.north - lat0) * M_PER_DEG,
    },
  };
}

/** Great-circle distance in metres. */
export function distanceM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Box (lat/lon) around a point, `radius` metres each way. */
export function boxAround(p, radius) {
  const dLat = radius / M_PER_DEG;
  const cos = Math.max(0.01, Math.cos(toRad(Math.min(89, Math.abs(p.lat) + dLat))));
  const dLon = Math.min(180, radius / (M_PER_DEG * cos));
  return {
    south: Math.max(-90, p.lat - dLat),
    north: Math.min(90, p.lat + dLat),
    west: dLon >= 180 ? -180 : wrapLon(p.lon - dLon),
    east: dLon >= 180 ? 180 : wrapLon(p.lon + dLon),
  };
}

/** Is the point inside the square of half-side `halfM` metres centred on `c`? */
export function inSquare(c, p, halfM) {
  if (!(halfM > 0)) return true;
  const dy = Math.abs(p.lat - c.lat) * M_PER_DEG;
  const dLon = Math.abs(wrapLon(p.lon - c.lon));
  const dx = dLon * M_PER_DEG * Math.cos(toRad((p.lat + c.lat) / 2));
  return dx <= halfM && dy <= halfM;
}

/**
 * The not-yet-flown tile nearest the start point (by centre distance), so
 * pressing "next" again and again grows outward ring by ring.
 * `limitM` (0 = whole globe) is the half-side of a square around the start
 * point: only tiles whose centre is inside it are offered.
 */
export function nextTile(grid, done, limitM = 0, from = null, blocked = null) {
  const start = { lat: grid.cfg.lat, lon: grid.cfg.lon };
  const origin = from || start;
  const max = limitM > 0 ? limitM * Math.SQRT2 + distanceM(origin, start) : grid.turned ? TURNED_MAX * Math.SQRT2 + distanceM(origin, start) : Math.PI * EARTH_R;
  for (let radius = grid.cfg.size; ; radius *= 2) {
    const r = Math.min(radius, max);
    const tiles = grid.tilesInBox(boxAround(origin, r + grid.cfg.size * 2), 200000) || [];
    let best = null;
    let bestD = Infinity;
    for (const t of tiles) {
      if (done.has(t.id) || (blocked && blocked(t))) continue;
      if (!grid.inLimit(t.center, limitM)) continue;
      const d = distanceM(origin, t.center);
      if (d > r) continue;
      if (d < bestD || (d === bestD && t.id < best.id)) {
        best = t;
        bestD = d;
      }
    }
    if (best) return best;
    if (r >= max) return null;
  }
}

/** Flat local metres around a drawn area (its first point is the origin). */
export function areaPlane(ringLL) {
  const lat0 = ringLL.reduce((sum, q) => sum + q[1], 0) / ringLL.length;
  const lon0 = ringLL[0][0];
  const k = M_PER_DEG * Math.cos(toRad(lat0));
  return {
    lat0,
    lon0,
    k,
    toXY: (lon, lat) => [wrapLon(lon - lon0) * k, (lat - lat0) * M_PER_DEG],
    toLL: (x, y) => ({ lat: lat0 + y / M_PER_DEG, lon: lon0 + x / k }),
  };
}

/**
 * A drawn area (or one piece of it) as a tile the route planners take:
 * its shape is a ring in the area's flat metres.
 */
export function areaTile(plane, ring, id, label) {
  const ll = ring.map(([x, y]) => plane.toLL(x, y));
  const lats = ll.map((p) => p.lat);
  const lons = ll.map((p) => p.lon);
  const b = ringBox(ring);
  const c = plane.toLL((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
  return {
    id,
    label,
    south: Math.min(...lats),
    north: Math.max(...lats),
    west: Math.min(...lons),
    east: Math.max(...lons),
    center: { lat: c.lat, lon: wrapLon(c.lon) },
    widthM: b.x1 - b.x0,
    heightM: b.y1 - b.y0,
    areaM2: Math.abs(ringArea(ring)),
    corners: ll.map((p) => [p.lon, p.lat]),
    area: { lat0: plane.lat0, lon0: plane.lon0, k: plane.k, ring },
  };
}
