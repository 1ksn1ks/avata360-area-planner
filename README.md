# Avata Tiles

Plan DJI Avata 360 waypoint missions one tile at a time. Pick a start point and a tile
size. The globe is split into tiles around that point. Press **Next tile** before each
flight to get the nearest tile you have not flown yet, with a back-and-forth route over it,
ready as a DJI Fly mission file.

The globe is the same as in step_by_step: MapLibre, the OpenFreeMap Liberty style and the
globe projection, with the same base layers held back on the zoomed-out globe.

## Run

```
npm install
npm run dev      # http://localhost:5173
npm test         # grid, route and KMZ tests (Node)
npm run build    # static site in dist/
```

## The grid

- **Start point**: tile `R0 C0` is centred on it, or has it as its south-west corner.
- **Tile size**: tiles are exactly that many metres north–south. Each row of tiles is cut into
  a whole number of columns, so it closes around the globe with no seam. That makes a tile a
  little wider east–west than the size: at most one extra tile's width spread over the whole
  row, which is less than a metre for small tiles.
- **Whole globe**: nothing is precomputed. Any tile comes from its row/column or from a
  lat/lon in constant time, and only the tiles on screen are drawn. Zoomed far out it shows
  "Zoom in to see the tiles".
- **Area limit**: a square of ± that many metres around the start point. Only tiles whose
  centre is inside it are offered. 0 means the whole globe.
- **Next tile**: the nearest tile to the start point that is not marked flown. Repeating it
  grows outward ring by ring.
- Flown tiles are kept per grid (start point + size + anchor). Changing the grid starts a new
  list, and the old list comes back if you set the same grid again. **Save progress** writes
  everything to a JSON file.

## The route

Back-and-forth lines over the tile plus an **edge overlap** past every side, so neighbouring
tiles overlap. Lines run along the longer side unless you choose otherwise. **Crosshatch**
adds a second pass at 90°. With location on, the route starts at the corner nearest you.
Warnings show when the route goes over your waypoint limit or battery budget, goes above
120 m, or is far from you.

Altitude is relative to the take-off point (DJI Fly's waypoint height mode), not the ground.

## Getting the mission onto the drone

DJI Fly has no import button, and the Avata 360 has no SDK (DJI's SDK list says No for
Mobile, Windows and Onboard). DJI Fly only opens missions it made itself, stored as
`/Android/data/dji.go.v5/files/waypoint/<UUID>/<UUID>.kmz` on the controller. So:

1. In DJI Fly, make a waypoint mission with 2 points and no actions, and save it.
2. Copy its `.kmz` from the controller to the PC, then load it in **DJI Fly template**.
   The app shows the drone model id and settings it read from it.
3. Pick a tile and **Download KMZ**. The file keeps the template's name, with our waypoints
   written into DJI Fly's own file. Everything else in the file is kept.
4. Copy it back over the original, restart DJI Fly, open the mission, and check the route on
   the map before flying.

On Windows the `Android/data` folder can be hidden on the controller. Litchi's guide
suggests Android File Transfer on a Mac, or a microSD card. Without a template the app writes
a generic WPML KMZ, which DJI Fly will probably not open.

## Not confirmed yet

- **Which controller**: DJI's 2026-10-20 release notes (aircraft v01.00.0800, DJI Fly
  v1.21.16) add "Waypoint Flight" and RC Pro 2 support. Hands-on tests were all done on the
  RC Pro 2. The RC 2 got a firmware update in the same release, but nothing says it has
  waypoints. The first real test is opening DJI Fly's waypoint mode with the RC 2.
- **Swapping the file**: the overwrite method is documented for Mini 4 Pro/Air 3-era drones,
  not the Avata 360. It needs one real test (steps 1–4 above).
- **Limits**: DJI publishes no Avata 360 mission limits (max waypoints, height, speed). The
  "Max waypoints" field defaults to 200. Set it to whatever DJI Fly allows.
