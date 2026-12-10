// Back-and-forth ("lawnmower") route over one tile, optionally followed by a
// second pass at right angles (crosshatch), which helps 3D reconstruction.
import { M_PER_DEG, distanceM, wrapLon } from './grid.js';

const toRad = (d) => (d * Math.PI) / 180;

export const ROUTE_DEFAULTS = {
  altitude: 60, // m above the take-off point
  spacing: 40, // m between lines
  speed: 8, // m/s
  margin: 10, // m flown past the tile edge on every side, so neighbours overlap
  direction: 'auto', // 'ew' | 'ns' | 'auto' (lines along the longer side)
  crosshatch: false,
  turnSeconds: 4, // stop-and-turn cost per waypoint, for the time estimate
};

function linesFor(tile, p, dir) {
  const mLat = p.margin / M_PER_DEG;
  const out = [];
  if (dir === 'ew') {
    const s = tile.south - mLat;
    const n = tile.north + mLat;
    const H = (n - s) * M_PER_DEG;
    const count = Math.max(2, Math.ceil(H / p.spacing) + 1);
    for (let k = 0; k < count; k++) {
      const lat = s + ((n - s) * k) / (count - 1);
      const mLon = p.margin / (M_PER_DEG * Math.cos(toRad(lat)));
      out.push([
        { lat, lon: tile.west - mLon },
        { lat, lon: tile.east + mLon },
      ]);
    }
  } else {
    const cos = Math.cos(toRad(tile.center.lat));
    const mLon = p.margin / (M_PER_DEG * cos);
    const w = tile.west - mLon;
    const e = tile.east + mLon;
    const W = (e - w) * M_PER_DEG * cos;
    const count = Math.max(2, Math.ceil(W / p.spacing) + 1);
    for (let k = 0; k < count; k++) {
      const lon = w + ((e - w) * k) / (count - 1);
      out.push([
        { lat: tile.south - mLat, lon },
        { lat: tile.north + mLat, lon },
      ]);
    }
  }
  return out;
}

// The four ways to fly the same set of lines; pick the one starting nearest `near`.
function serpentine(lines, near) {
  const variants = [];
  for (const revLines of [false, true]) {
    for (const revFirst of [false, true]) {
      const ls = revLines ? [...lines].reverse() : lines;
      const pts = [];
      ls.forEach((l, k) => {
        const flip = (k % 2 === 1) !== revFirst;
        pts.push(...(flip ? [l[1], l[0]] : [l[0], l[1]]));
      });
      variants.push(pts);
    }
  }
  if (!near) return variants[0];
  return variants.reduce((a, b) => (distanceM(near, b[0]) < distanceM(near, a[0]) ? b : a));
}

/**
 * @param tile  from grid.tile()
 * @param opts  ROUTE_DEFAULTS overrides; `startNear` {lat,lon} = take-off spot
 * @returns {{ waypoints: {lat,lon,alt}[], lengthM, seconds, approachM, dir }}
 */
export function planRoute(tile, opts = {}) {
  const p = { ...ROUTE_DEFAULTS, ...opts };
  if (!(p.spacing >= 2)) throw new Error('Line spacing must be at least 2 m');
  if (!(p.speed > 0)) throw new Error('Speed must be above 0');
  const dir = p.direction === 'auto' ? (tile.widthM >= tile.heightM ? 'ew' : 'ns') : p.direction;

  let pts = serpentine(linesFor(tile, p, dir), p.startNear || null);
  if (p.crosshatch) {
    const second = serpentine(linesFor(tile, p, dir === 'ew' ? 'ns' : 'ew'), pts[pts.length - 1]);
    pts = pts.concat(second);
  }
  const waypoints = pts.map((q) => ({ lat: q.lat, lon: wrapLon(q.lon), alt: p.altitude }));

  let lengthM = 0;
  for (let k = 1; k < waypoints.length; k++) lengthM += distanceM(waypoints[k - 1], waypoints[k]);
  const approachM = p.startNear
    ? distanceM(p.startNear, waypoints[0]) + distanceM(waypoints[waypoints.length - 1], p.startNear)
    : 0;
  const seconds = (lengthM + approachM) / p.speed + waypoints.length * p.turnSeconds;
  return { waypoints, lengthM, approachM, seconds, dir };
}
