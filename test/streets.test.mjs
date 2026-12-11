import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGrid } from '../src/grid.js';
import { planStreetRoute as planWithDefaults, localFrame, clipSegment, simplify, buildStreetGraph, STREET_DEFAULTS } from '../src/streets.js';

// These tests check the route logic at the heights they were written for
// (15 m streets, 30 m garden lines), not the app's current defaults.
const planStreetRoute = (tile, data, opts = {}, ground) =>
  planWithDefaults(tile, data, { streetHeight: 15, gardenHeight: 30, ...opts }, ground);

const ZG = { lat: 45.7845, lon: 15.9531 };
const tile = makeGrid({ ...ZG, size: 200 }).tile(0, 0);
const F = localFrame(tile);
const road = (cls, ...xy) => ({ props: { class: cls }, coords: xy.map(([x, y]) => { const p = F.toLL(x, y); return [p.lon, p.lat]; }) });
const house = (x0, y0, x1, y1, height, known = true) => ({
  height, known,
  rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(([x, y]) => { const p = F.toLL(x, y); return [p.lon, p.lat]; })],
});
const xyOf = (r) => r.waypoints.map((w) => F.toXY(w.lon, w.lat));

function distToRoute(p, pts) {
  let d = Infinity;
  for (let k = 1; k < pts.length; k++) {
    const [a, b] = [pts[k - 1], pts[k]];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    d = Math.min(d, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  }
  return d;
}

test('clipSegment keeps the inside part', () => {
  const box = { x0: 0, x1: 10, y0: 0, y1: 10 };
  assert.deepEqual(clipSegment([-5, 5], [15, 5], box), [[0, 5], [10, 5]]);
  assert.equal(clipSegment([-5, -5], [-1, 20], box), null);
});

test('simplify drops points on a straight line, keeps corners', () => {
  const s = simplify([[0, 0], [5, 0.2], [10, 0], [10, 10]]);
  assert.deepEqual(s, [[0, 0], [10, 0], [10, 10]]);
});

test('every street in the tile is flown, nothing outside it', () => {
  // a # of streets running past the tile edges (they get clipped at ±100 m)
  const roads = [
    road('minor', [-150, -40], [150, -40]),
    road('minor', [-150, 40], [150, 40]),
    road('minor', [-40, -150], [-40, 150]),
    road('tertiary', [40, -150], [40, 150]),
  ];
  const r = planStreetRoute(tile, { roads, buildings: [] }, {}, null);
  const pts = xyOf(r);
  for (const [x, y] of pts) {
    assert.ok(Math.abs(x) <= tile.widthM / 2 + 0.5 && Math.abs(y) <= 100.5, `outside tile: ${x},${y}`);
  }
  for (let s = -99; s <= 99; s += 3) {
    for (const p of [[s, -40], [s, 40], [-40, s], [40, s]]) assert.ok(distToRoute(p, pts) < 1.6, `street point ${p} not flown`);
  }
  // total street length is 4 x ~200 m = ~800 m; the 8 dead ends at the tile
  // edge pair up by short hops over the corners rather than flying back
  assert.ok(r.streetM >= 795 && r.streetM < 900, `street length ${r.streetM}`);
  assert.ok(r.lengthM < 1250, `route length ${r.lengthM}`);
});

test('a plus sign: no street twice, one hop over a corner, the flight ends next to the start', () => {
  const roads = [road('minor', [-90, 0], [90, 0]), road('minor', [0, -90], [0, 90])];
  const r = planStreetRoute(tile, { roads, buildings: [] }, {}, null);
  // 360 m of street, 4 dead ends: flying an arm back is 180 m, a hop between
  // two arm ends over the corner is 127 m (+ the climb to hop height)
  assert.ok(Math.abs(r.streetM - 360) < 2, `length ${r.streetM}`);
  assert.equal(r.stats.transits, 1);
  const pts = xyOf(r);
  assert.ok(Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 130, 'ends near the start');
});

test('streets that do not touch are joined by a straight hop', () => {
  const roads = [road('minor', [-90, -50], [90, -50]), road('minor', [-90, 50], [90, 50])];
  const r = planStreetRoute(tile, { roads, buildings: [] }, { startNear: F.toLL(-90, -50) }, null);
  assert.equal(r.stats.transits, 1);
  assert.ok(Math.abs(r.streetM - 360) < 2);
  const first = xyOf(r)[0];
  assert.ok(Math.hypot(first[0] + 90, first[1] + 50) < 1, 'starts at the end nearest startNear');
});

test('road classes: paths, motorways and tunnels never; service only when asked', () => {
  const roads = [
    road('path', [-90, 0], [90, 0]),
    road('motorway', [-90, 20], [90, 20]),
    { ...road('minor', [-90, 40], [90, 40]), props: { class: 'minor', brunnel: 'tunnel' } },
    road('service', [-90, -40], [90, -40]),
  ];
  assert.equal(planStreetRoute(tile, { roads, buildings: [] }, {}).waypoints.length, 0);
  assert.ok(planStreetRoute(tile, { roads, buildings: [] }, { serviceRoads: true }).waypoints.length >= 2);
});

test('pedestrian streets only when asked; footways never', () => {
  const ped = { ...road('path', [-90, 0], [90, 0]), props: { class: 'path', subclass: 'pedestrian' } };
  const foot = { ...road('path', [-90, 30], [90, 30]), props: { class: 'path', subclass: 'footway' } };
  assert.equal(planStreetRoute(tile, { roads: [ped, foot], buildings: [] }, {}).waypoints.length, 0);
  const r = planStreetRoute(tile, { roads: [ped, foot], buildings: [] }, { pedestrian: true });
  assert.ok(Math.abs(r.streetM - 180) < 1);
});

test('a side street that stops just short of the main street still joins it', () => {
  const roads = [road('minor', [-90, 0], [90, 0]), road('minor', [0, 1.4], [0, 90])];
  const g = buildStreetGraph(roads, F, STREET_DEFAULTS);
  assert.equal(g.edges.length, 3, 'the side street is joined: the main street splits at it');
  // fly out to one end, back to the junction, up the side street, home
  const r = planStreetRoute(tile, { roads, buildings: [] }, {});
  assert.ok(r.streetM < 361, `street ${r.streetM}`);
});

test('a tall house beside the street lifts the route over it, only there', () => {
  const roads = [road('minor', [-90, 0], [90, 0])];
  const buildings = [
    house(-10, 6, 10, 20, 24), // 24 m block 6 m from the street centreline
    house(50, 6, 60, 14, 5, false), // unknown height: counts as houseHeight (10)
  ];
  const r = planStreetRoute(tile, { roads, buildings }, { houseHeight: 10, clearance: 3, roofDistance: 10 });
  const pts = xyOf(r);
  // the tall block: every point within 10 m of it must be at >= 27 m
  for (let k = 0; k < pts.length; k++) {
    if (Math.abs(pts[k][0]) <= 20) assert.ok(r.waypoints[k].alt >= 27, `alt ${r.waypoints[k].alt} at x=${pts[k][0]}`);
  }
  assert.equal(r.stats.altMax, 27);
  assert.equal(r.stats.altMin, 15);
  assert.equal(r.stats.knownHeights, 1);
  assert.equal(r.stats.raisedBy, 1);
  // the straight line between waypoints never dips under 27 m next to the block
  for (let k = 1; k < pts.length; k++) {
    const [a, b] = [pts[k - 1], pts[k]];
    for (let s = 0; s <= 20; s++) {
      const x = a[0] + ((b[0] - a[0]) * s) / 20;
      const alt = r.waypoints[k - 1].alt + ((r.waypoints[k].alt - r.waypoints[k - 1].alt) * s) / 20;
      if (x >= -19 && x <= 19) assert.ok(alt >= 27 - 1e-9, `dips to ${alt} at x=${x}`);
    }
  }
});

test('terrain: heights follow the ground, relative to the take-off spot', () => {
  const roads = [road('minor', [-90, 0], [90, 0])];
  // ground rises 0.2 m per metre east
  const ground = (lat, lon) => 100 + 0.2 * F.toXY(lon, lat)[0];
  const r = planStreetRoute(tile, { roads, buildings: [] }, { startNear: F.toLL(-90, 0) }, ground);
  const pts = xyOf(r);
  assert.ok(r.stats.terrain);
  assert.ok(Math.abs(r.waypoints[0].alt - 15) < 0.6, `start alt ${r.waypoints[0].alt}`);
  const last = r.waypoints[r.waypoints.length - 1];
  const rise = 0.2 * (pts[pts.length - 1][0] - pts[0][0]);
  assert.ok(Math.abs(last.alt - (15 + rise)) < 0.6, `end alt ${last.alt}, want ${15 + rise}`);
  // take off 160 m further west, 32 m lower: every height is measured from there
  const t = planStreetRoute(tile, { roads, buildings: [] }, { startNear: F.toLL(-90, 0), takeoff: F.toLL(-250, 0) }, ground);
  assert.ok(Math.abs(t.waypoints[0].alt - (15 + 0.2 * 160)) < 0.7, `alt ${t.waypoints[0].alt}`);
});

test('small ground bumps do not add waypoints; the line stays within 1.5 m under the target', () => {
  const roads = [road('minor', [-90, 0], [90, 0])];
  const ground = (lat, lon) => 100 + 0.6 * Math.sin(F.toXY(lon, lat)[0] / 3); // ±0.6 m ripple
  const r = planStreetRoute(tile, { roads, buildings: [] }, { startNear: F.toLL(-90, 0) }, ground);
  assert.ok(r.waypoints.length <= 3, `${r.waypoints.length} waypoints`);
  const pts = xyOf(r);
  const g0 = ground(r.waypoints[0].lat, r.waypoints[0].lon);
  for (let k = 1; k < pts.length; k++) {
    for (let s = 0; s <= 50; s++) {
      const x = pts[k - 1][0] + ((pts[k][0] - pts[k - 1][0]) * s) / 50;
      const alt = r.waypoints[k - 1].alt + ((r.waypoints[k].alt - r.waypoints[k - 1].alt) * s) / 50;
      const above = alt - (ground(...Object.values(F.toLL(x, 0))) - g0);
      assert.ok(above >= 15 - 1.5 - 1e-6 && above <= 15 + 3 + 1.3, `${above.toFixed(2)} m above street at x=${x.toFixed(1)}`);
    }
  }
});

test('house count covers the tile, not every house loaded around it', () => {
  const roads = [road('minor', [-90, 0], [90, 0])];
  const buildings = [house(-10, 6, 10, 20, 8), house(400, 400, 410, 410, 8)];
  const r = planStreetRoute(tile, { roads, buildings }, {});
  assert.equal(r.stats.buildings, 1);
});

test('an empty tile gives an empty route, not an error', () => {
  const r = planStreetRoute(tile, { roads: [], buildings: [] }, {});
  assert.equal(r.waypoints.length, 0);
});

test('match streets: the main street direction becomes the grid rotation', async () => {
  const { streetRotation } = await import('../src/streets.js');
  const turn = (deg) => {
    const a = (deg * Math.PI) / 180;
    return ([x, y]) => [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)];
  };
  // a street grid turned 25° clockwise (plus one odd diagonal street)
  const R = turn(25);
  const roads = [];
  for (const s of [-100, 0, 100]) {
    roads.push(road('minor', R([-150, s]), R([150, s])));
    roads.push(road('minor', R([s, -150]), R([s, 150])));
  }
  roads.push(road('minor', [-60, -60], [60, 60]));
  const rot = streetRotation(roads, tile.center, 400);
  assert.ok(Math.abs(rot - 25) <= 2, `rotation ${rot}`);
  assert.equal(streetRotation([], tile.center), null);
});

test('a turned tile: streets clipped to the turned square, every street flown', () => {
  const g = makeGrid({ ...ZG, size: 200, rotation: 25 });
  const t = g.tile(0, 0);
  const f = localFrame(t);
  const toLL = (q) => { const p = f.toLL(q[0], q[1]); return [p.lon, p.lat]; };
  // a # aligned with the turned tile, running past its edges
  const roads = [[[-150, -40], [150, -40]], [[-150, 40], [150, 40]], [[-40, -150], [-40, 150]], [[40, -150], [40, 150]]]
    .map((l) => ({ props: { class: 'minor' }, coords: l.map(toLL) }));
  const r = planStreetRoute(t, { roads, buildings: [] }, { gardens: false });
  assert.ok(Math.abs(r.streetM - 800) < 3, `street ${r.streetM}`);
  for (const w of r.waypoints) {
    const [x, y] = f.toXY(w.lon, w.lat);
    assert.ok(Math.abs(x) <= 100.5 && Math.abs(y) <= 100.5, `outside: ${x}, ${y}`);
  }
});

test('drawn area: streets and houses only inside the shape', async () => {
  const { areaPlane, areaTile } = await import('../src/grid.js');
  const plane = areaPlane([[F.toLL(0, 0).lon, F.toLL(0, 0).lat]]);
  // a triangle over a # of streets
  const tri = [[-150, -150], [150, -150], [-150, 150]].map(([x, y]) => plane.toXY(F.toLL(x, y).lon, F.toLL(x, y).lat));
  const t = areaTile(plane, tri, 'area:1', 'Area');
  const roads = [road('minor', [-200, -40], [200, -40]), road('minor', [-200, 40], [200, 40]), road('minor', [-40, -200], [-40, 200]), road('minor', [40, -200], [40, 200])];
  const r = planStreetRoute(t, { roads, buildings: [] }, { gardens: false });
  // inside the triangle x + y <= 0: y=-40 from x=-150..40 (190), y=40 from -150..-40 (110), x=-40 from -150..40 (190), x=40 from -150..-40 (110)
  assert.ok(Math.abs(r.streetM - 600) < 3, `street ${r.streetM}`);
  for (const w of r.waypoints) {
    const [x, y] = F.toXY(w.lon, w.lat);
    assert.ok(x + y <= 0.6 && x >= -150.5 && y >= -150.5, `outside: ${x.toFixed(1)}, ${y.toFixed(1)}`);
  }
});
