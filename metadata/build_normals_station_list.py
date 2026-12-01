#!/usr/bin/env python3
"""Build the list of stations that have 1991-2020 daily normals files.

The authoritative list comes from the NCEI directory index for the daily
normals access folder. Names, coordinates, and countries are joined from the
local GHCN metadata files.
"""

import json
import re
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
INDEX_URL = "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/"
STATIONS_FILE = BASE_DIR / "ghcnd-stations.txt"
COUNTRIES_FILE = BASE_DIR / "ghcnd-countries.txt"
OUTPUT_FILE = BASE_DIR / "normals-stations.json"

STATION_ID_RE = re.compile(r'href="([A-Z0-9]{11})\.csv"')


def fetch_index(url):
    request = urllib.request.Request(url, headers={"User-Agent": "cnormals-station-index/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return response.read().decode("utf-8", errors="replace")


def parse_countries():
    countries = {}
    with COUNTRIES_FILE.open(encoding="utf-8", errors="replace") as handle:
        for line in handle:
            code = line[:2].strip()
            name = line[3:].strip()
            if code and name:
                countries[code] = name
    return countries


def parse_stations():
    stations = {}
    with STATIONS_FILE.open(encoding="utf-8", errors="replace") as handle:
        for line in handle:
            if len(line) < 42:
                continue
            station_id = line[0:11].strip()
            if not station_id:
                continue
            stations[station_id] = {
                "name": line[41:71].strip(),
                "lat": line[12:20].strip(),
                "lon": line[21:30].strip(),
                "elev": line[31:37].strip(),
            }
    return stations


def number_or_none(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def main():
    index_html = fetch_index(INDEX_URL)
    station_ids = sorted(set(STATION_ID_RE.findall(index_html)))

    countries = parse_countries()
    stations = parse_stations()

    output = []
    missing_metadata = 0

    for station_id in station_ids:
        info = stations.get(station_id)
        if info is None:
            missing_metadata += 1
            info = {"name": station_id, "lat": "", "lon": "", "elev": ""}

        country_code = station_id[:2]
        output.append(
            {
                "id": station_id,
                "name": info["name"] or station_id,
                "lat": number_or_none(info["lat"]),
                "lon": number_or_none(info["lon"]),
                "elev": number_or_none(info["elev"]),
                "country": countries.get(country_code, country_code),
            }
        )

    output.sort(key=lambda station: (station["name"].lower(), station["id"]))
    OUTPUT_FILE.write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    print(f"Wrote {len(output):,} stations to {OUTPUT_FILE}")
    print(f"{missing_metadata} station(s) had no GHCN metadata and use their ID as the name")


if __name__ == "__main__":
    main()
