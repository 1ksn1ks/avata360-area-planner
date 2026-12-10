import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate, logEvent, nextAreaName, checkRing, exportProject, readProject, mergeProjects, areasToGeoJSON, areasToKML, shapesFromText } from '../src/project.js';

// about 150 × 110 m near Zagreb
const RING = [[15.99, 45.82], [15.992, 45.82], [15.992, 45.821], [15.99, 45.821]];

test('old saved data: the single drawn area becomes the first saved area', () => {
  const s = migrate({ done: { k: ['0,0'] }, area: { ring: RING, flights: 2, done: [1], areaM2: 17000 } });
  assert.equal(s.area, undefined);
  assert.equal(s.areas.length, 1);
  assert.equal(s.areas[0].name, 'Area 1');
  assert.deepEqual(s.areas[0].done, [1]);
  assert.equal(s.activeArea, s.areas[0].id);
  assert.deepEqual(s.history, []);
  assert.deepEqual(s.trash, []);
  // and running it again changes nothing
  assert.deepEqual(migrate(s), s);
});

test('history keeps the newest entries; area names do not repeat', () => {
  const s = migrate({ done: {} });
  for (let k = 0; k < 2100; k++) logEvent(s, 'x', `event ${k}`);
  assert.equal(s.history.length, 2000);
  assert.equal(s.history[1999].text, 'event 2099');
  s.areas.push({ name: 'Area 1' });
  s.trash.push({ name: 'Area 2' });
  assert.equal(nextAreaName(s), 'Area 3');
});

test('outlines are checked before they are saved', () => {
  const { ring, areaM2 } = checkRing([...RING, RING[0]]);
  assert.equal(ring.length, 4, 'closing point dropped');
  assert.ok(areaM2 > 15000 && areaM2 < 20000, `area ${areaM2}`);
  assert.throws(() => checkRing(RING.slice(0, 2)), /at least 3/);
  assert.throws(() => checkRing([RING[0], RING[2], RING[1], RING[3]]), /crosses itself/);
  assert.throws(() => checkRing([[15.99, 45.82], [15.9901, 45.82], [15.9901, 45.8201]]), /too small/);
  assert.throws(() => checkRing([[15.99, 95], [16, 45], [16, 46]]), /not valid/);
});

test('project file round trip leaves the DJI template on the device', () => {
  const s = migrate({ done: { g: ['1,1'] }, template: { name: 'x.kmz', b64: 'AAAA' }, selected: 'area:1', projectName: 'Sljeme' });
  const file = JSON.parse(JSON.stringify(exportProject(s)));
  assert.equal(file.app, 'avata-tiles');
  assert.equal(file.name, 'Sljeme');
  assert.equal(file.data.template, undefined);
  assert.deepEqual(readProject(file).done, { g: ['1,1'] });
  // an old "Save progress" file still opens
  assert.deepEqual(readProject({ done: { g: [] }, area: { ring: RING, flights: 1, done: [] } }).areas.length, 1);
  assert.throws(() => readProject({ hello: 1 }), /Not an Avata Tiles project/);
  assert.throws(() => readProject({ app: 'avata-tiles', format: 99, data: {} }), /newer version/);
});

test('merging loses nothing of mine and adds theirs', () => {
  const t0 = '2026-12-01T10:00:00.000Z';
  const t1 = '2026-12-05T10:00:00.000Z';
  const shared = { id: 'A', name: 'Park', ring: RING, flights: 3, done: [1], areaM2: 1, created: t0, updated: t0 };
  const mine = migrate({
    done: { g1: ['0,0', '0,1'] },
    areas: [shared, { id: 'M', name: 'Mine', ring: RING, flights: 1, done: [], created: t0, updated: t0 }],
    trash: [{ id: 'D', name: 'Gone', ring: RING, deleted: t1 }],
    history: [{ id: 'h1', t: t0, kind: 'x', text: 'mine' }],
    route: { speed: 6 },
  });
  const theirs = migrate({
    done: { g1: ['0,1', '1,1'], g2: ['5,5'] },
    areas: [{ ...shared, done: [2], updated: t1 }, { id: 'T', name: 'Theirs', ring: RING, flights: 2, done: [2] }, { id: 'D', name: 'Gone', ring: RING }],
    history: [{ id: 'h2', t: t1, kind: 'x', text: 'theirs' }, { id: 'h1', t: t0, kind: 'x', text: 'mine' }],
    route: { speed: 12 },
  });
  const { state: out, added, flownAdded } = mergeProjects(mine, theirs);
  assert.deepEqual(out.done.g1, ['0,0', '0,1', '1,1']);
  assert.deepEqual(out.done.g2, ['5,5']);
  assert.equal(flownAdded, 2);
  assert.equal(added, 1, 'only T is new; D stays deleted');
  assert.deepEqual(out.areas.map((a) => a.id).sort(), ['A', 'M', 'T']);
  assert.deepEqual(out.areas.find((a) => a.id === 'A').done, [1, 2], 'same split: flown flights joined');
  assert.deepEqual(out.history.map((e) => e.id), ['h1', 'h2']);
  assert.equal(out.route.speed, 6, 'my settings stay');
  // mine is not changed in place
  assert.deepEqual(mine.done.g1, ['0,0', '0,1']);
});

test('areas go out as GeoJSON and KML and come back in', () => {
  const areas = [{ id: 'A', name: 'Park & "pond"', ring: RING, flights: 2, done: [1], areaM2: 17000 }];
  const gj = areasToGeoJSON(areas);
  assert.equal(gj.features[0].geometry.coordinates[0].length, 5, 'closed ring');
  const back = shapesFromText(JSON.stringify(gj));
  assert.equal(back[0].name, 'Park & "pond"');
  assert.deepEqual(checkRing(back[0].ring).ring, RING);
  const kml = areasToKML(areas, 'Test');
  assert.match(kml, /Park &amp; &quot;pond&quot;/);
  const k = shapesFromText(kml);
  assert.equal(k[0].name, 'Park & "pond"');
  assert.deepEqual(checkRing(k[0].ring).ring, RING);
});

test('shapes from other apps: multipolygons, bare geometry, KML with CDATA names and holes', () => {
  const mp = shapesFromText(JSON.stringify({ type: 'MultiPolygon', coordinates: [[[...RING, RING[0]]], [[...RING, RING[0]]]] }), 'field');
  assert.deepEqual(mp.map((s) => s.name), ['field 1', 'field 2']);
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
    <Placemark><name><![CDATA[Vineyard]]></name><Polygon>
      <outerBoundaryIs><LinearRing><coordinates>
        15.99,45.82,0 15.992,45.82,0 15.992,45.821,0 15.99,45.821,0 15.99,45.82,0
      </coordinates></LinearRing></outerBoundaryIs>
      <innerBoundaryIs><LinearRing><coordinates>15.9905,45.8202 15.9906,45.8202 15.9906,45.8203</coordinates></LinearRing></innerBoundaryIs>
    </Polygon></Placemark>
    <Placemark><name>A pin</name><Point><coordinates>15.99,45.82</coordinates></Point></Placemark>
  </Document></kml>`;
  const k = shapesFromText(kml);
  assert.equal(k.length, 1);
  assert.equal(k[0].name, 'Vineyard');
  assert.equal(k[0].ring.length, 5);
  assert.throws(() => shapesFromText('hello'), /Not a GeoJSON or KML/);
  assert.throws(() => shapesFromText('{"type":"FeatureCollection","features":[]}'), /No polygons/);
});
