// How much of every house the route actually sees with a 360 camera.
//
// A 360 camera looks every way at once, so only position matters. A wall
// point is SEEN from a route position when:
//   - the position is in front of the wall (walls are only visible from the
//     side they face, no camera sees through a house),
//   - the view hits the wall at most MAX_INCIDENCE from straight on,
//   - it is within MAX_DIST (detail: 8K over 360° ≈ 2.5 cm/px at 30 m),
//   - no other house is in the way (2.5D: footprint + height).
// A wall point counts as covered when MIN_VIEWS route positions (5 m apart)
// see it: enough views from different places for photogrammetry.
//
// Pure, local metres. Heights are above the local ground: the drone's height
// above the ground under it, wall points above the ground at the house.

export const COVER_DEFAULTS = {
  maxDist: 50,
  maxIncidence: 70, // degrees from the wall's normal
  minViews: 3,
  step: 5, // m between route positions
  wallStep: 3, // m between wall samples
  doorHeight: 1.5,
};

function ringArea(r) {
  let a = 0;
  for (let k = 1; k < r.length; k++) a += r[k - 1][0] * r[k][1] - r[k][0] * r[k - 1][1];
  return a / 2;
}

function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Where segment a->b enters and leaves the footprint (t in 0..1), or null.
function crossInterval(a, b, rings) {
  const ts = [];
  for (const r of rings) {
    for (let k = 1; k < r.length; k++) {
      const p = r[k - 1];
      const q = r[k];
      const rx = b[0] - a[0];
      const ry = b[1] - a[1];
      const sx = q[0] - p[0];
      const sy = q[1] - p[1];
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p[0] - a[0]) * sy - (p[1] - a[1]) * sx) / den;
      const u = ((p[0] - a[0]) * ry - (p[1] - a[1]) * rx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) ts.push(t);
    }
  }
  const startIn = inRing(a, rings[0]);
  if (!ts.length) return startIn ? [0, 1] : null;
  ts.sort((x, y) => x - y);
  return [startIn ? 0 : ts[0], ts[ts.length - 1]];
}

/**
 * @param houses  [{ rings: [[[x,y],...]], height, inTile }] local metres
 * @param views   [{ x, y, h }] route positions, h = height above local ground
 * @returns { perHouse: [{ wall, seen, frac, roof }], wallM, seenM, roofs, roofsSeen }
 */
export function coverage(houses, views, opts = {}) {
  const p = { ...COVER_DEFAULTS, ...opts };
  const cosMax = Math.cos((p.maxIncidence * Math.PI) / 180);

  // buckets for views and houses
  const VC = p.maxDist;
  const vb = new Map();
  views.forEach((v, i) => {
    const k = `${Math.floor(v.x / VC)},${Math.floor(v.y / VC)}`;
    if (!vb.has(k)) vb.set(k, []);
    vb.get(k).push(i);
  });
  const HC = 20;
  const hb = new Map();
  const boxes = houses.map((h, i) => {
    const xs = h.rings[0].map((q) => q[0]);
    const ys = h.rings[0].map((q) => q[1]);
    const b = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    for (let gx = Math.floor(b.x0 / HC); gx <= Math.floor(b.x1 / HC); gx++) {
      for (let gy = Math.floor(b.y0 / HC); gy <= Math.floor(b.y1 / HC); gy++) {
        const k = `${gx},${gy}`;
        if (!hb.has(k)) hb.set(k, []);
        hb.get(k).push(i);
      }
    }
    return b;
  });

  function blocked(w, zw, v, own) {
    const seen = new Set();
    const L = Math.hypot(v.x - w[0], v.y - w[1]);
    const n = Math.max(1, Math.ceil(L / (HC / 2)));
    for (let s = 0; s <= n; s++) {
      const x = w[0] + ((v.x - w[0]) * s) / n;
      const y = w[1] + ((v.y - w[1]) * s) / n;
      for (const i of hb.get(`${Math.floor(x / HC)},${Math.floor(y / HC)}`) || []) {
        if (i === own || seen.has(i)) continue;
        seen.add(i);
        const b = boxes[i];
        if (Math.max(w[0], v.x) < b.x0 || Math.min(w[0], v.x) > b.x1 || Math.max(w[1], v.y) < b.y0 || Math.min(w[1], v.y) > b.y1) continue;
        const iv = crossInterval(w, [v.x, v.y], houses[i].rings);
        if (!iv) continue;
        const zIn = zw + (v.h - zw) * iv[0];
        const zOut = zw + (v.h - zw) * iv[1];
        if (Math.min(zIn, zOut) < houses[i].height) return true;
      }
    }
    return false;
  }

  function seenEnough(w, nrm, zw, own) {
    let count = 0;
    const gx = Math.floor(w[0] / VC);
    const gy = Math.floor(w[1] / VC);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const vi of vb.get(`${gx + dx},${gy + dy}`) || []) {
          const v = views[vi];
          const rx = v.x - w[0];
          const ry = v.y - w[1];
          const rz = v.h - zw;
          const d = Math.hypot(rx, ry, rz);
          if (d > p.maxDist || d < 2) continue;
          if ((rx * nrm[0] + ry * nrm[1]) / d < cosMax) continue; // edge-on or behind
          if (blocked([w[0] + nrm[0] * 0.3, w[1] + nrm[1] * 0.3], zw, v, own)) continue;
          if (++count >= p.minViews) return true;
        }
      }
    }
    return false;
  }

  function partyWall(w, nrm, own) {
    const q = [w[0] + nrm[0] * 0.6, w[1] + nrm[1] * 0.6];
    for (const i of hb.get(`${Math.floor(q[0] / HC)},${Math.floor(q[1] / HC)}`) || []) {
      if (i !== own && inRing(q, houses[i].rings[0])) return true;
    }
    return false;
  }

  const perHouse = [];
  let wallM = 0;
  let seenM = 0;
  let roofs = 0;
  let roofsSeen = 0;
  houses.forEach((h, hi) => {
    if (!h.inTile) {
      perHouse.push(null);
      return;
    }
    const ring = h.rings[0];
    const ccw = ringArea(ring) > 0;
    let wall = 0;
    let seen = 0;
    const zs = [Math.min(p.doorHeight, h.height * 0.5), h.height * 0.8];
    for (let k = 1; k < ring.length; k++) {
      const a = ring[k - 1];
      const b = ring[k];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1) continue;
      // outward normal: right of the edge for a counter-clockwise ring
      const nrm = ccw ? [(b[1] - a[1]) / L, -(b[0] - a[0]) / L] : [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
      const n = Math.max(1, Math.round(L / p.wallStep));
      for (let s = 0; s < n; s++) {
        const t = (s + 0.5) / n;
        const w = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        if (partyWall(w, nrm, hi)) continue; // shared with the house next door: nobody can see it
        for (const z of zs) {
          const part = L / n / zs.length;
          wall += part;
          if (seenEnough(w, nrm, z, hi)) seen += part;
        }
      }
    }
    // roof: seen from above at 20° or steeper (pitched roofs face the street), within reach
    const c = ring.reduce((s, q) => [s[0] + q[0] / ring.length, s[1] + q[1] / ring.length], [0, 0]);
    let roofViews = 0;
    for (const v of views) {
      const dh = Math.hypot(v.x - c[0], v.y - c[1]);
      if (v.h - h.height > 2 && (v.h - h.height) / Math.max(dh, 0.1) >= Math.tan(Math.PI / 9) && Math.hypot(dh, v.h - h.height) <= p.maxDist) {
        if (++roofViews >= p.minViews) break;
      }
    }
    const roof = roofViews >= p.minViews;
    roofs++;
    if (roof) roofsSeen++;
    wallM += wall;
    seenM += seen;
    perHouse.push({ wall, seen, frac: wall ? seen / wall : 1, roof });
  });
  return { perHouse, wallM, seenM, roofs, roofsSeen };
}
