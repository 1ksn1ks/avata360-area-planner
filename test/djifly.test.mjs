// The KMZ DJI Fly writes for the Avata 360 (wpmz 1.0.2): template.kml has no
// waypoints, only waylines.wpml does. Made-up coordinates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { inspectTemplate, kmzFromTemplate } from '../src/wpml.js';

const NS = 'xmlns="http://www.opengis.net/kml/2.2" xmlns:wpml="http://www.uav.com/wpmz/1.0.2"';
const config = `<wpml:missionConfig>
      <wpml:flyToWaylineMode>safely</wpml:flyToWaylineMode>
      <wpml:finishAction>goHome</wpml:finishAction>
      <wpml:globalTransitionalSpeed>2.5</wpml:globalTransitionalSpeed>
      <wpml:droneInfo>
        <wpml:droneEnumValue>68</wpml:droneEnumValue>
        <wpml:droneSubEnumValue>0</wpml:droneSubEnumValue>
      </wpml:droneInfo>
    </wpml:missionConfig>`;
const mark = (k, lon, lat) => `<Placemark>
        <Point>
          <coordinates>
            ${lon},${lat}
          </coordinates>
        </Point>
        <wpml:index>${k}</wpml:index>
        <wpml:executeHeight>50</wpml:executeHeight>
        <wpml:waypointSpeed>2.5</wpml:waypointSpeed>
        <wpml:waypointTurnParam>
          <wpml:waypointTurnMode>toPointAndStopWithContinuityCurvature</wpml:waypointTurnMode>
          <wpml:waypointTurnDampingDist>0</wpml:waypointTurnDampingDist>
        </wpml:waypointTurnParam>
        <wpml:actionGroup><wpml:actionGroupId>1</wpml:actionGroupId></wpml:actionGroup>
      </Placemark>`;
const template = `<?xml version="1.0" encoding="UTF-8"?>
<kml ${NS}>
  <Document>
    <wpml:author>fly</wpml:author>
    <wpml:updateTime>1</wpml:updateTime>
    ${config}
  </Document>
</kml>
`;
const waylines = `<?xml version="1.0" encoding="UTF-8"?>
<kml ${NS}>
  <Document>
    ${config}
    <Folder>
      <wpml:templateId>0</wpml:templateId>
      <wpml:executeHeightMode>relativeToStartPoint</wpml:executeHeightMode>
      <wpml:distance>0</wpml:distance>
      <wpml:duration>0</wpml:duration>
      <wpml:autoFlightSpeed>2.5</wpml:autoFlightSpeed>
      ${mark(0, 10.001, 50.001)}
      ${mark(1, 10.002, 50.002)}
    </Folder>
  </Document>
</kml>
`;
const kmz = zipSync({ 'wpmz/template.kml': strToU8(template), 'wpmz/waylines.wpml': strToU8(waylines) });

test('DJI Fly (Avata 360) template: waypoints are read from waylines.wpml', () => {
  const info = inspectTemplate(kmz);
  assert.equal(info.waypointCount, 2);
  assert.equal(info.droneEnumValue, '68');
  assert.equal(info.heightMode, 'relativeToStartPoint');
  assert.match(info.turnMode, /Stop/);
});

test('DJI Fly (Avata 360) template: our route goes into waylines, the rest stays', () => {
  const route = {
    waypoints: [{ lat: 45, lon: 16, alt: 30 }, { lat: 45.001, lon: 16, alt: 32 }, { lat: 45.001, lon: 16.001, alt: 35 }],
    lengthM: 190, seconds: 40,
  };
  const out = unzipSync(kmzFromTemplate(kmz, route, 6));
  const wl = strFromU8(out['wpmz/waylines.wpml']);
  assert.equal((wl.match(/<Placemark>/g) || []).length, 3);
  assert.match(wl, /uav\.com\/wpmz\/1\.0\.2/);
  assert.match(wl, /<wpml:droneEnumValue>68</);
  assert.match(wl, /16,45\.001/);
  assert.match(wl, /<wpml:executeHeight>35</);
  assert.ok(!wl.includes('actionGroup'));
  assert.match(strFromU8(out['wpmz/template.kml']), /<wpml:droneEnumValue>68</);
});
