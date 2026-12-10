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

export const EARTH_R = 6371008.8; // mean Earth radius, metres
export const M_PER_DEG = (Math.PI * EARTH_R) / 180; // ~111 195 m per degree of latitude
export const MAX_LAT = 84; // no tiles past this: columns collapse near the poles

const toRad = (d) => (d * Math.PI) / 180;

export function wrapLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  if (x === -180 && lon > 0) x = 180;
  return x;
}

/**
 * @param {{lat:number, lon:number, size:number, anchor?:'center'|'corner'}} cfg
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

  return { cfg: { lat: cfg.lat, lon: cfg.lon, size, anchor }, dLat, lat0, lon0, rowMin, rowMax, row, tile, tileAt, tileById, tilesInBox };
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
export function nextTile(grid, done, limitM = 0, from = null) {
  const start = { lat: grid.cfg.lat, lon: grid.cfg.lon };
  const origin = from || start;
  const max = limitM > 0 ? limitM * Math.SQRT2 + distanceM(origin, start) : Math.PI * EARTH_R;
  for (let radius = grid.cfg.size; ; radius *= 2) {
    const r = Math.min(radius, max);
    const tiles = grid.tilesInBox(boxAround(origin, r + grid.cfg.size * 2), 200000) || [];
    let best = null;
    let bestD = Infinity;
    for (const t of tiles) {
      if (done.has(t.id)) continue;
      if (!inSquare(start, t.center, limitM)) continue;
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
