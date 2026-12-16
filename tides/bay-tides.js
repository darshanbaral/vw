"use strict";
const $ = (id) => document.getElementById(id),
  DAY = 86400000,
  STEP = 360000;
const PRESET_STORAGE_KEY = "bay-tides-preset-days";
const THEME_STORAGE_KEY = "bay-tides-color-scheme";
const DEFAULT_PRESET_DAYS = 1;
const AUTO_REFRESH_INTERVAL = 5 * 60000;
const presetButtons = Array.from(document.querySelectorAll("[data-days]"));
const cssColor = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const TIME_ZONES = {
  utc: { label: "UTC", timeZone: "UTC" },
  viewer: {
    label: "Viewer's time",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  },
  bay: { label: "Bay Area time", timeZone: "America/Los_Angeles" },
};
let timeZoneMode,
  timeZone,
  dateFormatter,
  dateTimeFormatter,
  timeFormatter,
  axisFormatter;
function configureTimeZone(mode) {
  if (!Object.hasOwn(TIME_ZONES, mode)) throw Error("Unknown time zone");
  timeZoneMode = mode;
  timeZone = TIME_ZONES[mode].timeZone;
  dateFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  timeFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  axisFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
  });
}
configureTimeZone("bay");
const SOURCES = [
  {
    key: "palo",
    id: "9414525",
    name: "Palo Alto Yacht Harbor",
    color: cssColor("--series-palo"),
    kind: "highlow",
    label: "Palo Alto · approximate",
    csvLabel: "NOAA high/low prediction",
    minTop: 11,
    datum: "MLLW",
    referenceLevels: [9, 10],
    lineType: "dashed",
  },
  {
    key: "coyote",
    id: "9414575",
    name: "Coyote Creek",
    color: cssColor("--series-coyote"),
    kind: "highlow",
    label: "Coyote Creek · approximate",
    csvLabel: "NOAA high/low prediction",
    minTop: 12,
    datum: "MLLW",
    referenceLevels: [10, 11],
    lineType: "solid",
  },
  {
    key: "mayfield",
    id: "7050",
    name: "Mayfield Slough",
    color: cssColor("--series-mayfield"),
    kind: "valley",
    label: "Mayfield Slough · gage 7050",
    csvLabel: "gage 7050 water level",
    minTop: 10,
    datum: "NAVD88",
    sampleInterval: 15 * 60000,
    lineType: "solid",
  },
  {
    key: "redwood",
    id: "9414523",
    name: "Redwood City",
    color: cssColor("--series-redwood"),
    kind: "departure",
    label: "Redwood City · Δ",
    csvLabel: "observed minus predicted",
    lineType: "solid",
    showZeroLine: true,
  },
  {
    key: "sf",
    id: "9414290",
    name: "San Francisco",
    color: cssColor("--series-sf"),
    kind: "departure",
    label: "San Francisco · Δ",
    csvLabel: "observed minus predicted",
    lineType: "solid",
  },
];
let loaded = null,
  datasets = {},
  nextPeaks = {},
  busy = false,
  activePresetDays = null,
  zoom = [0, 100];
const initChart = (id) => echarts.init($(id), null, { renderer: "canvas" });
const tideSources = SOURCES.filter((source) => source.kind !== "departure");
const tideViews = tideSources.map((source) => ({
  plot: initChart(source.key + "-chart"),
  empty: $(source.key + "-empty"),
  sources: [source],
  summary: $("tide-data-summary"),
}));
const departureView = {
  plot: initChart("delta-chart"),
  empty: $("delta-empty"),
  sources: SOURCES.filter((source) => source.kind === "departure"),
  summary: $("departure-data-summary"),
};
const deltaChart = departureView.plot;
const charts = [...tideViews, departureView];
const sliderView = tideViews.at(-1);
const number = (v) =>
  v !== null &&
  v !== undefined &&
  String(v).trim() !== "" &&
  Number.isFinite(Number(v))
    ? Number(v)
    : null;
const parseTime = (t) => {
  const normalized = t.replace(" ", "T");
  return Date.parse(
    /[zZ]|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : normalized + "Z",
  );
};
function dateInZone(t) {
  const p = dateFormatter.formatToParts(t);
  return ["year", "month", "day"]
    .map((k) => p.find((x) => x.type === k).value)
    .join("-");
}
function addDays(s, n) {
  return new Date(Date.parse(s + "T12:00:00Z") + n * DAY)
    .toISOString()
    .slice(0, 10);
}
function zonedMidnight(date) {
  const utcMidnight = Date.parse(date + "T00:00:00Z");
  let lower = utcMidnight - 2 * DAY;
  let upper = utcMidnight + 2 * DAY;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (dateInZone(middle) < date) lower = middle + 1;
    else upper = middle;
  }
  if (dateInZone(lower) !== date)
    throw Error("This calendar date does not exist in the selected time zone.");
  return lower;
}
function selectedRange() {
  const start = $("start").value,
    end = $("end").value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end))
    throw Error("Choose valid start and end dates.");
  if (
    ![start, end].every((date) => {
      const timestamp = Date.parse(date + "T00:00:00Z");
      return (
        Number.isFinite(timestamp) &&
        new Date(timestamp).toISOString().slice(0, 10) === date
      );
    })
  )
    throw Error("Choose valid start and end dates.");
  const days = Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1;
  if (days < 1 || days > 31)
    throw Error(
      "Choose a range of 1–31 calendar days, with the end on or after the start.",
    );
  return {
    start,
    end,
    min: zonedMidnight(start),
    max: zonedMidnight(addDays(end, 1)),
    timeZone,
  };
}
function fmt(timestamp, formatter = dateTimeFormatter) {
  return formatter.format(timestamp);
}
function height(v, signed = false) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return (signed && v > 0 ? "+" : "") + v.toFixed(2);
}
function unit() {
  return "ft";
}
function apiDate(t) {
  return new Date(t)
    .toISOString()
    .slice(0, 16)
    .replace(/-/g, "")
    .replace("T", " ");
}
async function request(station, product, begin, end, interval) {
  if (product === "water_level" || interval === "6") {
    begin = Math.floor(begin / STEP) * STEP;
    end = Math.floor(end / STEP) * STEP;
  }
  if (product === "water_level" && end - begin > 30 * DAY) {
    const cut = begin + 30 * DAY - STEP;
    const parts = await Promise.all([
      request(station, product, begin, cut, interval),
      request(station, product, cut + STEP, end, interval),
    ]);
    return { data: parts.flatMap((p) => p.data || []) };
  }
  const params = new URLSearchParams({
    application: "BayTidesStandalone",
    station,
    product,
    begin_date: apiDate(begin),
    end_date: apiDate(end),
    datum: "MLLW",
    units: "english",
    time_zone: "gmt",
    format: "json",
  });
  if (interval) params.set("interval", interval);
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(
      "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?" + params,
      { signal: controller.signal, cache: "no-store" },
    );
    if (!response.ok) throw Error("NOAA HTTP " + response.status);
    const json = await response.json();
    if (json.error) throw Error(json.error.message || "NOAA returned an error");
    return json;
  } catch (e) {
    if (e.name === "AbortError")
      throw Error("NOAA request timed out (30 seconds). Try Refresh data.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
function points(rows) {
  return rows
    .map((r) => ({
      t: parseTime(r.t),
      v: number(r.v),
      type: r.type,
      q: r.q || "",
      f: r.f || "",
    }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);
}
function joinDelta(observed, predicted, min, max) {
  const predictions = new Map(predicted.map((p) => [p.t, p.v]));
  return observed
    .filter((p) => p.t >= min && p.t < max)
    .map((p) => {
      const pv = predictions.get(p.t);
      return {
        ...p,
        observed: p.v,
        predicted: pv ?? null,
        v: p.v !== null && pv !== null && pv !== undefined ? p.v - pv : null,
      };
    });
}
function gapData(rows, interval = STEP) {
  const out = [];
  for (const p of rows) {
    if (out.length && p.t - out[out.length - 1][0] > interval * 1.5)
      out.push([p.t - interval, null]);
    out.push([p.t, p.v === null ? null : p.v]);
  }
  return out;
}
function interpolate(rows, min, max) {
  const result = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i];
    if (a.v === null || b.v === null || b.t - a.t > 14 * 3600000) continue;
    const times = [a.t];
    for (let t = Math.ceil(a.t / STEP) * STEP; t < b.t; t += STEP)
      if (t > a.t) times.push(t);
    times.push(b.t);
    for (const t of times) {
      if (t < min || t >= max) continue;
      const v =
        a.v +
        ((b.v - a.v) * (1 - Math.cos((Math.PI * (t - a.t)) / (b.t - a.t)))) / 2;
      if (result.at(-1)?.t !== t) result.push({ t, v });
    }
  }
  return result;
}
function prepareDataset(dataset, range, source) {
  let latest = null;
  let maxHeight = 0;
  for (const point of dataset.rows) {
    if (point.v === null) continue;
    latest = point;
    maxHeight = Math.max(maxHeight, point.v);
  }
  return {
    ...dataset,
    byTime: new Map(dataset.rows.map((point) => [point.t, point])),
    chartData: gapData(dataset.rows, source.sampleInterval),
    highLowData:
      source.kind === "highlow"
        ? dataset.raw
            .filter(
              (point) =>
                point.t >= range.min && point.t < range.max && point.v !== null,
            )
            .map((point) => [point.t, point.v])
        : [],
    hasData: latest !== null,
    latest,
    top:
      source.minTop === undefined
        ? undefined
        : Math.max(source.minTop, Math.ceil(maxHeight + 0.3)),
  };
}
async function loadStation(source, range, now) {
  if (source.kind === "valley") {
    const pacificDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    // Valley Water's API accepts Pacific calendar dates.
    const startDate = pacificDate.format(range.min);
    const endDate = pacificDate.format(range.max - 1);
    const url =
      "https://alertdata.valleywater.org/SensorData/" +
      encodeURIComponent(source.id) +
      "/range/" +
      startDate +
      "/" +
      endDate;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw Error("Valley Water HTTP " + response.status);
    const json = await response.json();
    const rows = (json.data || [])
      .map((point) => ({
        t: parseTime(point.timestamp),
        v: number(point.value),
      }))
      .filter(
        (point) =>
          Number.isFinite(point.t) &&
          point.t >= range.min &&
          point.t < range.max &&
          point.v !== null,
      )
      .sort((a, b) => a.t - b.t);
    return { raw: rows, rows };
  }
  if (source.kind === "highlow") {
    const response = await request(
      source.id,
      "predictions",
      range.min - DAY,
      range.max + DAY,
      "hilo",
    );
    const raw = points(response.predictions || []);
    return {
      raw,
      rows: interpolate(raw, range.min, range.max),
    };
  }
  if (source.kind === "prediction") {
    const response = await request(
      source.id,
      "predictions",
      range.min,
      range.max - 1,
      "6",
    );
    const rows = points(response.predictions || []).filter(
      (point) => point.t >= range.min && point.t < range.max,
    );
    return { raw: rows, rows };
  }
  const end = Math.min(range.max - 1, now);
  if (end < range.min)
    return { raw: [], rows: [] };
  const results = await Promise.allSettled([
    request(source.id, "water_level", range.min, end),
    request(source.id, "predictions", range.min, end, "6"),
  ]);
  const errors = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [
          (index === 0 ? "Observations: " : "Predictions: ") +
            errorMessage(result.reason),
        ]
      : [],
  );
  if (errors.length) throw Error(errors.join(" · "));
  const rows = joinDelta(
    points(results[0].value.data || []),
    points(results[1].value.predictions || []),
    range.min,
    range.max,
  );
  return { raw: rows, rows };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function nextHighTide(rows, now) {
  return (
    rows.find(
      (point) => point.type === "H" && point.v !== null && point.t > now,
    ) || null
  );
}
async function loadNextPeak(source, now) {
  const response = await request(
    source.id,
    "predictions",
    now,
    now + 2 * DAY,
    "hilo",
  );
  return nextHighTide(points(response.predictions || []), now);
}
function setLoading(isLoading) {
  busy = isLoading;
  for (const id of ["apply", "refresh", "csv", "start", "end"])
    $(id).disabled = isLoading;
  presetButtons.forEach((button) => {
    button.disabled = isLoading;
  });
  document.querySelectorAll("[data-time-zone]").forEach((button) => {
    button.disabled = isLoading;
  });
  for (const { plot } of charts)
    plot.getDom().setAttribute("aria-busy", String(isLoading));
}
function updateLoadStatus() {
  const available = SOURCES.filter(({ key }) => datasets[key].hasData).length;
  const pending = SOURCES.filter(({ key }) => datasets[key].loading);
  const failures = SOURCES.filter(({ key }) => datasets[key].error);
  $("status").textContent =
    available +
    "/" +
    SOURCES.length +
    " series available · " +
    (pending.length
      ? "loading " + pending.map(({ name }) => name).join(", ")
      : (failures.length ? "checked " : "fetched ") +
        fmt(Date.now(), timeFormatter));
  $("notice").textContent = failures.length
    ? failures.map(({ key, name }) => name + ": " + datasets[key].error).join(" | ")
    : !pending.length && available === 0
      ? "No usable tide or gage data returned for this range. Try another date range."
      : "";
}
async function load(reset = false, keepWindow = false) {
  if (busy) return;
  const now = Date.now();
  const presetDays = !reset && loaded ? loaded.presetDays : activePresetDays;
  let range;
  try {
    if (keepWindow && loaded) {
      range = loaded;
    } else if (presetDays) {
      const min = now - DAY / 2;
      const max = now + presetDays * DAY;
      range = {
        start: dateInZone(min),
        end: dateInZone(max - 1),
        min,
        max,
        timeZone,
        presetDays,
      };
      if (activePresetDays) {
        $("start").value = range.start;
        $("end").value = range.end;
      }
    } else {
      range = reset || !loaded ? selectedRange() : loaded;
    }
  } catch (e) {
    $("notice").textContent = e.message;
    return;
  }
  const sameWindow =
    range.min === loaded?.min &&
    range.max === loaded?.max &&
    range.timeZone === loaded?.timeZone;
  const previousDatasets = sameWindow ? datasets : {};
  setLoading(true);
  loaded = range;
  if (reset) zoom = [0, 100];
  try {
    datasets = Object.fromEntries(
      SOURCES.map((source) => [
        source.key,
        {
          ...(previousDatasets[source.key] ||
            prepareDataset({ rows: [], raw: [] }, range, source)),
          error: "",
          loading: true,
        },
      ]),
    );
    nextPeaks = Object.fromEntries(
      tideSources.map(({ key }) => [
        key,
        nextPeaks[key]?.point?.t > now ? nextPeaks[key] : undefined,
      ]),
    );
    updateLoadStatus();
    updateCards();
    render();

    const results = await Promise.allSettled([
      ...SOURCES.map(async (source) => {
        try {
          const data = await loadStation(source, range, now);
          datasets[source.key] = prepareDataset(data, range, source);
        } catch (error) {
          const data = datasets[source.key];
          data.loading = false;
          data.error =
            errorMessage(error) + (data.hasData ? " Showing last available data." : "");
        }
        updateLoadStatus();
        updateCards();
        render();
      }),
      ...tideSources.map(async (source) => {
        if (source.kind !== "highlow") return;
        try {
          nextPeaks[source.key] = { point: await loadNextPeak(source, now) };
        } catch (error) {
          nextPeaks[source.key] = { error: errorMessage(error) };
        }
        updateCards();
      }),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  } catch (error) {
    $("notice").textContent = errorMessage(error);
    $("status").textContent =
      "Unable to update the dashboard. Try Refresh data.";
  } finally {
    setLoading(false);
  }
}
function qualityLabel(quality, showUnknown = false) {
  if (quality === "p") return "preliminary";
  if (quality === "v") return "verified";
  return showUnknown && quality ? quality : "quality unspecified";
}
function escapeHtml(value) {
  const entities = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return String(value).replace(/[&<>"']/g, (character) => entities[character]);
}
function updateCards() {
  for (const { key: prefix } of SOURCES.filter(
    (source) => source.kind === "departure",
  )) {
    const data = datasets[prefix];
    const p = data?.latest;
    const value = $(prefix + "-value");
    const popup = $(prefix + "-detail");
    const isPreliminary = p?.q === "p";
    const flags =
      p?.f && p.f.split(",").some((flag) => flag !== "0")
        ? "NOAA flags " + p.f
        : "";
    value.textContent = p ? height(p.v, true) + " " + unit() : "—";
    const details = [isPreliminary ? "Preliminary" : "", flags]
      .filter(Boolean)
      .join(" · ");
    value.title = details;
    value.disabled = !details;
    popup.textContent = details;
    if (!details) popup.hidePopover?.();
    $(prefix + "-time").textContent = p
      ? "at " + fmt(p.t) + (isPreliminary ? "" : " · " + qualityLabel(p.q, true))
      : data?.loading
        ? "Waiting for observations"
        : "No matched observations in loaded range";
  }
  for (const source of SOURCES.filter(
    (source) => source.kind === "highlow",
  )) {
    const peak = nextPeaks[source.key];
    const point = peak?.point;
    $(source.key + "-peak-value").textContent = point
      ? height(point.v) + " ft"
      : "—";
    $(source.key + "-peak-datum").hidden = !point;
    const time = $(source.key + "-peak-time");
    time.textContent = point
      ? "at " + fmt(point.t)
      : !peak
        ? "Waiting for predictions"
        : peak.error
          ? "Peak prediction unavailable"
          : "No high tide returned in the next 48 hours";
    time.title = peak?.error || "";
  }
}
function tooltip(params) {
  if (!Array.isArray(params)) params = [params];
  const t = params[0]?.axisValue;
  if (!Number.isFinite(+t)) return "";
  let html = "<strong>" + fmt(+t) + "</strong>";
  for (const p of params) {
    if (!Array.isArray(p.value) || p.value[1] === null) continue;
    html +=
      "<br>" +
      p.marker +
      escapeHtml(p.seriesName) +
      ": <strong>" +
      Number(p.value[1]).toFixed(2) +
      " " +
      unit() +
      "</strong>";
    if (
      SOURCES.some(
        (source) => source.key === p.seriesId && source.kind === "departure",
      )
    ) {
      const raw = datasets[p.seriesId]?.byTime.get(p.value[0]);
      if (raw) {
        html +=
          '<br><span class="tooltip-detail">Observed ' +
          height(raw.observed) +
          " − predicted " +
          height(raw.predicted) +
          " " +
          unit() +
          " · " +
          qualityLabel(raw.q) +
          (raw.f ? " · flags " + escapeHtml(raw.f) : "") +
          "</span>";
      }
    }
  }
  return html;
}
function isSeriesVisible(key) {
  return document.querySelector('[data-series="' + key + '"]')?.checked ?? true;
}
function updateEmptyState() {
  for (const { empty, sources } of charts) {
    const hasVisibleData = sources.some(
      (source) => isSeriesVisible(source.key) && datasets[source.key]?.hasData,
    );
    empty.style.display = hasVisibleData ? "none" : "block";
    const isLoading = sources.some(
      (source) => isSeriesVisible(source.key) && datasets[source.key]?.loading,
    );
    empty.textContent = isLoading ? "Loading data…" : "No visible data in this range.";
  }
}
function updateChartSummary() {
  const rowsBySummary = new Map();
  for (const { summary, sources } of charts) {
    const rows = rowsBySummary.get(summary) || [];
    rowsBySummary.set(summary, rows);
    for (const source of sources) {
      if (!isSeriesVisible(source.key)) continue;
      const points = (datasets[source.key]?.rows || []).filter((point) =>
        Number.isFinite(point.v),
      );
      if (!points.length) continue;
      const minimum = points.reduce((best, point) =>
        point.v < best.v ? point : best,
      );
      const maximum = points.reduce((best, point) =>
        point.v > best.v ? point : best,
      );
      const latest = points.reduce((best, point) =>
        point.t > best.t ? point : best,
      );
      for (const [metric, point] of [
        ["Minimum", minimum],
        ["Maximum", maximum],
        ["Latest", latest],
      ]) {
        const row = document.createElement("tr");
        for (const value of [
          source.label,
          metric,
          height(point.v, source.kind === "departure") +
            " ft" +
            (source.datum ? " " + source.datum : ""),
          fmt(point.t),
        ]) {
          const cell = document.createElement("td");
          cell.textContent = value;
          row.append(cell);
        }
        rows.push(row);
      }
    }
  }
  for (const [summary, rows] of rowsBySummary) {
    if (!rows.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 4;
      cell.textContent = "No visible series have loaded data for this range.";
      row.append(cell);
      rows.push(row);
    }
    summary.replaceChildren(...rows);
  }
}
function visibleData(key, field = "chartData") {
  return isSeriesVisible(key) ? datasets[key]?.[field] || [] : [];
}
function updateSeriesVisibility() {
  if (!loaded) return;
  for (const { plot, sources } of charts) {
    const series = sources.flatMap((source) => [
      { id: source.key, data: visibleData(source.key) },
      ...(source.kind === "highlow"
        ? [
            {
              id: source.key + "-highlow",
              data: visibleData(source.key, "highLowData"),
            },
          ]
        : []),
    ]);
    plot.setOption({ series });
  }
  updateEmptyState();
  updateChartSummary();
}
function updateDragMode() {
  if (!loaded) return;
  const pan = $("mode").value === "pan";
  for (const { plot } of charts) {
    plot.setOption({ dataZoom: [{ id: "inside", moveOnMouseMove: pan }] });
    plot.dispatchAction({
      type: "takeGlobalCursor",
      key: "dataZoomSelect",
      dataZoomSelectActive: !pan,
    });
  }
}
function render() {
  if (!loaded) return;
  const now = Date.now();
  const nowLine =
    now >= loaded.min && now < loaded.max
      ? [
          {
            xAxis: now,
            label: { formatter: "Now", color: cssColor("--chart-now") },
            lineStyle: { color: cssColor("--chart-now-line") },
          },
        ]
      : [];
  const referenceLines = (levels = []) =>
    levels.map((level) => {
      const color = cssColor("--chart-reference-" + level);
      return {
        name: level + " ft",
        yAxis: level,
        lineStyle: { color },
        label: {
          formatter: "{b}",
          position: "insideEndTop",
          color,
          fontSize: 10,
        },
      };
    });
  const markLine = (data, lineStyle = { type: "dashed", width: 1 }) =>
    data.length
      ? {
          markLine: {
            symbol: "none",
            silent: true,
            lineStyle,
            data,
          },
        }
      : {};
  const lineSeries = (s) => ({
    id: s.key,
    name: s.label,
    type: "line",
    xAxisIndex: 0,
    yAxisIndex: 0,
    data: visibleData(s.key),
    showSymbol: false,
    symbolSize: 5,
    connectNulls: false,
    animation: false,
    lineStyle: {
      width: s.kind === "departure" ? 1.8 : 2,
      color: s.color,
      type: s.lineType,
    },
    itemStyle: { color: s.color },
    emphasis: { focus: "series" },
    ...(s.showZeroLine
      ? {
          markLine: {
            symbol: "none",
            silent: true,
            label: { show: false },
            lineStyle: {
              color: cssColor("--chart-axis"),
              width: 1,
              type: "solid",
            },
            data: [{ yAxis: 0 }],
          },
        }
      : {}),
  });
  const highLowSeries = (source) => ({
    id: source.key + "-highlow",
    name: source.name + " · NOAA high/low",
    type: "scatter",
    xAxisIndex: 0,
    yAxisIndex: 0,
    data: visibleData(source.key, "highLowData"),
    symbolSize: 10,
    itemStyle: {
      color: source.color,
      borderColor: cssColor("--chart-tooltip"),
      borderWidth: 1,
    },
    z: 4,
  });
  const axis = {
    type: "time",
    min: loaded.min,
    max: loaded.max,
    axisLine: { lineStyle: { color: cssColor("--chart-axis") } },
    axisTick: { show: false },
    splitLine: { show: true, lineStyle: { color: cssColor("--chart-grid") } },
    axisLabel: {
      color: cssColor("--chart-text"),
      fontSize: 10,
      hideOverlap: true,
      formatter: (timestamp) => axisFormatter.format(timestamp),
    },
    axisPointer: { label: { formatter: (p) => fmt(p.value) } },
  };
  const departureLimit = (extent) =>
    Math.max(
      0.1,
      ...[extent.min, extent.max].map((value) =>
        Number.isFinite(value) ? Math.abs(value) : 0,
      ),
    ) + 0.08;
  const options = {
    animation: false,
    aria: { enabled: true },
    textStyle: {
      fontFamily: "system-ui, sans-serif",
      color: cssColor("--chart-ink"),
    },
    tooltip: {
      trigger: "axis",
      confine: true,
      formatter: tooltip,
      axisPointer: { type: "cross" },
      backgroundColor: cssColor("--chart-tooltip"),
      textStyle: { fontSize: 12, color: cssColor("--chart-ink") },
      borderColor: cssColor("--chart-border"),
    },
    xAxis: axis,
    toolbox: {
      show: false,
      feature: {
        dataZoom: { xAxisIndex: [0], yAxisIndex: "none" },
      },
    },
  };
  const insideZoom = {
    id: "inside",
    type: "inside",
    xAxisIndex: [0],
    start: zoom[0],
    end: zoom[1],
    filterMode: "none",
    zoomOnMouseWheel: true,
    moveOnMouseMove: $("mode").value === "pan",
  };
  const sliderZoom = {
    id: "slider",
    type: "slider",
    xAxisIndex: [0],
    start: zoom[0],
    end: zoom[1],
    bottom: 3,
    height: 14,
    filterMode: "none",
    borderColor: cssColor("--chart-border"),
    fillerColor: cssColor("--chart-filler"),
    handleStyle: { color: cssColor("--series-palo") },
    textStyle: { fontSize: 10 },
    labelFormatter: (v) => fmt(v),
  };
  const yAxis = {
    type: "value",
    nameTextStyle: { fontSize: 10 },
    axisLabel: { color: cssColor("--chart-text"), fontSize: 10 },
    splitLine: { lineStyle: { color: cssColor("--chart-grid") } },
  };
  const grid = { left: 52, right: 24, top: 25 };
  for (const view of tideViews) {
    const [source] = view.sources;
    const hasSlider = view === sliderView;
    view.plot.setOption({
      ...options,
      grid: { ...grid, bottom: hasSlider ? 49 : 28 },
      yAxis: {
        ...yAxis,
        name: "ft " + source.datum,
        min: ({ min }) =>
          Number.isFinite(min) ? Math.min(0, Math.floor(min)) : 0,
        max: datasets[source.key].top,
      },
      dataZoom: hasSlider ? [insideZoom, sliderZoom] : [insideZoom],
      series: [
        {
          ...lineSeries(source),
          ...markLine([
            ...referenceLines(source.referenceLevels),
            ...nowLine,
          ]),
        },
        ...(source.kind === "highlow" ? [highLowSeries(source)] : []),
      ],
    }, true);
  }
  deltaChart.setOption({
    ...options,
    grid: { ...grid, bottom: 28 },
    yAxis: {
      ...yAxis,
      name: "Departure · Δ ft",
      splitNumber: 4,
      min: (extent) => -departureLimit(extent),
      max: departureLimit,
      axisLabel: {
        ...yAxis.axisLabel,
        formatter: (v) => Number(v.toFixed(2)),
      },
    },
    dataZoom: [insideZoom],
    series: departureView.sources.map(lineSeries),
  }, true);
  updateEmptyState();
  updateChartSummary();
  updateDragMode();
}
function applyZoom(plot) {
  plot.dispatchAction(
    { type: "dataZoom", start: zoom[0], end: zoom[1] },
    { silent: true },
  );
}
for (const { plot } of charts) {
  plot.on("datazoom", (event) => {
    const range = event.batch?.[0] || event;
    const { start, end } =
      range.start === undefined ? plot.getOption().dataZoom[0] : range;
    zoom = [start, end];
    for (const { plot: peer } of charts) if (peer !== plot) applyZoom(peer);
  });
}
function hasSampleAt(view, timestamp) {
  return view.sources.some(({ key }) => {
    if (!isSeriesVisible(key)) return false;
    const rows = datasets[key]?.rows || [];
    if (view === departureView)
      return datasets[key]?.byTime.get(Math.round(timestamp / STEP) * STEP)?.v != null;
    return rows.length > 0 && timestamp >= rows[0].t && timestamp <= rows.at(-1).t;
  });
}
let syncingPointer = false;
for (const view of charts) {
  view.plot.on("updateAxisPointer", ({ axesInfo }) => {
    if (syncingPointer) return;
    syncingPointer = true;
    try {
      const timestamp = axesInfo?.find((axis) => axis.axisDim === "x")?.value;
      for (const peer of charts) {
        if (peer === view) continue;
        if (Number.isFinite(timestamp) && hasSampleAt(peer, timestamp)) {
          const grid = { gridIndex: 0 };
          const value = peer === departureView ? Math.round(timestamp / STEP) * STEP : timestamp;
          const point = peer.plot.convertToPixel(grid, [value, 0]);
          if (peer.plot.containPixel(grid, point)) {
            peer.plot.dispatchAction({
              type: "updateAxisPointer",
              x: point[0],
              y: point[1],
              axesInfo: [{ axisDim: "x", axisIndex: 0, value }],
            });
            continue;
          }
        }
        peer.plot.dispatchAction({ type: "updateAxisPointer", currTrigger: "leave" });
        peer.plot.dispatchAction({ type: "hideTip" });
      }
    } finally {
      syncingPointer = false;
    }
  });
}
function setZoom(a, b) {
  const width = Math.min(100, Math.max(0.05, b - a));
  a = Math.max(0, Math.min(100 - width, a));
  zoom = [a, a + width];
  for (const { plot } of charts) applyZoom(plot);
}
function csv() {
  if (!loaded) return;
  const rows = [
    [
      "station_id",
      "station_name",
      "series",
      "timestamp_utc",
      "value_" + unit(),
      "observed_" + unit(),
      "predicted_" + unit(),
      "noaa_high_low",
      "noaa_quality",
      "noaa_flags",
    ],
  ];
  for (const s of SOURCES)
    for (const p of datasets[s.key]?.raw || []) {
      if (p.t < loaded.min || p.t >= loaded.max) continue;
      rows.push([
        s.id,
        s.name,
        s.csvLabel,
        new Date(p.t).toISOString(),
        p.v === null ? "" : height(p.v),
        p.observed == null ? "" : height(p.observed),
        p.predicted == null ? "" : height(p.predicted),
        p.type || "",
        p.q || "",
        p.f || "",
      ]);
    }
  const text = rows
    .map((r) =>
      r.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n");
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "bay-tides_" + loaded.start + "_" + loaded.end + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function preset(days) {
  activePresetDays = days;
  presetButtons.forEach((button) =>
    button.classList.toggle("active", Number(button.dataset.days) === days),
  );
  return load(true);
}
function savedPresetDays() {
  try {
    const saved = localStorage.getItem(PRESET_STORAGE_KEY);
    if (presetButtons.some((button) => button.dataset.days === saved))
      return Number(saved);
    localStorage.setItem(PRESET_STORAGE_KEY, String(DEFAULT_PRESET_DAYS));
  } catch {
    // The browser can block local storage.
  }
  return DEFAULT_PRESET_DAYS;
}
function updateTimeZoneControls() {
  const selected = TIME_ZONES[timeZoneMode];
  $("start-label").textContent = "Start date · " + selected.label;
  $("end-label").textContent = "End date · " + selected.label;
  document.querySelectorAll("[data-time-zone]").forEach((button) => {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.timeZone === timeZoneMode),
    );
  });
}
function changeTimeZone(mode) {
  if (busy || mode === timeZoneMode) return;
  configureTimeZone(mode);
  updateTimeZoneControls();
  return activePresetDays ? preset(activePresetDays) : load(true);
}
function refreshWhileVisible() {
  if (document.visibilityState !== "visible" || busy) return;
  return load(false, zoom[0] > 0 || zoom[1] < 100);
}
const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
const savedTheme = (() => {
  try {
    const theme = localStorage.getItem(THEME_STORAGE_KEY);
    return theme === "light" || theme === "dark" ? theme : null;
  } catch {
    return null;
  }
})();
if (savedTheme) root.dataset.theme = savedTheme;
function isDarkTheme() {
  return root.dataset.theme
    ? root.dataset.theme === "dark"
    : colorScheme.matches;
}
function updateTheme() {
  const dark = isDarkTheme();
  const toggle = $("theme-toggle");
  toggle.setAttribute("aria-pressed", String(dark));
  toggle.title = dark ? "Switch to light theme" : "Switch to dark theme";
  $("theme-icon").className = dark ? "bi bi-sun" : "bi bi-moon-stars";
  $("theme-color").content = dark ? "#10191d" : "#f2f6f6";
  for (const source of SOURCES)
    source.color = cssColor("--series-" + source.key);
  render();
}
$("theme-toggle").addEventListener("click", () => {
  const theme = isDarkTheme() ? "light" : "dark";
  root.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Theme changes still apply for this page when storage is blocked.
  }
  updateTheme();
});
colorScheme.addEventListener("change", () => {
  if (!root.dataset.theme) updateTheme();
});
$("range-form").addEventListener("submit", (event) => {
  event.preventDefault();
  return load(true);
});
$("refresh").onclick = () => load(false);
presetButtons.forEach((button) => {
  button.onclick = () => {
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, button.dataset.days);
    } catch {
      // The preset can still be used when storage is blocked.
    }
    return preset(Number(button.dataset.days));
  };
});
document.querySelectorAll("[data-time-zone]").forEach((button) => {
  button.onclick = () => changeTimeZone(button.dataset.timeZone);
});
for (const id of ["start", "end"])
  $(id).onchange = () => {
    activePresetDays = null;
    presetButtons.forEach((button) => button.classList.remove("active"));
  };
$("mode").onchange = updateDragMode;
document
  .querySelectorAll("[data-series]")
  .forEach((c) => (c.onchange = updateSeriesVisibility));
$("reset").onclick = () => setZoom(0, 100);
$("zoom-in").onclick = () => {
  const w = (zoom[1] - zoom[0]) / 2,
    c = (zoom[0] + zoom[1]) / 2;
  setZoom(c - w / 2, c + w / 2);
};
$("zoom-out").onclick = () => {
  const w = Math.min(100, (zoom[1] - zoom[0]) * 2),
    c = (zoom[0] + zoom[1]) / 2;
  setZoom(c - w / 2, c + w / 2);
};
$("left").onclick = () => {
  const w = zoom[1] - zoom[0];
  setZoom(zoom[0] - w * 0.3, zoom[1] - w * 0.3);
};
$("right").onclick = () => {
  const w = zoom[1] - zoom[0];
  setZoom(zoom[0] + w * 0.3, zoom[1] + w * 0.3);
};
$("csv").onclick = csv;
for (const { plot } of charts)
  new ResizeObserver(() => plot.resize()).observe(plot.getDom());
updateTimeZoneControls();
updateTheme();
document.addEventListener("visibilitychange", refreshWhileVisible);
setInterval(refreshWhileVisible, AUTO_REFRESH_INTERVAL);
preset(savedPresetDays());
