const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CATEGORY_ORDER = ["Temperature", "Degree days", "Precipitation", "Snowfall", "Snow depth", "Other"];
const DEFAULT_VARIABLE = "DLY-TAVG-NORMAL";

// Third character of a GHCN station ID: network code (see GHCND documentation).
const NETWORK_LABELS = {
  0: "Unspecified",
  1: "CoCoRaHS",
  C: "U.S. Cooperative",
  E: "ECA&D",
  M: "WMO",
  N: "National met/hydro center",
  P: "Pre-CoOp",
  R: "RAWS",
  S: "SNOTEL",
  W: "WBAN",
};
const NETWORK_ORDER = ["W", "1", "N", "C", "M", "S", "R", "E", "P", "0"];

const DEFAULT_STATION_ID = "USW00013743";
const STATION_LIST_FILE = "metadata/normals-stations.json";
const REMOTE_BASE = "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/";
const LOAD_TIMEOUT_MS = 30000;
const MAX_STATION_RESULTS = 50;

const PRIMARY_COLOR = "#2563eb";
const COMPARISON_COLORS = [
  "#dc2626",
  "#15803d",
  "#b45309",
  "#7c3aed",
  "#db2777",
  "#0f766e",
  "#ea580c",
  "#4d7c0f",
];
const MAX_COMPARISONS = COMPARISON_COLORS.length;

const els = {
  stationInput: document.getElementById("station-search"),
  stationList: document.getElementById("station-listbox"),
  stationSummary: document.getElementById("station-summary"),
  select: document.getElementById("variable"),
  reset: document.getElementById("reset-zoom"),
  toggleMap: document.getElementById("toggle-map"),
  closeMap: document.getElementById("close-map"),
  mapPanel: document.getElementById("station-map-panel"),
  mapCanvas: document.getElementById("station-map"),
  mapLegend: document.getElementById("map-legend"),
  mapStationCount: document.getElementById("map-station-count"),
  canvas: document.getElementById("chart"),
  title: document.getElementById("chart-title"),
  subtitle: document.getElementById("chart-subtitle"),
  badge: document.getElementById("data-status"),
  overlay: document.getElementById("empty-state"),
  comparisonBar: document.getElementById("comparison-bar"),
  comparisonLegend: document.getElementById("comparison-legend"),
  clearComparisons: document.getElementById("clear-comparisons"),
  comparisonStatus: document.getElementById("comparison-status"),
};

let chart = null;
let variableTypes = [];
let variables = [];
let currentVariable = null;
let labels = [];
let monthStarts = [];
let monthIndexes = [];

let stations = [];
let stationResults = [];
let stationActiveIndex = -1;
let stationQuery = "";

let selectedStation = null;
let activeStationId = null;
let stationCache = new Map();
let comparisons = [];
let loadToken = 0;
let loadController = null;

let map = null;
let clusterGroup = null;
let markerById = new Map();
let dotIcons = new Map();
let selectedDotIcons = new Map();
let selectedMarker = null;
let mapFailed = false;

class StationLoadError extends Error {}

init();

async function init() {
  showOverlay("Loading available stations…");

  try {
    const [entries, vars] = await Promise.all([
      fetchJson(STATION_LIST_FILE),
      fetchJson("metadata/vars.json"),
    ]);

    variableTypes = vars.dataTypes;
    stations = normalizeStations(entries);

    const station = stations.find((item) => item.id === DEFAULT_STATION_ID);
    if (!station) {
      throw new Error(`The default station (${DEFAULT_STATION_ID}) is missing from the station list.`);
    }

    selectedStation = station;
    setStationInput(station);
    updateStationSummary(station);

    createChart();
    wireUi();
    els.stationInput.disabled = false;
    els.toggleMap.disabled = false;

    await loadStation(station);
  } catch (error) {
    console.error(error);
    showOverlay(
      `Could not load the climate data. ${error.message} Run this folder from a local web server (for example: python3 -m http.server) and reload.`,
      true
    );
  }
}

function wireUi() {
  els.select.addEventListener("change", () => selectVariable(els.select.value));
  els.reset.addEventListener("click", () => chart.resetZoom());
  els.canvas.addEventListener("dblclick", () => chart.resetZoom());
  els.clearComparisons.addEventListener("click", () => clearComparisons());
  wireStationPicker();
  wireStationMap();
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url} (${response.status}).`);
  return response.json();
}

/** Minimal RFC 4180 parser: handles quoted fields (station names may contain commas). */
function parseCsv(text) {
  const records = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  if (records.length === 0) return { header: [], rows: [] };

  const header = records[0].map((name) => name.trim());
  const rows = records
    .slice(1)
    .filter((cells) => cells.some((cell) => cell.trim() !== ""))
    .map((cells) => {
      const record = {};
      header.forEach((name, index) => {
        record[name] = (cells[index] ?? "").trim();
      });
      return record;
    });

  return { header, rows };
}

function buildStationData(parsed) {
  const rows = parsed.rows.filter((row) => /^\d{2}-\d{2}$/.test(row.DATE));
  if (rows.length === 0) return null;

  return {
    labels: rows.map((row) => formatDate(row.DATE)),
    monthStarts: rows.map((row) => Number(row.DATE.slice(3, 5)) === 1),
    monthIndexes: rows.map((row) => Number(row.DATE.slice(0, 2)) - 1),
    variables: buildVariables(variableTypes, rows, parsed.header),
  };
}

function buildVariables(types, rows, header) {
  const columns = new Set(header);

  return types.map((type) => {
    const hasColumn = columns.has(type.id);
    const values = hasColumn ? rows.map((row) => parseNumber(row[type.id])) : null;
    const missingCount = hasColumn ? values.filter((value) => value === null).length : rows.length;

    return {
      id: type.id,
      name: type.name,
      units: type.units,
      unit: unitLabel(type.units),
      precision: Number.isInteger(type.standardOutputPrecision) ? type.standardOutputPrecision : 1,
      category: categoryFor(type.id),
      values,
      hasData: hasColumn && values.some((value) => value !== null),
      missingCount,
      total: rows.length,
    };
  });
}

function parseNumber(raw) {
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  // -9999 (and its decimal forms) marks unavailable data.
  return value <= -9999 ? null : value;
}

function categoryFor(id) {
  if (/-(TAVG|TMAX|TMIN|DUTR)-/.test(id)) return "Temperature";
  if (/-(HTDD|CLDD|GRDD)-/.test(id)) return "Degree days";
  if (id.includes("PRCP")) return "Precipitation";
  if (id.includes("SNWD")) return "Snow depth";
  if (id.includes("SNOW")) return "Snowfall";
  return "Other";
}

function unitLabel(units) {
  if (units.startsWith("fahrenheit@")) return "°F·day";
  if (units === "fahrenheit") return "°F";
  if (units === "inches") return "in";
  if (units === "percent") return "%";
  return units;
}

function formatDate(date) {
  const month = Number(date.slice(0, 2));
  const day = Number(date.slice(3, 5));
  return `${MONTHS[month - 1]} ${day}`;
}

// ---------------------------------------------------------------------------
// Station metadata and searchable picker
// ---------------------------------------------------------------------------

function normalizeStations(entries) {
  return entries.map((entry) => {
    const name = entry.name || entry.id;
    const country = entry.country || "";
    const lat = entry.lat == null || entry.lat === "" ? null : Number(entry.lat);
    const lon = entry.lon == null || entry.lon === "" ? null : Number(entry.lon);
    const elev = entry.elev == null || entry.elev === "" ? null : Number(entry.elev);
    const network = (entry.id || "").charAt(2).toUpperCase() || "0";

    return {
      id: entry.id,
      name,
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      elev: Number.isFinite(elev) ? elev : null,
      country,
      network,
      idLower: entry.id.toLowerCase(),
      nameLower: name.toLowerCase(),
      searchText: `${name} ${entry.id} ${country}`.toLowerCase(),
    };
  });
}

function wireStationPicker() {
  els.stationInput.addEventListener("focus", () => {
    els.stationInput.select();
    stationQuery = "";
    openStationList();
  });

  // Reopen after Escape or a completed selection while the input is still focused.
  els.stationInput.addEventListener("click", () => {
    if (!els.stationList.hidden) return;
    stationQuery = "";
    openStationList();
  });

  els.stationInput.addEventListener("input", () => {
    stationQuery = els.stationInput.value;
    openStationList();
  });

  els.stationInput.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (els.stationList.hidden) openStationList();
      else setActiveStation(stationActiveIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveStation(stationActiveIndex - 1);
    } else if (event.key === "Enter") {
      if (!els.stationList.hidden && stationActiveIndex >= 0) {
        event.preventDefault();
        const station = stationResults[stationActiveIndex];
        if (!station) return;

        if (event.shiftKey) {
          if (comparisonFor(station.id)) removeComparison(station.id);
          else addComparison(station);
        } else {
          chooseStation(station);
        }
      }
    } else if (event.key === "Escape") {
      closeStationList();
      setStationInput(selectedStation);
    }
  });

  els.stationInput.addEventListener("blur", () => {
    if (!els.stationList.hidden) {
      closeStationList();
      setStationInput(selectedStation);
    }
  });

  // Keep focus on the input while clicking a result.
  els.stationList.addEventListener("mousedown", (event) => event.preventDefault());

  els.stationList.addEventListener("click", (event) => {
    const compare = event.target.closest(".station-compare");
    if (compare) {
      const station = stationResults[Number(compare.dataset.index)];
      if (!station) return;
      if (comparisonFor(station.id)) removeComparison(station.id);
      else addComparison(station);
      return;
    }

    const option = event.target.closest(".station-option");
    if (!option) return;
    const station = stationResults[Number(option.dataset.index)];
    if (station) chooseStation(station);
  });
}

function openStationList() {
  els.stationList.hidden = false;
  els.stationInput.setAttribute("aria-expanded", "true");
  renderStationList();
}

function closeStationList() {
  els.stationList.hidden = true;
  els.stationInput.setAttribute("aria-expanded", "false");
  els.stationInput.removeAttribute("aria-activedescendant");
  stationActiveIndex = -1;
}

function renderStationList() {
  if (els.stationList.hidden) return;

  const query = stationQuery.trim();
  if (!query) {
    renderStationMessage(
      `Search ${stations.length.toLocaleString()} stations that have 1991–2020 daily normals.`
    );
    return;
  }

  stationResults = searchStations(query);
  stationActiveIndex = -1;
  els.stationInput.removeAttribute("aria-activedescendant");

  if (stationResults.length === 0) {
    renderStationMessage(`No stations match “${query}”.`);
    return;
  }

  els.stationList.innerHTML = "";
  const fragment = document.createDocumentFragment();

  stationResults.forEach((station, index) => {
    const row = document.createElement("li");
    row.className = "station-row";
    row.setAttribute("role", "presentation");

    const option = document.createElement("div");
    option.id = `station-option-${index}`;
    option.className = "station-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    option.dataset.index = String(index);

    const name = document.createElement("span");
    name.className = "station-name";
    name.textContent = station.name;

    const meta = document.createElement("span");
    meta.className = "station-meta";
    meta.textContent = stationMeta(station);

    option.append(name, meta);

    const compare = document.createElement("button");
    compare.type = "button";
    compare.className = "station-compare";
    compare.dataset.index = String(index);
    compare.tabIndex = -1;
    applyCompareButtonState(compare, station);

    row.append(option, compare);
    fragment.append(row);
  });

  els.stationList.append(fragment);
  setActiveStation(0);
}

function renderStationMessage(message) {
  stationResults = [];
  stationActiveIndex = -1;
  els.stationInput.removeAttribute("aria-activedescendant");
  els.stationList.innerHTML = "";

  const item = document.createElement("li");
  item.className = "station-empty";
  item.setAttribute("role", "presentation");
  item.textContent = message;
  els.stationList.append(item);
}

function searchStations(query) {
  const normalized = query.toLowerCase();
  const terms = normalized.split(/\s+/).filter(Boolean);
  const bucketsByScore = new Map();

  for (const station of stations) {
    let matchesAllTerms = true;
    for (const term of terms) {
      if (!station.searchText.includes(term)) {
        matchesAllTerms = false;
        break;
      }
    }
    if (!matchesAllTerms) continue;

    let score = 10;
    if (station.idLower === normalized) score = 100;
    else if (station.nameLower.startsWith(normalized)) score = 80;
    else if (station.idLower.startsWith(normalized)) score = 70;
    else if (station.nameLower.includes(normalized)) score = 50;
    else if (station.country.toLowerCase() === normalized) score = 40;

    // Keep at most a page of candidates per score; avoids sorting every match
    // for broad queries such as "us" or "a".
    const bucket = bucketsByScore.get(score);
    if (!bucket) {
      bucketsByScore.set(score, [station]);
    } else if (bucket.length < MAX_STATION_RESULTS) {
      bucket.push(station);
    }
  }

  const results = [];
  const scores = [...bucketsByScore.keys()].sort((a, b) => b - a);

  for (const score of scores) {
    const bucket = bucketsByScore.get(score).sort((a, b) => a.name.localeCompare(b.name));
    for (const station of bucket) {
      results.push(station);
      if (results.length === MAX_STATION_RESULTS) return results;
    }
  }

  return results;
}

function setActiveStation(index) {
  const options = els.stationList.querySelectorAll(".station-option");
  if (options.length === 0) return;

  const clamped = Math.max(0, Math.min(index, options.length - 1));
  options.forEach((option, optionIndex) => {
    const active = optionIndex === clamped;
    option.classList.toggle("is-active", active);
    option.setAttribute("aria-selected", active ? "true" : "false");
    option.closest(".station-row")?.classList.toggle("is-active", active);
  });

  stationActiveIndex = clamped;
  const activeOption = options[clamped];
  els.stationInput.setAttribute("aria-activedescendant", activeOption.id);
  activeOption.scrollIntoView({ block: "nearest" });
}

function stationLabel(station) {
  return station.name === station.id ? station.id : `${station.name} (${station.id})`;
}

function setStationInput(station) {
  const label = station ? stationLabel(station) : "";
  els.stationInput.value = label;
  els.stationInput.title = label;
}

function stationMeta(station) {
  const parts = [station.id];
  if (station.country) parts.push(station.country);
  if (Number.isFinite(station.lat) && Number.isFinite(station.lon)) {
    parts.push(formatCoordinates(station.lat, station.lon));
  }
  return parts.join(" · ");
}

function chooseStation(station) {
  closeStationList();
  selectedStation = station;
  setStationInput(station);
  updateStationSummary(station);
  syncMapSelection(station);

  if (station.id === activeStationId) return;
  loadStation(station);
}

function updateStationSummary(station) {
  const parts = [station.name, station.id];
  const country = station.country;
  if (country) parts.push(country);
  if (Number.isFinite(station.lat) && Number.isFinite(station.lon)) {
    parts.push(formatCoordinates(station.lat, station.lon));
  }
  if (Number.isFinite(station.elev)) parts.push(`${Math.round(station.elev)} m`);
  els.stationSummary.textContent = parts.join(" · ");
}

function formatCoordinates(lat, lon) {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`;
}

// ---------------------------------------------------------------------------
// Optional station map: Leaflet + OpenStreetMap, created on first open
// ---------------------------------------------------------------------------

function wireStationMap() {
  els.toggleMap.addEventListener("click", () => {
    if (els.mapPanel.hidden) openStationMap();
    else closeStationMap();
  });

  els.closeMap.addEventListener("click", () => closeStationMap(true));

  els.mapPanel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeStationMap(true);
  });
}

function openStationMap() {
  els.mapPanel.hidden = false;
  els.toggleMap.setAttribute("aria-expanded", "true");
  els.toggleMap.classList.add("is-active");
  ensureMap();

  // The container had no size while hidden; remeasure now that it is visible.
  requestAnimationFrame(() => {
    if (map) map.invalidateSize();
  });
}

function closeStationMap(returnFocus = false) {
  els.mapPanel.hidden = true;
  els.toggleMap.setAttribute("aria-expanded", "false");
  els.toggleMap.classList.remove("is-active");
  if (returnFocus) els.toggleMap.focus();
}

function ensureMap() {
  if (map || mapFailed) return;

  if (!window.L || typeof window.L.markerClusterGroup !== "function") {
    mapFailed = true;
    showMapError("The map library could not be loaded. Use station search instead.");
    return;
  }

  try {
    map = window.L.map(els.mapCanvas, {
      worldCopyJump: true,
      minZoom: 2,
    }).setView([39.5, -98.35], 4);

    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    clusterGroup = window.L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 60,
      disableClusteringAtZoom: 9,
    });

    const markers = [];
    for (const station of stations) {
      if (!Number.isFinite(station.lat) || !Number.isFinite(station.lon)) continue;

      const marker = window.L.marker([station.lat, station.lon], {
        icon: getDotIcon(station.network, false),
        title: stationLabel(station),
        riseOnHover: true,
      });
      marker.stationNetwork = station.network;
      marker.bindPopup(() => buildStationPopup(station), { maxWidth: 300, minWidth: 200 });
      markerById.set(station.id, marker);
      markers.push(marker);
    }

    clusterGroup.addLayers(markers);
    map.addLayer(clusterGroup);

    els.mapStationCount.textContent =
      markers.length === stations.length
        ? `${markers.length.toLocaleString()} stations mapped.`
        : `${markers.length.toLocaleString()} of ${stations.length.toLocaleString()} stations mapped (the rest have no coordinates).`;

    renderNetworkLegend();
    syncMapSelection(selectedStation);
  } catch (error) {
    console.error(error);
    mapFailed = true;
    showMapError("The map could not be initialised. Use station search instead.");
  }
}

function buildStationPopup(station) {
  const root = document.createElement("div");
  root.className = "station-popup";

  const name = document.createElement("strong");
  name.className = "station-popup-name";
  name.textContent = station.name;

  const meta = document.createElement("span");
  meta.className = "station-popup-meta";
  meta.textContent = stationMeta(station);

  const network = document.createElement("span");
  network.className = "station-popup-meta";
  network.textContent = `Network ${station.network} · ${NETWORK_LABELS[station.network] || "Other"}`;

  root.append(name, meta, network);

  if (Number.isFinite(station.elev)) {
    const elevation = document.createElement("span");
    elevation.className = "station-popup-meta";
    elevation.textContent = `${Math.round(station.elev)} m elevation`;
    root.append(elevation);
  }

  const actions = document.createElement("div");
  actions.className = "station-popup-actions";

  const action = document.createElement("button");
  action.type = "button";
  action.className = "popup-action";

  if (isPrimaryStation(station)) {
    action.textContent = "Current station";
    action.disabled = true;
  } else {
    action.textContent = "View normals";
    action.addEventListener("click", () => {
      map.closePopup();
      chooseStation(station);
    });
  }

  actions.append(action);

  if (!isPrimaryStation(station)) {
    const compare = document.createElement("button");
    compare.type = "button";
    compare.className = "popup-action";

    if (comparisonFor(station.id)) {
      compare.textContent = "Remove comparison";
      compare.addEventListener("click", () => {
        map.closePopup();
        removeComparison(station.id);
      });
    } else if (comparisons.length >= MAX_COMPARISONS) {
      compare.textContent = "Compare";
      compare.disabled = true;
      compare.title = `Up to ${MAX_COMPARISONS} stations can be compared at once.`;
    } else {
      compare.textContent = "Compare";
      compare.addEventListener("click", () => {
        map.closePopup();
        addComparison(station);
      });
    }

    actions.append(compare);
  }

  root.append(actions);
  return root;
}

function networkClass(code) {
  return NETWORK_LABELS[code] ? `net-${code.toLowerCase()}` : "net-other";
}

function getDotIcon(network, selected) {
  const cache = selected ? selectedDotIcons : dotIcons;
  const cached = cache.get(network);
  if (cached) return cached;

  const size = selected ? 16 : 9;
  const icon = window.L.divIcon({
    className: `map-dot ${networkClass(network)}${selected ? " is-selected" : ""}`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });

  cache.set(network, icon);
  return icon;
}

function renderNetworkLegend() {
  const counts = new Map();

  for (const station of stations) {
    if (!Number.isFinite(station.lat) || !Number.isFinite(station.lon)) continue;
    counts.set(station.network, (counts.get(station.network) || 0) + 1);
  }

  const codes = [...counts.keys()].sort((a, b) => {
    const aIndex = NETWORK_ORDER.indexOf(a);
    const bIndex = NETWORK_ORDER.indexOf(b);
    return (
      (aIndex === -1 ? NETWORK_ORDER.length : aIndex) -
      (bIndex === -1 ? NETWORK_ORDER.length : bIndex)
    );
  });

  els.mapLegend.innerHTML = "";
  const fragment = document.createDocumentFragment();

  for (const code of codes) {
    const item = document.createElement("li");

    const swatch = document.createElement("span");
    swatch.className = `swatch ${networkClass(code)}`;
    swatch.setAttribute("aria-hidden", "true");

    const label = document.createElement("span");
    label.textContent = `${NETWORK_LABELS[code] || "Other"} (${counts.get(code).toLocaleString()})`;

    item.append(swatch, label);
    fragment.append(item);
  }

  els.mapLegend.append(fragment);
  els.mapLegend.hidden = false;
}

function syncMapSelection(station) {
  if (!map) return;

  if (selectedMarker) {
    selectedMarker.setIcon(getDotIcon(selectedMarker.stationNetwork, false));
    selectedMarker.setZIndexOffset(0);
    selectedMarker = null;
  }

  if (!station) return;

  const marker = markerById.get(station.id);
  if (!marker) return;

  marker.setIcon(getDotIcon(marker.stationNetwork, true));
  marker.setZIndexOffset(1000);
  selectedMarker = marker;
}

function showMapError(message) {
  els.mapCanvas.hidden = true;
  els.mapStationCount.textContent = message;
  els.mapStationCount.classList.add("is-error");
}

// ---------------------------------------------------------------------------
// Station data loading: one attempt per selection, cached in memory
// ---------------------------------------------------------------------------

async function fetchStationData(station, signal) {
  const cached = stationCache.get(station.id);
  if (cached) return cached;

  const url = `${REMOTE_BASE}${encodeURIComponent(station.id)}.csv`;
  const response = await fetch(url, { signal });

  if (!response.ok) {
    if (response.status === 404) {
      throw new StationLoadError(
        `No 1991–2020 daily normals are available for ${station.name} (${station.id}). Choose another station.`
      );
    }
    throw new StationLoadError(
      `NCEI returned HTTP ${response.status} for ${station.name}. Choose another station.`
    );
  }

  const text = await response.text();
  const parsed = parseCsv(text);

  if (!variableTypes.some((type) => parsed.header.includes(type.id))) {
    throw new StationLoadError(
      `The file for ${station.name} is not in the expected daily-normals format.`
    );
  }

  const data = buildStationData(parsed);
  if (!data || !data.variables.some((variable) => variable.hasData)) {
    throw new StationLoadError(`No usable daily normals were found for ${station.name}.`);
  }

  stationCache.set(station.id, data);
  return data;
}

async function loadStation(station) {
  const token = ++loadToken;

  if (loadController) {
    loadController.abort();
    loadController = null;
  }

  const cached = stationCache.get(station.id);
  if (cached) {
    applyStationData(cached, station);
    return;
  }

  const controller = new AbortController();
  loadController = controller;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, LOAD_TIMEOUT_MS);

  showOverlay(`Loading daily normals for ${station.name}…`);
  els.select.disabled = true;
  els.badge.hidden = true;

  try {
    const data = await fetchStationData(station, controller.signal);
    if (token !== loadToken) return;
    applyStationData(data, station);
  } catch (error) {
    if (token !== loadToken) return;

    let message;
    if (timedOut) {
      message = `NCEI did not respond within 30 seconds for ${station.name}. Choose a station to try again.`;
    } else if (error.name === "AbortError") {
      return;
    } else if (error instanceof StationLoadError) {
      message = error.message;
    } else {
      message = `Could not download daily normals for ${station.name}. Check your connection and choose a station to try again.`;
      console.error(error);
    }

    showOverlay(message, true);
    els.select.disabled = true;
    els.badge.hidden = true;
    activeStationId = null;
  } finally {
    clearTimeout(timer);
    if (loadController === controller) loadController = null;
  }
}

function applyStationData(data, station) {
  const preferredVariable = currentVariable?.id;

  labels = data.labels;
  monthStarts = data.monthStarts;
  monthIndexes = data.monthIndexes;
  variables = data.variables;

  selectedStation = station;
  activeStationId = station.id;

  for (const entry of comparisons) {
    if (entry.station.id !== station.id) continue;
    if (entry.controller) entry.controller.abort();
    if (entry.timer) clearTimeout(entry.timer);
  }
  comparisons = comparisons.filter((entry) => entry.station.id !== station.id);

  chart.data.labels = labels;
  chart.resetZoom();

  rebuildVariableSelect(preferredVariable);

  setStationInput(station);
  updateStationSummary(station);
  syncMapSelection(station);
  els.select.disabled = false;
  els.reset.disabled = false;
  document.title = `${station.name} · Climate Normals`;
  hideOverlay();

  updateStationCompareButtons();
  chart.update();
}

// ---------------------------------------------------------------------------
// Chart and variable menu
// ---------------------------------------------------------------------------

function populateSelect() {
  const fragment = document.createDocumentFragment();

  for (const category of CATEGORY_ORDER) {
    const items = variables.filter((variable) => variable.category === category);
    if (items.length === 0) continue;

    const group = document.createElement("optgroup");
    group.label = category;

    for (const variable of items) {
      const option = document.createElement("option");
      option.value = variable.id;
      option.textContent = variable.hasData ? variable.name : `${variable.name} — no data`;
      option.disabled = !variable.hasData;
      group.appendChild(option);
    }

    fragment.appendChild(group);
  }

  els.select.appendChild(fragment);
}

function rebuildVariableSelect(preferredId) {
  els.select.innerHTML = "";
  populateSelect();

  const next =
    variables.find((variable) => variable.id === preferredId && variable.hasData) ||
    variables.find((variable) => variable.id === DEFAULT_VARIABLE && variable.hasData) ||
    variables.find((variable) => variable.hasData);

  if (!next) throw new StationLoadError("No usable daily normals were found for this station.");

  els.select.value = next.id;
  selectVariable(next.id);
}

function createChart() {
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = "#475569";

  chart = new Chart(els.canvas, {
    type: "line",
    data: {
      labels,
      datasets: [],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label(context) {
              const station = context.dataset.stationName || context.dataset.label || "Station";
              if (context.parsed.y == null) return `${station}: no data`;
              const value = context.parsed.y.toFixed(currentVariable?.precision ?? 1);
              return `${station}: ${value} ${currentVariable?.unit ?? ""}`.trim();
            },
          },
        },
        zoom: {
          limits: { x: { minRange: 10 } },
          zoom: {
            wheel: { enabled: true, speed: 0.08 },
            pinch: { enabled: true },
            drag: {
              enabled: true,
              backgroundColor: "rgba(37, 99, 235, 0.12)",
              borderColor: "rgba(37, 99, 235, 0.5)",
            },
          },
          pan: { enabled: true, mode: "x", modifierKey: "shift" },
        },
      },
      scales: {
        x: {
          grid: {
            display: true,
            drawTicks: false,
            color(context) {
              const index = context.tick?.value ?? context.index;
              return monthStarts[index] ? "#e2e8f0" : "transparent";
            },
          },
          border: { color: "#e2e8f0" },
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            callback(value, index) {
              return monthStarts[index] ? MONTHS[monthIndexes[index]] : "";
            },
          },
        },
        y: {
          beginAtZero: false,
          grid: { color: "#eef2f7" },
          border: { display: false },
          title: { display: true, text: "" },
        },
      },
    },
  });
}

function selectVariable(id) {
  const variable = variables.find((item) => item.id === id);
  if (!variable || !variable.hasData) return;

  currentVariable = variable;

  chart.options.scales.y.title.text = variable.unit;
  chart.options.scales.y.beginAtZero = variable.unit !== "°F";
  rebuildChartDatasets();
  chart.update();

  els.title.textContent = variable.name;
  els.badge.hidden = variable.missingCount === 0;
  els.badge.textContent = `${variable.missingCount} of ${variable.total} days unavailable`;
}

// ---------------------------------------------------------------------------
// Station comparison: extra datasets that follow the selected variable
// ---------------------------------------------------------------------------

function isPrimaryStation(station) {
  return Boolean(station) && (station.id === activeStationId || station.id === selectedStation?.id);
}

function comparisonFor(stationId) {
  return comparisons.find((entry) => entry.station.id === stationId) || null;
}

function nextComparisonColor() {
  const used = new Set(comparisons.map((entry) => entry.color));
  return COMPARISON_COLORS.find((color) => !used.has(color)) || null;
}

function announceComparison(message) {
  if (!els.comparisonStatus) return;
  els.comparisonStatus.textContent = "";
  window.setTimeout(() => {
    els.comparisonStatus.textContent = message;
  }, 30);
}

function applyCompareButtonState(button, station) {
  const compared = comparisonFor(station.id);
  const primary = isPrimaryStation(station);

  button.classList.toggle("is-comparing", Boolean(compared));
  button.disabled = false;
  button.removeAttribute("title");

  if (primary) {
    button.textContent = "Current";
    button.disabled = true;
    button.title = "This is the primary station.";
    button.setAttribute("aria-label", `${station.name} is the primary station`);
  } else if (compared) {
    button.textContent = "Remove";
    button.title = `Remove ${station.name} from the comparison.`;
    button.setAttribute("aria-label", `Remove ${station.name} from the comparison`);
  } else if (comparisons.length >= MAX_COMPARISONS) {
    button.textContent = "Compare";
    button.disabled = true;
    button.title = `Up to ${MAX_COMPARISONS} stations can be compared at once.`;
    button.setAttribute("aria-label", `Compare with ${station.name}, comparison limit reached`);
  } else {
    button.textContent = "Compare";
    button.title = "Compare with the current station (Shift+Enter).";
    button.setAttribute("aria-label", `Compare with ${station.name}`);
  }
}

function updateStationCompareButtons() {
  if (els.stationList.hidden) return;

  for (const button of els.stationList.querySelectorAll(".station-compare")) {
    const station = stationResults[Number(button.dataset.index)];
    if (station) applyCompareButtonState(button, station);
  }
}

function refreshComparisonView() {
  if (!chart) return;
  rebuildChartDatasets();
  chart.update();
  updateStationCompareButtons();
}

function addComparison(station) {
  if (!station) return;

  if (isPrimaryStation(station)) {
    announceComparison(`${station.name} is already the primary station.`);
    return;
  }
  if (comparisonFor(station.id)) {
    announceComparison(`${station.name} is already being compared.`);
    return;
  }
  if (comparisons.length >= MAX_COMPARISONS) {
    announceComparison(`You can compare up to ${MAX_COMPARISONS} stations at once.`);
    return;
  }

  const color = nextComparisonColor();
  if (!color) return;

  const cached = stationCache.get(station.id);
  const entry = {
    station,
    data: cached || null,
    status: cached ? "ready" : "loading",
    error: "",
    color,
    controller: null,
    timer: null,
  };

  comparisons.push(entry);
  refreshComparisonView();
  announceComparison(`Added ${station.name} to the comparison.`);

  if (!cached) loadComparisonData(entry);
}

async function loadComparisonData(entry) {
  const controller = new AbortController();
  entry.controller = controller;
  let timedOut = false;

  entry.timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, LOAD_TIMEOUT_MS);

  try {
    const data = await fetchStationData(entry.station, controller.signal);
    if (!comparisons.includes(entry)) return;

    entry.data = data;
    entry.status = "ready";
    entry.error = "";
    refreshComparisonView();
    announceComparison(`Loaded comparison data for ${entry.station.name}.`);
  } catch (error) {
    if (!comparisons.includes(entry)) return;

    entry.status = "error";
    entry.error = timedOut
      ? "The request timed out."
      : error instanceof StationLoadError
        ? error.message
        : "Could not download data.";

    refreshComparisonView();
    announceComparison(`Could not load comparison data for ${entry.station.name}.`);

    if (!(error instanceof StationLoadError) && error.name !== "AbortError") {
      console.error(error);
    }
  } finally {
    clearTimeout(entry.timer);
    entry.timer = null;
    if (entry.controller === controller) entry.controller = null;
  }
}

function removeComparison(stationId) {
  const index = comparisons.findIndex((entry) => entry.station.id === stationId);
  if (index === -1) return;

  const [entry] = comparisons.splice(index, 1);
  if (entry.controller) entry.controller.abort();
  if (entry.timer) clearTimeout(entry.timer);

  refreshComparisonView();
  announceComparison(`Removed ${entry.station.name} from the comparison.`);
}

function clearComparisons() {
  if (comparisons.length === 0) return;

  const count = comparisons.length;
  for (const entry of comparisons) {
    if (entry.controller) entry.controller.abort();
    if (entry.timer) clearTimeout(entry.timer);
  }

  comparisons = [];
  refreshComparisonView();
  announceComparison(`Cleared ${count} comparison${count === 1 ? "" : "s"}.`);
}

function comparisonStatus(entry) {
  if (entry.status === "loading") {
    return { text: "Loading…", warning: false, title: "Comparison data is loading." };
  }
  if (entry.status === "error") {
    return { text: "Unavailable", warning: true, title: entry.error || "Comparison data could not be loaded." };
  }

  const variable = currentVariable
    ? entry.data?.variables.find((item) => item.id === currentVariable.id)
    : null;

  if (!variable || !variable.hasData) {
    return {
      text: "No data for this variable",
      warning: true,
      title: currentVariable
        ? `This station has no data for ${currentVariable.name}.`
        : "This station has no data for the selected variable.",
    };
  }

  return { text: entry.station.id, warning: false, title: entry.station.name };
}

function buildLegendItem({ name, meta, title, color, comparison, warning = false, onRemove }) {
  const item = document.createElement("li");
  item.className = "comparison-item";

  const swatch = document.createElement("span");
  swatch.className = `line-swatch${comparison ? " is-comparison" : ""}`;
  swatch.style.borderTopColor = color;
  swatch.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.className = "comparison-text";

  const label = document.createElement("span");
  label.className = "comparison-name";
  label.textContent = name;
  label.title = name;

  const note = document.createElement("span");
  note.className = `comparison-meta${warning ? " is-warning" : ""}`;
  note.textContent = meta;
  if (title) note.title = title;

  text.append(label, note);
  item.append(swatch, text);

  if (onRemove) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "legend-remove";
    remove.textContent = "×";
    remove.title = `Remove ${name} from the comparison.`;
    remove.setAttribute("aria-label", `Remove ${name} from the comparison`);
    remove.addEventListener("click", onRemove);
    item.append(remove);
  }

  return item;
}

function renderComparisonLegend() {
  const active = comparisons.length > 0;
  els.comparisonBar.hidden = !active;
  els.comparisonLegend.innerHTML = "";

  if (!active) return;

  const fragment = document.createDocumentFragment();

  if (selectedStation) {
    fragment.append(
      buildLegendItem({
        name: selectedStation.name,
        meta: "Primary station",
        title: selectedStation.id,
        color: PRIMARY_COLOR,
        comparison: false,
      })
    );
  }

  for (const entry of comparisons) {
    const status = comparisonStatus(entry);
    fragment.append(
      buildLegendItem({
        name: entry.station.name,
        meta: status.text,
        title: status.title,
        color: entry.color,
        comparison: true,
        warning: status.warning,
        onRemove: () => removeComparison(entry.station.id),
      })
    );
  }

  els.comparisonLegend.append(fragment);
}

function updateChartSubtitle() {
  if (!currentVariable) return;

  const count = comparisons.length;
  const suffix = count ? ` · comparing ${count} station${count === 1 ? "" : "s"}` : "";
  els.subtitle.textContent = `${currentVariable.unit} · daily value · 1991–2020 normal${suffix}`;

  const ariaSuffix = count
    ? ` comparing ${count} station${count === 1 ? "" : "s"}`
    : "";
  els.canvas.setAttribute(
    "aria-label",
    `${currentVariable.name}, daily line chart for 1991–2020 normals${ariaSuffix}`
  );
}

function comparisonValues(entry) {
  if (!entry.data || !currentVariable) return null;

  const variable = entry.data.variables.find((item) => item.id === currentVariable.id);
  if (!variable || !variable.hasData) return null;

  const byDate = new Map();
  entry.data.labels.forEach((label, index) => {
    byDate.set(label, variable.values[index]);
  });

  return labels.map((label) => (byDate.has(label) ? byDate.get(label) : null));
}

function buildPrimaryDataset() {
  return {
    label: selectedStation?.name || "",
    stationName: selectedStation?.name || "",
    stationId: selectedStation?.id || null,
    isPrimary: true,
    data: currentVariable?.values || [],
    borderColor: PRIMARY_COLOR,
    backgroundColor: "rgba(37, 99, 235, 0.08)",
    borderWidth: 2,
    fill: true,
    tension: 0.25,
    pointRadius: 0,
    pointHoverRadius: 5,
    pointHoverBackgroundColor: PRIMARY_COLOR,
    pointHoverBorderColor: "#ffffff",
    pointHoverBorderWidth: 2,
    spanGaps: false,
  };
}

function buildComparisonDataset(entry) {
  const values = comparisonValues(entry);
  const hasValues = Boolean(values && values.some((value) => value !== null));

  return {
    label: entry.station.name,
    stationName: entry.station.name,
    stationId: entry.station.id,
    isPrimary: false,
    data: values || [],
    hidden: !hasValues,
    borderColor: entry.color,
    backgroundColor: "transparent",
    borderWidth: 2,
    borderDash: [6, 4],
    fill: false,
    tension: 0.25,
    pointRadius: 0,
    pointHoverRadius: 5,
    pointHoverBackgroundColor: entry.color,
    pointHoverBorderColor: "#ffffff",
    pointHoverBorderWidth: 2,
    spanGaps: false,
  };
}

function rebuildChartDatasets() {
  if (!chart) return;

  const datasets = [];
  if (currentVariable && selectedStation) datasets.push(buildPrimaryDataset());

  for (const entry of comparisons) {
    datasets.push(buildComparisonDataset(entry));
  }

  chart.data.datasets = datasets;
  chart.data.labels = labels;
  updateChartSubtitle();
  renderComparisonLegend();
}

function showOverlay(message, fatal = false) {
  els.overlay.textContent = message;
  els.overlay.classList.toggle("is-fatal", fatal);
  els.overlay.hidden = false;
}

function hideOverlay() {
  els.overlay.hidden = true;
}
