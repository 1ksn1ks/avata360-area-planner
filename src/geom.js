// Plane geometry for drawn areas, in local metres (x east, y north).
// A ring is [[x, y], ...], not closed (the last point is not the first again).
// Rings may be concave; points inside follow the even-odd rule.

const EPS = 1e-9;

/** Signed area (positive when counter-clockwise). */
export function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a / 2;
}

export function pointInRing(q, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > q[1] !== yj > q[1] && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function ringBox(ring) {
  const xs = ring.map((q) => q[0]);
  const ys = ring.map((q) => q[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** The parts of segment a-b inside the ring: [[p, q], ...] in order from a. */
export function clipSegmentToRing(a, b, ring) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const ts = [0, 1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [px, py] = ring[j];
    const ex = ring[i][0] - px;
    const ey = ring[i][1] - py;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < EPS) continue;
    const t = ((px - a[0]) * ey - (py - a[1]) * ex) / den;
    const u = ((px - a[0]) * dy - (py - a[1]) * dx) / den;
    if (t > 0 && t < 1 && u >= -EPS && u <= 1 + EPS) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  const at = (t) => [a[0] + dx * t, a[1] + dy * t];
  const out = [];
  for (let k = 1; k < ts.length; k++) {
    if (ts[k] - ts[k - 1] < EPS) continue;
    if (!pointInRing(at((ts[k - 1] + ts[k]) / 2), ring)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[2] - ts[k - 1]) < EPS) {
      last[1] = at(ts[k]);
      last[2] = ts[k];
    } else out.push([at(ts[k - 1]), at(ts[k]), ts[k]]);
  }
  return out.map(([p, q]) => [p, q]);
}

/** The part of the ring where dot(q, n) <= c (Sutherland–Hodgman, one edge). */
function clipHalfPlane(ring, n, c) {
  const out = [];
  const side = (q) => q[0] * n[0] + q[1] * n[1] - c;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const sp = side(p);
    const sq = side(q);
    if (sp <= 0) out.push(p);
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * Cut the ring into k strips of equal area across its longer side, so every
 * strip is a compact piece. Returns k rings (a strip of a concave shape can
 * hold two parts joined by a zero-width seam; that seam has no inside).
 */
export function splitRing(ring, k) {
  if (k <= 1) return [ring];
  const b = ringBox(ring);
  const n = b.x1 - b.x0 >= b.y1 - b.y0 ? [1, 0] : [0, 1];
  const lo = n[0] ? b.x0 : b.y0;
  const hi = n[0] ? b.x1 : b.y1;
  const total = Math.abs(ringArea(ring));
  const below = (c) => {
    const part = clipHalfPlane(ring, n, c);
    return part.length >= 3 ? Math.abs(ringArea(part)) : 0;
  };
  const cuts = [lo];
  for (let i = 1; i < k; i++) {
    const want = (total * i) / k;
    let a = cuts[cuts.length - 1];
    let z = hi;
    for (let it = 0; it < 50; it++) {
      const m = (a + z) / 2;
      if (below(m) < want) a = m;
      else z = m;
    }
    cuts.push((a + z) / 2);
  }
  cuts.push(hi);
  const out = [];
  for (let i = 0; i < k; i++) {
    let part = clipHalfPlane(ring, n, cuts[i + 1]);
    part = clipHalfPlane(part, [-n[0], -n[1]], -cuts[i]);
    if (part.length >= 3 && Math.abs(ringArea(part)) > 1) out.push(part);
  }
  return out;
}

/** Do two segments cross (not just touch at an end)? */
function segsCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Does the outline cross itself (a figure 8)? */
export function ringSelfCrosses(ring) {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours through the closing edge
      if (segsCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return true;
    }
  }
  return false;
}

// Liang–Barsky: the part of segment a-b inside the box, or null.
export function clipSegment(a, b, box) {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const checks = [[-dx, a[0] - box.x0], [dx, box.x1 - a[0]], [-dy, a[1] - box.y0], [dy, box.y1 - a[1]]];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}

