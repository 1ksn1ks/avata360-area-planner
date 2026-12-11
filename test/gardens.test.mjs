import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGrid } from '../src/grid.js';
import { planStreetRoute as planWithDefaults, localFrame } from '../src/streets.js';
import { gardenLines, featureTransform } from '../src/gardens.js';
import { coverage } from '../src/coverage.js';

// These tests check the route logic at the heights they were written for
// (15 m streets, 30 m garden lines), not the app's current defaults.
const planStreetRoute = (tile, data, opts = {}, ground) =>
  planWithDefaults(tile, data, { streetHeight: 15, gardenHeight: 30, ...opts }, ground);

const ZG = { lat: 45.7845, lon: 15.9531 };
const tile = makeGrid({ ...ZG, size: 300 }).tile(0, 0);
const F = localFrame(tile);
const LL = ([x, y]) => { const p = F.toLL(x, y); return [p.lon, p.lat]; };
const road = (...xy) => ({ props: { class: 'minor' }, coords: xy.map(LL) });
const house = (x0, y0, x1, y1, height = 8, known = true) => ({
  height, known, rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(LL)],
});

// Two parallel streets 80 m apart, closed at the ends, a row of houses along
// each street with gardens behind them: the classic block.
function block() {
  const roads = [road([-100, -40], [100, -40]), road([-100, 40], [100, 40]), road([-100, -40], [-100, 40]), road([100, -40], [100, 40])];
  const buildings = [];
  for (let x = -85; x < 85; x += 16) {
    buildings.push(house(x, -33, x + 10, -23)); // fronts face the south street
    buildings.push(house(x, 23, x + 10, 33)); // fronts face the north street
  }
  return { roads, buildings };
}

test('feature transform: exact distance and nearest point', () => {
  const W = 9, H = 5;
  const mask = new Uint8Array(W * H);
  mask[2 * W + 0] = 1; // (0,2)
  mask[2 * W + 8] = 1; // (8,2)
  const { d2, fx } = featureTransform(mask, W, H);
  assert.equal(d2[2 * W + 3], 9);
  assert.equal(fx[2 * W + 3], 0);
  assert.equal(fx[2 * W + 6], 8);
  assert.equal(d2[0 * W + 4], 16 + 4);
});

test('garden line runs down the middle of the block', () => {
  const streets = [[[-100, -40], [100, -40]], [[-100, 40], [100, 40]], [[-100, -40], [-100, 40]], [[100, -40], [100, 40]]];
  const houses = [{ x0: -90, x1: 90, y0: -33, y1: -23 }, { x0: -90, x1: 90, y0: 23, y1: 33 }];
  const lines = gardenLines(streets, houses, { x0: -130, x1: 130, y0: -70, y1: 70 });
  assert.equal(lines.length, 1);
  const L = lines[0];
  for (const [, y] of L) assert.ok(Math.abs(y) <= 2.5, `y=${y}`);
  const xs = L.map((q) => q[0]);
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 90, 'long spine');
});

test('garden line on a diagonal block stays one line (staircase cells are not junctions)', () => {
  // the same block turned 30°
  const a = Math.PI / 6;
  const R = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const streets = [[[-100, -40], [100, -40]], [[-100, 40], [100, 40]], [[-100, -40], [-100, 40]], [[100, -40], [100, 40]]].map((s) => s.map(R));
  const houses = [[-60, -20], [0, -20], [60, -20], [-60, 20], [0, 20], [60, 20]].map(R).map(([x, y]) => ({ x0: x - 5, x1: x + 5, y0: y - 5, y1: y + 5 }));
  const lines = gardenLines(streets, houses, { x0: -150, x1: 150, y0: -120, y1: 120 });
  assert.equal(lines.length, 1);
  const L = lines[0];
  const len = L.slice(1).reduce((s, q, k) => s + Math.hypot(q[0] - L[k][0], q[1] - L[k][1]), 0);
  assert.ok(len >= 90, `length ${len}`);
  for (const [x, y] of L) assert.ok(Math.abs(-x * Math.sin(a) + y * Math.cos(a)) <= 3, 'on the block middle');
});

test('no garden line across empty fields (no houses near)', () => {
  const streets = [[[-100, -40], [100, -40]], [[-100, 40], [100, 40]]];
  assert.equal(gardenLines(streets, [], { x0: -130, x1: 130, y0: -70, y1: 70 }).length, 0);
});

test('coverage: a street only sees the fronts; a party wall is not counted', () => {
  // two attached houses, street in front (south), nothing behind
  const houses = [
    { rings: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]], height: 8, inTile: true },
    { rings: [[[10, 0], [20, 0], [20, 10], [10, 10], [10, 0]]], height: 8, inTile: true },
  ];
  const views = [];
  for (let x = -40; x <= 60; x += 5) views.push({ x, y: -12, h: 15 });
  const c = coverage(houses, views);
  // per house: south wall (10 m) seen; the outer side wall (10 m) seen at a slant
  // from the street ends; north (10 m) never; the shared wall is not counted
  for (const h of c.perHouse) {
    assert.ok(Math.abs(h.wall - 30) < 0.01, `wall ${h.wall}`);
    assert.ok(h.frac > 0.3 && h.frac < 0.7, `frac ${h.frac}`);
    assert.ok(h.roof);
  }
});

test('one flight: streets + garden line, and it covers the backs too', () => {
  const data = block();
  const without = planStreetRoute(tile, data, { gardens: false });
  const withG = planStreetRoute(tile, data, { gardens: true });
  assert.equal(without.stats.gardenLines, 0);
  assert.ok(withG.stats.gardenLines >= 1);
  assert.ok(withG.gardenM > 80, `garden ${withG.gardenM}`);
  // garden waypoints sit at the garden height, street ones at the street height
  assert.ok(withG.waypoints.some((w) => w.alt === 30));
  assert.ok(withG.waypoints.some((w) => w.alt === 15));
  // the backs: coverage goes up a lot
  assert.ok(without.cover.score < 0.7, `streets only ${without.cover.score}`);
  assert.ok(withG.cover.score > 0.85, `streets + gardens ${withG.cover.score}`);
  assert.ok(withG.cover.good > without.cover.good);
});

test('hill: the flight starts at the lowest street point, so no height is below take-off', () => {
  const data = block();
  const ground = (lat, lon) => 200 + 0.15 * F.toXY(lon, lat)[1]; // rises to the north
  const r = planStreetRoute(tile, data, { startNear: F.toLL(0, 40) }, ground);
  const start = F.toXY(r.waypoints[0].lon, r.waypoints[0].lat);
  assert.ok(start[1] < -39, `start y=${start[1]} should be on the low (south) street`);
  assert.ok(r.stats.altMin >= 14.4, `lowest height ${r.stats.altMin}`);
  // above the ground under the drone: 15 on streets, 30 over gardens
  assert.ok(r.stats.aglMin >= 13.5 && r.stats.aglMin <= 15.6, `agl min ${r.stats.aglMin}`);
  assert.ok(r.stats.aglMax >= 29 && r.stats.aglMax <= 33.6, `agl max ${r.stats.aglMax}`);
});

test('battery budget: garden lines are left out, shortest first, until the flight fits', () => {
  // three blocks side by side: three garden lines
  const roads = [];
  for (const y of [-120, -40, 40, 120]) roads.push(road([-100, y], [100, y]));
  roads.push(road([-100, -120], [-100, 120]), road([100, -120], [100, 120]));
  const buildings = [];
  for (const y0 of [-120, -40, 40]) {
    for (let x = -85; x < 85; x += 16) {
      buildings.push(house(x, y0 + 7, x + 10, y0 + 17));
      buildings.push(house(x, y0 + 63, x + 10, y0 + 73));
    }
  }
  const data = { roads, buildings };
  const full = planStreetRoute(tile, data, {});
  assert.ok(full.stats.gardenLines >= 3, `garden lines ${full.stats.gardenLines}`);
  assert.equal(planStreetRoute(tile, data, { budgetSeconds: full.seconds + 1 }).dropped, null, 'fits: nothing left out');
  const budget = full.seconds - 30;
  const fit = planStreetRoute(tile, data, { budgetSeconds: budget });
  assert.ok(fit.seconds <= budget, `${fit.seconds} > ${budget}`);
  assert.ok(fit.dropped.lines >= 1 && fit.dropped.lines < full.stats.gardenLines, `dropped ${fit.dropped.lines}`);
  assert.ok(fit.streetM >= full.streetM - 1, 'every street is still flown');
  assert.ok(fit.cover.score < full.cover.score && fit.cover.score > 0.6);
});
