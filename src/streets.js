// Street mode: fly down the middle of every street in a tile and through the
// middle of every block (garden lines), as one flight, with as
// little doubling back as possible, at set heights above the ground. The
// height goes up wherever a house near the route is taller than that.
//
// Pure: roads, buildings and ground elevation come in as plain data, so this
// runs in Node tests. All geometry is done in local metres around the tile
// centre (x east, y north), which is accurate for tiles up to a few km.
import { M_PER_DEG, wrapLon, tileFrame } from './grid.js';
import { gardenLines } from './gardens.js';
import { coverage, COVER_DEFAULTS } from './coverage.js';

export const STREET_DEFAULTS = {
  streetHeight: 15, // m above the street
  houseHeight: 10, // m, used for houses with no known height
  clearance: 3, // m kept above the roof of any house near the route
  roofDistance: 10, // m: houses this close (sideways) to the route count
  mainRoads: true, // primary / secondary / tertiary / trunk
  serviceRoads: false, // driveways, parking aisles
  pedestrian: false, // pedestrian streets and squares (often crowded)
  gardens: true, // garden lines through the middle of the blocks (backs of houses)
  gardenHeight: 30, // m above the ground over gardens and on hops (roofs, garden trees)
  speed: 6,
  turnSeconds: 3,
};

// OpenMapTiles transportation classes. Never: motorways, paths, tracks, rail.
const CLASS_GROUP = {
  minor: 'minor',
  tertiary: 'main',
  secondary: 'main',
  primary: 'main',
  trunk: 'main',
  service: 'service',
};

export function roadIncluded(props, opts) {
  if (props.brunnel === 'tunnel') return false;
  const g = CLASS_GROUP[props.class];
  if (g === 'minor') return true;
  if (g === 'main') return !!opts.mainRoads;
  if (g === 'service') return !!opts.serviceRoads;
  if (props.class === 'path' && props.subclass === 'pedestrian') return !!opts.pedestrian;
  return false;
}

const toRad = (d) => (d * Math.PI) / 180;
const SNAP = 1.0; // m: road ends closer than this are the same junction
const SIMPLIFY = 1.5; // m: straightening tolerance for waypoints
const SAMPLE = 2.5; // m between height checks along the route

// local metres for the tile (turned with it when the grid is turned)
export const localFrame = tileFrame;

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

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function segDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function simplify(pts, tol = SIMPLIFY) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let best = -1;
    let bd = tol;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(pts[k], pts[i], pts[j]);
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

const END_SNAP = 2; // m: a street end this close to another street joins it

/**
 * Map data does not always put a shared point where two streets meet, and a
 * side street can stop just short of the main one. Mark cut points (s.cuts,
 * 0..1 along the segment) where segments cross, and pull loose street ends
 * onto a street within END_SNAP. Bridges get "junctions" with the road under
 * them too, which is harmless for a drone.
 */
export function nodeSegments(segs, cell = 20) {
  const buckets = new Map();
  segs.forEach((s, i) => {
    const x0 = Math.floor((Math.min(s.a[0], s.b[0]) - END_SNAP) / cell);
    const x1 = Math.floor((Math.max(s.a[0], s.b[0]) + END_SNAP) / cell);
    const y0 = Math.floor((Math.min(s.a[1], s.b[1]) - END_SNAP) / cell);
    const y1 = Math.floor((Math.max(s.a[1], s.b[1]) + END_SNAP) / cell);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const k = `${gx},${gy}`;
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(i);
      }
    }
  });
  const near = (p) => buckets.get(`${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`) || [];

  // loose ends onto a nearby street
  segs.forEach((s, i) => {
    for (const end of ['a', 'b']) {
      if (!s[end + 'End']) continue;
      const p = s[end];
      let best = null;
      for (const j of near(p)) {
        if (j === i) continue;
        const o = segs[j];
        const dx = o.b[0] - o.a[0];
        const dy = o.b[1] - o.a[1];
        const L = dx * dx + dy * dy;
        if (!L) continue;
        const t = Math.max(0, Math.min(1, ((p[0] - o.a[0]) * dx + (p[1] - o.a[1]) * dy) / L));
        const q = [o.a[0] + t * dx, o.a[1] + t * dy];
        const d = dist(p, q);
        if (d > 1e-6 && d <= END_SNAP && (!best || d < best.d)) best = { d, j, t, q };
      }
      if (best) {
        s[end] = best.q;
        segs[best.j].cuts.push(best.t);
      }
    }
  });

  // crossings
  const tested = new Set();
  for (const list of buckets.values()) {
    for (let x = 0; x < list.length; x++) {
      for (let y = x + 1; y < list.length; y++) {
        const i = Math.min(list[x], list[y]);
        const j = Math.max(list[x], list[y]);
        const key = i * segs.length + j;
        if (tested.has(key)) continue;
        tested.add(key);
        const A = segs[i];
        const B = segs[j];
        const r = [A.b[0] - A.a[0], A.b[1] - A.a[1]];
        const s = [B.b[0] - B.a[0], B.b[1] - B.a[1]];
        const den = r[0] * s[1] - r[1] * s[0];
        if (Math.abs(den) < 1e-9) continue; // parallel
        const qp = [B.a[0] - A.a[0], B.a[1] - A.a[1]];
        const t = (qp[0] * s[1] - qp[1] * s[0]) / den;
        const u = (qp[0] * r[1] - qp[1] * r[0]) / den;
        if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue;
        if (t > 1e-9 && t < 1 - 1e-9) A.cuts.push(t);
        if (u > 1e-9 && u < 1 - 1e-9) B.cuts.push(u);
      }
    }
  }
}

/**
 * Road network inside the tile as a graph of junctions joined by street
 * stretches. roads: [{ coords: [[lon,lat],...], props }].
 */
export function buildStreetGraph(roads, frame, opts) {
  const nodeId = new Map();
  const pts = [];
  const adj = [];
  const seen = new Set();
  const node = (p) => {
    const key = `${Math.round(p[0] / SNAP)},${Math.round(p[1] / SNAP)}`;
    let id = nodeId.get(key);
    if (id === undefined) {
      id = pts.length;
      nodeId.set(key, id);
      pts.push(p);
      adj.push([]);
    }
    return id;
  };
  // 1. every road segment inside the tile
  const segs = [];
  for (const r of roads) {
    if (!roadIncluded(r.props || {}, opts)) continue;
    const xy = r.coords.map(([lon, lat]) => frame.toXY(lon, lat));
    for (let k = 1; k < xy.length; k++) {
      const c = clipSegment(xy[k - 1], xy[k], frame.box);
      if (!c || dist(c[0], c[1]) < 0.01) continue;
      segs.push({ a: c[0], b: c[1], aEnd: k === 1, bEnd: k === xy.length - 1, cuts: [] });
    }
  }
  nodeSegments(segs);

  // 2. split at every cut and join the pieces at shared junctions
  for (const s of segs) {
    const ts = [0, ...s.cuts, 1].sort((x, y) => x - y);
    let prev = null;
    for (const t of ts) {
      const p = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
      const id = node(p);
      if (prev !== null && prev !== id) {
        const key = prev < id ? `${prev}-${id}` : `${id}-${prev}`;
        if (!seen.has(key)) {
          seen.add(key);
          adj[prev].push(id);
          adj[id].push(prev);
        }
      }
      prev = id;
    }
  }

  // Collapse chains of degree-2 points into one edge between junctions.
  const isJ = (v) => adj[v].length !== 2;
  const edges = [];
  const used = new Set();
  const ekey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const walk = (start, next) => {
    const chain = [start, next];
    used.add(ekey(start, next));
    let prev = start;
    let cur = next;
    while (!isJ(cur) && cur !== start) {
      const nxt = adj[cur][0] === prev ? adj[cur][1] : adj[cur][0];
      if (used.has(ekey(cur, nxt))) break;
      used.add(ekey(cur, nxt));
      chain.push(nxt);
      prev = cur;
      cur = nxt;
    }
    const line = simplify(chain.map((v) => pts[v]));
    let len = 0;
    for (let k = 1; k < line.length; k++) len += dist(line[k - 1], line[k]);
    edges.push({ u: chain[0], v: chain[chain.length - 1], line, len });
  };
  for (let v = 0; v < pts.length; v++) {
    if (!isJ(v)) continue;
    for (const w of adj[v]) if (!used.has(ekey(v, w))) walk(v, w);
  }
  // loops with no junction at all (a ring road)
  for (let v = 0; v < pts.length; v++) {
    for (const w of adj[v]) if (!used.has(ekey(v, w))) walk(v, w);
  }
  return { pts, edges };
}

function dijkstra(n, inc, edges, src) {
  const d = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  d[src] = 0;
  // binary heap of [dist, node]
  const heap = [[0, src]];
  const push = (x) => {
    heap.push(x);
    for (let i = heap.length - 1; i > 0; ) {
      const pa = (i - 1) >> 1;
      if (heap[pa][0] <= heap[i][0]) break;
      [heap[pa], heap[i]] = [heap[i], heap[pa]];
      i = pa;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [du, u] = pop();
    if (du > d[u]) continue;
    for (const ei of inc[u]) {
      const e = edges[ei];
      const w = e.u === u ? e.v : e.u;
      if (du + e.len < d[w]) {
        d[w] = du + e.len;
        via[w] = ei;
        push([d[w], w]);
      }
    }
  }
  return { d, via };
}

/**
 * Order the lines (streets, garden lines) into ONE flight that flies every
 * line at least once with as little extra flying as possible (a rural postman
 * tour). Every loose end (odd junction) must be paired with another: either
 * by flying a line again (shortest path along the lines) or by a straight
 * hop over the houses, whichever costs less. A hop costs its length plus the
 * climb to hop height and back down (opts.climb[kind] per end). The pairing
 * is greedy, then improved by swapping partners (2-opt). Parts still apart
 * are joined by a hop there and back.
 *
 * The take-off counts as a loose end paired with where the flight ends: the
 * drone flies home from there, so ending near the start is worth it too.
 *
 * startNode (index into graph.pts) forces where the flight begins; without
 * it the flight begins at the junction nearest startXY.
 * Returns [{ pts: [[x,y],...], kind: 'street' | 'garden' | 'transit' }] in flying order.
 */
export function orderStreets(graph, startXY, startNode = null, opts = {}) {
  if (!graph.edges.length) return [];
  const climb = opts.climb || {};
  const hopExtra = opts.hopExtra ?? 0; // metres: what the extra waypoints of a hop cost
  // renumber: only junctions (edge ends) take part from here on
  const remap = new Map();
  const pts = [];
  const id = (v) => {
    if (!remap.has(v)) {
      remap.set(v, pts.length);
      pts.push(graph.pts[v]);
    }
    return remap.get(v);
  };
  const edges = graph.edges.map((e) => ({ ...e, u: id(e.u), v: id(e.v), kind: e.kind || 'street' }));
  const n = pts.length;
  const inc = Array.from({ length: n }, () => []);
  edges.forEach((e, i) => {
    inc[e.u].push(i);
    if (e.v !== e.u) inc[e.v].push(i);
  });
  const deg = (u) => inc[u].reduce((s, ei) => s + (edges[ei].u === edges[ei].v ? 2 : 1), 0);
  // how high a hop has to climb from this junction: none from a garden line end
  const lift = pts.map((_, u) => Math.min(...inc[u].map((ei) => climb[edges[ei].kind] ?? 0)));
  let start = startNode !== null && remap.has(startNode) ? remap.get(startNode) : -1;
  if (start < 0) {
    start = 0;
    if (startXY) for (let u = 1; u < n; u++) if (dist(pts[u], startXY) < dist(pts[start], startXY)) start = u;
  }

  // a hop costs its length plus the climb; the start's partner is where the
  // flight ends, and the way home from there is flown anyway (no climb, and
  // a tie goes to flying home rather than flying the street again)
  const hopCost = (a, b) => (a === start || b === start ? dist(pts[a], pts[b]) - 0.01 : dist(pts[a], pts[b]) + lift[a] + lift[b] + hopExtra);

  // pair the loose ends
  const odd = [];
  for (let u = 0; u < n; u++) if (deg(u) % 2 === 1) odd.push(u);
  const sp = new Map(odd.map((u) => [u, dijkstra(n, inc, edges, u)]));
  const cost = (a, b) => Math.min(sp.get(a).d[b], hopCost(a, b));
  const pairs = [];
  for (let i = 0; i < odd.length; i++) for (let j = i + 1; j < odd.length; j++) pairs.push([cost(odd[i], odd[j]), odd[i], odd[j]]);
  pairs.sort((a, b) => a[0] - b[0]);
  const mate = new Map();
  for (const [, a, b] of pairs) {
    if (mate.has(a) || mate.has(b)) continue;
    mate.set(a, b);
    mate.set(b, a);
  }
  const match = [];
  for (const [a, b] of mate) if (a < b) match.push([a, b]);
  for (let improved = true, rounds = 0; improved && rounds < 50; rounds++) {
    improved = false;
    for (let i = 0; i < match.length; i++) {
      for (let j = i + 1; j < match.length; j++) {
        const [a, b] = match[i];
        const [c, d] = match[j];
        const now = cost(a, b) + cost(c, d);
        const s1 = cost(a, c) + cost(b, d);
        const s2 = cost(a, d) + cost(b, c);
        if (s1 < now - 1e-6 && s1 <= s2) {
          match[i] = [a, c];
          match[j] = [b, d];
          improved = true;
        } else if (s2 < now - 1e-6) {
          match[i] = [a, d];
          match[j] = [b, c];
          improved = true;
        }
      }
    }
  }

  // the pairs become extra lines: repeats along the lines, or hops
  const all = edges.slice();
  const hop = (a, b) => all.push({ u: a, v: b, line: [pts[a], pts[b]], len: dist(pts[a], pts[b]), kind: 'transit' });
  for (const [a, b] of match) {
    if (hopCost(a, b) < sp.get(a).d[b]) {
      // the start's hop is the flight home: not part of the mission, which
      // ends at the start's partner instead
      if (a !== start && b !== start) hop(a, b);
      continue;
    }
    const { via } = sp.get(a);
    for (let w = b; w !== a; ) {
      const ei = via[w];
      all.push(edges[ei]);
      w = edges[ei].u === w ? edges[ei].v : edges[ei].u;
    }
  }

  // join the parts still apart: nearest part first, a hop there and back
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const e of all) parent[find(e.u)] = find(e.v);
  const used = new Set();
  for (const e of all) used.add(e.u).add(e.v);
  for (;;) {
    const root = find(start);
    let best = null;
    for (const a of used) {
      if (find(a) !== root) continue;
      for (const b of used) {
        if (find(b) === root) continue;
        const c = hopCost(a, b);
        if (!best || c < best.c) best = { c, a, b };
      }
    }
    if (!best) break;
    hop(best.a, best.b);
    hop(best.b, best.a);
    parent[find(best.b)] = root;
  }

  // Hierholzer from the start
  const incl = new Map();
  all.forEach((e, li) => {
    for (const v of e.u === e.v ? [e.u] : [e.u, e.v]) {
      if (!incl.has(v)) incl.set(v, []);
      incl.get(v).push(li);
    }
  });
  const usedL = new Uint8Array(all.length);
  const ptr = new Map();
  const stack = [[start, -1, false]];
  const out = [];
  while (stack.length) {
    const [v] = stack[stack.length - 1];
    const l = incl.get(v) || [];
    let p = ptr.get(v) || 0;
    while (p < l.length && usedL[l[p]]) p++;
    ptr.set(v, p);
    if (p === l.length) {
      out.push(stack.pop());
      continue;
    }
    const li = l[p];
    usedL[li] = 1;
    const e = all[li];
    const w = e.u === v ? e.v : e.u;
    stack.push([w, li, e.u !== v]); // reversed when walking v->u
  }
  out.reverse();

  // consecutive lines of one kind become one leg
  const legs = [];
  for (let k = 1; k < out.length; k++) {
    const [, li, rev] = out[k];
    const e = all[li];
    const line = rev ? [...e.line].reverse() : e.line;
    let leg = legs[legs.length - 1];
    if (!leg || leg.kind !== e.kind) {
      leg = { kind: e.kind, pts: [] };
      legs.push(leg);
    }
    for (const q of line) if (!leg.pts.length || dist(leg.pts[leg.pts.length - 1], q) > 0.01) leg.pts.push(q);
  }
  for (const leg of legs) leg.pts = leg.kind === 'transit' ? leg.pts : simplify(leg.pts);
  return legs;
}

/** Buildings as local polygons with a height, bucketed for nearby lookups. */
export function indexBuildings(buildings, frame, opts, cell = 25) {
  const list = [];
  for (const b of buildings) {
    const rings = b.rings.map((r) => r.map(([lon, lat]) => frame.toXY(lon, lat)));
    const xs = rings[0].map((p) => p[0]);
    const ys = rings[0].map((p) => p[1]);
    const known = b.known && b.height > 0;
    list.push({
      rings,
      height: known ? b.height : opts.houseHeight,
      known,
      x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
    });
  }
  const grid = new Map();
  const R = opts.roofDistance;
  list.forEach((b, i) => {
    for (let gx = Math.floor((b.x0 - R) / cell); gx <= Math.floor((b.x1 + R) / cell); gx++) {
      for (let gy = Math.floor((b.y0 - R) / cell); gy <= Math.floor((b.y1 + R) / cell); gy++) {
        const k = `${gx},${gy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });
  return {
    list,
    near(p) {
      return grid.get(`${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`) || [];
    },
  };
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

function polyDist(p, rings) {
  if (inRing(p, rings[0]) && !rings.slice(1).some((h) => inRing(p, h))) return 0;
  let d = Infinity;
  for (const r of rings) for (let k = 1; k < r.length; k++) d = Math.min(d, segDist(p, r[k - 1], r[k]));
  return d;
}

/**
 * Height needed above the ground at p: the street height, or the roof of
 * the tallest house within roofDistance plus the clearance.
 * Returns { need, building } (building = index that set it, or -1).
 */
export function heightNeeded(p, bidx, opts, base = opts.streetHeight) {
  let need = base;
  let building = -1;
  for (const i of bidx.near(p)) {
    const b = bidx.list[i];
    if (b.height + opts.clearance <= need) continue;
    if (p[0] < b.x0 - opts.roofDistance || p[0] > b.x1 + opts.roofDistance) continue;
    if (p[1] < b.y0 - opts.roofDistance || p[1] > b.y1 + opts.roofDistance) continue;
    if (polyDist(p, b.rings) <= opts.roofDistance) {
      need = b.height + opts.clearance;
      building = i;
    }
  }
  return { need, building };
}


function clipPolyline(line, box) {
  const out = [];
  let cur = [];
  for (let k = 1; k < line.length; k++) {
    const c = clipSegment(line[k - 1], line[k], box);
    if (!c) {
      if (cur.length > 1) out.push(cur);
      cur = [];
      continue;
    }
    if (cur.length && dist(cur[cur.length - 1], c[0]) > 0.01) {
      if (cur.length > 1) out.push(cur);
      cur = [];
    }
    if (!cur.length) cur.push(c[0]);
    cur.push(c[1]);
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

const lineLen = (pts) => pts.reduce((s, q, k) => (k ? s + dist(pts[k - 1], q) : 0), 0);

/**
 * The whole route for a tile: every street (fronts of the houses) plus the
 * garden lines through the middle of the blocks (backs and roofs), as ONE
 * flight. A 360 camera sees every direction, but only the side of a house
 * that faces it, so the route passes both sides of every row of houses.
 * @param data   { roads, buildings } in lon/lat (see osmdata.js)
 * @param opts   STREET_DEFAULTS overrides, plus:
 *               startNear {lat,lon}: where to begin when no ground data
 *               takeoff 'start' | {lat,lon}: where the drone takes off.
 *                 Heights are relative to the ground there (DJI Fly mode).
 *                 With 'start' and ground data, the flight starts at the
 *                 lowest street point, so no height is below take-off.
 * @param ground (lat, lon) => metres above sea level, or null if unknown.
 *               Missing: flat ground is assumed.
 */
export function planStreetRoute(tile, data, opts = {}, ground = null) {
  const p = { ...STREET_DEFAULTS, ...opts };
  let r = planOnce(tile, data, p, ground, new Set());
  const budget = p.budgetSeconds;
  const lens = r.gardenPieces || [];
  if (!budget || r.seconds <= budget || !lens.length) return r;

  // Over the battery: leave out garden lines, shortest first. A short line
  // costs nearly as much to get to and from as a long one, so it sees the
  // least per minute. Then put back the longest left-out lines that still fit.
  const order = lens.map((len, i) => [len, i]).sort((a, b) => a[0] - b[0]);
  const skip = new Set();
  for (let round = 0; round < 8 && r.seconds > budget && skip.size < order.length; round++) {
    let excess = (r.seconds - budget) * p.speed; // metres to cut, roughly
    for (const [len, i] of order) {
      if (excess <= 0) break;
      if (skip.has(i)) continue;
      skip.add(i);
      excess -= len * 1.5;
    }
    r = planOnce(tile, data, p, ground, skip);
  }
  if (r.seconds <= budget) {
    const back = order.filter(([, i]) => skip.has(i)).reverse();
    for (const [, i] of back.slice(0, 4)) {
      skip.delete(i);
      const t = planOnce(tile, data, p, ground, skip);
      if (t.seconds <= budget) r = t;
      else skip.add(i);
    }
  }
  r.dropped = { lines: skip.size, metres: [...skip].reduce((sum, i) => sum + lens[i], 0) };
  return r;
}

function planOnce(tile, data, p, ground, skip) {
  const frame = localFrame(tile);
  const box = frame.box;
  const gAt = (q) => {
    if (!ground) return null;
    const ll = frame.toLL(q[0], q[1]);
    const g = ground(ll.lat, ll.lon);
    return Number.isFinite(g) ? g : null;
  };

  const graph = buildStreetGraph(data.roads, frame, p);
  for (const e of graph.edges) e.kind = 'street';
  const streetNodes = [...new Set(graph.edges.flatMap((e) => [e.u, e.v]))];

  // every house in local metres, with its box
  const houses = (data.buildings || []).map((b) => {
    const rings = b.rings.map((r) => r.map(([lon, lat]) => frame.toXY(lon, lat)));
    const xs = rings[0].map((q) => q[0]);
    const ys = rings[0].map((q) => q[1]);
    return { rings, known: b.known && b.height > 0, height: b.known && b.height > 0 ? b.height : p.houseHeight, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });
  const overlaps = (h, b, m) => !(h.x1 < b.x0 - m || h.x0 > b.x1 + m || h.y1 < b.y0 - m || h.y0 > b.y1 + m);

  // garden lines through the middle of each block, cut at the tile edge
  let gardenLinesCount = 0;
  const gardenPieces = []; // length of every garden line found, flown or not
  if (p.gardens && graph.edges.length) {
    const M = 60;
    const area = { x0: box.x0 - M, x1: box.x1 + M, y0: box.y0 - M, y1: box.y1 + M };
    const segs = [];
    for (const r of data.roads) {
      if (!roadIncluded(r.props || {}, p)) continue;
      const xy = r.coords.map(([lon, lat]) => frame.toXY(lon, lat));
      for (let k = 1; k < xy.length; k++) {
        const c = clipSegment(xy[k - 1], xy[k], area);
        if (c) segs.push(c);
      }
    }
    const nodeAt = new Map();
    const node = (q) => {
      const key = `${q[0].toFixed(1)},${q[1].toFixed(1)}`;
      if (!nodeAt.has(key)) {
        nodeAt.set(key, graph.pts.length);
        graph.pts.push(q);
      }
      return nodeAt.get(key);
    };
    for (const line of gardenLines(segs, houses.filter((h) => overlaps(h, area, 0)), area)) {
      for (const piece of clipPolyline(line, box)) {
        const len = lineLen(piece);
        if (len < 15) continue;
        gardenPieces.push(len);
        if (skip.has(gardenPieces.length - 1)) continue;
        graph.edges.push({ u: node(piece[0]), v: node(piece[piece.length - 1]), line: piece, len, kind: 'garden' });
        gardenLinesCount++;
      }
    }
  }

  // where the flight starts: the lowest street point (no heights below
  // take-off on a hill), else the street point nearest startNear
  const startXY = p.startNear ? frame.toXY(p.startNear.lon, p.startNear.lat) : null;
  let startNode = null;
  if (ground && (!p.takeoff || p.takeoff === 'start')) {
    let low = Infinity;
    for (const v of streetNodes) {
      const g = gAt(graph.pts[v]);
      if (g !== null && g < low) {
        low = g;
        startNode = v;
      }
    }
  }
  if (startNode === null && startXY && streetNodes.length) {
    startNode = streetNodes.reduce((a, b) => (dist(graph.pts[b], startXY) < dist(graph.pts[a], startXY) ? b : a));
  }
  // a hop flies at the garden height: from a street it climbs there and back down
  const hopHeight = Math.max(p.gardenHeight, p.streetHeight);
  const legs = orderStreets(graph, startXY, startNode, { climb: { street: hopHeight - p.streetHeight, garden: 0 }, hopExtra: p.hopExtra ?? 0 });
  if (!legs.length) {
    return { waypoints: [], legKinds: [], lengthM: 0, streetM: 0, gardenM: 0, approachM: 0, seconds: 0, raised: [], cover: null, gardenPieces, stats: { streets: 0 } };
  }

  // only the houses that can lift the route: in the tile or within roofDistance of it
  const nearIdx = [];
  houses.forEach((h, i) => {
    if (overlaps(h, box, p.roofDistance + 5)) nearIdx.push(i);
  });
  const bidx = indexBuildings(nearIdx.map((i) => data.buildings[i]), frame, p);

  // flatten legs into one point list, remembering which leg each segment is
  const xy = [];
  const segKind = []; // segKind[k] = kind of the segment ending at point k
  for (const leg of legs) {
    leg.pts.forEach((q, k) => {
      if (xy.length && k === 0 && dist(xy[xy.length - 1], q) < 0.01) return;
      if (xy.length) segKind.push(leg.kind);
      xy.push(q);
    });
  }

  let takeoffXY;
  let takeoffLL;
  if (p.takeoff && p.takeoff !== 'start') {
    takeoffLL = p.takeoff;
    takeoffXY = frame.toXY(p.takeoff.lon, p.takeoff.lat);
  } else {
    takeoffXY = xy[0];
    takeoffLL = frame.toLL(xy[0][0], xy[0][1]);
  }
  const g0 = ground ? gAt(takeoffXY) : null;
  const terrain = !!ground && g0 !== null;
  const groundAt = (q) => {
    if (!terrain) return 0;
    const g = gAt(q);
    return g === null ? g0 : g;
  };
  const rel = (q) => (terrain ? groundAt(q) - g0 : 0); // ground here vs take-off

  // Samples every SAMPLE metres along the path. Every path corner is a sample
  // and must become a waypoint (DJI flies straight lines between waypoints).
  const S = []; // { q, d (metres along), corner, kind (of the segment ending here) }
  let along = 0;
  S.push({ q: xy[0], d: 0, corner: true, kind: segKind[0] });
  for (let k = 1; k < xy.length; k++) {
    const a = xy[k - 1];
    const b = xy[k];
    const L = dist(a, b);
    const steps = Math.max(1, Math.ceil(L / SAMPLE));
    for (let s = 1; s <= steps; s++) {
      S.push({ q: [a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps], d: along + (L * s) / steps, corner: s === steps, kind: segKind[k - 1] });
    }
    along += L;
  }

  // street segments fly at the street height; garden lines and hops between
  // parts fly over yards, at the garden height (above roofs and garden trees)
  const base = (kind) => (kind === 'street' ? p.streetHeight : Math.max(p.gardenHeight, p.streetHeight));
  const raisedBy = new Set();
  let gMin = Infinity;
  let gMax = -Infinity;
  const byHouse = [];
  const need = S.map((s) => {
    const h = heightNeeded(s.q, bidx, p, base(s.kind));
    if (h.building >= 0) raisedBy.add(nearIdx[h.building]);
    byHouse.push(h.building >= 0);
    const g = groundAt(s.q);
    gMin = Math.min(gMin, g);
    gMax = Math.max(gMax, g);
    return rel(s.q) + h.need;
  });
  // A step up (a tall house, a garden line) can start anywhere between two
  // samples: a waypoint takes the highest need of its neighbours too, so the
  // climb is done by the last sample before the step.
  const lift = need.map((v, i) => Math.max(v, need[i - 1] ?? v, need[i + 1] ?? v));
  const hard = byHouse.map((b, i) => b || !!byHouse[i - 1] || !!byHouse[i + 1] || S[i].kind !== S[i + 1]?.kind || S[i].kind !== S[i - 1]?.kind);

  // Fewest waypoints whose straight lines stay at or above every sample's
  // need and at most ALT_SLACK above it (no needless climbing). Next to a
  // house the need is strict. Elsewhere only the ground moves it, and the
  // elevation data is good to a few metres at best, so the line may sag
  // TERRAIN_DIP under it rather than add a waypoint for every small bump.
  const ALT_SLACK = 3;
  const TERRAIN_DIP = 1.5;
  const chosen = [0];
  let i = 0;
  while (i < S.length - 1) {
    let best = i + 1;
    for (let j = i + 1; j < S.length; j++) {
      let ok = true;
      const a0 = lift[i];
      const a1 = lift[j];
      for (let k = i + 1; k < j && ok; k++) {
        const t = (S[k].d - S[i].d) / (S[j].d - S[i].d || 1);
        const line = a0 + (a1 - a0) * t;
        const floor = hard[k] ? lift[k] - 1e-9 : lift[k] - TERRAIN_DIP;
        if (line < floor || line > lift[k] + ALT_SLACK) ok = false;
      }
      if (!ok) break;
      best = j;
      if (S[j].corner) break;
    }
    chosen.push(best);
    i = best;
  }

  const alts = chosen.map((k) => Math.ceil(lift[k] * 10 - 1e-9) / 10);
  const wxy = chosen.map((k) => S[k].q);
  const kinds = chosen.slice(1).map((k) => S[k].kind);
  const waypoints = wxy.map((q, k) => ({
    ...frame.toLL(q[0], q[1]),
    alt: alts[k], // above the take-off spot (what DJI Fly uses)
    agl: Math.round((alts[k] - rel(q)) * 10) / 10, // above the ground under the drone
  }));
  let lengthM = 0;
  let streetM = 0;
  let gardenM = 0;
  for (let k = 1; k < wxy.length; k++) {
    const flat = dist(wxy[k - 1], wxy[k]);
    lengthM += Math.hypot(flat, alts[k] - alts[k - 1]);
    if (kinds[k - 1] === 'street') streetM += flat;
    if (kinds[k - 1] === 'garden') gardenM += flat;
  }
  const approachM = dist(takeoffXY, wxy[0]) + dist(wxy[wxy.length - 1], takeoffXY) + 2 * Math.max(alts[0], 0);
  const seconds = (lengthM + approachM) / p.speed + waypoints.length * p.turnSeconds;

  // what the 360 camera sees: every house in the tile, judged against
  // positions every 5 m along the flight (houses around the tile can block views)
  let cover = null;
  if (p.coverage !== false) {
    const views = [];
    for (let k = 1; k < wxy.length; k++) {
      const L = dist(wxy[k - 1], wxy[k]);
      const n = Math.max(1, Math.round(L / COVER_DEFAULTS.step));
      for (let s = k === 1 ? 0 : 1; s <= n; s++) {
        const q = [wxy[k - 1][0] + ((wxy[k][0] - wxy[k - 1][0]) * s) / n, wxy[k - 1][1] + ((wxy[k][1] - wxy[k - 1][1]) * s) / n];
        const alt = alts[k - 1] + ((alts[k] - alts[k - 1]) * s) / n;
        views.push({ x: q[0], y: q[1], h: alt - rel(q) });
      }
    }
    const pool = [];
    houses.forEach((h, idx) => {
      if (!overlaps(h, box, COVER_DEFAULTS.maxDist)) return;
      const r = h.rings[0];
      const c = r.reduce((s, q) => [s[0] + q[0] / r.length, s[1] + q[1] / r.length], [0, 0]);
      const inTile = c[0] >= box.x0 && c[0] < box.x1 && c[1] >= box.y0 && c[1] < box.y1;
      pool.push({ idx, rings: h.rings, height: h.height, inTile });
    });
    const res = coverage(pool, views);
    const per = [];
    let good = 0;
    let part = 0;
    let poor = 0;
    res.perHouse.forEach((c, k) => {
      if (!c) return;
      per.push({ idx: pool[k].idx, frac: c.frac, roof: c.roof });
      if (c.frac >= 0.9) good++;
      else if (c.frac >= 0.6) part++;
      else poor++;
    });
    cover = { score: res.wallM ? res.seenM / res.wallM : 1, houses: per.length, good, part, poor, roofs: res.roofs, roofsSeen: res.roofsSeen, perHouse: per };
  }

  const known = bidx.list.filter((b) => b.known).length;
  return {
    waypoints,
    legKinds: kinds,
    lengthM,
    streetM,
    gardenM,
    approachM,
    seconds,
    takeoff: takeoffLL,
    raised: [...raisedBy], // indexes into data.buildings that lifted the route
    cover,
    gardenPieces,
    dropped: null, // { lines, metres } of garden lines left out to fit the battery
    stats: {
      streets: graph.edges.filter((e) => e.kind === 'street').length,
      gardenLines: gardenLinesCount,
      transits: kinds.filter((k) => k === 'transit').length,
      buildings: bidx.list.length,
      knownHeights: known,
      raisedBy: raisedBy.size,
      altMin: Math.min(...alts),
      altMax: Math.max(...alts),
      aglMin: Math.min(...waypoints.map((w) => w.agl)),
      aglMax: Math.max(...waypoints.map((w) => w.agl)),
      terrain,
      groundRange: terrain ? gMax - gMin : 0,
    },
  };
}

/**
 * The main direction of the streets within radiusM of a point, as a grid
 * rotation in degrees (-45, 45]: turning the grid by it lines the tiles up
 * with most streets. Every street piece votes with its length; directions 90°
 * apart count as the same (a street grid has two). null when no streets.
 */
export function streetRotation(roads, center, radiusM = 400, opts = {}) {
  const p = { ...STREET_DEFAULTS, ...opts };
  const k = M_PER_DEG * Math.cos(toRad(center.lat));
  const xy = ([lon, lat]) => [wrapLon(lon - center.lon) * k, (lat - center.lat) * M_PER_DEG];
  let sc = 0;
  let ss = 0;
  for (const r of roads) {
    if (!roadIncluded(r.props || {}, p)) continue;
    for (let i = 1; i < r.coords.length; i++) {
      const a = xy(r.coords[i - 1]);
      const b = xy(r.coords[i]);
      if (Math.hypot((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) > radiusM) continue;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1) continue;
      const bearing = Math.atan2(b[0] - a[0], b[1] - a[1]); // clockwise from north
      sc += L * Math.cos(4 * bearing);
      ss += L * Math.sin(4 * bearing);
    }
  }
  if (!sc && !ss) return null;
  const deg = (Math.atan2(ss, sc) / 4) * (180 / Math.PI);
  return Math.round(deg * 2) / 2 || 0;
}
