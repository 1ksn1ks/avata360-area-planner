import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeCode, decodeCode, recoverNearest, isValidCode, isFullCode, isShortCode, parseCoords, parsePlace, addressTries } from '../src/goto.js';

// made with Google's own library (pip openlocationcode), so these check against the reference
const V = JSON.parse(readFileSync(new URL('./olc_vectors.json', import.meta.url), 'utf8'));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('plus codes: encode and decode match Google’s library', () => {
  for (const [lat, lon, len, code, clat, clon] of V.enc) {
    assert.equal(encodeCode(lat, lon, len), code, `${lat},${lon} len ${len}`);
    const d = decodeCode(code);
    assert.ok(near(d.lat, clat) && near(d.lon, clon), code);
  }
});

test('plus codes: short codes recover like Google’s library', () => {
  for (const [short, lat, lon, full] of V.rec) assert.equal(recoverNearest(short, lat, lon), full, `${short} near ${lat},${lon}`);
});

test('plus codes: the Google Maps example MGR9+QW Dol', () => {
  const full = recoverNearest('MGR9+QW', 45.66, 15.49); // Dol near Krašić
  assert.equal(full, '8FQQMGR9+QW');
  const d = decodeCode(full);
  assert.ok(near(d.lat, 45.6919375) && near(d.lon, 15.5198125));
});

test('plus codes: validity', () => {
  assert.ok(isFullCode('8FQQMGR9+QW'));
  assert.ok(isFullCode('8fqqmgr9+qw'));
  assert.ok(isFullCode('8FQQ0000+'));
  assert.ok(isShortCode('MGR9+QW'));
  assert.ok(!isValidCode('MGR9+Q'));
  assert.ok(!isValidCode('MGR9QW'));
  assert.ok(!isValidCode('8FQQ00R9+QW'));
  assert.ok(!isValidCode('MGRA+QW'));
  assert.ok(!isFullCode('XFQQMGR9+QW')); // past the pole
});

test('coordinates: the ways people paste them', () => {
  const at = (s, lat, lon) => {
    const c = parseCoords(s);
    assert.ok(c, s);
    assert.ok(near(c.lat, lat, 1e-5) && near(c.lon, lon, 1e-5), `${s} → ${c.lat},${c.lon}`);
  };
  at('45.6919375, 15.5198125', 45.6919375, 15.5198125);
  at('45.6919375 15.5198125', 45.6919375, 15.5198125);
  at('  45.69194,15.51981 ', 45.69194, 15.51981);
  at('(45.69194, 15.51981)', 45.69194, 15.51981);
  at('45,69194; 15,51981', 45.69194, 15.51981);
  at('45,69194 15,51981', 45.69194, 15.51981);
  at('45,69194, 15,51981', 45.69194, 15.51981);
  at('-33.8688, 151.2093', -33.8688, 151.2093);
  at('151.2093, -33.8688', -33.8688, 151.2093); // lon first, but only one can be a latitude
  at('45.69194° N, 15.51981° E', 45.69194, 15.51981);
  at('45.69194N 15.51981E', 45.69194, 15.51981);
  at('N 45.69194 E 15.51981', 45.69194, 15.51981);
  at('15.51981 E, 45.69194 N', 45.69194, 15.51981);
  at('33.8688 S 151.2093 E', -33.8688, 151.2093);
  at('45°41\'31.0"N 15°31\'11.3"E', 45 + 41 / 60 + 31 / 3600, 15 + 31 / 60 + 11.3 / 3600);
  at('45°41′31″N, 15°31′11.3″E', 45 + 41 / 60 + 31 / 3600, 15 + 31 / 60 + 11.3 / 3600);
  at('40°42\'46"N 74°00\'21"W', 40 + 42 / 60 + 46 / 3600, -(74 + 21 / 3600));
  at('45°41.5\'N 15°31.2\'E', 45 + 41.5 / 60, 15 + 31.2 / 60);
  at('lat: 45.69, lon: 15.52', 45.69, 15.52);
  for (const bad of ['Dol 2, 10454, Dol', 'Ilica 12, 10', '95, 200', '45.1', '45.1 N 15.2 N', 'Ulica 2 Zagreb 10000', '45°75\'N 15°E'])
    assert.equal(parseCoords(bad), null, bad);
});

test('parsePlace: plus codes, links, addresses', () => {
  assert.deepEqual(parsePlace('MGR9+QW Dol'), { kind: 'short', code: 'MGR9+QW', locality: 'Dol' });
  assert.deepEqual(parsePlace('MGR9+QW'), { kind: 'short', code: 'MGR9+QW', locality: '' });
  assert.deepEqual(parsePlace('MGR9+QW, Dol, Croatia'), { kind: 'short', code: 'MGR9+QW', locality: 'Dol, Croatia' });
  const full = parsePlace('8FQQMGR9+QW');
  assert.equal(full.kind, 'point');
  assert.ok(near(full.lat, 45.6919375) && near(full.lon, 15.5198125));
  assert.deepEqual(parsePlace('Dol 2, 10454, Dol'), { kind: 'address', text: 'Dol 2, 10454, Dol' });

  const pin = parsePlace('https://www.google.com/maps/place/Dol+2,+10454,+Dol/@45.6915,15.5190,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d45.6919375!4d15.5198125');
  assert.equal(pin.kind, 'point');
  assert.ok(near(pin.lat, 45.6919375) && near(pin.lon, 15.5198125)); // the pin, not the view
  const view = parsePlace('https://www.google.com/maps/@45.8150,15.9819,15z');
  assert.ok(view.kind === 'point' && near(view.lat, 45.815) && near(view.lon, 15.9819));
  const q = parsePlace('https://maps.google.com/?q=45.69194,15.51981');
  assert.ok(q.kind === 'point' && near(q.lat, 45.69194));
  assert.deepEqual(parsePlace('https://www.google.com/maps/search/?api=1&query=MGR9%2BQW%20Dol'), { kind: 'short', code: 'MGR9+QW', locality: 'Dol' });
  assert.equal(parsePlace('https://maps.app.goo.gl/abcdEF123').kind, 'error');
  assert.equal(parsePlace('').kind, 'error');
});

test('addressTries drops the most exact part first', () => {
  assert.deepEqual(addressTries('Dol 2, 10454, Dol'), ['Dol 2, 10454, Dol', '10454, Dol', 'Dol']);
  assert.deepEqual(addressTries('Zagreb'), ['Zagreb']);
});
