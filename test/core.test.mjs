import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { makeGrid, nextTile, distanceM, inSquare, M_PER_DEG } from '../src/grid.js';
import { planRoute, ROUTE_DEFAULTS } from '../src/route.js';
import { kmzFromTemplate, inspectTemplate, genericKmz, rewriteWpml } from '../src/wpml.js';

const ZG = { lat: 45.7845, lon: 15.9531 }; // a point near Zagreb

test('start point is the centre of tile 0_0', () => {
  const g = makeGrid({ ...ZG, size: 200 });
  const t = g.tile(0, 0);
  assert.ok(Math.abs(t.center.lat - ZG.lat) < 1e-9);
  assert.ok(Math.abs(t.center.lon - ZG.lon) < 1e-9);
  assert.equal(g.tileAt(ZG.lat, ZG.lon).id, '0_0');
});

test('corner anchor makes the start point the SW corner', () => {
  const g = makeGrid({ ...ZG, size: 200, anchor: 'corner' });
  const t = g.tile(0, 0);
  assert.ok(Math.abs(t.south - ZG.lat) < 1e-9);
  assert.ok(Math.abs(t.west - ZG.lon) < 1e-9);
});

test('tiles are size tall and at least size wide, at most one tile per row wider', () => {
  for (const lat of [0, 30, 45.78, 60, 80]) {
    const g = makeGrid({ lat, lon: 10, size: 250 });
    const t = g.tile(3, 7);
    assert.ok(Math.abs(t.heightM - 250) < 1e-6);
    assert.ok(t.widthM >= 250 - 1e-6, `width ${t.widthM} at ${lat}`);
    const r = g.row(3);
    assert.ok(t.widthM * r.n - 250 * r.n <= 250 + 1e-6);
  }
});

test('rows close around the globe: last column ends where column 0 starts', () => {
  const g = makeGrid({ ...ZG, size: 500 });
  const r = g.row(5);
  const first = g.tile(5, 0);
  const last = g.tile(5, r.n - 1);
  const gap = ((last.east - first.west) % 360 + 360) % 360;
  assert.ok(gap < 1e-9 || Math.abs(gap - 360) < 1e-9);
  assert.equal(g.tile(5, r.n).id, first.id); // wraps
  assert.equal(g.tile(5, -1).id, last.id);
});

test('tileAt finds the tile that contains the point, everywhere', () => {
  const g = makeGrid({ ...ZG, size: 300 });
  for (let k = 0; k < 2000; k++) {
    const lat = -80 + Math.random() * 160;
    const lon = -180 + Math.random() * 360;
    const t = g.tileAt(lat, lon);
    assert.ok(t, `no tile at ${lat},${lon}`);
    assert.ok(lat >= t.south - 1e-9 && lat < t.north + 1e-9);
    const off = ((lon - t.west) % 360 + 360) % 360;
    assert.ok(off < t.east - t.west + 1e-9, `lon ${lon} not in ${t.west}..${t.east}`);
  }
});

test('tilesInBox covers the box, crosses the antimeridian, and refuses huge views', () => {
  const g = makeGrid({ ...ZG, size: 1000 });
  const box = { south: -0.02, north: 0.02, west: 179.98, east: -179.98 };
  const tiles = g.tilesInBox(box);
  assert.ok(tiles.length > 0);
  for (const [lat, lon] of [[0, 179.99], [0, -179.99], [0.015, 180]]) {
    const id = g.tileAt(lat, lon).id;
    assert.ok(tiles.some((t) => t.id === id), `missing tile at ${lat},${lon}`);
  }
  assert.equal(g.tilesInBox({ south: -60, north: 60, west: -180, east: 180 }, 4000), null);
});

test('nextTile grows outward from the start and skips flown tiles', () => {
  const g = makeGrid({ ...ZG, size: 200 });
  const done = new Set();
  const order = [];
  for (let k = 0; k < 9; k++) {
    const t = nextTile(g, done);
    order.push(t);
    done.add(t.id);
  }
  assert.equal(order[0].id, '0_0');
  // the first 9 are the 3x3 block around the start (brick rows may shift a column)
  for (const t of order) assert.ok(distanceM(ZG, t.center) < 200 * 1.6, t.id);
  assert.equal(new Set(order.map((t) => t.id)).size, 9);
});

test('nextTile honours the square limit, then runs out', () => {
  const g = makeGrid({ ...ZG, size: 200 });
  const done = new Set();
  let t;
  let count = 0;
  while ((t = nextTile(g, done, 450))) {
    assert.ok(inSquare(ZG, t.center, 450), t.id);
    done.add(t.id);
    count++;
    assert.ok(count < 100);
  }
  // centres at 0, ±200, ±400 m each way: 5 rows of about 5 tiles
  assert.ok(count >= 20 && count <= 30, `count ${count}`);
});

test('route covers the tile plus margin with the requested spacing', () => {
  const g = makeGrid({ ...ZG, size: 200 });
  const t = g.tile(0, 0);
  const r = planRoute(t, { spacing: 40, margin: 10, direction: 'ew', altitude: 50 });
  // 220 m across at 40 m -> 7 lines -> 14 waypoints
  assert.equal(r.waypoints.length, 14);
  const lats = r.waypoints.map((w) => w.lat);
  assert.ok(Math.abs((Math.max(...lats) - Math.min(...lats)) * M_PER_DEG - 220) < 0.01);
  assert.ok(r.waypoints.every((w) => w.alt === 50));
  // serpentine: consecutive pairs share a latitude
  for (let k = 0; k < r.waypoints.length; k += 2) assert.equal(r.waypoints[k].lat, r.waypoints[k + 1].lat);
  assert.ok(r.lengthM > 7 * 220 && r.lengthM < 7 * 230 + 6 * 40);
});

test('route starts at the corner nearest the take-off spot; crosshatch adds a second pass', () => {
  const g = makeGrid({ ...ZG, size: 200 });
  const t = g.tile(0, 0);
  const ne = { lat: t.north + 0.001, lon: t.east + 0.001 };
  const r = planRoute(t, { startNear: ne, direction: 'ew' });
  const first = r.waypoints[0];
  assert.ok(first.lat > t.center.lat && first.lon > t.center.lon);
  const x = planRoute(t, { startNear: ne, direction: 'ew', crosshatch: true });
  assert.ok(x.waypoints.length > r.waypoints.length);
  assert.ok(x.approachM > 0);
});

// A KMZ shaped like the ones DJI Fly writes (2 waypoints, one with an action).
function fakeDjiFlyKmz() {
  const pm = (k, lon, lat) => `
      <Placemark>
        <Point>
          <coordinates>
            ${lon},${lat}
          </coordinates>
        </Point>
        <wpml:index>${k}</wpml:index>
        <wpml:ellipsoidHeight>30</wpml:ellipsoidHeight>
        <wpml:height>30</wpml:height>
        <wpml:waypointSpeed>5</wpml:waypointSpeed>
        <wpml:useGlobalHeight>1</wpml:useGlobalHeight>
        <wpml:waypointHeadingParam><wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode></wpml:waypointHeadingParam>
        <wpml:actionGroup><wpml:actionGroupId>0</wpml:actionGroupId><wpml:action><wpml:actionActuatorFunc>takePhoto</wpml:actionActuatorFunc></wpml:action></wpml:actionGroup>
      </Placemark>`;
  const doc = (marks) => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:wpml="http://www.dji.com/wpmz/1.0.6">
  <Document>
    <wpml:updateTime>1</wpml:updateTime>
    <wpml:missionConfig>
      <wpml:finishAction>goHome</wpml:finishAction>
      <wpml:droneInfo><wpml:droneEnumValue>999</wpml:droneEnumValue><wpml:droneSubEnumValue>0</wpml:droneSubEnumValue></wpml:droneInfo>
    </wpml:missionConfig>
    <Folder>
      <wpml:waylineCoordinateSysParam><wpml:heightMode>relativeToStartPoint</wpml:heightMode></wpml:waylineCoordinateSysParam>
      <wpml:autoFlightSpeed>5</wpml:autoFlightSpeed>
      <wpml:globalHeight>30</wpml:globalHeight>${marks}
    </Folder>
  </Document>
</kml>
`;
  const marks = pm(0, 15.95, 45.78) + pm(1, 15.951, 45.781);
  return zipSync({
    'wpmz/template.kml': strToU8(doc(marks)),
    'wpmz/waylines.wpml': strToU8(doc(marks)),
    'wpmz/res/cover.jpg': new Uint8Array([1, 2, 3]),
  });
}

test('template KMZ is rewritten with our waypoints and keeps everything else', () => {
  const tpl = fakeDjiFlyKmz();
  const info = inspectTemplate(tpl);
  assert.equal(info.droneEnumValue, '999');
  assert.equal(info.waypointCount, 2);

  const g = makeGrid({ ...ZG, size: 200 });
  const route = planRoute(g.tile(0, 0), { altitude: 70, speed: 9 });
  const out = unzipSync(kmzFromTemplate(tpl, route, 9));
  assert.deepEqual(Object.keys(out).sort(), ['wpmz/res/cover.jpg', 'wpmz/template.kml', 'wpmz/waylines.wpml']);
  assert.deepEqual([...out['wpmz/res/cover.jpg']], [1, 2, 3]);
  for (const name of ['wpmz/template.kml', 'wpmz/waylines.wpml']) {
    const xml = strFromU8(out[name]);
    assert.equal((xml.match(/<Placemark>/g) || []).length, route.waypoints.length);
    assert.ok(!xml.includes('actionGroup'), 'actions stripped');
    assert.ok(xml.includes('<wpml:droneEnumValue>999</wpml:droneEnumValue>'));
    assert.ok(xml.includes('<wpml:globalHeight>70</wpml:globalHeight>'));
    assert.ok(xml.includes('<wpml:autoFlightSpeed>9</wpml:autoFlightSpeed>'));
    const idx = [...xml.matchAll(/<wpml:index>(\d+)<\/wpml:index>/g)].map((m) => Number(m[1]));
    assert.deepEqual(idx, route.waypoints.map((_, k) => k));
    const first = /<coordinates>([\s\S]*?)<\/coordinates>/.exec(xml)[1].trim().split(',').map(Number);
    assert.ok(Math.abs(first[0] - route.waypoints[0].lon) < 1e-7);
    assert.ok(Math.abs(first[1] - route.waypoints[0].lat) < 1e-7);
    assert.ok(/<wpml:height>70<\/wpml:height>/.test(xml));
    assert.ok(!/<wpml:height>30<\/wpml:height>/.test(xml));
    assert.ok(!xml.includes('<wpml:useGlobalHeight>1'), 'each waypoint keeps its own height');
  }
});

test('per-waypoint heights survive the template rewrite', () => {
  const route = {
    waypoints: [{ lat: 45.78, lon: 15.95, alt: 15 }, { lat: 45.781, lon: 15.95, alt: 27.4 }, { lat: 45.782, lon: 15.95, alt: 18 }],
    lengthM: 222, seconds: 60,
  };
  const out = unzipSync(kmzFromTemplate(fakeDjiFlyKmz(), route, 6));
  for (const name of ['wpmz/template.kml', 'wpmz/waylines.wpml']) {
    const xml = strFromU8(out[name]);
    const hs = [...xml.matchAll(/<wpml:height>([^<]+)<\/wpml:height>/g)].map((m) => Number(m[1]));
    assert.deepEqual(hs, [15, 27.4, 18]);
  }
});

test('rewrite refuses a template with no waypoints', () => {
  assert.throws(() => rewriteWpml('<kml><Document></Document></kml>', { waypoints: [] }, 5), /no waypoints/);
});

test('generic KMZ has both files and one placemark per waypoint', () => {
  const g = makeGrid({ ...ZG, size: 150 });
  const route = planRoute(g.tile(2, 3), {});
  const out = unzipSync(genericKmz(route, 8, { enumValue: '' }));
  for (const name of ['wpmz/template.kml', 'wpmz/waylines.wpml']) {
    const xml = strFromU8(out[name]);
    assert.equal((xml.match(/<Placemark>/g) || []).length, route.waypoints.length);
    assert.ok(!xml.includes('droneInfo'));
  }
});

test('template inspection reads how the drone turns at waypoints', () => {
  const route = planRoute(makeGrid({ ...ZG, size: 150 }).tile(2, 3), {});
  assert.match(inspectTemplate(genericKmz(route, 8, { enumValue: '' })).turnMode, /Stop/);
});

test('turned grid: exact squares, seamless, ids round-trip, limit turns with it', async () => {
  const { tileFrame, foldRotation } = await import('../src/grid.js');
  assert.equal(foldRotation(30), 30);
  assert.equal(foldRotation(100), 10);
  assert.equal(foldRotation(-50), 40);
  assert.equal(foldRotation(90), 0);
  const g = makeGrid({ ...ZG, size: 200, rotation: 30 });
  assert.equal(g.cfg.rotation, 30);
  const t = g.tileAt(ZG.lat, ZG.lon);
  assert.equal(t.id, '0_0');
  assert.equal(g.tileById('0_-3').i, -3);
  // corners 200 m apart, right angles
  const c = t.corners.map(([lon, lat]) => ({ lat, lon }));
  for (let k = 0; k < 4; k++) assert.ok(Math.abs(distanceM(c[k], c[(k + 1) % 4]) - 200) < 0.5);
  assert.ok(Math.abs(distanceM(c[0], c[2]) - 200 * Math.SQRT2) < 0.5);
  // the bottom edge runs 30° clockwise from east (bearing 120°)
  const dx = (c[1].lon - c[0].lon) * M_PER_DEG * Math.cos((ZG.lat * Math.PI) / 180);
  const dy = (c[1].lat - c[0].lat) * M_PER_DEG;
  assert.ok(Math.abs((Math.atan2(dx, dy) * 180) / Math.PI - 120) < 0.1);
  // neighbours share corners: seamless
  const e = g.tile(0, 1);
  assert.ok(Math.abs(e.corners[0][0] - t.corners[1][0]) < 1e-9 && Math.abs(e.corners[3][1] - t.corners[2][1]) < 1e-9);
  // every point of the tile frame's box maps back into the same tile
  const f = tileFrame(e);
  for (const [x, y] of [[-99, -99], [99, 99], [0, 0], [-99, 99]]) assert.equal(g.tileAt(f.toLL(x, y).lat, f.toLL(x, y).lon).id, e.id);
  // next tile walks outward and respects the (turned) limit
  const done = new Set();
  for (let n = 0; n < 9; n++) done.add(nextTile(g, done, 300).id);
  assert.equal(nextTile(g, done, 300), null);
  assert.ok(g.tilesInBox({ south: ZG.lat - 0.01, north: ZG.lat + 0.01, west: ZG.lon - 0.01, east: ZG.lon + 0.01 }).length > 20);
});

test('lawnmower lines turn with a turned tile', () => {
  const g = makeGrid({ ...ZG, size: 200, rotation: 20 });
  const r = planRoute(g.tile(0, 0), { margin: 0, spacing: 50, direction: 'ew' });
  const [a, b] = r.waypoints;
  const dx = (b.lon - a.lon) * M_PER_DEG * Math.cos((ZG.lat * Math.PI) / 180);
  const dy = (b.lat - a.lat) * M_PER_DEG;
  const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 180;
  assert.ok(Math.abs(bearing - 110) < 0.2, `bearing ${bearing}`);
  assert.ok(Math.abs(distanceM(a, b) - 200) < 0.5);
});

test('default grid: back-and-forth lines sized for an 8 min battery', async () => {
  const { fitGridSize, planRoute } = await import('../src/route.js');
  // the app defaults in main.js: 40 m, lines 100 m apart, 6 m/s, 10 m overlap, 8 min, 5% kept
  const opts = { altitude: 40, spacing: 100, speed: 6, margin: 10, direction: 'auto', crosshatch: false, turnSeconds: 4 };
  const budget = 0.95 * 8 * 60;
  const fit = fitGridSize({ ...ZG }, opts, budget);
  assert.equal(fit.size, 310);
  assert.ok(fit.seconds <= budget && fit.seconds > budget - 40, JSON.stringify(fit));
  const bigger = makeGrid({ ...ZG, size: 320 }).tileAt(ZG.lat, ZG.lon);
  assert.ok(planRoute(bigger, { ...opts, startNear: bigger.center }).seconds > budget);
  const t = makeGrid({ ...ZG, size: fit.size }).tileAt(ZG.lat, ZG.lon);
  const r = planRoute(t, { ...opts, startNear: t.center });
  assert.equal(r.waypoints.length % 2, 0);
  const bearing = (a, b) => Math.atan2(b.lon - a.lon, b.lat - a.lat);
  const turn = (a, b) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
  // each line runs back the way the previous line went
  const b0 = bearing(r.waypoints[0], r.waypoints[1]);
  const b1 = bearing(r.waypoints[2], r.waypoints[3]);
  assert.ok(turn(b0, b1) > Math.PI - 0.2, `lines should reverse, got ${turn(b0, b1)}`);
});

test('fit to battery, grid pattern: the biggest tile whose lawnmower fits', async () => {
  const { fitGridSize } = await import('../src/route.js');
  const opts = { altitude: 60, spacing: 40, speed: 8, margin: 10 };
  const fit = fitGridSize({ ...ZG }, opts, 15 * 60);
  assert.ok(fit && fit.size % 10 === 0 && fit.seconds <= 900, JSON.stringify(fit));
  const bigger = makeGrid({ ...ZG, size: fit.size + 10 }).tileAt(ZG.lat, ZG.lon);
  assert.ok(planRoute(bigger, { ...opts, startNear: bigger.center }).seconds > 900, 'one step bigger does not fit');
  // crosshatch flies everything twice: smaller tiles; turned grids work too
  assert.ok(fitGridSize({ ...ZG }, { ...opts, crosshatch: true }, 900).size < fit.size);
  assert.ok(Math.abs(fitGridSize({ ...ZG, rotation: 30 }, opts, 900).size - fit.size) <= 20);
  assert.equal(fitGridSize({ ...ZG }, { ...opts, speed: 0.01 }, 60), null);
});

test('drawn area: an L shape, the lawnmower only flies over it (plus the margin)', async () => {
  const { areaPlane, areaTile, tileFrame } = await import('../src/grid.js');
  const { pointInRing } = await import('../src/geom.js');
  // L: 300 x 100 m bar plus a 100 x 200 m leg (local metres around a point in Zagreb)
  const plane = areaPlane([[ZG.lon, ZG.lat]]);
  const ring = [[0, 0], [300, 0], [300, 100], [100, 100], [100, 300], [0, 300]];
  const t = areaTile(plane, ring, 'area:1', 'Area');
  assert.ok(Math.abs(t.areaM2 - 50000) < 1);
  const r = planRoute(t, { spacing: 25, margin: 10, direction: 'ns', altitude: 50 });
  const f = tileFrame(t);
  const grown = [[-10.5, -10.5], [310.5, -10.5], [310.5, 110.5], [110.5, 110.5], [110.5, 310.5], [-10.5, 310.5]];
  for (const w of r.waypoints) {
    const q = f.toXY(w.lon, w.lat);
    assert.ok(pointInRing(q, grown), `waypoint outside the area: ${q.map(Math.round)}`);
  }
  // lines over the bar (x > 100) stop at y = 110, not 310
  const tall = r.waypoints.map((w) => f.toXY(w.lon, w.lat)).filter(([x]) => x > 120);
  assert.ok(tall.length && tall.every(([, y]) => y <= 110.5));
});

test('splitRing: equal-area strips that cover the shape', async () => {
  const { splitRing, ringArea } = await import('../src/geom.js');
  const ring = [[0, 0], [300, 0], [300, 100], [100, 100], [100, 300], [0, 300]];
  const parts = splitRing(ring, 3);
  assert.equal(parts.length, 3);
  const areas = parts.map((q) => Math.abs(ringArea(q)));
  for (const a of areas) assert.ok(Math.abs(a - 50000 / 3) < 50, `area ${a}`);
});

test('grid flies level over the lowest ground, heights given from the take-off spot', async () => {
  const { groundOfTile, levelOverLowest } = await import('../src/route.js');
  const g = makeGrid({ lat: 45.8, lon: 15.99, size: 300, anchor: 'corner' });
  const t = g.tile(0, 0);
  // ground rises 1 m per 10 m going north from 100 m at the tile's south edge
  const ground = (lat) => 100 + ((lat - t.south) * 111320) / 10;
  const gr = groundOfTile(t, ground, 10);
  assert.ok(gr.min >= 100 && gr.min < 101.5, `lowest ${gr.min}`); // sampled every ~15 m
  assert.ok(Math.abs(gr.max - (100 + 32)) < 1, `highest ${gr.max} (tile + 10 m margin)`);
  assert.ok(gr.at.lat - t.south < 15 / 111320);
  const r = planRoute(t, { spacing: 100, margin: 10, direction: 'ew', startNear: gr.at });
  // the route starts at the low (south) side, next to the lowest ground
  assert.ok(r.waypoints[0].lat < t.south + 0.0002);
  const lv = levelOverLowest(r, ground, gr, r.waypoints[0], 60);
  const zStart = ground(r.waypoints[0].lat);
  assert.ok(lv.waypoints.every((w) => w.alt === lv.waypoints[0].alt), 'level flight');
  assert.ok(Math.abs(lv.ground.alt - (gr.min + 60 - zStart)) < 0.11);
  assert.ok(Math.abs(lv.ground.aglMin - (gr.min + 60 - gr.max)) < 1e-9);
  assert.equal(lv.ground.aglMax, 60);
  // the northernmost waypoint is ~31 m up the slope: ~29 m above it
  const north = lv.waypoints.reduce((a, b) => (b.lat > a.lat ? b : a));
  assert.ok(Math.abs(north.agl - 29) < 1.5, `agl ${north.agl}`);
  // no ground at the take-off spot: no levelled route
  assert.equal(levelOverLowest(r, () => null, gr, r.waypoints[0], 60), null);
});

test('grid lines default to 100 m apart, following the ground', () => {
  assert.equal(ROUTE_DEFAULTS.spacing, 100);
  assert.equal(ROUTE_DEFAULTS.groundRef, 'follow');
});

test('grid follows the ground: the set height above it all along, with few extra waypoints', async () => {
  const { followGround } = await import('../src/route.js');
  const g = makeGrid({ lat: 45.8, lon: 15.99, size: 300, anchor: 'corner' });
  const t = g.tile(0, 0);
  const r = planRoute(t, { spacing: 100, margin: 10, direction: 'ew', altitude: 60 });
  // flat ground: nothing to add, every waypoint 60 m up
  const flat = followGround(r, () => 200, r.waypoints[0], 60, { passSeconds: 3 });
  assert.equal(flat.waypoints.length, r.waypoints.length);
  assert.ok(flat.waypoints.every((w) => w.alt === 60 && w.agl === 60));
  assert.equal(flat.seconds, r.seconds);
  // a hill in the middle of the tile, 40 m high, 150 m across
  const c = t.center;
  const hill = (lat, lon) => {
    const dy = (lat - c.lat) * 111320;
    const dx = (lon - c.lon) * 111320 * Math.cos((c.lat * Math.PI) / 180);
    return 100 + 40 * Math.exp(-(dx * dx + dy * dy) / (2 * 50 * 50));
  };
  const f = followGround(r, hill, r.waypoints[0], 60, { passSeconds: 3 });
  assert.ok(f.ground.added > 0 && f.ground.added < 40, `added ${f.ground.added}`);
  assert.equal(f.seconds, r.seconds + 3 * f.ground.added);
  // between waypoints too: every 2 m along the path, 58.5..63 m above the ground
  const zTake = hill(r.waypoints[0].lat, r.waypoints[0].lon);
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 1; k < f.waypoints.length; k++) {
    const a = f.waypoints[k - 1];
    const b = f.waypoints[k];
    const n = Math.ceil(distanceM(a, b) / 2);
    for (let i = 0; i <= n; i++) {
      const s = i / n;
      const lat = a.lat + (b.lat - a.lat) * s;
      const lon = a.lon + (b.lon - a.lon) * s;
      const h = a.alt + (b.alt - a.alt) * s - (hill(lat, lon) - zTake);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  }
  assert.ok(lo > 57.5 && hi < 63.6, `above the ground ${lo.toFixed(1)}..${hi.toFixed(1)} m`);
  assert.ok(f.ground.aglMin >= 58.4 && f.ground.aglMax <= 63.1);
  // the original corners are all kept, in order
  let j = 0;
  for (const w of f.waypoints) if (j < r.waypoints.length && w.lat === r.waypoints[j].lat && w.lon === r.waypoints[j].lon) j++;
  assert.equal(j, r.waypoints.length);
  // heights are from the take-off spot: higher take-off, lower numbers
  const up = followGround(r, hill, c, 60);
  assert.ok(Math.abs(up.waypoints[0].alt - (60 - 40 + (hill(r.waypoints[0].lat, r.waypoints[0].lon) - 100))) < 0.2);
  assert.equal(followGround(r, () => null, c, 60), null);
});

test('reverseRoute: the finish becomes the start; heights re-measured from the new take-off', async () => {
  const { reverseRoute } = await import('../src/route.js');
  // ground rises 0 → 10 → 20 m along the route; 40 m above the ground all along
  const route = {
    waypoints: [
      { lat: 45, lon: 15, alt: 40, agl: 40 },
      { lat: 45.001, lon: 15, alt: 50, agl: 40 },
      { lat: 45.002, lon: 15, alt: 60, agl: 40 },
    ],
    legKinds: ['street', 'garden'],
    takeoff: { lat: 45, lon: 15 },
    stats: { altMin: 40, altMax: 60 },
    lengthM: 222, seconds: 100,
  };
  const r = reverseRoute(route, true);
  assert.deepEqual(r.waypoints.map((w) => w.lat), [45.002, 45.001, 45]);
  assert.deepEqual(r.waypoints.map((w) => w.alt), [40, 30, 20]); // take-off now on the high end
  assert.deepEqual(r.waypoints.map((w) => w.agl), [40, 40, 40]); // same height above the ground
  assert.deepEqual(r.legKinds, ['garden', 'street']);
  assert.deepEqual(r.takeoff, { lat: 45.002, lon: 15 });
  assert.deepEqual([r.stats.altMin, r.stats.altMax], [20, 40]);
  assert.equal(r.lengthM, 222);
  assert.equal(r.seconds, 100);
  assert.equal(route.waypoints[0].lat, 45); // the original is untouched

  // taking off elsewhere (where you are): heights already measured from there
  const k = reverseRoute(route, false);
  assert.deepEqual(k.waypoints.map((w) => w.alt), [60, 50, 40]);
  assert.deepEqual(k.takeoff, { lat: 45, lon: 15 });

  // twice is the original
  const back = reverseRoute(r, true);
  assert.deepEqual(back.waypoints.map((w) => [w.lat, w.alt]), route.waypoints.map((w) => [w.lat, w.alt]));

  // no ground data: heights above take-off, nothing to re-measure
  const flat = { waypoints: [{ lat: 1, lon: 1, alt: 40 }, { lat: 2, lon: 1, alt: 40 }] };
  assert.deepEqual(reverseRoute(flat, true).waypoints.map((w) => w.alt), [40, 40]);
});
