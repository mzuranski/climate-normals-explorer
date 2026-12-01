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
- The map is created lazily the first time the panel is opened, so the initial page load pays nothing for it. All stations with coordinates are added once to a clustered layer; clicking a cluster zooms in, and clicking a marker opens a popup with a **View normals** button.
- Selecting a station — from the map or the search box — highlights the matching marker in orange. The current station's popup shows a disabled **Current station** button so it is not re-fetched.
- Markers are color-coded by the station's GHCN **network code** (third character of the station ID): green for `W` (WBAN), grey for `1` (CoCoRaHS), blue for `N` (national met/hydro center), with distinct colors for `C`, `E`, `M`, `P`, `R`, `S`, and `0`. A legend under the map lists each color with its network name and station count; the selected marker keeps its network color and gains an orange ring.
- Stations without coordinates are omitted from the map; the panel reports how many were mapped.
- If the Leaflet CDN is unreachable, the panel shows a message and station search continues to work.
