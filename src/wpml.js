// DJI WPML (KMZ) waypoint missions.
//
// DJI Fly cannot import a mission: it only reads the KMZ files it wrote
// itself, in /Android/data/dji.go.v5/files/waypoint/<uuid>/<uuid>.kmz on the
// controller. The reliable way in is to make a throwaway mission on the
// controller, copy that KMZ here as a TEMPLATE, and write our waypoints into
// it, keeping every field DJI Fly put there (drone model id, heading mode,
// turn mode, ...). The rewritten file then goes back over the original.
//
// The XML is edited as text, not through a DOM, so this file runs in Node
// tests as well as in the browser. WPML is machine-written and regular enough
// for that; anything we do not touch is copied byte for byte.
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

const PLACEMARK = /<Placemark>[\s\S]*?<\/Placemark>/g;

const fmt = (n, d = 8) => Number(n.toFixed(d)).toString();

function setTag(xml, tag, value) {
  const re = new RegExp(`(<${tag}>)[^<]*(</${tag}>)`, 'g');
  return xml.replace(re, `$1${value}$2`);
}

function stripBlocks(xml, tag) {
  return xml.replace(new RegExp(`\\s*<${tag}>[\\s\\S]*?</${tag}>`, 'g'), '');
}

function readTag(xml, tag) {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  return m ? m[1].trim() : null;
}

function placemarkFrom(proto, wp, k, speed) {
  let x = stripBlocks(proto, 'wpml:actionGroup');
  x = x.replace(/(<coordinates>)[\s\S]*?(<\/coordinates>)/, (_, a, b) => `${a}${fmt(wp.lon)},${fmt(wp.lat)}${b}`);
  x = setTag(x, 'wpml:index', String(k));
  for (const t of ['wpml:height', 'wpml:ellipsoidHeight', 'wpml:executeHeight']) x = setTag(x, t, fmt(wp.alt, 2));
  x = setTag(x, 'wpml:waypointSpeed', fmt(speed, 2));
  // heights differ per waypoint (street mode): each point uses its own
  x = setTag(x, 'wpml:useGlobalHeight', '0');
  return x;
}

/** Rewrite one WPML document (template.kml or waylines.wpml) around its first Placemark. */
export function rewriteWpml(xml, route, speed) {
  const marks = xml.match(PLACEMARK);
  if (!marks || !marks.length) throw new Error('The template mission has no waypoints. Make one with at least 2 waypoints in DJI Fly.');
  const start = xml.indexOf(marks[0]);
  const last = marks[marks.length - 1];
  const end = xml.lastIndexOf(last) + last.length;
  const indent = /\n([ \t]*)$/.exec(xml.slice(0, start));
  const sep = indent ? `\n${indent[1]}` : '\n';
  const body = route.waypoints.map((wp, k) => placemarkFrom(marks[0], wp, k, speed)).join(sep);

  let head = xml.slice(0, start);
  let tail = xml.slice(end);
  const now = String(Date.now());
  head = setTag(head, 'wpml:updateTime', now);
  head = setTag(head, 'wpml:globalHeight', fmt(route.waypoints[0].alt, 2));
  head = setTag(head, 'wpml:autoFlightSpeed', fmt(speed, 2));
  head = setTag(head, 'wpml:globalTransitionalSpeed', fmt(speed, 2));
  head = setTag(head, 'wpml:distance', fmt(route.lengthM, 1));
  head = setTag(head, 'wpml:duration', fmt(route.seconds, 1));
  return head + body + tail;
}

/** What we learned from a template KMZ, for display. */
export function inspectTemplate(bytes) {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  const tpl = names.find((n) => /(^|\/)template\.kml$/i.test(n));
  const wl = names.find((n) => /(^|\/)waylines\.wpml$/i.test(n));
  if (!tpl && !wl) throw new Error('Not a DJI waypoint KMZ: no template.kml or waylines.wpml inside.');
  // DJI Fly (Avata 360, wpmz 1.0.2) keeps the waypoints only in waylines.wpml;
  // other apps put them in template.kml too. Read both, template first.
  const docs = [tpl, wl].filter(Boolean).map((n) => strFromU8(files[n]));
  const text = docs.join('\n');
  return {
    files: names,
    droneEnumValue: readTag(text, 'wpml:droneEnumValue'),
    droneSubEnumValue: readTag(text, 'wpml:droneSubEnumValue'),
    waypointCount: Math.max(...docs.map((d) => (d.match(PLACEMARK) || []).length)),
    heightMode: readTag(text, 'wpml:heightMode') || readTag(text, 'wpml:executeHeightMode'),
    finishAction: readTag(text, 'wpml:finishAction'),
    // how the drone turns at waypoints: "...Stop..." = stops at every one
    turnMode: readTag(text, 'wpml:globalWaypointTurnMode') || readTag(text, 'wpml:waypointTurnMode'),
  };
}

/** Build the mission KMZ from the user's DJI Fly template. Every other file is kept. */
export function kmzFromTemplate(templateBytes, route, speed) {
  const files = unzipSync(templateBytes);
  let touched = 0;
  const out = {};
  for (const [name, data] of Object.entries(files)) {
    if (/\.(kml|wpml)$/i.test(name)) {
      const xml = strFromU8(data);
      if (PLACEMARK.test(xml)) {
        PLACEMARK.lastIndex = 0;
        out[name] = strToU8(rewriteWpml(xml, route, speed));
        touched++;
        continue;
      }
      PLACEMARK.lastIndex = 0;
    }
    out[name] = data;
  }
  if (!touched) throw new Error('The template has no waypoint file to rewrite.');
  return zipSync(out, { level: 6 });
}

// ---- Generic WPML, for when there is no DJI Fly template (untested on the drone) ----

const NS = 'xmlns="http://www.opengis.net/kml/2.2" xmlns:wpml="http://www.dji.com/wpmz/1.0.6"';

function missionConfig(speed, drone) {
  const droneInfo = drone && drone.enumValue !== '' && drone.enumValue != null
    ? `
      <wpml:droneInfo>
        <wpml:droneEnumValue>${drone.enumValue}</wpml:droneEnumValue>
        <wpml:droneSubEnumValue>${drone.subEnumValue || 0}</wpml:droneSubEnumValue>
      </wpml:droneInfo>`
    : '';
  return `
    <wpml:missionConfig>
      <wpml:flyToWaylineMode>safely</wpml:flyToWaylineMode>
      <wpml:finishAction>goHome</wpml:finishAction>
      <wpml:exitOnRCLost>executeLostAction</wpml:exitOnRCLost>
      <wpml:executeRCLostAction>goBack</wpml:executeRCLostAction>
      <wpml:globalTransitionalSpeed>${fmt(speed, 2)}</wpml:globalTransitionalSpeed>${droneInfo}
    </wpml:missionConfig>`;
}

export function genericTemplateKml(route, speed, drone) {
  const now = Date.now();
  const marks = route.waypoints.map((wp, k) => `
      <Placemark>
        <Point><coordinates>${fmt(wp.lon)},${fmt(wp.lat)}</coordinates></Point>
        <wpml:index>${k}</wpml:index>
        <wpml:ellipsoidHeight>${fmt(wp.alt, 2)}</wpml:ellipsoidHeight>
        <wpml:height>${fmt(wp.alt, 2)}</wpml:height>
        <wpml:useGlobalHeight>0</wpml:useGlobalHeight>
        <wpml:useGlobalSpeed>1</wpml:useGlobalSpeed>
        <wpml:useGlobalHeadingParam>1</wpml:useGlobalHeadingParam>
        <wpml:useGlobalTurnParam>1</wpml:useGlobalTurnParam>
        <wpml:useStraightLine>1</wpml:useStraightLine>
      </Placemark>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml ${NS}>
  <Document>
    <wpml:author>avata-tiles</wpml:author>
    <wpml:createTime>${now}</wpml:createTime>
    <wpml:updateTime>${now}</wpml:updateTime>${missionConfig(speed, drone)}
    <Folder>
      <wpml:templateType>waypoint</wpml:templateType>
      <wpml:templateId>0</wpml:templateId>
      <wpml:waylineCoordinateSysParam>
        <wpml:coordinateMode>WGS84</wpml:coordinateMode>
        <wpml:heightMode>relativeToStartPoint</wpml:heightMode>
      </wpml:waylineCoordinateSysParam>
      <wpml:autoFlightSpeed>${fmt(speed, 2)}</wpml:autoFlightSpeed>
      <wpml:globalHeight>${fmt(route.waypoints[0].alt, 2)}</wpml:globalHeight>
      <wpml:caliFlightEnable>0</wpml:caliFlightEnable>
      <wpml:gimbalPitchMode>manual</wpml:gimbalPitchMode>
      <wpml:globalWaypointHeadingParam>
        <wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>
      </wpml:globalWaypointHeadingParam>
      <wpml:globalWaypointTurnMode>toPointAndStopWithDiscontinuityCurvature</wpml:globalWaypointTurnMode>
      <wpml:globalUseStraightLine>1</wpml:globalUseStraightLine>${marks}
    </Folder>
  </Document>
</kml>
`;
}

export function genericWaylinesWpml(route, speed, drone) {
  const marks = route.waypoints.map((wp, k) => `
      <Placemark>
        <Point><coordinates>${fmt(wp.lon)},${fmt(wp.lat)}</coordinates></Point>
        <wpml:index>${k}</wpml:index>
        <wpml:executeHeight>${fmt(wp.alt, 2)}</wpml:executeHeight>
        <wpml:waypointSpeed>${fmt(speed, 2)}</wpml:waypointSpeed>
        <wpml:waypointHeadingParam>
          <wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>
        </wpml:waypointHeadingParam>
        <wpml:waypointTurnParam>
          <wpml:waypointTurnMode>toPointAndStopWithDiscontinuityCurvature</wpml:waypointTurnMode>
          <wpml:waypointTurnDampingDist>0</wpml:waypointTurnDampingDist>
        </wpml:waypointTurnParam>
        <wpml:useStraightLine>1</wpml:useStraightLine>
      </Placemark>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml ${NS}>
  <Document>${missionConfig(speed, drone)}
    <Folder>
      <wpml:templateId>0</wpml:templateId>
      <wpml:executeHeightMode>relativeToStartPoint</wpml:executeHeightMode>
      <wpml:waylineId>0</wpml:waylineId>
      <wpml:distance>${fmt(route.lengthM, 1)}</wpml:distance>
      <wpml:duration>${fmt(route.seconds, 1)}</wpml:duration>
      <wpml:autoFlightSpeed>${fmt(speed, 2)}</wpml:autoFlightSpeed>${marks}
    </Folder>
  </Document>
</kml>
`;
}

export function genericKmz(route, speed, drone) {
  return zipSync({
    'wpmz/template.kml': strToU8(genericTemplateKml(route, speed, drone)),
    'wpmz/waylines.wpml': strToU8(genericWaylinesWpml(route, speed, drone)),
  }, { level: 6 });
}

/** Plain KML of the route, for Google Earth / checking. */
export function routeKml(tile, route) {
  const coords = route.waypoints.map((w) => `${fmt(w.lon)},${fmt(w.lat)},${fmt(w.alt, 2)}`).join(' ');
  const ring = (tile.corners ? [...tile.corners, tile.corners[0]] : [[tile.west, tile.south], [tile.east, tile.south], [tile.east, tile.north], [tile.west, tile.north], [tile.west, tile.south]])
    .map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Tile ${tile.label}</name>
    <Placemark><name>Tile ${tile.label}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${ring}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
    <Placemark><name>Route</name><LineString><altitudeMode>relativeToGround</altitudeMode><coordinates>${coords}</coordinates></LineString></Placemark>
  </Document>
</kml>
`;
}
