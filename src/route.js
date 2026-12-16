// Back-and-forth ("lawnmower") route over one tile, optionally followed by a
// second pass at right angles (crosshatch), which helps 3D reconstruction.
import { distanceM, wrapLon, tileFrame, makeGrid } from './grid.js';

export const ROUTE_DEFAULTS = {
  altitude: 40, // m above the ground (groundRef 'follow'), over the lowest ground ('lowest'), or above take-off
  groundRef: 'follow', // 'follow' | 'lowest' | 'takeoff'
  spacing: 100, // m between lines: the 360 camera sees far to both sides
  speed: 8, // m/s
  margin: 10, // m flown past the tile edge on every side, so neighbours overlap
  direction: 'auto', // 'ew' | 'ns' | 'auto' (lines along the longer side)
  crosshatch: false,
  turnSeconds: 4, // stop-and-turn cost per waypoint, for the time estimate
};

// Lines across the tile in its own frame ('ew' = along its rows), with the
// margin past every edge. On a turned grid the lines turn with the tiles.
function linesFor(tile, p, dir) {
  const f = tileFrame(tile);
  // lines are spaced over the shape itself; only their ends run past it
  const across0 = f.ring ? 0 : p.margin;
  const mx = dir === 'ew' ? p.margin : across0;
  const my = dir === 'ew' ? across0 : p.margin;
  const x0 = f.box.x0 - mx;
  const x1 = f.box.x1 + mx;
  const y0 = f.box.y0 - my;
  const y1 = f.box.y1 + my;
  const out = [];
  const across = dir === 'ew' ? y1 - y0 : x1 - x0;
  const count = Math.max(2, Math.ceil(across / p.spacing) + 1);
  for (let k = 0; k < count; k++) {
    const t = k / (count - 1);
    let a;
    let b;
    if (dir === 'ew') {
      const y = y0 + (y1 - y0) * t;
      [a, b] = [[x0, y], [x1, y]];
    } else {
      const x = x0 + (x1 - x0) * t;
      [a, b] = [[x, y0], [x, y1]];
    }
    if (!f.ring) {
      out.push([f.toLL(...a), f.toLL(...b)]);
      continue;
    }
    // a drawn area: only the parts of the line over it, each run on past its
    // edge by the margin (merged where the runs overlap)
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / L;
    const uy = (b[1] - a[1]) / L;
    const runs = [];
    for (const [p0, p1] of f.clip(a, b)) {
      let s0 = (p0[0] - a[0]) * ux + (p0[1] - a[1]) * uy - p.margin;
      const s1 = (p1[0] - a[0]) * ux + (p1[1] - a[1]) * uy + p.margin;
      const last = runs[runs.length - 1];
      if (last && s0 <= last[1]) last[1] = Math.max(last[1], s1);
      else runs.push([Math.max(0, s0), Math.min(L, s1)]);
    }
    if (!runs.length) continue;
    out.push(runs.flatMap(([r0, r1]) => [f.toLL(a[0] + ux * r0, a[1] + uy * r0), f.toLL(a[0] + ux * r1, a[1] + uy * r1)]));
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
        pts.push(...(flip ? [...l].reverse() : l));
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

/**
 * The biggest tile size (a multiple of 10 m) whose lawnmower flight fits in
 * budgetSeconds, taking off from the middle of the tile. The time grows with
 * the size, so a binary search finds it. null when even 20 m tiles don't fit.
 * @param where { lat, lon, anchor, rotation }: the grid's start point
 */
export function fitGridSize(where, opts, budgetSeconds, maxSize = 5000) {
  const time = (size) => {
    const t = makeGrid({ ...where, size }).tileAt(where.lat, where.lon);
    return planRoute(t, { ...opts, startNear: t.center }).seconds;
  };
  let lo = 2; // in tens of metres
  let hi = maxSize / 10;
  if (time(lo * 10) > budgetSeconds) return null;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (time(mid * 10) <= budgetSeconds) lo = mid;
    else hi = mid - 1;
  }
  return { size: lo * 10, seconds: time(lo * 10) };
}

/**
 * The ground under a tile: its lowest point (inside the tile itself) and its
 * highest point (anywhere the lines reach, margin included), sampled every
 * `step` metres. null when there is no ground data there.
 * @param ground (lat, lon) => metres | null
 */
export function groundOfTile(tile, ground, margin = 0, step = 15) {
  const f = tileFrame(tile);
  const b = f.box;
  const w = b.x1 - b.x0 + 2 * margin;
  const h = b.y1 - b.y0 + 2 * margin;
  const nx = Math.max(2, Math.min(200, Math.ceil(w / step) + 1));
  const ny = Math.max(2, Math.min(200, Math.ceil(h / step) + 1));
  let min = Infinity;
  let max = -Infinity;
  let at = null;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const q = [b.x0 - margin + (w * i) / (nx - 1), b.y0 - margin + (h * j) / (ny - 1)];
      const ll = f.toLL(q[0], q[1]);
      const z = ground(ll.lat, ll.lon);
      if (z == null || !Number.isFinite(z)) continue;
      if (z > max) max = z;
      if (z < min && f.inside(q)) {
        min = z;
        at = ll;
      }
    }
  }
  return at ? { min, max, at } : null;
}

/**
 * Fly the whole route level, `altitude` metres over the lowest ground of the
 * tile. DJI Fly measures heights from the take-off spot, so every waypoint
 * gets (lowest ground + altitude − take-off ground). null without ground data
 * at the take-off spot.
 */
export function levelOverLowest(route, ground, g, takeoff, altitude) {
  const zTake = ground(takeoff.lat, takeoff.lon);
  if (zTake == null || !Number.isFinite(zTake)) return null;
  const top = g.min + altitude; // the flight level, metres above sea
  const alt = Math.round((top - zTake) * 10) / 10;
  let max = g.max;
  const waypoints = route.waypoints.map((w) => {
    const z = ground(w.lat, w.lon);
    if (z != null && z > max) max = z;
    return { ...w, alt, agl: z == null ? null : top - z };
  });
  return {
    ...route,
    waypoints,
    ground: { min: g.min, max, takeoff: zTake, alt, aglMin: top - max, aglMax: altitude },
  };
}

/**
 * Follow the ground: the drone keeps `altitude` metres above the ground under
 * it. DJI Fly flies straight lines between waypoints, so the route is sampled
 * every SAMPLE metres and gets the fewest extra waypoints that keep every
 * sample within DIP below to SLACK above the set height. Elevation data is good
 * to a few metres, so smaller bumps are not chased. Heights are given from
 * the take-off spot, as DJI Fly wants them.
 * @param passSeconds  time each extra (straight-through) waypoint costs
 * null without ground data at the take-off spot.
 */
export function followGround(route, ground, takeoff, altitude, { passSeconds = 0, sample = 10, dip = 1.5, slack = 3 } = {}) {
  const zTake = ground(takeoff.lat, takeoff.lon);
  if (zTake == null || !Number.isFinite(zTake)) return null;
  const wps = route.waypoints;
  // samples along the path; every original waypoint is a corner and stays
  const S = [];
  const zOf = (q, last) => {
    const z = ground(q.lat, q.lon);
    return z == null || !Number.isFinite(z) ? last : z;
  };
  let last = zTake;
  let d = 0;
  S.push({ q: wps[0], d: 0, corner: true, z: (last = zOf(wps[0], last)) });
  for (let k = 1; k < wps.length; k++) {
    const a = wps[k - 1];
    const b = wps[k];
    const L = distanceM(a, b);
    const steps = Math.max(1, Math.ceil(L / sample));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const q = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
      S.push({ q: i === steps ? b : q, d: d + L * t, corner: i === steps, z: (last = zOf(i === steps ? b : q, last)) });
    }
    d += L;
  }
  const need = S.map((x) => x.z - zTake + altitude); // wanted height above take-off
  const chosen = [0];
  let i = 0;
  while (i < S.length - 1) {
    let best = i + 1;
    for (let j = i + 1; j < S.length; j++) {
      let ok = true;
      for (let k = i + 1; k < j && ok; k++) {
        const t = (S[k].d - S[i].d) / (S[j].d - S[i].d || 1);
        const line = need[i] + (need[j] - need[i]) * t;
        if (line < need[k] - dip || line > need[k] + slack) ok = false;
      }
      if (!ok) break;
      best = j;
      if (S[j].corner) break;
    }
    chosen.push(best);
    i = best;
  }
  const alt = (k) => Math.ceil(need[k] * 10 - 1e-9) / 10;
  const waypoints = chosen.map((k) => ({ lat: S[k].q.lat, lon: wrapLon(S[k].q.lon), alt: alt(k), agl: Math.round((alt(k) - (S[k].z - zTake)) * 10) / 10 }));
  // the height above the ground all along, between waypoints too
  let aglMin = Infinity;
  let aglMax = -Infinity;
  for (let c = 1; c < chosen.length; c++) {
    const [i0, i1] = [chosen[c - 1], chosen[c]];
    for (let k = i0; k <= i1; k++) {
      const t = (S[k].d - S[i0].d) / (S[i1].d - S[i0].d || 1);
      const h = alt(i0) + (alt(i1) - alt(i0)) * t - (S[k].z - zTake);
      aglMin = Math.min(aglMin, h);
      aglMax = Math.max(aglMax, h);
    }
  }
  if (chosen.length === 1) aglMin = aglMax = altitude;
  const added = waypoints.length - wps.length;
  const zs = S.map((x) => x.z);
  const alts = waypoints.map((w) => w.alt);
  return {
    ...route,
    waypoints,
    seconds: route.seconds + added * passSeconds,
    ground: {
      follow: true, min: Math.min(...zs), max: Math.max(...zs), takeoff: zTake, added,
      alt: alts[0], altMin: Math.min(...alts), altMax: Math.max(...alts), aglMin, aglMax,
    },
  };
}

/**
 * The same flight the other way round: the finish becomes the start.
 * DJI Fly measures heights from the take-off spot. When the drone takes off
 * at the route's first waypoint (`rebase`), that spot moves to the old
 * finish, so every height is re-measured from the ground there (alt − agl
 * at a waypoint is its ground above the take-off ground). When it takes off
 * somewhere else (where you are now), the heights stay as they are.
 * The path, its length and the coverage are the same; only the order changes.
 */
export function reverseRoute(route, rebase) {
  if (!route || !route.waypoints || route.waypoints.length < 2) return route;
  const wps = route.waypoints.slice().reverse();
  const first = wps[0];
  const shift = rebase && Number.isFinite(first.agl) ? Math.round((first.alt - first.agl) * 10) / 10 : 0;
  const waypoints = shift ? wps.map((w) => ({ ...w, alt: Math.round((w.alt - shift) * 10) / 10 })) : wps;
  const out = { ...route, waypoints, reversed: true };
  if (Array.isArray(route.legKinds)) out.legKinds = route.legKinds.slice().reverse();
  if (rebase && route.takeoff) out.takeoff = { lat: first.lat, lon: first.lon };
  if (shift) {
    const alts = waypoints.map((w) => w.alt);
    const lo = Math.min(...alts);
    const hi = Math.max(...alts);
    if (route.ground) out.ground = { ...route.ground, takeoff: route.ground.takeoff + shift, alt: alts[0], altMin: lo, altMax: hi };
    if (route.stats) out.stats = { ...route.stats, altMin: lo, altMax: hi };
  }
  return out;
}
