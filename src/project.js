// Saved data: drawn areas (kept, named, restorable), the history of what was
// done, project files to share, and shapes in and out as GeoJSON / KML.
// No DOM here, so it runs in Node tests too.
import { areaPlane } from './grid.js';
import { ringArea, ringSelfCrosses } from './geom.js';

export const PROJECT_FORMAT = 1;
const HISTORY_MAX = 2000;

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const now = () => new Date().toISOString();

/**
 * Bring saved data of any age to the current shape: the single drawn area of
 * older versions becomes the first saved area; history and trash start empty.
 */
export function migrate(s) {
  const out = { ...s };
  if (!Array.isArray(out.areas)) out.areas = [];
  if (out.area && Array.isArray(out.area.ring)) {
    const a = { id: newId(), name: 'Area 1', created: now(), ...out.area };
    a.updated = a.updated || a.created;
    out.areas = [...out.areas, a];
    out.activeArea = a.id;
  }
  delete out.area;
  if (!Array.isArray(out.trash)) out.trash = [];
  if (!Array.isArray(out.history)) out.history = [];
  if (!out.grids || typeof out.grids !== 'object') out.grids = {};
  if (out.activeArea && !out.areas.some((a) => a.id === out.activeArea)) out.activeArea = null;
  return out;
}

/** Add an entry to the history (newest last), trimmed to the last HISTORY_MAX. */
export function logEvent(state, kind, text, data = null) {
  const e = { id: newId(), t: now(), kind, text };
  if (data) e.data = data;
  state.history.push(e);
  if (state.history.length > HISTORY_MAX) state.history.splice(0, state.history.length - HISTORY_MAX);
  return e;
}

/** A name not yet used by a saved area: "Area 3". */
export function nextAreaName(state) {
  const used = new Set([...state.areas, ...state.trash].map((a) => a.name));
  for (let k = state.areas.length + 1; ; k++) if (!used.has(`Area ${k}`)) return `Area ${k}`;
}

/**
 * Check an outline before saving it. Returns { ring, areaM2 } or throws with a
 * reason a person can act on. Drops a repeated closing point.
 */
export function checkRing(ring) {
  let r = ring.map(([lon, lat]) => [Number(lon), Number(lat)]);
  if (r.some(([lon, lat]) => !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 85)) throw new Error('The outline has points that are not valid map positions.');
  if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
  if (r.length < 3) throw new Error('An area needs at least 3 points.');
  // keep it continuous across the antimeridian
  for (let k = 1; k < r.length; k++) {
    while (r[k][0] - r[k - 1][0] > 180) r[k][0] -= 360;
    while (r[k][0] - r[k - 1][0] < -180) r[k][0] += 360;
  }
  const plane = areaPlane(r);
  const xy = r.map(([lon, lat]) => plane.toXY(lon, lat));
  if (ringSelfCrosses(xy)) throw new Error('The outline crosses itself.');
  const areaM2 = Math.abs(ringArea(xy));
  if (areaM2 < 400) throw new Error('That area is too small to plan.');
  return { ring: r, areaM2 };
}

// ---------- project files ----------

/** Everything worth sharing, as a plain object. The DJI Fly template stays on this device. */
export function exportProject(state, name) {
  const { template, view, selected, ...data } = state;
  return { app: 'avata-tiles', format: PROJECT_FORMAT, name: name || state.projectName || 'Avata Tiles project', exported: now(), data };
}

/** The saved data inside a project file, or an old progress file. Throws when it is neither. */
export function readProject(obj) {
  if (obj && obj.app === 'avata-tiles' && obj.data && typeof obj.data === 'object') {
    if (obj.format > PROJECT_FORMAT) throw new Error('This project file comes from a newer version of Avata Tiles.');
    return migrate(obj.data);
  }
  // an old "Save progress" file was the saved state itself
  if (obj && typeof obj === 'object' && typeof obj.done === 'object') return migrate(obj);
  throw new Error('Not an Avata Tiles project file.');
}

const sortedUnion = (a = [], b = []) => [...new Set([...a, ...b])].sort((x, y) => (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))));

/**
 * Merge someone else's project into mine. Nothing of mine is lost:
 * - flown tiles: the union, per grid;
 * - areas: theirs are added; an area we both have (same id) keeps the newer
 *   outline, and its flown flights are the union while the split matches;
 * - history and trash: the union, by id;
 * - my settings, grid and selection stay.
 * Returns { state, added, updated, flownAdded }.
 */
export function mergeProjects(mine, theirs) {
  const out = migrate(JSON.parse(JSON.stringify(mine)));
  const th = migrate(JSON.parse(JSON.stringify(theirs)));
  let flownAdded = 0;
  for (const [key, ids] of Object.entries(th.done || {})) {
    const before = (out.done[key] || []).length;
    out.done[key] = sortedUnion(out.done[key], ids);
    flownAdded += out.done[key].length - before;
  }
  for (const [key, g] of Object.entries(th.grids || {})) if (!out.grids[key]) out.grids[key] = g;
  let added = 0;
  let updated = 0;
  const byId = new Map(out.areas.map((a) => [a.id, a]));
  const trashed = new Set(out.trash.map((a) => a.id));
  for (const a of th.areas) {
    const m = byId.get(a.id);
    if (!m) {
      if (trashed.has(a.id)) continue; // I deleted it; it stays in my trash
      out.areas.push(a);
      byId.set(a.id, a);
      added++;
      continue;
    }
    const newer = (a.updated || '') > (m.updated || '') ? a : m;
    const sameSplit = JSON.stringify(a.ring) === JSON.stringify(m.ring) && a.flights === m.flights;
    const done = sameSplit ? sortedUnion(m.done, a.done) : newer.done;
    if (newer === a || done.length !== (m.done || []).length) updated++;
    Object.assign(m, { ...newer, done });
  }
  const trashIds = new Set(out.trash.map((a) => a.id));
  for (const a of th.trash) if (!trashIds.has(a.id) && !byId.has(a.id)) out.trash.push(a);
  const seen = new Set(out.history.map((e) => e.id));
  out.history = [...out.history, ...th.history.filter((e) => !seen.has(e.id))].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0)).slice(-HISTORY_MAX);
  if (!out.grid && th.grid) out.grid = th.grid;
  return { state: out, added, updated, flownAdded };
}

// ---------- shapes: GeoJSON and KML ----------

const closed = (ring) => [...ring, ring[0]];

/** The saved areas as GeoJSON polygons, plus extra features (e.g. flown tiles). */
export function areasToGeoJSON(areas, extra = []) {
  return {
    type: 'FeatureCollection',
    features: [
      ...areas.map((a) => ({
        type: 'Feature',
        properties: { kind: 'area', id: a.id, name: a.name, areaM2: Math.round(a.areaM2 || 0), flights: a.flights || 0, flown: (a.done || []).length, created: a.created, updated: a.updated },
        geometry: { type: 'Polygon', coordinates: [closed(a.ring)] },
      })),
      ...extra,
    ],
  };
}

const unxml = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (m, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e]));
const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

/** The saved areas as KML (Google Earth, QGIS, most map apps). */
export function areasToKML(areas, name = 'Avata Tiles areas') {
  const marks = areas.map((a) => `    <Placemark>
      <name>${xml(a.name)}</name>
      <description>${xml(`${((a.areaM2 || 0) / 1e4).toFixed(1)} ha, ${(a.done || []).length} of ${a.flights || 0} flights flown`)}</description>
      <styleUrl>#area</styleUrl>
      <Polygon><outerBoundaryIs><LinearRing><coordinates>${closed(a.ring).map(([lon, lat]) => `${lon},${lat},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon>
    </Placemark>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${xml(name)}</name>
    <Style id="area"><LineStyle><color>ffff7cb4</color><width>2</width></LineStyle><PolyStyle><color>33ff7cb4</color></PolyStyle></Style>
${marks}
  </Document>
</kml>
`;
}

/**
 * Outlines from a GeoJSON or KML file: [{ name, ring }]. Only the outer
 * boundary of each polygon is used (holes are ignored).
 */
export function shapesFromText(text, fallbackName = 'Imported') {
  const t = text.trim();
  const out = [];
  if (t.startsWith('{')) {
    const gj = JSON.parse(t);
    const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ type: 'Feature', properties: {}, geometry: gj }];
    for (const f of feats) {
      const g = f && f.geometry;
      if (!g) continue;
      const name = (f.properties && (f.properties.name || f.properties.Name || f.properties.title)) || null;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      polys.forEach((p, k) => {
        if (p && p[0]) out.push({ name: name ? (polys.length > 1 ? `${name} ${k + 1}` : name) : null, ring: p[0].map((c) => [c[0], c[1]]) });
      });
    }
  } else if (/<kml[\s>]/i.test(t)) {
    const marks = t.match(/<Placemark[\s>][\s\S]*?<\/Placemark>/gi) || [];
    for (const m of marks) {
      const nm = m.match(/<name>([\s\S]*?)<\/name>/i);
      const cdata = nm && /<!\[CDATA\[/.test(nm[1]);
      const raw = nm ? nm[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : null;
      const name = raw && !cdata ? unxml(raw) : raw;
      const bounds = m.match(/<outerBoundaryIs>[\s\S]*?<\/outerBoundaryIs>/gi) || [];
      bounds.forEach((b, k) => {
        const c = b.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
        if (!c) return;
        const ring = c[1].trim().split(/\s+/).map((p) => p.split(',').map(Number)).filter((p) => p.length >= 2).map((p) => [p[0], p[1]]);
        out.push({ name: name ? (bounds.length > 1 ? `${name} ${k + 1}` : name) : null, ring });
      });
    }
  } else {
    throw new Error('Not a GeoJSON or KML file.');
  }
  if (!out.length) throw new Error('No polygons found in that file.');
  return out.map((s, k) => ({ ...s, name: s.name || (out.length > 1 ? `${fallbackName} ${k + 1}` : fallbackName) }));
}
