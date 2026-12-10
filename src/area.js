// A drawn area, planned as as few flights as fit the battery: the whole area
// if it fits, else the area cut into 2, 3, ... strips of equal area until
// every strip's flight fits.
import { areaPlane, areaTile } from './grid.js';
import { splitRing, ringArea } from './geom.js';

export const MAX_FLIGHTS = 30;

/**
 * @param ringLL  the drawn outline, [[lon, lat], ...] (not closed)
 * @param plan    (tile) => a route with .seconds; the caller picks the pattern
 * @param budget  seconds one flight may take
 * @returns { plane, ring, areaM2, pieces: [tile], routes: [route], fits }
 */
export function planArea(ringLL, plan, budget, maxFlights = MAX_FLIGHTS) {
  const plane = areaPlane(ringLL);
  let ring = ringLL.map(([lon, lat]) => plane.toXY(lon, lat));
  if (ringArea(ring) < 0) ring = ring.reverse(); // counter-clockwise
  const areaM2 = Math.abs(ringArea(ring));
  const make = (parts) =>
    parts.map((p, i) => areaTile(plane, p, `area:${i + 1}`, parts.length === 1 ? 'Area' : `Area flight ${i + 1} of ${parts.length}`));

  let pieces = make([ring]);
  let routes = pieces.map(plan);
  const worst = () => Math.max(...routes.map((r) => r.seconds));
  if (worst() <= budget) return { plane, ring, areaM2, pieces, routes, fits: true };

  // a first guess from the whole area's time, then one more flight at a time
  for (let k = Math.max(2, Math.ceil(worst() / budget)); k <= maxFlights; k++) {
    pieces = make(splitRing(ring, k));
    routes = pieces.map(plan);
    if (worst() <= budget) return { plane, ring, areaM2, pieces, routes, fits: true };
  }
  return { plane, ring, areaM2, pieces, routes, fits: false };
}
