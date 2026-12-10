import test from 'node:test';
import assert from 'node:assert/strict';
import { placeOf, distanceTo, routeSamples, checkRoute, circleRing, inCroatia } from '../src/rules.js';

const pt = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const sq = (lon, lat, d) => ({ type: 'Polygon', coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] });
// a 200 m line going east at 45° N
const route = [{ lat: 45, lon: 16 }, { lat: 45, lon: 16 + 200 / (111320 * Math.cos(Math.PI / 4)) }];
const east = (m) => 16 + m / (111320 * Math.cos(Math.PI / 4));
const north = (m) => 45 + m / 111320;

test('placeOf sorts OpenMapTiles features into kinds', () => {
  assert.equal(placeOf('aerodrome_label', { class: 'international', name: 'X', icao: 'LDZA' }, pt(0, 0)).kind, 'airport');
  assert.equal(placeOf('aerodrome_label', { class: 'other', iata: 'ZZZ' }, pt(0, 0)).kind, 'airport');
  assert.equal(placeOf('aerodrome_label', { class: 'private', name: 'Strip' }, pt(0, 0)).kind, 'airfield');
  assert.equal(placeOf('aerodrome_label', { class: 'military' }, pt(0, 0)).kind, 'military_airfield');
  assert.equal(placeOf('aeroway', { class: 'helipad' }, pt(0, 0)).kind, 'heliport');
  assert.equal(placeOf('aeroway', { class: 'runway' }, pt(0, 0)), null);
  assert.equal(placeOf('landuse', { class: 'military' }, sq(0, 0, 1)).kind, 'military');
  assert.equal(placeOf('landuse', { class: 'residential' }, sq(0, 0, 1)), null);
  assert.equal(placeOf('poi', { class: 'prison' }, pt(0, 0)).kind, 'prison');
  assert.equal(placeOf('park', { class: 'national_park', name: 'NP' }, sq(0, 0, 1)).kind, 'national_park');
  assert.equal(placeOf('park', { class: 'nature_reserve' }, sq(0, 0, 1)).kind, 'protected');
});

test('distanceTo: points, polygons, inside', () => {
  const s = routeSamples(route);
  assert.ok(Math.abs(distanceTo(s, pt(16, north(1000))) - 1000) < 5);
  assert.equal(distanceTo(s, sq(16, 45, 0.001)), 0);
  const d = distanceTo(s, { type: 'Polygon', coordinates: [[[16, north(300)], [east(100), north(300)], [east(100), north(400)], [16, north(400)], [16, north(300)]]] });
  assert.ok(Math.abs(d - 300) < 5, `got ${d}`);
});

test('routeSamples fills long legs', () => {
  const s = routeSamples(route, 40);
  assert.ok(s.length >= 6);
  assert.deepEqual(s[0], route[0]);
});

test('checkRoute: airport near is red, far is amber, very far is nothing', () => {
  const near = checkRoute(route, [{ kind: 'airport', name: 'Big', ref: 'LDZA', geom: pt(16, north(3000)) }]);
  assert.equal(near.level, 'red');
  assert.match(near.items[0].text, /Big \(LDZA\)/);
  assert.equal(checkRoute(route, [{ kind: 'airport', name: 'Big', geom: pt(16, north(10000)) }]).level, 'amber');
  assert.equal(checkRoute(route, [{ kind: 'airport', name: 'Big', geom: pt(16, north(30000)) }]).level, 'clear');
});

test('checkRoute: inside a park; protected nature only warns', () => {
  assert.equal(checkRoute(route, [{ kind: 'national_park', name: 'NP', geom: sq(16, 45, 0.01) }]).level, 'red');
  assert.equal(checkRoute(route, [{ kind: 'protected', name: 'NR', geom: sq(16, 45, 0.01) }]).level, 'amber');
  assert.equal(checkRoute(route, [{ kind: 'protected', name: 'NR', geom: sq(16, north(5000), 0.001) }]).level, 'clear');
});

test('checkRoute: one item per place, worst first', () => {
  const res = checkRoute(route, [
    { kind: 'heliport', name: 'H', geom: pt(16, north(300)) },
    { kind: 'military', name: 'Base', geom: sq(16, 45, 0.001) },
    { kind: 'military', name: 'Base', geom: sq(16, 45.0005, 0.001) }, // the same base, another tile piece
  ]);
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].kind, 'military');
  assert.equal(res.items[1].level, 'amber');
  assert.equal(checkRoute([], []).level, 'clear');
});

test('circleRing is closed and the right size', () => {
  const ring = circleRing(16, 45, 1000);
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  const s = routeSamples([{ lat: 45, lon: 16 }]);
  for (const [lon, lat] of ring) assert.ok(Math.abs(distanceTo(s, pt(lon, lat)) - 1000) < 2);
});

test('inCroatia', () => {
  assert.ok(inCroatia(45.81, 15.98)); // Zagreb
  assert.ok(inCroatia(43.51, 16.44)); // Split
  assert.ok(inCroatia(42.65, 18.09)); // Dubrovnik
  assert.ok(!inCroatia(46.05, 14.51)); // Ljubljana
  assert.ok(!inCroatia(43.86, 18.41)); // Sarajevo
  assert.ok(!inCroatia(48.2, 16.37)); // Vienna
});
