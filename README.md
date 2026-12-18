# LankaFlood Monitor

**ශ්‍රී ලංකා ප්‍රදේශ අනුව ගංගා හා 3D ගංවතුර නිරීක්ෂණය**

A responsive, multilingual Sri Lanka river and flood dashboard: a keyless MapLibre GL **3D map**, live Open-Meteo discharge and rainfall, official gauge readings when they are published, area-by-area filtering and a 7-day Chart.js outlook. A compact `🌐` picker switches the interface between English, Sinhala and 14 other languages without touching the data or map camera.

> **Informational monitor only.** This is not an official warning service. Always follow the Irrigation Department of Sri Lanka, the Disaster Management Centre (DMC) and the Department of Meteorology for official alerts.

---

## Quick start

No build step, no API key and no account are required.

```bash
# Option 1 — just open it (telemetry still loads; serve over HTTP to use official-levels.json)
start index.html

# Option 2 — serve locally (recommended)
python -m http.server 4173
# then open http://127.0.0.1:4173/index.html
```

Serve over HTTP when you want the official gauge feed to load: browsers block `fetch("official-levels.json")` from `file://` pages.

### Languages

The `🌐` trigger in the floating dark-glass header pill opens a compact popover with native-script names and ISO codes:

`en` English · `si` සිංහල · `ta` தமிழ் · `hi` हिन्दी · `bn` বাংলা · `ar` العربية · `zh` 中文 · `ja` 日本語 · `ko` 한국어 · `es` Español · `fr` Français · `de` Deutsch · `pt` Português · `ru` Русский · `id` Bahasa Indonesia · `th` ไทย.

The selected code is stored in `localStorage` as `lankaflood_lang`; on a first visit the browser language is used when it matches a supported code, otherwise `en`. Switching language is UI-only: it re-renders visible labels, cards and open map popups immediately from data already in memory, with no API refetch and no map zoom/center reset. Arabic sets `dir="rtl"` for text while numbers, units, status badges and the map canvas stay LTR-isolated. Any missing translation key falls back safely to `en`.

| File | Purpose |
| --- | --- |
| `index.html` | Semantic shell, English + Sinhala fallback labels, CDN map/chart libraries |
| `style.css` | Cinematic dark-twilight design system, chapter framing, glass navigation, MapLibre skin, responsive rules |
| `i18n.js` | Centralized `I18N` dictionary, 16-language globe picker, RTL support, static-text translation and safe `t()` fallback |
| `app.js` | Station dataset, waterlevels.lk gauge loaders (levels + reservoir releases), Open-Meteo telemetry, filters/GPS, Chart.js, MapLibre, dynamic `t()` labels |
| `official-levels.json` | Fallback gauge-level feed you maintain (ships with `null` readings) |

---

## Accuracy policy — how the numbers are produced

The dashboard is built around four **separate** data lanes. They are never mixed or converted into each other.

| Lane | Source | Unit | What it drives |
| --- | --- | --- | --- |
| 1. Official gauge level | Live `waterlevels.lk/api/levels` (Irrigation Dept), then `official-levels.json`, a custom endpoint, or Supabase | API publishes `ft`; converted per station | Flood status, gauge read-out, map marker colour |
| 2. River discharge | Open-Meteo GloFAS (`flood-api.open-meteo.com`) | `m³/s` | Discharge read-out and chart bars |
| 3. Rainfall | Open-Meteo forecast (`api.open-meteo.com`) | `mm` | Rain 24 h / 7 d read-out and chart line |
| 4. Reservoir releases | `waterlevels.lk/api/reservoirs` (Irrigation Dept + Mahaweli Authority) | status / `%` / cusecs | Reservoir panel and reservoir map markers |

Reservoir releases are an independent **reported** lane: they are never merged with gauge levels, discharge or rainfall, and a missing value is shown as **N/A** / **Not listed**, never as zero.

Rules enforced in code:

- **Feet → metres only inside lane 1.** The API publishes every gauge in feet. For a station configured in metres, `levelMeters = levelFeet × 0.3048`, rounded to 2 decimals for display (e.g. `4.25 m`), with the raw reading shown as “Converted from 13.94 ft” next to the observation time and source label. Stations configured in feet (Nagalagam Street) keep the API's `ft` value.
- **Units never cross lanes.** Discharge (`m³/s`) and rainfall (`mm`) are never turned into a water level. There is no modelled or estimated gauge height anywhere in the app.
- **No official level → no status.** When lane 1 has no reading for a station, the card shows exactly **“No Live Gauge Reading”**, the status is **No Reading**, and only the configured threshold markers are drawn. Nothing is inferred from discharge or rain.
- **Status comes only from lane 1, in matching units.** The converted reading is compared with thresholds expressed in the same station unit: `≥ major → Major Flood`, `≥ minor → Minor Flood`, `≥ alert → Alert`, otherwise `Normal`. The API's official flood marks are converted and used as threshold overrides so status matches the published gauge marks.
- **Timestamps are shown.** Official readings display their observation time (SLST) and source label.
- **Thresholds are reference heights, not observations.** They are configured per station in the station unit and are labelled as such in the chart (chips below the chart, not plotted on the `m³/s` axis).

---

## Map FX — visual only

Two optional, keyless effects sit above the 3D map. Neither changes a station status, and neither is derived from discharge.

| Effect | Toggle | Driven by | Accuracy rule |
| --- | --- | --- | --- |
| **Flood FX** | `Flood FX` in the map control bar | The already-derived official status | Pulse rings and flood-risk halos appear **only** when the station has a real official reading and status **Alert** (amber ring), **Minor Flood** (orange rings + medium halo) or **Major Flood** (red rings + wide halo). Normal and No Reading get no animation. |
| **Rain FX** | `Rain FX` in the map control bar | Open-Meteo `rain24` (mm) for the selected gauge, else the wettest gauge in the current filter scope | An HTML5 canvas overlay draws falling streaks above the map. It stays off at ≤ 0.1 mm and scales particle count, speed, length and opacity with rainfall. Rain is **never** turned into a water level, depth or flood status. |

Both effects stop when their toggle is off or the tab is hidden; **Rain FX** also stays idle when `prefers-reduced-motion` is set. Rain is read only from lane 3 (rainfall), flood FX only from lane 1 (official gauge status).

### Selected-station details FX

The open popup also carries a context-aware, non-interactive animation layer:

- **Rain in the details card** — an HTML5 canvas draws diagonal streaks plus a faint mist behind the popup content when the selected station's Open-Meteo `rain24` is **above 0.1 mm**. Streak count, speed, length and opacity scale gently with the rainfall amount. At ≤ 0.1 mm or when the reading is missing, no layer is created.
- **Flood pulse in the gauge panel** — two slow water waves and a soft status glow sit behind the gauge text when the station has an official reading with status **Alert**, **Minor Flood** or **Major Flood**. Normal and No Reading get no wave.
- Both overlays are `pointer-events: none`, clipped to the card, and layered behind the content and close button so labels, numbers and links stay crisp and usable. They are stopped on station switch, on popup close and while the tab is hidden. `prefers-reduced-motion` renders a single static rain texture and freezes the waves.

---

## Reservoir releases (reported spilling and gate releases)

A live reservoir panel sits between the map/chart grid and the gauge cards. It is driven by **`https://waterlevels.lk/api/reservoirs`** (Irrigation Department reservoir sheet + Mahaweli Authority daily report, compiled by Sri Lanka Water Levels; CORS-enabled, no key).

- **Refresh:** fetched on page load, when **Refresh Data** is pressed, when the connection returns, and every **10 minutes** while the tab is visible. Requests use `cache: "no-store"`.
- **Default filter:** **Spilling & releasing only**. Turn the switch off to show every reservoir the feed reports.
- **Fields shown:** the reported status, storage %, reported flow (cusecs), reading day, source and a link to the reservoir page. Missing values render as **N/A** or **Not listed** — a missing flow is never turned into zero, and gate counts, dates, discharges and water levels are never estimated.
- **Statuses:** `spilling` (over the spillway), `releasing` (through gates or outlets), `holding`, `nodata`. The panel shows counts for each.
- **Map markers:** active spilling/releasing reservoirs with a **manually verified OSM location** get pulsing MapLibre markers (rose for spilling, orange for releasing). Clicking a marker or **Locate on map** flies to the reservoir and opens a details popup. Reservoirs without a confirmed coordinate show **Location not listed** and are left off the map — no guessed positions.
- **Failure handling:** if a refresh fails, the last successful list stays visible and is explicitly marked **stale**; its old statuses are removed from the map so they can never look current. **Retry feed** re-requests the API.
- **Not an official warning:** always verify live gate openings and releases with the [Irrigation Department](https://www.irrigation.gov.lk/) and [DMC](https://www.dmc.gov.lk/).

Reservoir values are a separate reported-data lane and are never mixed with gauge levels, Open-Meteo discharge or rainfall.

---

## What is included

- **Live reservoir releases panel** — reported spilling, gate releases, holding and no-data statuses from the waterlevels.lk reservoir API, refreshed every 10 minutes, defaulting to **Spilling & releasing only**, with per-status counts, reported storage/flow/reading-day fields and a one-click toggle for all reported reservoirs.
- **16 gauge stations across 10 river basins** — Mahaweli, Kelani, Kalu, Gin, Nilwala, Deduru Oya, Maha Oya, Amban, Yan Oya and Malwathu Oya, in 12 districts.
- **Keyless 3D map** — MapLibre GL JS 4 with the OpenFreeMap `dark` vector basemap (OpenStreetMap data; no token, no key, no watermark), and a self-contained OSM raster fallback. Tilted 3D view, **3D Tilt / Flat 2D** toggle, **Reset Sri Lanka**, **Flood FX / Rain FX** toggles, pulsing alert rings, colour-coded markers and rich popups (area, district, river, affected towns, thresholds, live telemetry, official portal links).
- **Live telemetry per gauge** — Open-Meteo GloFAS river discharge and Open-Meteo rainfall, fetched in parallel with a concurrency limit.
- **Filter-aware KPIs** — gauges shown, basins, districts, official readings, normal, alert/minor, major.
- **Filters** — district, river basin, free-text area/town search (station name, Sinhala name, district, river, affected towns), flood-status pills with live counts, and **Near me** GPS distance sorting in km (haversine).
- **7-day Chart.js outlook** — discharge bars (`m³/s`) and rainfall line (`mm`) on dual axes, with gauge thresholds shown as clearly separated chips.
- **Operations UI** — live telemetry badge, last-updated clock, manual **Refresh Data**, **auto-refresh every 15 minutes** with an ON/OFF toggle, Sri Lanka local time, toast notifications, skeleton/shimmer loading, staggered card entrances and reduced-motion support.
- **Official links** on every card and popup to the Irrigation Department and DMC.
- **16-language globe selector** — compact `🌐 EN ▾` dark-glass popover with native-script labels, keyboard/click-outside support, persisted choice, safe `en` fallback and clean RTL handling.
- **Responsive and accessible** — 320 px phones to wide desktop boards, keyboard-selectable cards, `aria-pressed` pills, skip link, visible focus states; Lighthouse 100 accessibility / best-practices / SEO at the time of writing.

---

## Citizen safety features

These are entirely client-side and reuse the existing data lanes; none of them estimates or invents a reading.

- **Reading-to-reading trend** — each station's latest genuine gauge level and timestamp are kept in `localStorage` under `lankaflood_prev_readings`. When a newer timestamped reading arrives, the card shows `▲ Rising (+X.XX m)`, `▼ Falling (-X.XX m)` or `▬ Steady`. The comparison is done in metres (feet readings use `× 0.3048`) with a 0.03 m dead-band. If there is no older genuine reading, no trend badge is shown.
- **Local impact notes** — flood-prone stations (Manampitiya, Nagalagam Street, Hanwella, Ratnapura, Putupaula/Kalutara, Panadugama and Chilaw) show a compact English + Sinhala road/area warning only when their own official status is Alert, Minor Flood or Major Flood (Manampitiya also at ≥ 4.0 m). The notes are fixed plain-language guidance, not a prediction.
- **One-tap emergency contacts** — the footer carries `tel:` links for **117** (DMC), **119** (Police), **1990** (Suwa Seriya) and **110** (Fire & Rescue).
- **Offline / weak-signal cache** — every successful gauge, telemetry and reservoir load writes a lightweight snapshot to `localStorage` (`lankaflood_offline_cache`) with a `savedAt` time. If the app opens offline or an API fails, the last saved snapshot is restored instead of blank cards, and a bilingual banner reports the relative save time. The banner clears automatically when a live poll succeeds or the browser returns online. Missing values are still shown as `N/A` / `Not listed`; nothing is filled in.

---

## Layout and design system

The interface is a cinematic dark-twilight dashboard built from a small token set at the top of `style.css`:

- **Palette** — indigo night `#080814`, raised ink `#121127`, inset `#0c0b1a`, coral `#e0765b` and amber `#f0b45e` horizon accents. Sections use full-bleed indigo→coral dusk gradients, condensed display type and translucent glass surfaces; status colours remain semantic and data values remain source-driven.
- **Rhythm** — full-viewport hero and chapter framing, horizontally scrollable 44 px header tabs, 15 px card grids, soft radii and GPU-composited opacity/transform reveals. A bottom scroll cue marks the hero.
- **Page order** — official-links strip → floating dark-glass header pill (section tabs, live badge, auto-refresh, clock, language picker, refresh) → hero with the accuracy card → collapsible left telemetry drawer (KPI cards + filter panel) beside the map + discharge chart → reservoir releases → station grid → data rules → footer. The map legend is anchored bottom-right.
- **Motion safety** — editorial parallax and reveals are skipped when `prefers-reduced-motion` is set, when `?lite` is present or when the browser requests save-data. Telemetry, map interactions, FX toggles and data rendering are unchanged.

Each **station card** follows one anatomy:

1. Header: English + Sinhala station name, one compact status pill on the right.
2. Subtitle: district and river basin (with Sinhala river name).
3. Gauge panel: the official level in large type, its converted raw feet reading (when applicable) and the `Observed` timestamp on a single meta line.
4. Slim threshold track with Alert / Minor / Major labels and values underneath.
5. Three evenly spaced telemetry blocks: **Discharge** (m³/s), **Rain 24h** (mm), **Rain 7d** (mm).
6. Footer: affected-area chips plus quiet ghost links to the Irrigation Department and DMC.

Map popups mirror the same hierarchy, so the card and popup always tell the same story. Anything without a published gauge reading shows **No Live Gauge Reading** in the gauge panel, with no fabricated value and no threshold fill. The open popup adds visual-only rain and flood overlays described under **Selected-station details FX**; they never add a value, threshold or status.

---

## Station data

Stations live in the `STATIONS` array at the top of `app.js`:

```js
{
  id: "peradeniya",
  station: "Peradeniya",
  sinhalaName: "පේරාදෙණිය",
  river: "Mahaweli Ganga",
  district: "Kandy",
  affectedAreas: ["Peradeniya", "Gampola", "Katugastota", "Kandy"],
  lat: 7.2667,
  lon: 80.5944,
  unit: "m",
  alertLevel: 5.5,
  minorFloodLevel: 6.5,
  majorFloodLevel: 7.5,
  officialLevel: null,   // always null here — the feed supplies readings
}
```

Adding a station automatically adds it to the map, the district/river dropdowns, the status counts and the search index. `officialLevel` in the dataset stays `null`; only the live API or fallback feed can populate a reading.

River Sinhala names are kept in the `RIVER_SI` map in `app.js`.

### Units

- A station's `unit` is the unit used for its thresholds **and** for display. Metre stations convert the API's feet to metres: `m = ft × 0.3048`, rounded to 2 decimals (e.g. `11.32 ft → 3.45 m`).
- Nagalagam Street is configured in `ft` (`4.0 / 5.0 / 7.0`), so it displays the API's `ft` reading unchanged.
- Every API row also carries official flood marks in feet. Those marks are converted to the station unit and used as threshold overrides, so the status agrees with the published gauge marks instead of stale local values.

---

## Live gauge API (primary)

The primary gauge lane is `https://waterlevels.lk/api/levels` (Irrigation Department readings compiled by Sri Lanka Water Levels; CORS-enabled, no key). Station slugs are mapped in `WATER_LEVELS_IDS` near the top of `app.js`:

```js
const WATER_LEVELS_IDS = Object.freeze({
  peradeniya: "mahaweli-ganga/peradeniya",
  nagalagam: "kelani-ganga/nagalagam-street",
  // …14 more
});
```

On each load/refresh the app:

1. Fetches the API and matches rows by slug (falling back to station name + river).
2. Reads `level` in feet, converts to the station's configured unit (rounding to 2 dp).
3. Converts the API's `marks` (`alert` / `minor` / `major`) to the same unit.
4. Derives the status in that unit and displays the converted value plus “Converted from … ft · Irrigation API”.
5. Fills any unmatched stations from `official-levels.json` (or your custom/Supabase feed). If neither source has a reading, the card shows **No Live Gauge Reading**.

Elahera has no public live gauge yet, so it remains “No Live Gauge Reading”.

---

## Fallback: official-levels.json

`official-levels.json` is the shipped fallback feed. It starts with every station set to `null`:

```json
{
  "schemaVersion": 1,
  "source": "Irrigation Department of Sri Lanka — gauge bulletin (manual entry)",
  "sourceUrl": "https://www.irrigation.gov.lk/",
  "updatedAt": "2026-12-13T06:00:00+05:30",
  "notes": "Only publish verified observations here…",
  "stations": {
    "peradeniya": {
      "officialLevel": 6.8,
      "unit": "m",
      "observedAt": "2026-12-13T06:00:00+05:30",
      "source": "Irrigation Department gauge bulletin"
    },
    "ratnapura": { "officialLevel": null, "unit": "m", "observedAt": null, "source": null }
  }
}
```

Only add a value you have verified. Leave `officialLevel: null` when there is no reading; the card will say **No Live Gauge Reading**.

Accepted shapes and aliases (all normalised safely):

- An array of rows, `{ "stations": [ … ] }`, `{ "stations": { "<id>": { … } } }`, `{ "data": [ … ] }`, or ArcGIS `{ "features": [{ "attributes": { … } }] }`.
- Identification: `id`, `station_id`, `stationId`, `slug`, `station`, `name`.
- Level: `officialLevel`, `official_level`, `currentLevel`, `current_level`, `waterLevel`, `water_level`, `level`.
- Time/source: `observedAt`, `observed_at`, `timestamp`, `updated_at`, `time`; `source`, `agency`.
- Optional per-row threshold overrides: `alertLevel`, `minorFloodLevel`, `majorFloodLevel` (snake_case accepted).
- Unknown station ids are ignored; `unit` may be `m` (default) or `ft`.

### Custom endpoint

In `app.js` set:

```js
CUSTOM_LEVELS_ENDPOINT: "https://your-domain.example/flood/gauges.json",
CUSTOM_LEVELS_HEADERS: {}, // optional Authorization
```

### Supabase

```js
USE_SUPABASE: true,
SUPABASE_URL: "https://YOUR-PROJECT.supabase.co",
SUPABASE_ANON_KEY: "YOUR-ANON-KEY",
SUPABASE_TABLE: "river_gauges",
```

The app calls `/rest/v1/river_gauges?select=*`. Example schema:

```sql
create table public.river_gauges (
  id text primary key,
  official_level numeric,
  unit text default 'm',
  observed_at timestamptz,
  source text
);

alter table public.river_gauges enable row level security;

create policy "Public read river gauges"
  on public.river_gauges for select
  using (true);
```

Never ship a Supabase service-role key in client-side code.

If the official feed cannot be loaded, the previous verified values stay on screen and a warning is logged; telemetry is unaffected.

---

## Map

- **Library:** MapLibre GL JS 4.7.1 (CDN).
- **Style:** OpenFreeMap's keyless `dark` vector style (`https://tiles.openfreemap.org/styles/dark`, OpenStreetMap data) — no Mapbox token, no Google Maps key, no API key, no watermarked tile service. The badges and the attribution read “OpenFreeMap vector · no key”.
- **Hydro skin:** `applyHydroMapStyle()` repaints the loaded vector style with a green-and-blue hydro-cartographic palette on `style.load` — land `#143628`, forest/parks `#1b4332` / `#23533d`, ocean/lakes `#0b3b5c`, rivers/streams `#125b8a`, teal-slate roads, and light water/place/road labels. In 3D it also adds a subtle green building extrusion (`hydro-building-3d`); the flat 2D view keeps the same palette without the extrusion. The skin is re-applied when switching 3D/2D or toggling Flood FX / Rain FX.
- **Fallback:** if the OpenFreeMap style cannot load, `buildRasterFallbackStyle()` swaps in official OSM raster tiles (`tile.openstreetmap.org`, keyless) with OpenStreetMap attribution, and the map badge updates to “OpenStreetMap raster · no key”. The raster is green/blue tinted to match the vector skin.
- **Initial view:** `[80.7718, 7.8731]`, zoom `6.8`, pitch `52`, bearing `-12`.
- **Controls:** Navigation (with pitch), scale, compact attribution, **3D Tilt / Flat 2D** segmented toggle, **Reset Sri Lanka**.
- **Selection:** clicking a station card or marker flies the map to the gauge (3D pitch preserved), highlights it with a halo, opens a popup, and updates the chart.
- **Motion:** pulsing rings and flood halos for official alert/minor/major stations, plus the optional Rain FX canvas overlay. Both effects pause when toggled off or when the tab is hidden; Rain FX also stays idle under `prefers-reduced-motion`. The open popup separately shows rain streaks and flood waves only when the selected station qualifies; both are cleaned up on switch/close.

The basemap palette lives in the `HYDRO_MAP` token object in `app.js`; marker/status colours come from `STATUS_META` and are never changed by the skin. To change the tile source, edit `MAP_BASEMAP` (and `buildRasterFallbackStyle()`) in `app.js`. Keep the OpenStreetMap/OpenFreeMap attribution.

---

## Chart

- 7 future days (plus yesterday fetched for reference) from Open-Meteo, aligned **by date** across the discharge and rainfall responses.
- Bars: river discharge (`m³/s`, left axis). Line: rainfall (`mm`, right axis).
- Gauge thresholds (alert/minor/major) are shown as labelled chips in the station unit below the chart header, with an explicit note that they are heights and are not plotted on the discharge axis.
- Missing series degrade gracefully: discharge-only, rain-only, or an explanatory fallback — never a fabricated curve.

---

## Configuration

All in the `CONFIG` block at the top of `app.js`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `REFRESH_MINUTES` | `15` | Auto-refresh interval (ON/OFF in the header) |
| `FORECAST_DAYS` | `7` | Chart/API forecast horizon |
| `PAST_DAYS` | `1` | Extra past day used for “Rain 24 h” |
| `TIMEZONE` | `Asia/Colombo` | Open-Meteo daily aggregation timezone |
| `FETCH_CONCURRENCY` | `4` | Parallel station fetches |
| `REQUEST_TIMEOUT_MS` | `12000` | Per-request abort timeout |
| `GAUGE_LEVELS_API` | `https://waterlevels.lk/api/levels` | Primary live gauge feed (CORS-enabled, keyless) |
| `RESERVOIRS_API` | `https://waterlevels.lk/api/reservoirs` | Reported reservoir spilling/release feed (CORS-enabled, keyless) |
| `RESERVOIR_REFRESH_MINUTES` | `10` | Reservoir feed refresh interval while the tab is visible |
| `OFFICIAL_LEVELS_URL` | `official-levels.json` | Fallback feed for stations missing from the API |
| `CUSTOM_LEVELS_ENDPOINT` | `""` | Optional custom feed (replaces the fallback file) |
| `USE_SUPABASE` | `false` | Switch to the Supabase feed |

Theme tokens (`--hydro`, `--normal`, `--alert`, `--minor`, `--major`, `--bg`, …) are at the top of `style.css`.

---

## Operational notes

- **CORS:** Open-Meteo and waterlevels.lk both allow browser requests (`Access-Control-Allow-Origin: *`). A custom fallback feed must send CORS headers for your origin, or be proxied by your own function.
- **Rate limits:** the dashboard makes 32 Open-Meteo requests plus 1 waterlevels.lk gauge request per refresh (16 gauges × discharge + rainfall) on load and every 15 minutes, and 1 reservoir request on load and every 10 minutes. Cache on a backend for high-traffic deployments.
- **Reservoir coordinates:** the reservoir API publishes no coordinates. Map markers appear only for the manually verified OSM matches in `RESERVOIR_COORDS`; every other reservoir shows **Location not listed**. Do not add a guessed coordinate — a wrong marker is worse than no marker.
- **Unit safety:** the API is feet-only; metre stations are converted with `× 0.3048` and rounded to 2 dp for display. Threshold comparisons use the converted value and converted official marks, so no feet value is ever compared against metre thresholds.
- **GPS privacy:** **Near me** asks the browser for your position only when you press the button. Coordinates are used in-page for distance sorting and are never sent to any server. Denied or timed-out permission falls back to district/town search.
- **Offline:** a successful load is snapshotted to `localStorage`. If the app opens offline or an API times out, the last saved gauge, weather and reservoir data is restored with a bilingual **Offline / Weak Signal Mode** banner showing how long ago it was saved. The banner clears on the next successful poll or when the browser returns online. The badge separately reports live telemetry state, and nothing is estimated.
- **Attribution:** keep the OpenStreetMap/OpenFreeMap attribution on the map and credit Open-Meteo for GloFAS discharge and rainfall.
- **Accessibility:** interactive cards support `Enter`/`Space`, filter pills are buttons with `aria-pressed`, the map has an accessible name, focus rings are visible, and motion respects `prefers-reduced-motion`.
- **Localization:** add or edit keys in `I18N.en` first; every other language falls back to the English string for a missing key. Translation never changes numbers, units, timestamps, station/reservoir IDs or feed values.

---

## Disclaimer

This project is an independent informational dashboard. Gauge positions are approximate; station thresholds are configured reference heights, not official observations; and Open-Meteo GloFAS discharge is a modelled gridded product, not a physical gauge measurement.

Do not make emergency decisions based solely on this dashboard. In an emergency, follow the Irrigation Department, DMC and Department of Meteorology, and official evacuation advice.

Data sources: [Open-Meteo GloFAS](https://open-meteo.com/en/docs/flood-api) · [waterlevels.lk](https://waterlevels.lk/data) / [Irrigation Department](https://www.irrigation.gov.lk/) · [DMC](https://www.dmc.gov.lk/) · [Department of Meteorology](https://www.meteo.gov.lk/) · Map © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [OpenFreeMap](https://openfreemap.org/).
