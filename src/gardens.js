// Garden lines: the middle of each block, behind the houses, where a flight
// line sees the backs of both rows of houses (the street line sees the fronts).
//
// Found on a raster: every cell gets its distance to the nearest street and
// which street point that is (an exact Euclidean feature transform). The
// middle of a block is where neighbouring cells are nearest to different
// streets far apart, i.e. the ridge between two streets (the medial axis).
// That ridge is thinned to a one-cell line and traced into polylines.
//
// Pure: works in local metres (x east, y north) like streets.js.

export const GARDEN_DEFAULTS = {
  res: 2, // m per raster cell
  minDepth: 10, // m: a garden line needs the block middle this far from any street
  houseReach: 35, // m: and a house this close (no lines across empty fields)
  minLength: 20, // m: shorter pieces are dropped
  simplify: 3, // m
};

/** Exact squared EDT + nearest feature (Felzenszwalb & Huttenlocher). */
export function featureTransform(mask, W, H) {
  const INF = 1e15;
  const g = new Float64Array(W * H);
  const gy = new Int32Array(W * H);
  for (let x = 0; x < W; x++) {
    let last = -1;
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      if (mask[i]) last = y;
      if (last >= 0) {
        g[i] = y - last;
        gy[i] = last;
      } else {
        g[i] = INF;
        gy[i] = -1;
      }
    }
    let next = -1;
    for (let y = H - 1; y >= 0; y--) {
      const i = y * W + x;
      if (mask[i]) next = y;
      if (next >= 0 && next - y < g[i]) {
        g[i] = next - y;
        gy[i] = next;
      }
    }
  }
  const d2 = new Float64Array(W * H).fill(INF);
  const fx = new Int32Array(W * H).fill(-1);
  const fy = new Int32Array(W * H).fill(-1);
  const v = new Int32Array(W);
  const z = new Float64Array(W + 1);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    const f = (q) => g[row + q] * g[row + q];
    let k = -1;
    for (let q = 0; q < W; q++) {
      if (g[row + q] >= INF) continue;
      if (k < 0) {
        k = 0;
        v[0] = q;
        z[0] = -Infinity;
        z[1] = Infinity;
        continue;
      }
      let s = (f(q) + q * q - (f(v[k]) + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f(q) + q * q - (f(v[k]) + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    if (k < 0) continue;
    let j = 0;
    for (let x = 0; x < W; x++) {
      while (z[j + 1] < x) j++;
      const p = v[j];
      d2[row + x] = (x - p) * (x - p) + f(p);
      fx[row + x] = p;
      fy[row + x] = gy[row + p];
    }
  }
  return { d2, fx, fy };
}

/** Zhang–Suen thinning, in place. */
export function thin(img, W, H) {
  const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? img[y * W + x] : 0);
  for (let changed = true; changed; ) {
    changed = false;
    for (const step of [0, 1]) {
      const del = [];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (!img[y * W + x]) continue;
          const p = [at(x, y - 1), at(x + 1, y - 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1), at(x - 1, y + 1), at(x - 1, y), at(x - 1, y - 1)];
          const B = p.reduce((s, q) => s + q, 0);
          if (B < 2 || B > 6) continue;
          let A = 0;
          for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) A++;
          if (A !== 1) continue;
          if (step === 0 ? p[0] * p[2] * p[4] || p[2] * p[4] * p[6] : p[0] * p[2] * p[6] || p[0] * p[4] * p[6]) continue;
          del.push(y * W + x);
        }
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
  }
}

/** One-cell-wide skeleton -> polylines of cell indices. */
export function trace(img, W, H) {
  const N8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const nb = (i) => {
    const x = i % W;
    const y = (i / W) | 0;
    const out = [];
    for (const [dx, dy] of N8) {
      const xx = x + dx;
      const yy = y + dy;
      if (!(xx >= 0 && yy >= 0 && xx < W && yy < H && img[yy * W + xx])) continue;
      // a diagonal step is redundant where a side step already links the two
      // cells (the corners of a staircase): following it would make every
      // cell of a diagonal line look like a junction and shatter the line
      if (dx && dy && (img[y * W + xx] || img[yy * W + x])) continue;
      out.push(yy * W + xx);
    }
    return out;
  };
  const used = new Set();
  const key = (a, b) => (a < b ? a * W * H + b : b * W * H + a);
  const lines = [];
  const walk = (a, b) => {
    const line = [a, b];
    used.add(key(a, b));
    let prev = a;
    let cur = b;
    for (;;) {
      const n = nb(cur);
      if (n.length !== 2) break;
      const nxt = n[0] === prev ? n[1] : n[0];
      if (used.has(key(cur, nxt))) break;
      used.add(key(cur, nxt));
      line.push(nxt);
      prev = cur;
      cur = nxt;
    }
    lines.push(line);
  };
  for (let i = 0; i < W * H; i++) {
    if (!img[i]) continue;
    const n = nb(i);
    if (n.length === 2) continue;
    for (const j of n) if (!used.has(key(i, j))) walk(i, j);
  }
  for (let i = 0; i < W * H; i++) {
    if (!img[i]) continue;
    for (const j of nb(i)) if (!used.has(key(i, j))) walk(i, j); // closed loops
  }
  return lines;
}

/**
 * @param streets  [[x,y],[x,y]] segments (local metres) of the streets flown,
 *                 including some beyond the tile so edge blocks are judged right
 * @param houses   [{ x0, x1, y0, y1 }] house boxes (local metres)
 * @param area     { x0, x1, y0, y1 } raster area (tile plus margin)
 * @returns        polylines [[x,y],...] in local metres (not clipped to the tile)
 */
export function gardenLines(streets, houses, area, opts = {}) {
  const p = { ...GARDEN_DEFAULTS, ...opts };
  const { res } = p;
  const W = Math.max(1, Math.ceil((area.x1 - area.x0) / res));
  const H = Math.max(1, Math.ceil((area.y1 - area.y0) / res));
  const cx = (x) => Math.floor((x - area.x0) / res);
  const cy = (y) => Math.floor((y - area.y0) / res);
  const mask = new Uint8Array(W * H);
  let any = false;
  for (const [a, b] of streets) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / (res / 2)));
    for (let k = 0; k <= n; k++) {
      const x = cx(a[0] + ((b[0] - a[0]) * k) / n);
      const y = cy(a[1] + ((b[1] - a[1]) * k) / n);
      if (x >= 0 && y >= 0 && x < W && y < H) {
        mask[y * W + x] = 1;
        any = true;
      }
    }
  }
  if (!any) return [];

  const near = new Uint8Array(W * H);
  for (const h of houses) {
    const x0 = Math.max(0, cx(h.x0 - p.houseReach));
    const x1 = Math.min(W - 1, cx(h.x1 + p.houseReach));
    const y0 = Math.max(0, cy(h.y0 - p.houseReach));
    const y1 = Math.min(H - 1, cy(h.y1 + p.houseReach));
    for (let y = y0; y <= y1; y++) near.fill(1, y * W + x0, y * W + x1 + 1);
  }

  const { d2, fx, fy } = featureTransform(mask, W, H);
  const minD2 = (p.minDepth / res) ** 2;
  const axis = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (d2[i] < minD2 || !near[i] || fx[i] < 0) continue;
      for (const j of [x + 1 < W ? i + 1 : -1, y + 1 < H ? i + W : -1]) {
        if (j < 0 || d2[j] < minD2 || fx[j] < 0) continue;
        // nearest street points far apart compared with the distance to them:
        // the cells sit between two different streets, not at one street's corner
        const sep2 = (fx[i] - fx[j]) ** 2 + (fy[i] - fy[j]) ** 2;
        const d = Math.sqrt(Math.max(d2[i], d2[j]));
        if (sep2 > (1.5 * d) ** 2) axis[d2[i] >= d2[j] ? i : j] = 1;
      }
    }
  }
  // close one-cell gaps so the ridge traces as one line, then thin it
  const grown = axis.slice();
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      if (axis[y * W + x]) for (const j of [-1, 1, -W, W]) grown[y * W + x + j] = 1;
    }
  }
  for (let i = 0; i < W * H; i++) if (d2[i] < minD2 || !near[i]) grown[i] = 0;
  thin(grown, W, H);

  const toXY = (i) => [area.x0 + ((i % W) + 0.5) * res, area.y0 + (((i / W) | 0) + 0.5) * res];
  const out = [];
  for (const line of trace(grown, W, H)) {
    const pts = simplifyLine(line.map(toXY), p.simplify);
    let L = 0;
    for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (L >= p.minLength) out.push(pts);
  }
  return out;
}

function simplifyLine(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = pts[i];
    const [bx, by] = pts[j];
    const dx = bx - ax;
    const dy = by - ay;
    const L = dx * dx + dy * dy;
    let best = -1;
    let bd = tol;
    for (let k = i + 1; k < j; k++) {
      let t = L ? ((pts[k][0] - ax) * dx + (pts[k][1] - ay) * dy) / L : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(pts[k][0] - ax - t * dx, pts[k][1] - ay - t * dy);
      if (d > bd) {
        bd = d;
        best = k;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([i, best], [best, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}
