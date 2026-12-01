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
