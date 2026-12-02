# Climate Normals Explorer

Mike Zuranski - 2026

Interactive line chart of 1991–2020 daily climate normals for GHCN stations.

## Stations

- The default station is **WASHINGTON REAGAN NATL AP** (`USW00013743`). Data for this and every station is fetched from:

  ```
  https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/<STATION_ID>.csv
  ```

- The picker is limited to the **15,322 stations that actually have files** in that NCEI directory. `metadata/normals-stations.json` is generated from the directory index and joined with local GHCN metadata (`ghcnd-stations.txt`, `ghcnd-countries.txt`) for names and coordinates. It is loaded at startup so the default DCA station can be resolved.
- Regenerate the station list after NCEI updates the directory:

  ```sh
  python3 metadata/build_normals_station_list.py
  ```

- Selecting a station makes one single fetch attempt. Successful responses are cached in memory for the session. Missing files are reported and are **not** retried automatically.
- Each station's variable menu reflects the columns present in its CSV; variables with no usable data remain visible but disabled.

## Map picker

The **Map** button opens a collapsible map below the header. Search stays available and is the primary keyboard-accessible path; the map is an alternative for browsing geographically.

- Built with [Leaflet](https://leafletjs.com/) 1.9.4 and [Leaflet.markercluster](https://github.com/Leaflet/Leaflet.markercluster) 1.5.3, loaded from jsDelivr (same CDN pattern as the chart libraries). Tiles come from OpenStreetMap and require network access; attribution is shown on the map and must not be removed per the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
- The map is created lazily the first time the panel is opened, so the initial page load pays nothing for it. All stations with coordinates are added once to a clustered layer; clicking a cluster zooms in, and clicking a marker opens a popup with **View normals** and **Compare** buttons.
- Selecting a station — from the map or the search box — highlights the matching marker in orange. The current station's popup shows a disabled **Current station** button so it is not re-fetched.
- Markers are color-coded by the station's GHCN **network code** (third character of the station ID): green for `W` (WBAN), grey for `1` (CoCoRaHS), blue for `N` (national met/hydro center), with distinct colors for `C`, `E`, `M`, `P`, `R`, `S`, and `0`. A legend under the map lists each color with its network name and station count; the selected marker keeps its network color and gains an orange ring.
- Stations without coordinates are omitted from the map; the panel reports how many were mapped.
- If the Leaflet CDN is unreachable, the panel shows a message and station search continues to work.

## Station comparison

- Click **Compare** in a station's map popup or in a search result to add that station's line to the chart. Search results also support **Shift+Enter** on the highlighted row. The primary station is the existing blue solid line; comparisons use unique colors, dashed lines, and a legend above the chart.
- Comparison lines follow the variable currently selected in the variable menu. If a comparison station lacks that variable, it stays in the legend marked **No data for this variable** and draws no line. Changing the variable again restores the line when data is available.
- Comparisons are kept when the primary station changes. If the new primary station was already being compared, it is removed from the comparison set to avoid a duplicate line.
- Up to **8** stations can be compared at once, matching the comparison color palette. Each legend entry has a **×** remove control, and **Clear comparisons** returns the chart to the primary station only.
- Comparison CSVs use the same NCEI source, fetch rules, 30-second timeout, and in-memory cache as the primary station.
