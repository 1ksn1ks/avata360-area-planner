import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate, logEvent, nextAreaName, checkRing, exportProject, readProject, mergeProjects, areasToGeoJSON, areasToKML, shapesFromText, categoryList, addCategory, renameCategory, deleteCategory, viewAreas, fold, flownFootprints, ringKey } from '../src/project.js';
import { makeGrid } from '../src/grid.js';

// about 150 × 110 m near Zagreb
const RING = [[15.99, 45.82], [15.992, 45.82], [15.992, 45.821], [15.99, 45.821]];

test('a flown tile becomes its own spot and stays after the grid moves', () => {
  const origin = { lat: 45.8, lon: 15.99, size: 200, anchor: 'center', rotation: 0, limit: 0 };
  const g = makeGrid(origin);
  const t = g.tile(0, 0);
  const key = '45.8000000|15.9900000|200|center';
  const s = migrate({ done: { [key]: [t.id] }, grids: { [key]: origin } });
  assert.equal(s.marks.length, 1);
  assert.equal(ringKey(s.marks[0].ring), ringKey(t.corners));
  const id = s.marks[0].id;
  // loading again does not add a second copy, and the spot keeps its id
  const again = migrate(s);
  assert.equal(again.marks.length, 1);
  assert.equal(again.marks[0].id, id);
  // the spot does not depend on the grid still sitting there
  const moved = migrate({ ...s, grid: { ...origin, lat: origin.lat + 0.02 } });
  assert.equal(moved.marks.length, 1);
  assert.equal(ringKey(moved.marks[0].ring), ringKey(t.corners));
});

test('flown tiles stay on the ground when the grid moves', () => {
  const origin = { lat: 45.8, lon: 15.99, size: 200, anchor: 'center', rotation: 0, limit: 0 };
  const g = makeGrid(origin);
  const t = g.tile(0, 0);
  const key = '45.8000000|15.9900000|200|center';
  const moved = '45.8100000|15.9900000|200|center';
  const feet = flownFootprints({ [key]: [t.id] }, { [key]: origin }, moved);
  assert.equal(feet.length, 1);
  assert.equal(feet[0].id, t.id);
  assert.deepEqual(feet[0].corners, t.corners);
  // the grid you are on is drawn by itself, not a second time as a leftover
  assert.equal(flownFootprints({ [key]: [t.id] }, { [key]: origin }, key).length, 0);
  // a moved grid with no saved settings cannot be rebuilt
  assert.equal(flownFootprints({ [key]: [t.id] }, {}, moved).length, 0);
  // turning the grid leaves the same squares behind
  const turned = makeGrid({ ...origin, rotation: 12 });
  const tt = turned.tile(1, 0);
  const turnKey = '45.8000000|15.9900000|200|center|12';
  const stay = flownFootprints({ [turnKey]: [tt.id] }, { [turnKey]: { ...origin, rotation: 12 } }, key);
  assert.equal(stay.length, 1);
  assert.deepEqual(stay[0].corners, tt.corners);
});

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

const A = (name, category, extra = {}) => ({ id: name, name, category, ring: RING, flights: 2, done: [], areaM2: 1000, ...extra });

test('categories: add, rename (and join), delete keeps the areas', () => {
  const s = migrate({ done: {}, areas: [A('Park', 'Parks'), A('Lake', 'parks '), A('School', '')], categories: ['Schools'] });
  assert.deepEqual(categoryList(s), [{ name: 'Parks', count: 1 }, { name: 'Schools', count: 0 }], 'case-blind, trimmed');
  assert.equal(addCategory(s, '  schools '), 'Schools', 'an existing one is found');
  assert.equal(addCategory(s, 'Fields'), 'Fields');
  assert.throws(() => addCategory(s, '   '), /needs a name/);
  s.areas[1].category = 'Parks';
  assert.equal(renameCategory(s, 'Parks', 'Green'), 'Green');
  assert.deepEqual(s.areas.map((a) => a.category), ['Green', 'Green', '']);
  assert.equal(renameCategory(s, 'Green', 'fields'), 'Fields', 'renaming onto another joins them');
  assert.deepEqual(categoryList(s).map((c) => `${c.name}:${c.count}`), ['Fields:2', 'Schools:0']);
  assert.equal(deleteCategory(s, 'Fields'), 2);
  assert.equal(s.areas.length, 3, 'no area deleted');
  assert.deepEqual(categoryList(s).map((c) => c.name), ['Schools']);
});

test('search ignores case and accents; filter by category; sort', () => {
  assert.equal(fold('Čučkovićeva Đurđa'), 'cuckoviceva durda');
  const areas = [
    A('Šalata park', 'Parks', { created: '2026-12-01', areaM2: 500, done: [1, 2] }),
    A('Maksimir', 'Parks', { created: '2026-12-03', areaM2: 3000, done: [1] }),
    A('Old school', 'Schools', { created: '2026-12-02', areaM2: 1000 }),
    A('Area 10', '', { created: '2026-12-04', areaM2: 10 }),
    A('Area 9', '', { created: '2026-12-05', areaM2: 20 }),
  ];
  const names = (o) => viewAreas(areas, o).map((a) => a.name);
  assert.deepEqual(names({ q: 'salata' }), ['Šalata park']);
  assert.deepEqual(names({ q: 'PARK' }), ['Maksimir', 'Šalata park'], 'category matches too');
  assert.deepEqual(names({ q: 'old sch' }), ['Old school'], 'every word must match');
  assert.deepEqual(names({ cat: '' }), ['Area 9', 'Area 10']);
  assert.deepEqual(names({ cat: 'Parks', sort: 'old' }), ['Šalata park', 'Maksimir']);
  assert.deepEqual(names({ cat: '', sort: 'name' }), ['Area 9', 'Area 10'], 'numbers in order');
  assert.deepEqual(names({ sort: 'big' })[0], 'Maksimir');
  assert.deepEqual(names({ sort: 'todo' }).slice(-2), ['Maksimir', 'Šalata park'], 'most flown last');
});

test('categories travel with the shapes: GeoJSON property, KML folders', () => {
  const areas = [A('Park', 'Parks & gardens'), A('Loose', '')];
  const gj = shapesFromText(JSON.stringify(areasToGeoJSON(areas)));
  assert.deepEqual(gj.map((s) => [s.name, s.category]), [['Park', 'Parks & gardens'], ['Loose', '']]);
  const kml = areasToKML(areas);
  assert.match(kml, /<Folder>\s*<name>Parks &amp; gardens<\/name>/);
  const back = shapesFromText(kml);
  assert.deepEqual(back.map((s) => [s.name, s.category]).sort(), [['Loose', ''], ['Park', 'Parks & gardens']]);
  // nested folders: the innermost named one
  const nested = `<kml><Document><name>Doc</name><Folder><name>Zagreb</name><Folder><name>Hills</name>
    <Placemark><name>A</name><Polygon><outerBoundaryIs><LinearRing><coordinates>1,1 2,1 2,2 1,1</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
    </Folder><Placemark><name>B</name><Polygon><outerBoundaryIs><LinearRing><coordinates>1,1 2,1 2,2 1,1</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder></Document></kml>`;
  assert.deepEqual(shapesFromText(nested).map((s) => `${s.name}:${s.category}`), ['A:Hills', 'B:Zagreb']);
});

test('merging joins the category lists', () => {
  const { state } = mergeProjects(migrate({ done: {}, categories: ['Parks'] }), migrate({ done: {}, categories: ['parks', 'Roofs'], areas: [A('X', 'Fields')] }));
  assert.deepEqual(state.categories, ['Fields', 'Parks', 'Roofs']);
});

test('tile colours: only hex colours are kept, and a merge keeps mine and adds theirs', () => {
  const s = migrate({ done: {}, colors: { g1: { a: '#FF0000', b: 'red; x', c: 5 }, g2: { z: 'nope' }, g3: null } });
  assert.deepEqual(s.colors, { g1: { a: '#ff0000' } });
  const mine = migrate({ done: {}, colors: { g1: { a: '#111111' } } });
  const theirs = migrate({ done: {}, colors: { g1: { a: '#222222', b: '#333333' }, g2: { c: '#444444' } } });
  const { state } = mergeProjects(mine, theirs);
  assert.deepEqual(state.colors, { g1: { a: '#111111', b: '#333333' }, g2: { c: '#444444' } });
  assert.deepEqual(readProject(exportProject(mine)).colors, mine.colors, 'colours survive a project file');
});

test('your colours: hex only, no repeats, the newest 6; a merge keeps mine first', () => {
  const s = migrate({ done: {}, myColors: ['#AAAAAA', '#aaaaaa', 'red', '#000001', '#000002', '#000003', '#000004', '#000005', '#000006'] });
  assert.deepEqual(s.myColors, ['#000001', '#000002', '#000003', '#000004', '#000005', '#000006']);
  const mine = migrate({ done: {}, myColors: ['#111111', '#222222'] });
  const theirs = migrate({ done: {}, myColors: ['#222222', '#333333', '#444444', '#555555', '#666666', '#777777'] });
  assert.deepEqual(mergeProjects(mine, theirs).state.myColors, ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666']);
});
