# Avata Tiles

**▶ Live site: https://1ksn1ks.github.io/avata360-area-planner/** (nothing to install; it runs in
the browser, and your areas and settings stay in that browser)

Plan DJI Avata 360 waypoint missions one tile at a time. Pick a start point. The globe
is split into tiles around that point, sized so one back-and-forth flight fits the battery
(8 min by default). Press **Next tile** before each flight to get the nearest tile you have
not flown yet, with back-and-forth lines over it (or a route down its streets), ready as a
DJI Fly mission file.

The globe is the same as in step_by_step: MapLibre, the OpenFreeMap Liberty style and the
globe projection, with the same base layers held back on the zoomed-out globe.

## The panel

From top to bottom, in three numbered steps and then the extras:

1. **Tiles | My areas**: choose where to fly. *Tiles* covers a whole region in squares (the
   **Tiles** card: Next tile, and Grid settings). *My areas* is for shapes you draw yourself (the
   **My areas** card). Only the chosen one is shown. In My areas the grid is hidden, but flown tiles
   stay as a faint green trace, like the other saved areas behind the tiles. Map taps follow the mode:
   in Tiles they pick tiles, in My areas they pick areas and their flights, never the other.
2. **Flight**: the picked tile or area flight: flight time, length and heights in tiles, how much
   of the houses it sees, problems in red, **Can I fly here?**, a big **Download KMZ** and
   **Mark flown**. Everything else is under **Details**. Until sending is set up, a button here
   leads to step 3.
3. **Send to drone**: set up once (your computer, the folder path, the DJI Fly mission ID); then
   each flight is Download KMZ, drag, Replace.

**Flight settings** (pattern, heights, speed and battery; the rest under **More settings**) sit
under Tiles. **Save & share** (project files, map files (GeoJSON / KML) and the history) is under **More**.

New users get a three-step **Getting started** box; the **?** at the top brings it back.

## Run

```
npm install
npm run dev      # http://localhost:5173
npm test         # grid, routes, streets and KMZ tests (Node)
npm run build    # static site in dist/
```

## Go to a place

The search bar at the top of the map flies the map to a place and drops a yellow pin. The grid
does not move: it covers the whole globe, so there are tiles wherever you go. It reads:

- **Coordinates**: `45.6919, 15.5198`, `45,6919; 15,5198`, `45.6919 N 15.5198 E`, or
  degrees, minutes and seconds `45°41'31"N 15°31'11"E`. Longitude first is fine when it's over 90.
- **Google plus codes**: full (`8FQQMGR9+QW`) or short with the town, as Google Maps shows it
  (`MGR9+QW Dol`). A short code alone is read near the map's centre. Plus codes are decoded in the
  page itself (`src/goto.js`, checked against Google's own library), with no library and no network.
- **Google Maps links** with the place in them (`google.com/maps/place/…`, `?q=lat,lon`). Short
  `maps.app.goo.gl` links can't be opened from a web page.
- **Addresses**, looked up on OpenStreetMap's Nominatim. When the house isn't on OpenStreetMap
  the first part is dropped (`Dol 2, 10454, Dol` → `10454, Dol`), and a postcode rules out places
  with another one. Places near the current view come first; the others are listed under
  "Not this one?". For the exact spot, paste the plus code or the coordinates.

## The grid

- **Start point**: tile `R0 C0` is centred on it, or has it as its south-west corner. Drag
  the pink pin on the map to move the grid; it follows live.
- **Rotation**: turn the grid (−45° to 45°) so the tiles line up with the streets. **Match
  streets** does it for you: the main street direction within 500 m of the start point, every
  street voting with its length. A turned grid can't close around the globe, so it is laid on
  a flat map around the start point instead: exact squares, out to 100 km. Within that the
  flat map is off by well under 1%. The routes turn with the tiles, both the street route and
  the lawnmower lines. Rotation 0 is the globe-wide grid below.
- **Tile size**: tiles are exactly that many metres north–south. Each row of tiles is cut into
  a whole number of columns, so it closes around the globe with no seam. That makes a tile a
  little wider east–west than the size: at most one extra tile's width spread over the whole
  row, which is less than a metre for small tiles.
- **Whole globe**: nothing is precomputed. Any tile comes from its row/column or from a
  lat/lon in constant time, and only the tiles on screen are drawn. Zoomed far out it shows
  "Zoom in to see the tiles".
- **Show / hide**: the grid button on the map (under the location button) or "Show the grid on
  the map" hides the tiles, the area limit and the start pin, and taps no longer pick tiles.
  Handy with a drawn area. Next tile shows the grid again.
- **Area limit**: a square of ± that many metres around the start point. Only tiles whose
  centre is inside it are offered. 0 means the whole globe.
- **Next tile**: the nearest tile to the start point that is not marked flown. Repeating it
  grows outward ring by ring.
- **Swap start and finish** (Flight card): fly the flight the other way round, so it ends (or
  starts) on the side nearer you. If the battery or the link gets weak late in the flight, the
  drone is already close. Kept per flight (tile or area flight) and in the project file. When you
  take off at the green start point, heights are re-measured from the new start: on a slope that
  can put waypoints below the take-off spot, and the card warns. "Where you are now" heights stay
  as they are.
- **Tile colour** (under Mark flown): give the picked tile a colour, from the swatches or any
  colour with the colour wheel; **×** takes it off. A colour from the wheel is kept as a swatch
  for one click next time (up to 6; the oldest drops off; right-click or long-press one to remove it). Use colours to sort tiles into groups, such as
  one colour per team member, day or client. A coloured tile keeps its colour on the map; its
  outline still shows blue when picked and green when flown.
- **Flown spots are their own shapes**, like an area you draw. Mark flown and that square is saved on the ground. Moving, turning or resizing the grid leaves it there. It does not come back only when the grid sits on the old start point. **Save project file** (Save & share card) writes
  everything to a JSON file.

## My areas

Instead of grid tiles, draw any shape: **My areas → Draw area**, then tap points on the map
and tap the first point (white) or **Close shape** to finish. Undo point (or Backspace) takes
the last point back; Escape cancels. An outline that crosses itself is refused.

The area is planned with the current route settings (streets + garden lines, or grid lines),
clipped to the shape: only streets, garden lines and houses inside it count. If it fits in one
battery (95% of it, keeping a little for reaching the start) it is one flight. If not, it is cut
into 2, 3, ... strips of equal area across its longer side until every strip's flight fits:
**Flight 1, Flight 2, ...** on the map and in the card. Tap a flight (on the map or its button)
to see its route, export it and mark it flown, just like a tile. The area and its flown marks
are saved; changing the route settings plans it again (and resets the marks if the number of
flights changes).

**Every area you draw is kept** in the list in the My areas card, with its size and how many
of its flights are flown. Tap a row (or the dashed outline on the map) to open that area; tap its
name to rename it. **Delete this area** removes the open one; it goes to the trash, and
**Restore** in the history brings it back.

With many areas:

- **Search** (from 2 areas on): every word must match the name or the category; case and
  accents don't matter (`salata` finds Šalata).
- **Categories**: name your own. Pick one for the open area under **Category** (below its flights)
  (or **New category…** there). **Manage categories** at the bottom of the card renames a category
  (every area in it follows; renaming onto an existing name joins the two), deletes one (its
  areas stay, uncategorised) or adds one. While one category is shown, new drawings go into it.
- **Show**: all categories, grouped (tap a group's title to fold it), one category, or the
  uncategorised areas. The map shows the same areas as the list.
- **Order**: newest, oldest, name (Area 9 before Area 10), largest, or least flown first.

Categories travel with the shapes: a `category` property in GeoJSON, and folders in KML
(Google Earth folders come back in as categories).

## Save & share

Everything is saved in this browser as you work. The **Save & share** card is for keeping and
sharing it:

- **Project / template name**: the name used for the files you save.
- **Save project file**: one `.json` file with all your areas, flown tiles and flights, tile colours and your saved colours, every grid
  you made, the route settings and the history. Send it to others, or keep it as a backup.
- **Open project**: replace your data with a project file. Yours is backed up first, and **Undo**
  brings it back. Old "Save progress" files open too.
- **Merge a project**: add someone else's file to yours. Nothing of yours is lost: their areas
  are added, flown tiles and flights are joined, their tile colours fill in tiles you have not coloured, and the histories are combined. Your
  settings and grid stay. Areas you deleted stay deleted. **Undo** works here too.
- **Areas as GeoJSON / KML**: the outlines for Google Earth, QGIS and most map apps. GeoJSON
  also includes the flown tiles of the current grid.
- **Import shapes**: polygons from a GeoJSON or KML file, each added as an area (outer edge
  only, up to 50 at a time).
- **History**: what was done and when: areas drawn, imported, renamed, deleted and restored;
  flights and tiles marked flown; grids made; files opened and merged. Buttons on an entry
  open that area, restore a deleted one, or bring back that grid. The last 2000 entries are kept.

The DJI Fly template is not put in project files: it is your own mission file and stays on this
device.

## Street route (default)

One flight per tile does everything: the 360 camera records all around at once, so the route
only has to pass close to every side of every house.

- **Street lines** fly down the middle of every street at a set **height above the street**
  (default 40 m): the house fronts on both sides.
- **Garden lines** (blue on the map) fly down the middle of each block, between the back
  gardens, at the **garden line height** (default 40 m): the backs of both rows of houses and
  their roofs. They are found from the street map alone: the ridge halfway between two
  streets, only where it is at least 10 m from any street and near houses (no lines over
  fields or parks). They are cut at the tile edge, like the streets.

- **Streets** come from the same map tiles the globe draws (OpenMapTiles, OpenStreetMap data,
  zoom 14). Residential streets are always included. Main roads, service roads (driveways, car
  parks) and pedestrian streets are options. Motorways, footpaths, tracks and tunnels are never
  included. Streets are cut at the tile edge, and the next tile picks them up.
- **One flight covers every line** (streets and garden lines) with as little extra flying as
  possible. Every loose end (a dead end, a garden line end, a T junction) is paired with
  another, either by flying a street again or by a straight hop over the houses (dashed on the
  map), whichever is shorter counting the climb to hop height. The pairs are then improved by
  swapping partners. The take-off counts as a loose end too, so the flight ends near it.
- **Houses**: every building outline within the roof check distance (default 10 m) of the
  route lifts it to that house's roof plus the clearance (default 3 m). Most houses have no
  height in OpenStreetMap: around Zagreb 1–31% do, depending on the area. Those count as the
  **typical house height** (default 10 m). Houses that lifted the route have an orange outline.
- **Ground**: with "Follow the ground", heights come from the free AWS Terrain Tiles, which are
  good to a few metres. The route then keeps the street height above the street, measured from
  the **take-off spot**. That is either the green start point, which is put at the lowest street
  point in the tile so no height is below take-off, or where you are now when planning on site.
  The drone must take off there. Waypoint labels show both numbers, e.g. "15 m · DJI 32": 15 m
  above the ground there, 32 m in DJI Fly (above take-off). Away from houses the line may sag up to 1.5 m under the
  target, so small ground bumps don't each add a waypoint. Next to houses the rule is strict.
- Waypoints come only where the route turns, climbs or descends. A 250 m tile in Zagreb is
  about 30–85 waypoints and 6–11 minutes at 6 m/s.
- **Coverage check**: after planning, every house in the tile is scored on what the camera
  sees along the route. A spot on a wall counts as seen when at least 3 camera positions 5 m
  apart are in front of it, within 50 m, at most 70° off straight-on, and not hidden behind
  another house. Walls shared with the house next door don't count. A roof counts when the
  route passes at least 20° above it. The panel shows the % of wall seen; houses are green (90%
  or more), yellow (60–90%) or red (less). Red houses at the tile edge usually face a street
  in the next tile and get covered when that tile is flown.

Measured on four 250 m tiles in Zagreb (walls seen, streets only → with garden lines): hillside
houses 56% → 85%, west Zagreb 76% → 84%, Trnje blocks 48% → 70%, Zelenjak 48% → 68%. Flights
get about 1.5–2.4 times longer.

Not in the map data: trees, wires, lamp posts, cranes. Look along the streets before flying.
For Zagreb, the city's ZG3D open data (data.zagreb.hr) has measured heights for every building.
Loading it is a possible next step.

## Getting the most out of one battery

The **battery (min)** setting (default 8 min; DJI says up to 23 min for the Avata 360) is a
hard budget. 8 min leaves room for the ~2 min it can take to reach the first waypoint from the
middle of the area, and for a safe landing:

- **Each tile is fitted to it.** If the flight would be longer, garden lines are left out,
  shortest first. A short line costs nearly as much to reach as a long one, so it sees the least
  per minute. The longest left-out lines are then put back while they still fit. Streets are
  never left out. The panel says what was dropped.
- **A new grid starts at that size.** The default pattern is back-and-forth lines, and the
  tile size box is already the biggest flight that fits the battery (about 310 m at the
  defaults: 40 m high, lines 100 m apart, 6 m/s). **Fit to battery** recomputes it after you
  change the battery, speed, spacing or overlap. With the street pattern it instead tries
  sizes around the start point and picks the biggest whose flights take at most 90% of the
  battery on average. Fewer, bigger tiles mean fewer flights for the same area. The grid
  pattern's time depends only on the settings, not the map, so it is fitted exactly: the
  biggest size, to 10 m, whose flight takes at most 95% of the battery, taking off in the
  middle of the tile.
- **Turns at waypoints** are timed from your DJI Fly template: about 1 s for flying through in
  curves, 3 s where the drone stops at each waypoint (and for the generic KMZ). DJI Fly's own
  waypoints are reported to fly curves.

Measured around Zagreb at 6 m/s:

| | stops at each waypoint | flies through |
|---|---|---|
| tile size that fits 15 min | 300 m (11–13 min) | 350 m (11–13 min) |
| walls seen | 70–88% | 65–87% |
| area per flight vs 250 m tiles | 1.4× | about 2× |

Past that size, garden lines get dropped and coverage falls. More speed is the other lever: at
6 m/s, flying is about two thirds of the time, and turns are the rest.

## Grid route

Back-and-forth lines over the tile plus an **edge overlap** past every side, so neighbouring
tiles overlap. Lines run along the longer side unless you choose otherwise. **Crosshatch**
adds a second pass at 90°. Lines are **100 m apart** by default: the 360 camera sees far to
both sides, so wide spacing still covers the ground, and the flights are short.

**Height** follows the ground by default (**Height measured from: the ground below**): the drone
keeps the set height above the ground under it, uphill and downhill, using free elevation data
(roughly 30 m resolution, good to a few metres). DJI Fly flies straight lines between waypoints,
so the app checks the ground every 10 m along the route and adds a waypoint wherever the
straight line would drift more than 1.5 m below or 3 m above the set height. Only as many as
needed: a 300 m hillside tile with a 27 m rise gets 6. The route starts at the line end nearest the
lowest ground in the tile, so the DJI Fly heights (counted from the take-off spot) are never
below take-off; take off at the green start point. The Flight card shows the height above the
ground and the DJI Fly heights; the map shows both at every waypoint.

Extra waypoints cost time only if the drone stops at each waypoint (about 3 s each, counted in
the estimate); a DJI Fly template that flies through waypoints makes them almost free.

Other choices: **the lowest ground** flies level at the set height over the tile's lowest point
(fewer waypoints, lower over higher ground; a warning shows when a hill comes within house height
+ clearance), and **the take-off spot** uses no elevation data at all.

Other warnings show when the route goes over your waypoint limit or battery budget, goes more
than 120 m above the ground, or is far from you.

## Can I fly here?

The Flight card checks every route against places where drones usually need permission, taken
from OpenStreetMap (the same OpenFreeMap tiles the map uses):

| Place | Red: usually needs permission | Amber: check first |
| --- | --- | --- |
| Airport (international, public, or with an IATA code) | within 6 km | within 15 km |
| Military airfield | within 5 km | within 10 km |
| Other airfield (sport, gliders, private) | within 2 km | within 5 km |
| Heliport / helipad (often a hospital) | | within 500 m |
| Military land | within 100 m | within 500 m |
| Prison | within 200 m | within 500 m |
| National park | inside | within 100 m |
| Other protected nature (reserves, protected areas) | | inside or within 100 m |

The answer is **Probably not without permission** (red), **Maybe: check before you fly** (amber)
or **Nothing found nearby**, which is *not* a permission. The distances are rules of thumb, not
the real zones, and temporary closures and NOTAMs are not in this data. So the card always links
the official map. In Croatia that is Croatia Control's drone map
([AMC portal](https://amc-en.crocontrol.hr/)); elsewhere, use your aviation authority's map.

On the map, airports get two dashed circles (red: permission needed, amber: check), military
land is red, national parks are outlined red, other protected nature amber, and helipads are red
rings. The crossed-circle button (top right, under the grid button) hides all of it, on the map
and in the card; press it again, or **Show it** in the card, to bring it back. The choice is
saved.

## Getting the mission onto the drone

DJI Fly has no import button, and the Avata 360 has no SDK (DJI's SDK list says No for
Mobile, Windows and Onboard). DJI Fly only opens missions stored under its own names, in
`/Android/data/dji.go.v5/files/waypoint/<UUID>/<UUID>.kmz` on the controller. So:

1. In DJI Fly, make a waypoint mission with 2 points, save it and close DJI Fly.
2. Plug the controller into the computer by USB. In **Send to drone**, pick your computer
   (Windows / macOS / Linux; it starts on the one you use) and press **Copy folder path**:
   - **Windows**: `This PC\DJI RC 2\Internal shared storage\Android\data\dji.go.v5\files\waypoint`.
     Paste it into File Explorer's address bar.
   - **Linux**: `/Internal shared storage/Android/data/dji.go.v5/files/waypoint`. Open the
     controller in the file manager (choose File transfer on the controller if it asks), press
     Ctrl+L and paste it at the end of the address (`mtp://<controller>`).
   - **macOS**: Finder cannot open Android devices. Use the free
     [OpenMTP](https://openmtp.ganeshrvel.com/), pick the controller and open
     `/Android/data/dji.go.v5/files/waypoint` folder by folder.

   Copy the mission's folder name (the long ID) into the box in step 3. A pasted path or
   file name works too.
3. Pick a tile and **Download KMZ**. The file already has the mission's name.
4. Keep two File Explorer windows open: **Downloads**, and the mission folder (Copy folder
   path, paste it into the address bar, Enter). Drag the file across and choose **Replace**
   (**Copy file name** helps if the browser renamed it). Open DJI Fly, open the mission and
   check the route on the map before flying. For the next flight it is just Download KMZ, drag,
   Replace.

Tested on a DJI RC 2 with the Avata 360 (2026-12-10): DJI Fly opened the app's plain KMZ once
it had the mission's name. Optionally, load the mission's own `.kmz` under **Template file**:
the route is then written into DJI Fly's file and every DJI Fly setting in it is kept. DJI Fly
(wpmz 1.0.2) keeps the waypoints only in `waylines.wpml`; the app reads them from there.

A web page cannot reach the controller itself, so the copying stays a manual step.

## Not confirmed yet

- **Which controller**: DJI's 2026-10-20 release notes (aircraft v01.00.0800, DJI Fly
  v1.21.16) add "Waypoint Flight" and RC Pro 2 support. Hands-on tests were all done on the
  RC Pro 2. The RC 2 got a firmware update in the same release, but nothing says it has
  waypoints. The first real test is opening DJI Fly's waypoint mode with the RC 2.
- **Swapping the file**: the overwrite method is documented for Mini 4 Pro/Air 3-era drones,
  not the Avata 360. It needs one real test (steps 1–4 above).
- **Limits**: DJI publishes no Avata 360 mission limits (max waypoints, height, speed). The
  "Max waypoints" field defaults to 200. Set it to whatever DJI Fly allows.

## What each height sees

![Drone view at 15, 30, 45 and 60 m](docs/altitude-preview.png)

Rendered from the same OpenStreetMap buildings the planner uses, drawn as plain blocks on flat
ground (no trees, wires or roof shapes). Rough guide for a 360 camera over family houses:

- **15 m** (streets): front walls, doors and windows up close. The best height for house fronts.
- **30 m** (garden lines): roofs plus the backs of the houses at an angle.
- **45 m**: mostly roofs; walls only at a slant. Covers whole blocks at once.
- **60 m**: a roof map. Walls are thin slivers.

## License

MIT: free for anyone to use, copy, change and put in their own apps, including paid ones.
Keep the copyright line from [LICENSE](LICENSE) in your copy. The code comes with no warranty:
check every route before you fly it.
