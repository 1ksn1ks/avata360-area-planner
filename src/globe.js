// The same globe as step_by_step (map.js there): MapLibre, OpenFreeMap
// Liberty style, globe projection, the same base layers held back on the
// zoomed-out globe, and the same pole-zoom pin on pure pans.
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibregl from 'maplibre-gl';

const BASE_MAP_MINZOOM = {
  road_motorway: 8, road_motorway_casing: 8, tunnel_motorway: 8, tunnel_motorway_casing: 8,
  bridge_motorway: 8, bridge_motorway_casing: 8,
  road_trunk_primary: 10, road_trunk_primary_casing: 10, tunnel_trunk_primary: 10,
  tunnel_trunk_primary_casing: 10, bridge_trunk_primary: 10, bridge_trunk_primary_casing: 10,
  road_secondary_tertiary: 11, road_secondary_tertiary_casing: 11, tunnel_secondary_tertiary: 11,
  tunnel_secondary_tertiary_casing: 11, bridge_secondary_tertiary: 11, bridge_secondary_tertiary_casing: 11,
  road_minor_casing: 15, tunnel_street_casing: 15, bridge_street_casing: 15, road_minor: 17, tunnel_minor: 17,
  road_service_track_casing: 18, tunnel_service_track_casing: 18, bridge_service_track_casing: 18,
  road_major_rail: 17, road_transit_rail: 17, tunnel_major_rail: 17, tunnel_transit_rail: 17,
  bridge_major_rail: 17, bridge_transit_rail: 17, road_major_rail_hatching: 18, road_transit_rail_hatching: 18,
  tunnel_major_rail_hatching: 18, tunnel_transit_rail_hatching: 18, bridge_major_rail_hatching: 18,
  bridge_transit_rail_hatching: 18, road_area_pattern: 14, 'highway-shield-us-interstate': 10,
  'highway-shield-non-us': 11, road_shield_us: 12, park: 8, park_outline: 8, landuse_residential: 11,
  landuse_pitch: 12, landuse_track: 12, landuse_cemetery: 12, landuse_hospital: 12, landuse_school: 12,
  landcover_wood: 7, landcover_grass: 7, waterway_river: 14, waterway_tunnel: 12, waterway_other: 16,
  waterway_line_label: 13, boundary_3: 8, label_town: 9, label_other: 11, label_village: 12, poi_transit: 14,
};

export function createGlobe(container, view) {
  const map = new maplibregl.Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: view ? [view.lon, view.lat] : [15.97, 45.81],
    zoom: view ? view.zoom : 1.2,
    pitch: 0,
    bearing: 0,
    maxPitch: 75,
    maxZoom: 19,
    antialias: true,
    projection: { name: 'globe' },
  });

  map.on('style.load', () => {
    map.setProjection({ type: 'globe' });
    map.setMaxZoom(19);

    const ch = map.cameraHelper;
    if (ch && !ch.__poleZoomPinned) {
      const origPan = ch.handleMapControlsPan.bind(ch);
      ch.__poleZoomPinned = true;
      ch.handleMapControlsPan = (deltas, tr, preZoomAroundLoc) => {
        const purePan = !deltas.zoomDelta && !deltas.bearingDelta && !deltas.pitchDelta && !deltas.rollDelta;
        const oldZoom = purePan ? tr.zoom : null;
        origPan(deltas, tr, preZoomAroundLoc);
        if (purePan && Math.abs(tr.zoom - oldZoom) > 1e-6) tr.setZoom(oldZoom);
      };
    }

    for (const layer of map.getStyle().layers) {
      if (layer.id.toLowerCase().includes('shield')) map.setLayoutProperty(layer.id, 'visibility', 'none');
    }
    for (const [id, minzoom] of Object.entries(BASE_MAP_MINZOOM)) {
      try {
        const layer = map.getLayer(id);
        if (!layer) continue;
        map.setLayerZoomRange(id, minzoom, layer.maxzoom === undefined ? 24 : layer.maxzoom);
      } catch {
        // keep going
      }
    }
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: true, showZoom: true }), 'top-right');
  const geolocate = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserLocation: true,
  });
  map.addControl(geolocate, 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  return { map, geolocate, maplibregl };
}
