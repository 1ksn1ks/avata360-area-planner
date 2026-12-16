// Saved data: drawn areas (kept, named, restorable), the history of what was
// done, project files to share, and shapes in and out as GeoJSON / KML.
// No DOM here, so it runs in Node tests too.
import { areaPlane, makeGrid } from './grid.js';
import { ringArea, ringSelfCrosses } from './geom.js';

/** A flown spot's outline, stable enough that the same square is stored once. */
export const ringKey = (ring) => ring.map(([lon, lat]) => `${Number(lon).toFixed(5)},${Number(lat).toFixed(5)}`).join(';');

/**
 * Flown spots, each its own polygon: hex-free records with a ring of at least
 * 3 points. The same outline is kept once, the first copy wins.
 */
export function cleanMarks(list) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(list)) return out;
  for (const m of list) {
    if (!m || !Array.isArray(m.ring) || m.ring.length < 3) continue;
    const ring = m.ring.map(([lon, lat]) => [Number(lon), Number(lat)]).filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90);
    if (ring.length < 3) continue;
    const k = ringKey(ring);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ id: typeof m.id === 'string' && m.id ? m.id : newId(), ring, label: typeof m.label === 'string' ? m.label : '', created: m.created || now() });
  }
  return out;
}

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
  out.colors = cleanColors(out.colors);
  out.myColors = cleanMyColors(out.myColors);
  out.reversed = cleanReversed(out.reversed);
  out.categories = uniqueNames([...(Array.isArray(out.categories) ? out.categories : []), ...out.areas.map((a) => a.category)]);
  if (out.activeArea && !out.areas.some((a) => a.id === out.activeArea)) out.activeArea = null;
  // flown tiles are their own spots, like a drawn area: the polygon is the record,
  // so it stays where it was marked after the grid moves. Old per-grid lists are folded in.
  const fromGrids = flownFootprints(out.done, out.grids, null).map((f) => ({
    ring: f.corners.map(([lon, lat]) => [Number(lon), Number(lat)]),
    label: f.label,
  }));
  out.marks = cleanMarks([...(Array.isArray(out.marks) ? out.marks : []), ...fromGrids]);
  return out;
}

/** Flights flown the other way round (start and finish swapped): flight key -> true. */
export function cleanReversed(r) {
  const out = {};
  if (!r || typeof r !== 'object') return out;
  for (const [key, on] of Object.entries(r)) if (on === true && typeof key === 'string' && key.length < 300) out[key] = true;
  return out;
}

/**
 * Tile colours, gridKey -> { tileId: '#rrggbb' }: only plain hex colours are
 * kept (they go straight into the map style), and empty grids are dropped.
 */
export function cleanColors(c) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  for (const [key, cols] of Object.entries(c)) {
    if (!cols || typeof cols !== 'object') continue;
    const keep = {};
    for (const [id, col] of Object.entries(cols)) if (typeof col === 'string' && /^#[0-9a-f]{6}$/i.test(col)) keep[id] = col.toLowerCase();
    if (Object.keys(keep).length) out[key] = keep;
  }
  return out;
}

/** Custom tile colours kept as swatches: hex only, no repeats, at most MY_COLORS_MAX (the newest). */
export const MY_COLORS_MAX = 6;
export function cleanMyColors(list) {
  if (!Array.isArray(list)) return [];
  const out = [...new Set(list.filter((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).map((c) => c.toLowerCase()))];
  return out.slice(-MY_COLORS_MAX);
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
 * Flown tiles of every saved grid except `exceptKey`, as polygons on the ground.
 * Moving, turning or resizing the grid changes its key; these stay where they
 * were marked. A grid with no saved settings cannot be rebuilt and is skipped.
 * @returns {{ key, id, label, corners, center, size }[]}
 */
export function flownFootprints(done, grids, exceptKey = null) {
  const out = [];
  if (!done || typeof done !== 'object') return out;
  for (const [key, ids] of Object.entries(done)) {
    if (key === exceptKey || !Array.isArray(ids) || !ids.length) continue;
    const cfg = grids && grids[key];
    if (!cfg) continue;
    let g;
    try {
      g = makeGrid(cfg);
    } catch {
      continue;
    }
    for (const id of ids) {
      const t = g.tileById(id);
      if (!t || !t.corners) continue;
      out.push({ key, id, label: t.label, corners: t.corners, center: t.center, size: cfg.size });
    }
  }
  return out;
}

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
  // flown spots are their own shapes: keep every outline, mine and theirs
  out.marks = cleanMarks([...(out.marks || []), ...(th.marks || [])]);
  // tile colours: theirs fill in tiles I have not coloured; mine stay
  for (const [key, cols] of Object.entries(th.colors)) out.colors[key] = { ...cols, ...(out.colors[key] || {}) };
  // their swapped flights are added; mine stay as they are
  out.reversed = { ...th.reversed, ...out.reversed };
  // their custom colours join mine while there is room (mine first)
  for (const c of th.myColors) if (out.myColors.length < MY_COLORS_MAX && !out.myColors.includes(c)) out.myColors.push(c);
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
  out.categories = uniqueNames([...out.categories, ...th.categories, ...out.areas.map((a) => a.category)]);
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
        properties: { kind: 'area', id: a.id, name: a.name, category: a.category || '', areaM2: Math.round(a.areaM2 || 0), flights: a.flights || 0, flown: (a.done || []).length, created: a.created, updated: a.updated },
        geometry: { type: 'Polygon', coordinates: [closed(a.ring)] },
      })),
      ...extra,
    ],
  };
}

// the text of a KML <name> element (CDATA kept as it is, entities decoded otherwise)
function kmlText(el) {
  if (!el) return null;
  const inner = el.replace(/^<name>|<\/name>$/gi, '');
  const cdata = /<!\[CDATA\[/.test(inner);
  const raw = inner.replace(/<!\[CDATA\[|\]\]>/g, '').trim();
  return (cdata ? raw : unxml(raw)) || null;
}
const unxml = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (m, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e]));
const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

/** The saved areas as KML (Google Earth, QGIS, most map apps). */
export function areasToKML(areas, name = 'Avata Tiles areas') {
  const mark = (a) => `    <Placemark>
      <name>${xml(a.name)}</name>
      <description>${xml(`${((a.areaM2 || 0) / 1e4).toFixed(1)} ha, ${(a.done || []).length} of ${a.flights || 0} flights flown`)}</description>
      <styleUrl>#area</styleUrl>
      <Polygon><outerBoundaryIs><LinearRing><coordinates>${closed(a.ring).map(([lon, lat]) => `${lon},${lat},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon>
    </Placemark>`;
  // one folder per category (Google Earth shows them as folders); uncategorised at the top level
  const cats = uniqueNames(areas.map((a) => a.category));
  const marks = [
    ...areas.filter((a) => !a.category).map(mark),
    ...cats.map((c) => `    <Folder>
      <name>${xml(c)}</name>
${areas.filter((a) => a.category === c).map(mark).join('\n')}
    </Folder>`),
  ].join('\n');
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
      const category = cleanName((f.properties && (f.properties.category || f.properties.Category || f.properties.folder)) || '');
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      polys.forEach((p, k) => {
        if (p && p[0]) out.push({ name: name ? (polys.length > 1 ? `${name} ${k + 1}` : name) : null, ring: p[0].map((c) => [c[0], c[1]]), category });
      });
    }
  } else if (/<kml[\s>]/i.test(t)) {
    // walk folders and placemarks in order: a placemark's category is its innermost named folder
    const folders = [];
    const tokens = t.match(/<Folder[\s>]|<\/Folder>|<Placemark[\s>][\s\S]*?<\/Placemark>|<name>[\s\S]*?<\/name>/gi) || [];
    for (const m of tokens) {
      if (/^<Folder/i.test(m)) {
        folders.push(null);
        continue;
      }
      if (/^<\/Folder/i.test(m)) {
        folders.pop();
        continue;
      }
      if (/^<name>/i.test(m)) {
        if (folders.length && folders[folders.length - 1] === null) folders[folders.length - 1] = kmlText(m);
        continue;
      }
      const category = [...folders].reverse().find((f) => f) || '';
      const name = kmlText(m.match(/<name>[\s\S]*?<\/name>/i)?.[0]);
      const bounds = m.match(/<outerBoundaryIs>[\s\S]*?<\/outerBoundaryIs>/gi) || [];
      bounds.forEach((b, k) => {
        const c = b.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
        if (!c) return;
        const ring = c[1].trim().split(/\s+/).map((p) => p.split(',').map(Number)).filter((p) => p.length >= 2).map((p) => [p[0], p[1]]);
        out.push({ name: name ? (bounds.length > 1 ? `${name} ${k + 1}` : name) : null, ring, category });
      });
    }
  } else {
    throw new Error('Not a GeoJSON or KML file.');
  }
  if (!out.length) throw new Error('No polygons found in that file.');
  return out.map((s, k) => ({ ...s, name: s.name || (out.length > 1 ? `${fallbackName} ${k + 1}` : fallbackName) }));
}

// ---------- categories, search and sorting ----------

/** Lower case, no accents (č → c, đ → d): for search and for comparing names. */
export const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase().trim();

/** A category name as stored: trimmed, single spaces, at most 40 characters. */
export const cleanName = (x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 40);

/** Distinct non-empty names (first spelling wins, case and accents ignored), sorted. */
function uniqueNames(list) {
  const seen = new Map();
  for (const n of list.map(cleanName)) if (n && !seen.has(fold(n))) seen.set(fold(n), n);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Every category with the number of areas in it, by name. */
export function categoryList(state) {
  return uniqueNames([...(state.categories || []), ...state.areas.map((a) => a.category)]).map((name) => ({
    name,
    count: state.areas.filter((a) => a.category === name).length,
  }));
}

/** Add a category (or find the one already called that). Returns its name as stored. */
export function addCategory(state, name) {
  const n = cleanName(name);
  if (!n) throw new Error('A category needs a name.');
  const have = state.categories.find((c) => fold(c) === fold(n));
  if (have) return have;
  state.categories = uniqueNames([...state.categories, n]);
  return n;
}

/** Rename a category on every area in it. Renaming onto an existing name joins the two. */
export function renameCategory(state, from, to) {
  const n = cleanName(to);
  if (!n) throw new Error('A category needs a name.');
  const other = state.categories.find((c) => fold(c) === fold(n) && c !== from);
  const target = other || n;
  for (const a of [...state.areas, ...state.trash]) if (a.category === from) a.category = target;
  state.categories = uniqueNames([...state.categories.filter((c) => c !== from), target]);
  return target;
}

/** Remove a category; its areas become uncategorised (nothing is deleted). Returns how many. */
export function deleteCategory(state, name) {
  let n = 0;
  for (const a of state.areas) {
    if (a.category === name) {
      a.category = '';
      n++;
    }
  }
  for (const a of state.trash) if (a.category === name) a.category = '';
  state.categories = state.categories.filter((c) => c !== name);
  return n;
}

export const SORTS = {
  new: 'Newest first',
  old: 'Oldest first',
  name: 'Name A–Z',
  big: 'Largest first',
  todo: 'Least flown first',
};

/**
 * The areas to show: those matching every word of the search (in the name or
 * category, accents ignored) and the category ('*' all, '' uncategorised),
 * in the chosen order.
 */
export function viewAreas(areas, { q = '', cat = '*', sort = 'new' } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  const list = areas.filter((a) => {
    if (cat !== '*' && (a.category || '') !== cat) return false;
    const hay = fold(`${a.name} ${a.category || ''}`);
    return words.every((w) => hay.includes(w));
  });
  const share = (a) => (a.flights ? (a.done || []).length / a.flights : 0);
  const by = {
    new: (a, b) => String(b.created || '').localeCompare(String(a.created || '')),
    old: (a, b) => String(a.created || '').localeCompare(String(b.created || '')),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
    big: (a, b) => (b.areaM2 || 0) - (a.areaM2 || 0),
    todo: (a, b) => share(a) - share(b) || (b.areaM2 || 0) - (a.areaM2 || 0),
  }[sort] || (() => 0);
  return list.sort(by);
}
