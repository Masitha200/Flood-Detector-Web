/* =============================================================================
   LankaFlood Monitor — app.js
   -----------------------------------------------------------------------------
   Data contract (strict, no fabrication):
     • Live gauge heights come from the waterlevels.lk Irrigation API (feet),
       falling back to official-levels.json / a custom / Supabase feed. API feet
       are converted to metres (× 0.3048) for stations configured in metres.
       Missing => "No Live Gauge Reading".
     • Open-Meteo GloFAS river discharge (m³/s) and Open-Meteo rainfall (mm) are
       fetched live and displayed in their own units. They are NEVER converted
       into metres/feet and never drive a flood status.
     • Flood status is derived only from an official level against configured
       gauge thresholds. No official level => status "No Reading".
   Map: MapLibre GL JS with the keyless OpenFreeMap vector basemap (OpenStreetMap
        raster fallback). No tokens, no keys, no watermarked tile services.
   ============================================================================= */

(() => {
  "use strict";

  // Central UI localization. app.js passes UI keys to t(); all numeric, unit,
  // timestamp, station and reservoir values still come from genuine feeds.
  const I18N = window.LankaFloodI18n || null;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);

  /* ===========================================================================
     1. CONFIGURATION — swap the official feed here, no UI changes required
     =========================================================================== */
  const CONFIG = Object.freeze({
    FLOOD_API: "https://flood-api.open-meteo.com/v1/flood",
    WEATHER_API: "https://api.open-meteo.com/v1/forecast",
    FORECAST_DAYS: 7,
    PAST_DAYS: 1,
    TIMEZONE: "Asia/Colombo",
    REQUEST_TIMEOUT_MS: 12000,
    REFRESH_MINUTES: 15,
    FETCH_CONCURRENCY: 4,

    // ---- Official gauge-level feed -----------------------------------------
    // Primary: live Irrigation Department readings compiled by waterlevels.lk.
    // Every station there is published in feet; the app converts to the station's
    // configured unit (m × 0.3048 for metre stations) before comparing thresholds.
    GAUGE_LEVELS_API: "https://waterlevels.lk/api/levels",

    // ---- Reservoir releases feed -------------------------------------------
    // Live Irrigation / Mahaweli reservoir statuses compiled by waterlevels.lk.
    // Reported values only — no gate counts, no estimated discharge, no dates.
    RESERVOIRS_API: "https://waterlevels.lk/api/reservoirs",
    RESERVOIR_REFRESH_MINUTES: 10,

    // Fallback: a local JSON file shipped with the app (see official-levels.json).
    OFFICIAL_LEVELS_URL: "official-levels.json",

    // Optional custom JSON endpoint. When set it is used instead of the local file.
    CUSTOM_LEVELS_ENDPOINT: "",
    CUSTOM_LEVELS_HEADERS: {},

    // Optional Supabase feed. Takes priority when USE_SUPABASE is true.
    USE_SUPABASE: false,
    SUPABASE_URL: "",
    SUPABASE_ANON_KEY: "",
    SUPABASE_TABLE: "river_gauges",
  });

  const MAP_CENTER = [80.7718, 7.8731];
  const MAP_DEFAULT = Object.freeze({ zoom: 6.8, pitch: 52, bearing: -12 });

  // Keyless basemaps only. Primary: OpenFreeMap's OpenStreetMap-derived dark
  // vector style (no key, no watermark). Fallback: official OSM raster tiles.
  const MAP_BASEMAP = Object.freeze({
    styleUrl: "https://tiles.openfreemap.org/styles/dark",
    labelKey: "mapLive",
    fallbackLabelKey: "mapFallbackLabel",
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  });

  // Green-and-blue hydro-cartographic skin for the keyless basemap. The values
  // are paint overrides only: no geometry, labels or station data are touched.
  const HYDRO_MAP = Object.freeze({
    background: "#143628",
    residential: "#17392c",
    wood: "#1b4332",
    park: "#23533d",
    ice: "#c6e0d5",
    water: "#0b3b5c",
    waterway: "#125b8a",
    waterLabel: "#a8e1f5",
    building: "#1d3a2e",
    buildingOutline: "#2b5243",
    building3d: "#2f5d49",
    path: "#3d6154",
    minorRoad: "#496b60",
    majorCasing: "#10241c",
    majorInner: "#5f8879",
    motorwayCasing: "#0e2018",
    motorwayInner: "#74a390",
    railway: "#3a594f",
    boundary: "#4c7365",
    label: "#e8f3ee",
    labelMuted: "#c2d7cd",
    labelHalo: "rgba(7, 20, 15, 0.92)",
    roadLabel: "#a9c4b8",
  });

  /* ===========================================================================
     2. PRE-CONFIGURED SRI LANKAN GAUGE DATASET
     ---------------------------------------------------------------------------
     Thresholds are configured reference heights in the station unit. They are
     NOT observations. officialLevel is always null here — it is populated only
     by the official feed so the UI can never invent a gauge reading.
     =========================================================================== */
  const STATIONS = [
    {
      id: "peradeniya", station: "Peradeniya", sinhalaName: "පේරාදෙණිය",
      river: "Mahaweli Ganga", district: "Kandy",
      affectedAreas: ["Peradeniya", "Gampola", "Katugastota", "Kandy"],
      lat: 7.2667, lon: 80.5944, unit: "m",
      alertLevel: 5.5, minorFloodLevel: 6.5, majorFloodLevel: 7.5, officialLevel: null,
    },
    {
      id: "manampitiya", station: "Manampitiya", sinhalaName: "මනම්පිටිය",
      river: "Mahaweli Ganga", district: "Polonnaruwa",
      affectedAreas: ["Manampitiya", "Somawathiya", "Sungawila", "Dimbulagala"],
      lat: 7.9125, lon: 81.0911, unit: "m",
      alertLevel: 3.0, minorFloodLevel: 4.3, majorFloodLevel: 6.0, officialLevel: null,
    },
    {
      id: "weraganthota", station: "Weraganthota", sinhalaName: "වේරගන්තොට",
      river: "Mahaweli Ganga", district: "Polonnaruwa",
      affectedAreas: ["Weraganthota", "Polonnaruwa", "Kaduruwela", "Hingurakgoda"],
      lat: 7.3194, lon: 80.9853, unit: "m",
      alertLevel: 5.2, minorFloodLevel: 6.0, majorFloodLevel: 7.0, officialLevel: null,
    },
    {
      id: "elahera", station: "Elahera", sinhalaName: "ඇලහැර",
      river: "Amban Ganga", district: "Matale",
      affectedAreas: ["Elahera", "Bakamoona", "Hingurakgoda", "Minneriya"],
      lat: 7.7375, lon: 80.785, unit: "m",
      alertLevel: null, minorFloodLevel: null, majorFloodLevel: null, officialLevel: null,
    },
    {
      id: "nagalagam", station: "Nagalagam Street", sinhalaName: "නාගලගම් පාර",
      river: "Kelani Ganga", district: "Colombo",
      affectedAreas: ["Nagalagam Street", "Colombo", "Grandpass", "Kelaniya"],
      lat: 6.9578, lon: 79.8781, unit: "ft",
      alertLevel: 4.0, minorFloodLevel: 5.0, majorFloodLevel: 7.0, officialLevel: null,
    },
    {
      id: "hanwella", station: "Hanwella", sinhalaName: "හංවැල්ල",
      river: "Kelani Ganga", district: "Colombo",
      affectedAreas: ["Hanwella", "Avissawella", "Kosgama", "Pugoda"],
      lat: 6.9097, lon: 80.0811, unit: "m",
      alertLevel: 6.2, minorFloodLevel: 7.0, majorFloodLevel: 8.0, officialLevel: null,
    },
    {
      id: "glencourse", station: "Glencourse", sinhalaName: "ග්ලෙන්කෝර්ස්",
      river: "Kelani Ganga", district: "Kegalle",
      affectedAreas: ["Glencourse", "Kitulgala", "Deraniyagala", "Avissawella"],
      lat: 6.9667, lon: 80.2, unit: "m",
      alertLevel: 5.4, minorFloodLevel: 6.3, majorFloodLevel: 7.2, officialLevel: null,
    },
    {
      id: "ratnapura", station: "Ratnapura", sinhalaName: "රත්නපුරය",
      river: "Kalu Ganga", district: "Ratnapura",
      affectedAreas: ["Ratnapura", "Kuruwita", "Eheliyagoda", "Kahawatta"],
      lat: 6.6828, lon: 80.3992, unit: "m",
      alertLevel: 7.5, minorFloodLevel: 8.5, majorFloodLevel: 9.5, officialLevel: null,
    },
    {
      id: "ellagawa", station: "Ellagawa", sinhalaName: "ඇල්ලගාව",
      river: "Kalu Ganga", district: "Ratnapura",
      affectedAreas: ["Ellagawa", "Kalawana", "Rakwana", "Godakawela"],
      lat: 6.7314, lon: 80.2206, unit: "m",
      alertLevel: 8.5, minorFloodLevel: 9.5, majorFloodLevel: 10.5, officialLevel: null,
    },
    {
      id: "putupaula", station: "Putupaula", sinhalaName: "පුටුපාවුල",
      river: "Kalu Ganga", district: "Kalutara",
      affectedAreas: ["Putupaula", "Kalutara", "Panadura", "Wadduwa"],
      lat: 6.6056, lon: 80.0708, unit: "m",
      alertLevel: 6.5, minorFloodLevel: 7.2, majorFloodLevel: 8.0, officialLevel: null,
    },
    {
      id: "baddegama", station: "Baddegama", sinhalaName: "බද්දේගම",
      river: "Gin Ganga", district: "Galle",
      affectedAreas: ["Baddegama", "Galle", "Hikkaduwa", "Ambalangoda"],
      lat: 6.1783, lon: 80.1764, unit: "m",
      alertLevel: 4.2, minorFloodLevel: 5.0, majorFloodLevel: 5.8, officialLevel: null,
    },
    {
      id: "panadugama", station: "Panadugama", sinhalaName: "පනාදුගම",
      river: "Nilwala Ganga", district: "Matara",
      affectedAreas: ["Panadugama", "Matara", "Akuressa", "Deniyaya"],
      lat: 6.1353, lon: 80.4919, unit: "m",
      alertLevel: 5.0, minorFloodLevel: 5.8, majorFloodLevel: 6.6, officialLevel: null,
    },
    {
      id: "chilaw", station: "Chilaw (Moragaswewa)", sinhalaName: "හලාවත (මොරගස්වැව)",
      river: "Deduru Oya", district: "Puttalam",
      affectedAreas: ["Chilaw", "Moragaswewa", "Madampe", "Nattandiya"],
      lat: 7.5758, lon: 79.8264, unit: "m",
      alertLevel: 2.5, minorFloodLevel: 3.1, majorFloodLevel: 3.8, officialLevel: null,
    },
    {
      id: "thanthirimale", station: "Thanthirimale", sinhalaName: "තන්තිරිමලේ",
      river: "Malwathu Oya", district: "Anuradhapura",
      affectedAreas: ["Thanthirimale", "Anuradhapura", "Medawachchiya", "Mihintale"],
      lat: 8.5819, lon: 80.2814, unit: "m",
      alertLevel: 3.8, minorFloodLevel: 4.6, majorFloodLevel: 5.4, officialLevel: null,
    },
    {
      id: "giriulla", station: "Giriulla", sinhalaName: "ගිරිඋල්ල",
      river: "Maha Oya", district: "Kurunegala",
      affectedAreas: ["Giriulla", "Narammala", "Kuliyapitiya", "Dambadeniya"],
      lat: 7.3333, lon: 79.9833, unit: "m",
      alertLevel: 4.0, minorFloodLevel: 4.8, majorFloodLevel: 5.6, officialLevel: null,
    },
    {
      id: "horowpothana", station: "Horowpothana", sinhalaName: "හොරොව්පොතාන",
      river: "Yan Oya", district: "Anuradhapura",
      affectedAreas: ["Horowpothana", "Anuradhapura", "Kebithigollewa", "Medawachchiya"],
      lat: 8.45, lon: 80.8167, unit: "m",
      alertLevel: 3.4, minorFloodLevel: 4.2, majorFloodLevel: 5.0, officialLevel: null,
    },
  ];

  // Station → https://waterlevels.lk/api/levels slug. Kept separate from the
  // display dataset so the public schema stays unchanged. Elahera has no live
  // public gauge yet, so it correctly falls back to "No Live Gauge Reading".
  const WATER_LEVELS_IDS = Object.freeze({
    peradeniya: "mahaweli-ganga/peradeniya",
    manampitiya: "mahaweli-ganga/manampitiya",
    weraganthota: "mahaweli-ganga/weraganthota",
    nagalagam: "kelani-ganga/nagalagam-street",
    hanwella: "kelani-ganga/hanwella",
    glencourse: "kelani-ganga/glencourse",
    ratnapura: "kalu-ganga/rathnapura",
    ellagawa: "kalu-ganga/ellagawa",
    putupaula: "kalu-ganga/putupaula",
    baddegama: "gin-ganga/baddegama",
    panadugama: "nilwala-ganga/panadugama",
    chilaw: "deduru-oya/moragaswewa",
    thanthirimale: "malwathu-oya/thanthirimale",
    giriulla: "maha-oya/giriulla",
    horowpothana: "yan-oya/horowpothana",
  });

  const RIVER_SI = Object.freeze({
    "Mahaweli Ganga": "මහවැලි ගඟ",
    "Amban Ganga": "අම්බන් ගඟ",
    "Kelani Ganga": "කැළණි ගඟ",
    "Kalu Ganga": "කළු ගඟ",
    "Gin Ganga": "ගින් ගඟ",
    "Nilwala Ganga": "නිල්වලා ගඟ",
    "Deduru Oya": "දැදුරු ඔය",
    "Malwathu Oya": "මල්වතු ඔය",
    "Maha Oya": "මහ ඔය",
    "Yan Oya": "යාන් ඔය",
  });

  const STATUS_META = Object.freeze({
    normal: { key: "normal", label: "Normal", desc: "Safe level", si: "සාමාන්‍ය", hex: "#10b981", rank: 3 },
    alert: { key: "alert", label: "Alert", desc: "Water rising, stay watchful", si: "අවධානය", hex: "#f59e0b", rank: 2 },
    minor: { key: "minor", label: "Minor Flood", desc: "Low areas may flood", si: "සුළු ගංවතුර", hex: "#f97316", rank: 1 },
    major: { key: "major", label: "Major Flood", desc: "High flood danger", si: "ප්‍රධාන ගංවතුර", hex: "#ef4444", rank: 0 },
    unknown: { key: "unknown", label: "No Live Update", desc: "Waiting for a new reading", si: "දත්ත නැත", hex: "#64748b", rank: 4 },
  });

  const OFFICIAL_PORTALS = Object.freeze({
    irrigation: "https://www.irrigation.gov.lk/",
    dmc: "https://www.dmc.gov.lk/",
  });

  const RESERVOIR_STATUS_META = Object.freeze({
    spilling: { key: "spilling", label: "Overflowing", si: "පිටාර ගලයි", hex: "#fb7185", rank: 0 },
    releasing: { key: "releasing", label: "Releasing water", si: "නිකුත් කරයි", hex: "#f97316", rank: 1 },
    holding: { key: "holding", label: "Holding water", si: "රඳවා ගනී", hex: "#34d399", rank: 2 },
    nodata: { key: "nodata", label: "No update", si: "දත්ත නැත", hex: "#64748b", rank: 3 },
  });

  const statusLabel = (status) => t((STATUS_META[status] || STATUS_META.unknown).key);
  const statusDesc = (status) => t(`${(STATUS_META[status] || STATUS_META.unknown).key}Desc`);
  const reservoirLabel = (status) =>
    t((RESERVOIR_STATUS_META[status] || RESERVOIR_STATUS_META.nodata).key);

  // Manually reviewed coordinates for reservoirs whose names match an
  // OpenStreetMap reservoir/water body (verified against Overpass/Nominatim on
  // 2026-12-14). Never inferred from the API. Reservoirs without a confident
  // match are deliberately omitted and show "Location not listed" — no marker
  // is placed from an approximate or guessed position.
  const RESERVOIR_COORDS = Object.freeze({
    "alikota-ara": { lat: 6.7736402, lon: 81.0969615, label: "Alikota Ara (OSM)" },
    "ambalan-oya": { lat: 7.15125, lon: 81.6889245, label: "Ambalan Oya (OSM)" },
    "ambewela": { lat: 6.8694091, lon: 80.8072308, label: "Ambewela (OSM)" },
    "angamuwa": { lat: 8.1777992, lon: 80.2328638, label: "Angamuwa (OSM)" },
    "attaragalla": { lat: 7.9188813, lon: 80.2954345, label: "Attaragalla (OSM)" },
    "badagiriya": { lat: 6.2530331, lon: 81.1384293, label: "Badagiriya (OSM)" },
    "badulu-oya": { lat: 7.1860002, lon: 81.249112, label: "Badulu Oya (OSM)" },
    "basavakkulama": { lat: 8.3515954, lon: 80.3877099, label: "Basavakkulama (OSM)" },
    "batalagoda": { lat: 7.5344685, lon: 80.456066, label: "Batalagoda (OSM)" },
    "bomuruella": { lat: 6.9659188, lon: 80.8045444, label: "Bomuruella (OSM)" },
    "bowatenna": { lat: 7.6654561, lon: 80.6548869, label: "Bowatenna (OSM)" },
    "castlereagh": { lat: 6.8580056, lon: 80.5875099, label: "Castlereagh (OSM)" },
    "dambarawa": { lat: 7.3145604, lon: 81.0373219, label: "Dambarawa (OSM)" },
    "dayaraba": { lat: 6.8845796, lon: 80.9549554, label: "Dayaraba (OSM)" },
    "deduru-oya": { lat: 7.6763251, lon: 80.295112, label: "Deduru Oya (OSM)" },
    "dehigama": { lat: 7.2699865, lon: 81.1896668, label: "Dehigama (OSM)" },
    "demodara": { lat: 7.2278398, lon: 81.1674225, label: "Demodara (OSM)" },
    "denagama": { lat: 6.1054022, lon: 80.6427384, label: "Denagama (OSM)" },
    "detagamuwa": { lat: 6.4092981, lon: 81.3244687, label: "Detagamuwa (OSM)" },
    "dewahuwa": { lat: 7.7998019, lon: 80.5454028, label: "Dewahuwa (OSM)" },
    "diyabana": { lat: 7.3521108, lon: 81.0663289, label: "Diyabana (OSM)" },
    "ethimale": { lat: 6.8250987, lon: 81.450947, label: "Ethimale (OSM)" },
    "giritale": { lat: 7.9919226, lon: 80.9150454, label: "Giritale (OSM)" },
    "hambegamuwa": { lat: 6.5476765, lon: 80.9598579, label: "Hambegamuwa (OSM)" },
    "handapanagala": { lat: 6.6680238, lon: 81.1517362, label: "Handapanagala (OSM)" },
    "huruluwewa": { lat: 8.2057213, lon: 80.7263053, label: "Huruluwewa (OSM)" },
    "inginimitiya": { lat: 7.9401104, lon: 80.1511627, label: "Inginimitiya (OSM)" },
    "kahakurullanpelassa": { lat: 6.5284391, lon: 81.0089512, label: "Kahakurullanpelassa (OSM)" },
    "kala-wewa": { lat: 8.0109009, lon: 80.5632253, label: "Kala Wewa (OSM)" },
    "kalugaloya": { lat: 7.4242882, lon: 81.5231127, label: "Kalugaloya (OSM)" },
    "kaluganga": { lat: 7.5408678, lon: 80.8284132, label: "Kaluganga (OSM)" },
    "kandalama": { lat: 7.8750217, lon: 80.7050057, label: "Kandalama (OSM)" },
    "kande-ela": { lat: 6.9162261, lon: 80.7888892, label: "Kande Ela (OSM)" },
    "kandiyapita": { lat: 6.6303182, lon: 80.9303302, label: "Kandiyapita (OSM)" },
    "kantale": { lat: 8.362194, lon: 80.9773253, label: "Kantale (OSM)" },
    "kaudulla": { lat: 8.1519936, lon: 80.916859, label: "Kaudulla (OSM)" },
    "kimbulwana-oya": { lat: 7.6408559, lon: 80.4792279, label: "Kimbulwana Oya (OSM)" },
    "kotiyagala": { lat: 6.7801336, lon: 81.5080294, label: "Kotiyagala (OSM)" },
    "kotmale": { lat: 7.0590971, lon: 80.6368332, label: "Kotmale (OSM)" },
    "lahugala": { lat: 6.8972714, lon: 81.6985887, label: "Lahugala (OSM)" },
    "lunugamvehera": { lat: 6.3886531, lon: 81.2002704, label: "Lunugamvehera (OSM)" },
    "maduru-oya": { lat: 7.5661137, lon: 81.19175, label: "Maduru Oya (OSM)" },
    "maha-aluthgamara": { lat: 6.3681297, lon: 81.088397, label: "Maha Aluthgamara (OSM)" },
    "mahakandarawa": { lat: 8.3752319, lon: 80.5551512, label: "Mahakandarawa (OSM)" },
    "mahawilachchiya": { lat: 8.4578407, lon: 80.2056934, label: "Mahawilachchiya (OSM)" },
    "manankattiya": { lat: 8.2081256, lon: 80.6665295, label: "Manankattiya (OSM)" },
    "maruthamadu": { lat: 9.0014613, lon: 80.8349095, label: "Maruthamadu (OSM)" },
    "mau-ara": { lat: 6.4547422, lon: 80.9586772, label: "Mau Ara (OSM)" },
    "mediyawa": { lat: 7.878377, lon: 80.2926437, label: "Mediyawa (OSM)" },
    "minneriya": { lat: 8.023569, lon: 80.876341, label: "Minneriya (OSM)" },
    "mora-wewa": { lat: 8.5818907, lon: 81.0105063, label: "Mora Wewa (OSM)" },
    "moragahakanda": { lat: 7.6702287, lon: 80.7448247, label: "Moragahakanda (OSM)" },
    "morana": { lat: 7.267825, lon: 81.1654127, label: "Morana (OSM)" },
    "muruthawela": { lat: 6.2245472, lon: 80.7099197, label: "Muruthawela (OSM)" },
    "muthukandiya": { lat: 6.9832199, lon: 81.5004203, label: "Muthukandiya (OSM)" },
    "nachchaduwa": { lat: 8.251205, lon: 80.4920755, label: "Nachchaduwa (OSM)" },
    "nagadeepa": { lat: 7.2624428, lon: 81.1031479, label: "Nagadeepa (OSM)" },
    "nalanda": { lat: 7.6684829, lon: 80.6110132, label: "Nalanda (OSM)" },
    "namal-oya": { lat: 7.2987268, lon: 81.5131581, label: "Namal Oya (OSM)" },
    "navakiri": { lat: 7.464894, lon: 81.5959359, label: "Navakiri (OSM)" },
    "nuwara-wewa": { lat: 8.3323822, lon: 80.4349214, label: "Nuwara Wewa (OSM)" },
    "padaviya": { lat: 8.7990328, lon: 80.7605254, label: "Padaviya (OSM)" },
    "panama": { lat: 6.7496924, lon: 81.7733932, label: "Panama (OSM)" },
    "pannalgama": { lat: 7.0829294, lon: 81.6261951, label: "Pannalgama (OSM)" },
    "parakrama-samudraya": { lat: 7.914575, lon: 80.9714357, label: "Parakrama Samudraya (OSM)" },
    "puhulpola": { lat: 6.9121921, lon: 80.9307036, label: "Puhulpola (OSM)" },
    "radella": { lat: 6.8187185, lon: 81.758539, label: "Radella (OSM)" },
    "rajanganaya": { lat: 8.1291013, lon: 80.2476583, label: "Rajanganaya (OSM)" },
    "rambakan-oya": { lat: 7.4155183, lon: 81.4082512, label: "Rambakan Oya (OSM)" },
    "randenigala": { lat: 7.1890811, lon: 80.8683815, label: "Randenigala (OSM)" },
    "ridiyagama": { lat: 6.2099226, lon: 80.9860921, label: "Ridiyagama (OSM)" },
    "rugam": { lat: 7.6422454, lon: 81.4787905, label: "Rugam (OSM)" },
    "saddhathissa": { lat: 6.7457774, lon: 81.3566619, label: "Saddhathissa (OSM)" },
    "samanalawewa": { lat: 6.6638142, lon: 80.7752882, label: "Samanalawewa (OSM)" },
    "senanayake-samudraya": { lat: 7.1858612, lon: 81.4799345, label: "Senanayake Samudraya (OSM)" },
    "sorabora": { lat: 7.3636561, lon: 81.0230827, label: "Sorabora (OSM)" },
    "tabbowa": { lat: 8.0713113, lon: 79.9585967, label: "Tabbowa (OSM)" },
    "tampitiya": { lat: 7.60028, lon: 81.4225004, label: "Tampitiya (OSM)" },
    "thissa-wewa": { lat: 7.8088161, lon: 80.2699444, label: "Thissa Wewa (OSM)" },
    "thuruwila": { lat: 8.2142165, lon: 80.4332148, label: "Thuruwila (OSM)" },
    "tissa-wewa": { lat: 6.2914678, lon: 81.2845997, label: "Tissa Wewa (OSM)" },
    "udawalawe": { lat: 6.477236, lon: 80.8440158, label: "Udawalawe (OSM)" },
    "ulhitiya": { lat: 7.4540137, lon: 81.0714609, label: "Ulhitiya (OSM)" },
    "unnichchai": { lat: 7.6066449, lon: 81.5386663, label: "Unnichchai (OSM)" },
    "upper-kotmale": { lat: 6.9398106, lon: 80.6640258, label: "Upper Kotmale (OSM)" },
    "usgala-siyabalan": { lat: 8.0610901, lon: 80.3252539, label: "Usgala Siyabalan (OSM)" },
    "wahalkada": { lat: 8.7177932, lon: 80.8322134, label: "Wahalkada (OSM)" },
    "weerawila": { lat: 6.282326, lon: 81.2315545, label: "Weerawila (OSM)" },
    "weheragala": { lat: 6.5602576, lon: 81.2584126, label: "Weheragala (OSM)" },
  });

  // Visual-only scale for the map FX. These numbers never derive or estimate a
  // water level — they merely size the pulse ring / halo for an already-derived
  // official status. Normal and No Reading get nothing.
  const FLOOD_FX_SCALE = Object.freeze({
    alert: { pulseScale: 1, pulseWidth: 1.4, haloScale: 0 },
    minor: { pulseScale: 1.28, pulseWidth: 1.9, haloScale: 1 },
    major: { pulseScale: 1.6, pulseWidth: 2.6, haloScale: 1.45 },
    normal: { pulseScale: 0, pulseWidth: 0, haloScale: 0 },
    unknown: { pulseScale: 0, pulseWidth: 0, haloScale: 0 },
  });

  // Statuses that may animate inside the selected-station details card. The
  // reading lane must also be present, so a configured threshold alone can
  // never trigger a card flood effect.
  const CARD_FLOOD_STATUSES = Object.freeze(["alert", "minor", "major"]);

  // Trend history is stored separately from live data: it only ever holds a
  // genuine reading that the official feed actually published. localStorage
  // failures are ignored so the dashboard still works in private modes.
  const TREND_STORAGE_KEY = "lankaflood_prev_readings";
  const OFFLINE_CACHE_KEY = "lankaflood_offline_cache";
  const TREND_THRESHOLD_M = 0.03;

  // Plain-language impact notes for flood-prone gauge locations. These are
  // shown only when the station's own official reading reaches alert/flood
  // status (or the explicitly configured local road threshold below). They
  // never invent a water level or predict flooding.
  const STATION_IMPACT_NOTES = Object.freeze({
    manampitiya: {
      minLevelMeters: 4.0,
      en: "⚠️ Low-lying stretch of A11 Manampitiya–Gallella road may flood",
      si: "A11 මනම්පිටිය–ගල්ලෑල්ල පහත් මාර්ග කොටස් ජලයෙන් යටවිය හැක",
    },
    nagalagam: {
      en: "⚠️ Low-lying riverside areas & access roads in Kelani Valley may flood",
      si: "කැලණි මිටියාවතේ පහත් බිම් හා අතුරු මාර්ග යටවිය හැක",
    },
    hanwella: {
      en: "⚠️ Low-lying riverside areas & access roads in Kelani Valley may flood",
      si: "කැලණි මිටියාවතේ පහත් බිම් හා අතුරු මාර්ග යටවිය හැක",
    },
    ratnapura: {
      en: "⚠️ Low-lying town roads & riverside settlements may flood",
      si: "පහත් බිම් හා ගං ඉවුරු ආසන්න මාර්ග ජලයෙන් යටවිය හැක",
    },
    putupaula: {
      en: "⚠️ Low-lying town roads & riverside settlements may flood",
      si: "පහත් බිම් හා ගං ඉවුරු ආසන්න මාර්ග ජලයෙන් යටවිය හැක",
    },
    panadugama: {
      en: "⚠️ Low-lying paddy lands & local roads near Nilwala basin may flood",
      si: "නිල්වලා නිම්නයේ පහත් බිම් හා මාර්ග යටවිය හැක",
    },
    chilaw: {
      en: "⚠️ Low-lying areas downstream of Deduru Oya may experience rising water",
      si: "දැදුරු ඔය පහළ පහත් ප්‍රදේශවල ජල මට්ටම ඉහළ යා හැක",
    },
  });

  /* ===========================================================================
     3. DOM REFERENCES & STATE
     =========================================================================== */
  const $ = (selector, root = document) => root.querySelector(selector);
  const refs = {
    liveBadge: $("#liveBadge"),
    liveBadgeText: $("#liveBadgeText"),
    lastUpdated: $("#lastUpdated"),
    refreshBtn: $("#refreshBtn"),
    autoRefreshToggle: $("#autoRefreshToggle"),
    localDate: $("#localDate"),
    localTime: $("#localTime"),

    heroGaugeCount: $("#heroGaugeCount"),
    offlineBanner: $("#offlineBanner"),
    offlineSaved: $("#offlineSaved"),
    kpiStations: $("#kpiStations"),
    kpiBasins: $("#kpiBasins"),
    kpiDistricts: $("#kpiDistricts"),
    kpiReadingCount: $("#kpiReadingCount"),
    kpiStationsSub: $("#kpiStationsSub"),
    kpiNormal: $("#kpiNormal"),
    kpiNormalSub: $("#kpiNormalSub"),
    kpiAlertMinor: $("#kpiAlertMinor"),
    kpiAlertSub: $("#kpiAlertSub"),
    kpiMajor: $("#kpiMajor"),
    kpiMajorSub: $("#kpiMajorSub"),

    districtFilter: $("#districtFilter"),
    riverFilter: $("#riverFilter"),
    stationSearch: $("#stationSearch"),
    clearSearch: $("#clearSearch"),
    nearMeBtn: $("#nearMeBtn"),
    resetFilters: $("#resetFilters"),
    statusPills: $("#statusPills"),
    filterSummary: $("#filterSummary"),

    stationGrid: $("#stationGrid"),
    resultsCount: $("#resultsCount"),
    resultsSub: $("#resultsSub"),

    chartTitle: $("#chart-title"),
    chartStationRiver: $("#chartStationRiver"),
    chartStatusBadge: $("#chartStatusBadge"),
    chartThresholds: $("#chartThresholds"),
    chartInsight: $("#chartInsight"),
    chartLoading: $("#chartLoading"),
    chartFallback: $("#chartFallback"),
    trendChart: $("#trendChart"),
    chartSourceNote: $("#chartSourceNote"),

    map: $("#map"),
    mapFallback: $("#mapFallback"),
    mapBasemapBadge: $("#mapBasemapBadge"),
    view3dBtn: $("#view3dBtn"),
    view2dBtn: $("#view2dBtn"),
    floodFxBtn: $("#floodFxBtn"),
    rainFxBtn: $("#rainFxBtn"),
    rainCanvas: $("#rainFxCanvas"),
    mapResetBtn: $("#mapResetBtn"),

    reservoirActiveToggle: $("#reservoirActiveToggle"),
    reservoirActiveLabel: $("#reservoirActiveLabel"),
    reservoirMarkerToggle: $("#reservoirMarkerToggle"),
    reservoirRetry: $("#reservoirRetry"),
    reservoirFeedStatus: $("#reservoirFeedStatus"),
    reservoirFeedStatusText: $("#reservoirFeedStatusText"),
    reservoirFeedMeta: $("#reservoirFeedMeta"),
    reservoirSummary: $("#reservoirSummary"),
    reservoirLoading: $("#reservoirLoading"),
    reservoirError: $("#reservoirError"),
    reservoirErrorText: $("#reservoirErrorText"),
    reservoirList: $("#reservoirList"),
    reservoirEmpty: $("#reservoirEmpty"),

    toast: $("#toast"),
    footerYear: $("#footerYear"),
  };

  const state = {
    stations: [],
    selectedId: null,
    levels: new Map(),
    telemetry: new Map(),
    trends: new Map(),
    offlineCacheUsed: false,
    offlineCacheSavedAt: null,
    filters: { district: "all", river: "all", status: "all", query: "" },
    loading: false,
    dataReady: false,
    floodCount: 0,
    rainCount: 0,
    gaugeCount: 0,
    lastUpdated: null,
    view3d: true,
    geo: null,
    sortByDistance: false,
    map: null,
    mapReady: false,
    basemapFallback: false,
    basemapFallbackTimer: null,
    popup: null,
    popupMoveHandler: null,
    popupRainFrame: null,
    popupRainLast: 0,
    popupRainParticles: [],
    popupRainCount: 0,
    popupRainMm: 0,
    popupRainCanvas: null,
    popupRainCtx: null,
    popupRainSize: { width: 0, height: 0, dpr: 0, canvas: null },
    popupRainObserver: null,
    chart: null,
    refreshTimer: null,
    autoRefresh: true,
    searchTimer: null,
    toastTimer: null,
    floodFxFrame: null,
    floodFxLastTick: 0,
    rainFxFrame: null,
    rainFxLastTime: 0,
    rainFxParticles: [],
    rainFxCount: 0,
    rainFxMm: 0,
    rainFxSource: null,
    rainFxCtx: null,
    rainFxSize: { width: 0, height: 0, dpr: 0 },
    fx: { flood: true, rain: true },
    mapUserLayerReady: false,

    reservoirs: {
      items: [],
      feed: null,
      loading: false,
      loaded: false,
      error: null,
      fetchedAt: null,
      onlyActive: true,
      markers: true,
    },
    reservoirPopup: null,
    activeReservoirId: null,
    reservoirFxFrame: null,
    reservoirFxLastTick: 0,
    reservoirTimer: null,
  };

  /* ===========================================================================
     4. HELPERS
     =========================================================================== */
  const escapeHtml = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[character]));

  // Only http(s) links from external feeds are ever placed in the DOM.
  function safeExternalUrl(value) {
    if (!value) return null;
    try {
      const url = new URL(String(value), window.location.href);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
    } catch (error) {
      return null;
    }
  }

  const isReservoirActive = (status) => status === "spilling" || status === "releasing";

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const round = (value, decimals = 2) => Number(Number(value).toFixed(decimals));
  const toNumber = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };
  const firstNumber = (...values) => {
    for (const value of values) {
      const number = toNumber(value);
      if (number !== null) return number;
    }
    return null;
  };
  const isNum = (value) => typeof value === "number" && Number.isFinite(value);
  const byId = (id) => state.stations.find((station) => station.id === id) || null;

  const formatNumber = (value, maximumFractionDigits = 1) => {
    if (!isNum(value)) return "—";
    return new Intl.NumberFormat("en-LK", {
      minimumFractionDigits: 0,
      maximumFractionDigits,
    }).format(value);
  };

  const formatLevel = (value, unit) => {
    if (!isNum(value)) return null;
    const decimals = unit === "ft" ? 2 : 2;
    return `${value.toFixed(decimals)} ${unit}`;
  };

  const dayFormatter = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", day: "numeric", timeZone: "Asia/Colombo",
  });
  const fullDateFormatter = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Colombo",
  });
  const dateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
    hour12: false, timeZone: "Asia/Colombo",
  });
  const clockDateFormatter = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Colombo",
  });
  const clockTimeFormatter = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "Asia/Colombo",
  });

  function parseApiDate(dateString) {
    if (!dateString) return null;
    const parsed = new Date(`${dateString}T12:00:00+05:30`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const formatDay = (dateString) => {
    const date = parseApiDate(dateString);
    return date ? dayFormatter.format(date) : dateString;
  };
  const formatFullDate = (dateString) => {
    const date = parseApiDate(dateString);
    return date ? fullDateFormatter.format(date) : dateString;
  };

  function formatObservedAt(value) {
    if (!value) return "observation time not supplied";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return `${dateTimeFormatter.format(date)} SLST`;
  }

  // Plain-language timestamp for the user-facing "Updated ..." lines. The
  // dashboard is Sri Lanka-only, so the SLST suffix is dropped from cards.
  function formatUpdatedAt(value) {
    if (!value) return t("timeNotSupplied");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return dateTimeFormatter.format(date);
  }

  function timeAgoLabel(date) {
    if (!date) return t("notYetSynced");
    return `${clockTimeFormatter.format(date)} SLST`;
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (degrees) => (degrees * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function showToast(message, { error = false, duration = 3600 } = {}) {
    const toast = refs.toast;
    if (!toast) return;
    window.clearTimeout(state.toastTimer);
    toast.textContent = message;
    toast.classList.toggle("is-error", Boolean(error));
    toast.classList.add("is-visible");
    state.toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), duration);
  }

  /* ===========================================================================
     5. STATION MODEL — official levels gate every flood status
     =========================================================================== */
  function deriveStatus(level, thresholds) {
    if (!isNum(level)) return "unknown";

    const { alertLevel, minorFloodLevel, majorFloodLevel } = thresholds;
    const hasAnyThreshold = [alertLevel, minorFloodLevel, majorFloodLevel].some(isNum);
    if (!hasAnyThreshold) return "unknown";

    if (isNum(majorFloodLevel) && level >= majorFloodLevel) return "major";
    if (isNum(minorFloodLevel) && level >= minorFloodLevel) return "minor";
    if (isNum(alertLevel) && level >= alertLevel) return "alert";
    return "normal";
  }

  function buildStations() {
    return STATIONS.map((base) => {
      const row = state.levels.get(base.id) || null;
      const officialUnit = normalizeLevelUnit(base.unit);
      const officialLevel = row && isNum(row.officialLevel) ? row.officialLevel : null;
      const rawLevel = row && isNum(row.rawLevel) ? row.rawLevel : null;
      const rawUnit = row?.rawUnit ? normalizeLevelUnit(row.rawUnit) : null;
      const thresholds = {
        alertLevel: firstNumber(row?.alertLevel, base.alertLevel),
        minorFloodLevel: firstNumber(row?.minorFloodLevel, base.minorFloodLevel),
        majorFloodLevel: firstNumber(row?.majorFloodLevel, base.majorFloodLevel),
      };
      const telemetry = state.telemetry.get(base.id) || null;
      const distanceKm = state.geo
        ? round(haversineKm(state.geo.lat, state.geo.lon, base.lat, base.lon), 1)
        : null;

      return {
        ...base,
        ...thresholds,
        riverSi: RIVER_SI[base.river] || "",
        officialLevel,
        officialUnit,
        rawLevel,
        rawUnit,
        convertedFromFeet: Boolean(
          officialLevel !== null && rawLevel !== null && rawUnit === "ft" && officialUnit === "m"
        ),
        observedAt: row?.observedAt || null,
        officialSource: row?.source || null,
        hasReading: officialLevel !== null,
        status: deriveStatus(officialLevel, thresholds),
        telemetry,
        distanceKm,
      };
    });
  }

  function refreshStations() {
    state.stations = buildStations();
    if (!byId(state.selectedId)) {
      state.selectedId = state.stations[0]?.id || null;
    }
    state.gaugeCount = state.stations.filter((station) => station.hasReading).length;
  }

  /* ===========================================================================
     6. OFFICIAL LEVEL FEED — waterlevels.lk API, JSON file, custom feed/Supabase
     =========================================================================== */
  async function fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), CONFIG.REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        ...options,
        cache: "no-store",
        signal: controller.signal,
        headers: { Accept: "application/json", ...(options.headers || {}) },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function extractRows(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.stations)) return payload.stations;
    if (payload?.stations && typeof payload.stations === "object") {
      return Object.entries(payload.stations).map(([id, row]) => (
        row && typeof row === "object" ? { id, ...row } : { id, officialLevel: row }
      ));
    }
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.features)) {
      return payload.features.map((feature) => feature?.attributes || feature?.properties || feature);
    }
    return [];
  }

  const METERS_PER_FOOT = 0.3048;

  function normalizeLevelUnit(unit) {
    return String(unit ?? "").trim().toLowerCase() === "ft" ? "ft" : "m";
  }

  // Convert between the two supported level units. Stored values are rounded to
  // two decimals; comparisons and display both use the station's configured unit.
  function convertLevel(value, fromUnit, toUnit) {
    if (!isNum(value)) return null;
    const from = normalizeLevelUnit(fromUnit);
    const to = normalizeLevelUnit(toUnit);
    if (from === to) return round(value, 2);
    const converted = from === "ft" ? value * METERS_PER_FOOT : value / METERS_PER_FOOT;
    return round(converted, 2);
  }

  /* ===========================================================================
     6b. LOCAL TREND HISTORY, IMPACT NOTES & OFFLINE CACHE
     ---------------------------------------------------------------------------
     These helpers only compare or cache readings that the official feed really
     published. They never estimate a level, a gate release or a trend.
     =========================================================================== */
  function readStoredJson(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (error) {
      return null;
    }
  }

  function writeStoredJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  function levelToMeters(value, unit) {
    if (!isNum(value)) return null;
    return normalizeLevelUnit(unit) === "ft" ? value * METERS_PER_FOOT : value;
  }

  function parseReadingDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  // Keep one real previous reading per station. A trend is computed only when
  // the newer reading has a valid timestamp strictly after the stored one.
  function updateGaugeTrends() {
    const stored = readStoredJson(TREND_STORAGE_KEY);
    const history = stored && typeof stored === "object" ? { ...stored } : {};
    const trends = new Map();
    let changed = false;

    state.levels.forEach((row, id) => {
      if (!row || !isNum(row.officialLevel)) return;
      const currentDate = parseReadingDate(row.observedAt);
      if (!currentDate) return;

      const currentMeters = levelToMeters(row.officialLevel, row.unit);
      if (!isNum(currentMeters)) return;

      const prior = history[id];
      const priorDate = parseReadingDate(prior?.observedAt);
      const priorMeters = prior ? levelToMeters(prior.level, prior.unit) : null;

      const existing = state.trends.get(id);
      if (existing && existing.readingAt === row.observedAt) {
        // Keep the badge that was computed when this exact reading arrived.
        trends.set(id, existing);
      } else if (
        priorDate &&
        isNum(priorMeters) &&
        priorDate.getTime() < currentDate.getTime()
      ) {
        trends.set(id, {
          readingAt: row.observedAt,
          previousAt: prior.observedAt,
          diff: currentMeters - priorMeters,
        });
      }

      // The stored reading only moves forward when the published timestamp
      // moves forward, so two polls of the same reading cannot invent a trend.
      if (!priorDate || currentDate.getTime() > priorDate.getTime()) {
        history[id] = {
          level: row.officialLevel,
          unit: row.unit,
          observedAt: row.observedAt,
          savedAt: new Date().toISOString(),
        };
        changed = true;
      }
    });

    if (changed) writeStoredJson(TREND_STORAGE_KEY, history);
    state.trends = trends;
  }

  function trendBadgeHtml(station) {
    if (!station.hasReading) return "";
    const trend = state.trends.get(station.id);
    if (!trend || !isNum(trend.diff)) return "";

    const diff = trend.diff;
    const when = trend.previousAt ? formatUpdatedAt(trend.previousAt) : t("trendFallback");
    const title = t("trendTitle", { t: when });
    const change = `${diff >= 0 ? "+" : ""}${diff.toFixed(2)} m`;

    if (diff >= TREND_THRESHOLD_M) {
      return `<span class="gauge-trend is-rising" title="${escapeHtml(title)}" aria-label="${escapeHtml(t("risingAria", { v: change }))}">${t("rising", { v: `<b>${escapeHtml(change)}</b>` })}</span>`;
    }
    if (diff <= -TREND_THRESHOLD_M) {
      return `<span class="gauge-trend is-falling" title="${escapeHtml(title)}" aria-label="${escapeHtml(t("fallingAria", { v: change }))}">${t("falling", { v: `<b>${escapeHtml(change)}</b>` })}</span>`;
    }
    return `<span class="gauge-trend is-steady" title="${escapeHtml(title)}" aria-label="${escapeHtml(t("steadyAria"))}">${t("steady")}</span>`;
  }

  function impactNoteHtml(station) {
    const note = STATION_IMPACT_NOTES[station.id];
    if (!note || !station.hasReading) return "";

    const levelMeters = levelToMeters(station.officialLevel, station.officialUnit);
    const reachedLocalLevel = isNum(note.minLevelMeters) &&
      isNum(levelMeters) &&
      levelMeters >= note.minLevelMeters;
    const floodStatus = station.status === "alert" ||
      station.status === "minor" ||
      station.status === "major";

    if (!reachedLocalLevel && !floodStatus) return "";
    return `<div class="impact-note" role="note">
      <p class="impact-en">${escapeHtml(note.en)}</p>
      <p class="impact-si" lang="si">${escapeHtml(note.si)}</p>
    </div>`;
  }

  function readOfflineCache() {
    const cache = readStoredJson(OFFLINE_CACHE_KEY);
    return cache && typeof cache === "object" ? cache : null;
  }

  function updateOfflineCache(patch) {
    const current = readOfflineCache() || {};
    const next = { ...current, ...patch, savedAt: new Date().toISOString() };
    writeStoredJson(OFFLINE_CACHE_KEY, next);
  }

  function saveGaugeCache() {
    if (!state.levels.size) return;
    updateOfflineCache({ levels: [...state.levels.values()] });
  }

  function saveTelemetryCache() {
    const telemetry = {};
    state.telemetry.forEach((entry, id) => {
      if (!entry || typeof entry !== "object") return;
      telemetry[id] = {
        ...entry,
        fetchedAt: entry.fetchedAt instanceof Date
          ? entry.fetchedAt.toISOString()
          : entry.fetchedAt || null,
      };
    });
    if (Object.keys(telemetry).length) updateOfflineCache({ telemetry });
  }

  function saveReservoirCache() {
    if (!state.reservoirs.items.length) return;
    updateOfflineCache({
      reservoirs: {
        items: state.reservoirs.items,
        feed: state.reservoirs.feed,
        fetchedAt: state.reservoirs.fetchedAt instanceof Date
          ? state.reservoirs.fetchedAt.toISOString()
          : state.reservoirs.fetchedAt || null,
      },
    });
  }

  function applyCachedLevels(cache) {
    const rows = Array.isArray(cache?.levels) ? cache.levels : [];
    const levels = new Map();
    rows.forEach((row) => {
      if (row && typeof row === "object" && row.id && isNum(row.officialLevel)) {
        levels.set(row.id, row);
      }
    });
    if (!levels.size) return 0;
    state.levels = levels;
    return levels.size;
  }

  function applyCachedTelemetry(cache) {
    const saved = cache?.telemetry;
    if (!saved || typeof saved !== "object") return 0;
    let applied = 0;
    Object.entries(saved).forEach(([id, entry]) => {
      if (!entry || typeof entry !== "object") return;
      const existing = state.telemetry.get(id);
      if (existing && (existing.floodOk || existing.rainOk)) return;
      state.telemetry.set(id, {
        ...entry,
        dates: Array.isArray(entry.dates) ? entry.dates : [],
        discharge: Array.isArray(entry.discharge) ? entry.discharge : [],
        rain: Array.isArray(entry.rain) ? entry.rain : [],
        fetchedAt: entry.fetchedAt ? new Date(entry.fetchedAt) : null,
      });
      applied += 1;
    });
    return applied;
  }

  function applyCachedReservoirs(cache) {
    const snapshot = cache?.reservoirs;
    const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
    if (!items.length || state.reservoirs.items.length) return 0;
    state.reservoirs.items = items;
    state.reservoirs.feed = snapshot.feed || null;
    state.reservoirs.fetchedAt = snapshot.fetchedAt
      ? new Date(snapshot.fetchedAt)
      : cache.savedAt
        ? new Date(cache.savedAt)
        : null;
    state.reservoirs.loaded = true;
    state.reservoirs.loading = false;
    return items.length;
  }

  function relativeTimeAgo(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (!date || Number.isNaN(date.getTime())) return "time not listed";
    const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min${minutes === 1 ? "" : "s"} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }

  function setOfflineBanner(savedAt) {
    if (!refs.offlineBanner) return;
    refs.offlineBanner.hidden = false;
    if (!refs.offlineSaved) return;
    const date = savedAt instanceof Date ? savedAt : savedAt ? new Date(savedAt) : null;
    refs.offlineSaved.textContent = date && !Number.isNaN(date.getTime())
      ? `(Saved ${relativeTimeAgo(date)})`
      : "(Saved time not listed)";
  }

  function hideOfflineBanner() {
    if (refs.offlineBanner) refs.offlineBanner.hidden = true;
  }

  function updateOfflineBanner() {
    if (!refs.offlineBanner) return;
    if (navigator.onLine && !state.offlineCacheUsed) {
      hideOfflineBanner();
      return;
    }
    const savedAt = state.offlineCacheSavedAt ||
      state.lastUpdated ||
      readOfflineCache()?.savedAt ||
      null;
    setOfflineBanner(savedAt);
  }

  function refreshOfflineBannerAge() {
    if (!refs.offlineBanner || refs.offlineBanner.hidden) return;
    setOfflineBanner(
      state.offlineCacheSavedAt || state.lastUpdated || readOfflineCache()?.savedAt || null
    );
  }

  // Match a waterlevels.lk row to a station. Slugs are authoritative; the name +
  // river heuristic keeps the loader working if a slug changes upstream.
  function matchWaterLevelsStation(row) {
    if (!row || typeof row !== "object") return null;

    const slug = String(row.id ?? "").trim().toLowerCase();
    if (slug) {
      const bySlug = STATIONS.find(
        (item) => String(WATER_LEVELS_IDS[item.id] || "").toLowerCase() === slug
      );
      if (bySlug) return bySlug;
    }

    const name = String(row.station ?? row.name ?? "").trim().toLowerCase();
    if (!name) return null;
    const river = String(row.river ?? "").trim().toLowerCase();
    const candidates = STATIONS.filter((item) => {
      const stationName = item.station.toLowerCase();
      return stationName === name || stationName.includes(name) || name.includes(stationName);
    });
    return (
      candidates.find((item) => !river || item.river.toLowerCase() === river) ||
      candidates[0] ||
      null
    );
  }

  function normalizeOfficialRow(row) {
    if (!row || typeof row !== "object") return null;

    const rawId = String(
      row.id ?? row.station_id ?? row.stationId ?? row.slug ?? row.station ?? row.name ?? ""
    ).trim().toLowerCase();
    if (!rawId) return null;

    let station = STATIONS.find((item) => item.id.toLowerCase() === rawId);
    if (!station) station = STATIONS.find((item) => item.station.toLowerCase() === rawId);
    if (!station) {
      station = STATIONS.find((item) => {
        const name = item.station.toLowerCase();
        return name.startsWith(rawId) || rawId.startsWith(name);
      });
    }
    if (!station) return null;

    const rawLevel = firstNumber(
      row.officialLevel, row.official_level, row.currentLevel, row.current_level,
      row.waterLevel, row.water_level, row.level
    );
    const rawUnit = normalizeLevelUnit(row.unit ?? row.units ?? station.unit ?? "m");
    const targetUnit = normalizeLevelUnit(station.unit);

    return {
      id: station.id,
      officialLevel: convertLevel(rawLevel, rawUnit, targetUnit),
      unit: targetUnit,
      rawLevel,
      rawUnit,
      converted: rawUnit !== targetUnit,
      observedAt: row.observedAt ?? row.observed_at ?? row.timestamp ?? row.updated_at ?? row.time ?? null,
      source: row.source ?? row.agency ?? null,
      alertLevel: convertLevel(firstNumber(row.alertLevel, row.alert_level), rawUnit, targetUnit),
      minorFloodLevel: convertLevel(
        firstNumber(row.minorFloodLevel, row.minor_flood_level, row.minor_level),
        rawUnit,
        targetUnit
      ),
      majorFloodLevel: convertLevel(
        firstNumber(row.majorFloodLevel, row.major_flood_level, row.major_level),
        rawUnit,
        targetUnit
      ),
    };
  }

  // waterlevels.lk publishes every level AND its flood marks in feet (see
  // /api/levels notes). Convert both to the station unit: feet stations keep ft,
  // metre stations get m = ft × 0.3048. The API's official marks are used as
  // threshold overrides so status matches the published gauge marks.
  function normalizeWaterLevelsRow(row) {
    const station = matchWaterLevelsStation(row);
    if (!station) return null;

    const rawLevel = firstNumber(
      row.level, row.currentLevel, row.current_level, row.waterLevel, row.water_level
    );
    if (!isNum(rawLevel)) return null; // API null = unknown, never zero

    const rawUnit = normalizeLevelUnit(row.unit ?? "ft");
    const targetUnit = normalizeLevelUnit(station.unit);
    const marks = row.marks && typeof row.marks === "object" ? row.marks : {};

    return {
      id: station.id,
      officialLevel: convertLevel(rawLevel, rawUnit, targetUnit),
      unit: targetUnit,
      rawLevel: round(rawLevel, 2),
      rawUnit,
      converted: rawUnit !== targetUnit,
      observedAt: row.observedAt ?? row.observed_at ?? row.timestamp ?? null,
      source: "Irrigation API",
      alertLevel: convertLevel(firstNumber(marks.alert, marks.alertLevel), rawUnit, targetUnit),
      minorFloodLevel: convertLevel(
        firstNumber(marks.minor, marks.minorFloodLevel),
        rawUnit,
        targetUnit
      ),
      majorFloodLevel: convertLevel(
        firstNumber(marks.major, marks.majorFloodLevel),
        rawUnit,
        targetUnit
      ),
    };
  }

  async function loadConfiguredLevels() {
    let payload;

    if (CONFIG.USE_SUPABASE) {
      if (!CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY) {
        throw new Error("Supabase URL or anon key is not configured");
      }
      const base = CONFIG.SUPABASE_URL.replace(/\/+$/, "");
      const endpoint = `${base}/rest/v1/${encodeURIComponent(CONFIG.SUPABASE_TABLE)}?select=*`;
      payload = await fetchJson(endpoint, {
        headers: {
          apikey: CONFIG.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
        },
      });
    } else {
      const endpoint = CONFIG.CUSTOM_LEVELS_ENDPOINT || CONFIG.OFFICIAL_LEVELS_URL;
      if (!endpoint) throw new Error("No official gauge feed configured");
      payload = await fetchJson(endpoint, { headers: CONFIG.CUSTOM_LEVELS_HEADERS });
    }

    const map = new Map();
    extractRows(payload).forEach((row) => {
      const normalized = normalizeOfficialRow(row);
      if (normalized) map.set(normalized.id, normalized);
    });
    return map;
  }

  async function loadOfficialLevels() {
    const merged = new Map();
    let apiError = null;
    let configuredError = null;

    // 1. Live waterlevels.lk API (feet) — always attempted first.
    try {
      const payload = await fetchJson(CONFIG.GAUGE_LEVELS_API);
      extractRows(payload).forEach((row) => {
        const normalized = normalizeWaterLevelsRow(row);
        if (normalized) merged.set(normalized.id, normalized);
      });
    } catch (error) {
      apiError = error;
      console.warn("[LankaFlood] Live waterlevels.lk API unavailable:", error);
    }

    // 2. official-levels.json / custom endpoint / Supabase fills any gaps.
    try {
      const configured = await loadConfiguredLevels();
      configured.forEach((row, id) => {
        if (!merged.has(id)) merged.set(id, row);
      });
    } catch (error) {
      configuredError = error;
      console.warn("[LankaFlood] Configured gauge feed unavailable:", error);
    }

    if (!merged.size && apiError && configuredError) throw configuredError;
    return merged;
  }

  /* ===========================================================================
     7. OPEN-METEO LIVE TELEMETRY — discharge (m³/s) + rainfall (mm)
     =========================================================================== */
  function buildOpenMeteoUrl(baseUrl, station, dailyParam) {
    const url = new URL(baseUrl);
    url.searchParams.set("latitude", String(station.lat));
    url.searchParams.set("longitude", String(station.lon));
    url.searchParams.set("daily", dailyParam);
    url.searchParams.set("forecast_days", String(CONFIG.FORECAST_DAYS));
    url.searchParams.set("past_days", String(CONFIG.PAST_DAYS));
    url.searchParams.set("timezone", CONFIG.TIMEZONE);
    return url.toString();
  }

  async function fetchFlood(station) {
    const data = await fetchJson(buildOpenMeteoUrl(CONFIG.FLOOD_API, station, "river_discharge"));
    const times = data?.daily?.time;
    const values = data?.daily?.river_discharge;

    if (!Array.isArray(times) || !Array.isArray(values) || times.length < 2) {
      throw new Error("No daily river discharge returned");
    }

    const start = Math.max(0, times.length - CONFIG.FORECAST_DAYS);
    const dates = times.slice(start).map(String);
    const byDate = new Map();
    times.forEach((date, index) => {
      const value = toNumber(values[index]);
      if (value !== null) byDate.set(String(date), value);
    });

    const discharge = dates.map((date) => (byDate.has(date) ? byDate.get(date) : null));
    if (!discharge.some(isNum)) throw new Error("Discharge values missing");

    return {
      dates,
      discharge,
      units: data?.daily_units?.river_discharge || "m³/s",
      yesterday: toNumber(values[start - 1]),
    };
  }

  async function fetchRain(station) {
    const data = await fetchJson(buildOpenMeteoUrl(CONFIG.WEATHER_API, station, "precipitation_sum"));
    const times = data?.daily?.time;
    const values = data?.daily?.precipitation_sum;

    if (!Array.isArray(times) || !Array.isArray(values) || times.length < 2) {
      throw new Error("No daily rainfall returned");
    }

    const byDate = new Map();
    times.forEach((date, index) => {
      const value = toNumber(values[index]);
      byDate.set(String(date), value === null ? 0 : value);
    });

    return {
      dates: times.map(String),
      byDate,
      pastValue: toNumber(values[0]),
      units: data?.daily_units?.precipitation_sum || "mm",
    };
  }

  async function fetchTelemetry(station) {
    const [floodResult, rainResult] = await Promise.allSettled([
      fetchFlood(station),
      fetchRain(station),
    ]);

    const flood = floodResult.status === "fulfilled" ? floodResult.value : null;
    const rain = rainResult.status === "fulfilled" ? rainResult.value : null;

    const dates = flood?.dates?.length
      ? flood.dates
      : rain?.dates?.slice(-CONFIG.FORECAST_DAYS) || [];

    const discharge = dates.map((date) => {
      const index = flood?.dates.indexOf(date) ?? -1;
      return index >= 0 && isNum(flood.discharge[index]) ? flood.discharge[index] : null;
    });
    const rainSeries = dates.map((date) => {
      const value = rain?.byDate.get(date);
      return isNum(value) ? value : null;
    });

    const rain7 = rainSeries.reduce((sum, value) => (isNum(value) ? sum + value : sum), 0);
    const rain24 = rain ? (rain.pastValue ?? rainSeries[0] ?? null) : null;

    return {
      dates,
      discharge,
      rain: rainSeries,
      rain24,
      rain7: rainSeries.some(isNum) ? round(rain7, 1) : null,
      floodOk: Boolean(flood),
      rainOk: Boolean(rain),
      dischargeUnits: flood?.units || "m³/s",
      rainUnits: rain?.units || "mm",
      fetchedAt: new Date(),
    };
  }

  async function mapWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;

    async function run() {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(items[index], index);
      }
    }

    const runners = Array.from(
      { length: Math.max(1, Math.min(limit, items.length)) },
      run
    );
    await Promise.all(runners);
    return results;
  }

  /* ===========================================================================
     8. DATA LOADING
     =========================================================================== */
  function setBusy(busy) {
    state.loading = busy;
    if (refs.refreshBtn) {
      refs.refreshBtn.disabled = busy;
      refs.refreshBtn.classList.toggle("is-loading", busy);
      refs.refreshBtn.setAttribute("aria-busy", String(busy));
    }
    if (busy) {
      setLiveBadge("loading", state.dataReady ? t("refreshing") : t("syncing"));
    }
  }

  function setLiveBadge(kind, text, title) {
    if (!refs.liveBadge) return;
    refs.liveBadge.className = `live-badge is-${kind}`;
    if (refs.liveBadgeText) refs.liveBadgeText.textContent = text;
    if (title) refs.liveBadge.title = title;
  }

  function updateLiveBadge() {
    const total = state.stations.length || STATIONS.length;
    const flood = state.floodCount;
    const rain = state.rainCount;

    if (!state.dataReady) {
      setLiveBadge("loading", t("liveLoading"), t("liveLoadingDesc"));
      return;
    }
    if (flood >= total) {
      setLiveBadge(
        "live",
        t("liveData", { a: flood, b: total }),
        t("liveDataTitle", { a: flood, b: total, c: rain })
      );
    } else if (flood > 0 || rain > 0) {
      setLiveBadge(
        "partial",
        t("partial", { a: Math.max(flood, rain), b: total }),
        t("partialTitle", { a: flood, b: total, c: rain })
      );
    } else {
      setLiveBadge(
        "offline",
        t("liveUnavailable"),
        t("liveUnavailableDesc")
      );
    }
  }

  function updateLastUpdated(date) {
    state.lastUpdated = date;
    if (!refs.lastUpdated) return;
    refs.lastUpdated.textContent = t("lastUpdated", { t: timeAgoLabel(date) });
  }

  /* ===========================================================================
     8b. RESERVOIR RELEASE FEED — reported statuses only
     ---------------------------------------------------------------------------
     waterlevels.lk compiles the Irrigation Department reservoir sheet and the
     Mahaweli Authority daily report. A missing flow/percentage/date is shown as
     "Not listed" / "N/A". Nothing is derived from the gauge, discharge or rain
     lanes, and nothing is carried forward as if it were a current reading.
     =========================================================================== */
  const RESERVOIR_TYPE_KEYS = Object.freeze({
    major: "resTypeMajor",
    medium: "resTypeMedium",
    mahaweli: "resTypeMahaweli",
    small: "resTypeSmall",
    barrage: "resTypeBarrage",
  });

  function reservoirTypeLabel(type) {
    const key = String(type || "").toLowerCase();
    if (RESERVOIR_TYPE_KEYS[key]) return t(RESERVOIR_TYPE_KEYS[key]);
    if (!key) return t("reservoir");
    return key.charAt(0).toUpperCase() + key.slice(1);
  }

  function normalizeReservoirStatus(value) {
    const status = String(value ?? "").trim().toLowerCase();
    return RESERVOIR_STATUS_META[status] ? status : "nodata";
  }

  function normalizeReservoir(row) {
    if (!row || typeof row !== "object") return null;
    const id = String(row.id ?? "").trim().toLowerCase();
    const name = String(row.name ?? "").trim();
    if (!id || !name) return null;

    const status = normalizeReservoirStatus(row.status);
    const location = RESERVOIR_COORDS[id] || null;
    const lat = location && isNum(location.lat) ? location.lat : null;
    const lon = location && isNum(location.lon) ? location.lon : null;
    const storagePercent = toNumber(row.storagePercent);
    const flow = toNumber(row.flow);

    return {
      id,
      name,
      river: row.river ? String(row.river) : null,
      district: row.district ? String(row.district) : null,
      type: row.type ? String(row.type).toLowerCase() : "",
      status,
      storagePercent,
      storageFresh: row.storageFresh === true,
      flow,
      readingDay: row.readingDay ? String(row.readingDay) : null,
      source: row.source ? String(row.source) : null,
      url: safeExternalUrl(row.url),
      lat,
      lon,
      hasLocation: isNum(lat) && isNum(lon),
      locationLabel: location?.label || null,
      active: isReservoirActive(status),
    };
  }

  function reservoirSort(a, b) {
    const rank = RESERVOIR_STATUS_META[a.status].rank - RESERVOIR_STATUS_META[b.status].rank;
    return rank !== 0 ? rank : a.name.localeCompare(b.name);
  }

  function getVisibleReservoirs() {
    const { items, onlyActive } = state.reservoirs;
    return items.filter((item) => !onlyActive || item.active).sort(reservoirSort);
  }

  function reservoirCounts() {
    return state.reservoirs.items.reduce((counts, item) => {
      counts[item.status] = (counts[item.status] || 0) + 1;
      return counts;
    }, { spilling: 0, releasing: 0, holding: 0, nodata: 0 });
  }

  function reservoirPlace(r) {
    return r.district || r.river || t("notListed");
  }

  function reservoirCardTemplate(r) {
    const meta = RESERVOIR_STATUS_META[r.status] || RESERVOIR_STATUS_META.nodata;
    const storage = isNum(r.storagePercent) ? `${formatNumber(r.storagePercent, 1)}%` : t("na");
    const freshness = isNum(r.storagePercent) && r.storageFresh === false
      ? `<span class="reservoir-freshness" title="${t("resOlderTitle")}">${t("resOlderReport")}</span>`
      : "";
    const flow = isNum(r.flow) ? `${formatNumber(r.flow, 0)} ${t("cusecs")}` : t("notListed");
    const day = r.readingDay ? formatFullDate(r.readingDay) : t("notListed");
    const source = r.source ? escapeHtml(r.source) : t("resSourceMissing");

    return `<article class="reservoir-card status-${r.status}" role="listitem" data-reveal data-reservoir-card="${escapeHtml(r.id)}">
      <div class="reservoir-card-head">
        <div class="reservoir-title-wrap">
          <h3 class="reservoir-name">${escapeHtml(r.name)}</h3>
          <p class="reservoir-place">${escapeHtml(reservoirTypeLabel(r.type))} <span class="sep">·</span> ${escapeHtml(reservoirPlace(r))}</p>
        </div>
        <span class="reservoir-badge status-${r.status}" title="${escapeHtml(reservoirLabel(r.status))}"><i aria-hidden="true"></i>${escapeHtml(reservoirLabel(r.status))}</span>
      </div>
      <dl class="reservoir-metrics">
        <div class="reservoir-metric"><dt>${t("storage")}</dt><dd>${storage}${freshness}</dd></div>
        <div class="reservoir-metric"><dt>${t("releaseFlow")}</dt><dd>${flow}</dd></div>
        <div class="reservoir-metric"><dt>${t("reportDate")}</dt><dd>${day}</dd></div>
      </dl>
      <div class="reservoir-card-foot">
        <span class="reservoir-source">${source}</span>
        <div class="reservoir-actions">
          ${r.hasLocation
        ? `<button type="button" class="reservoir-action" data-reservoir-locate="${escapeHtml(r.id)}" aria-label="${escapeHtml(t("locateOnMap"))}: ${escapeHtml(r.name)}">${t("locateOnMap")}</button>`
        : `<span class="reservoir-no-loc">${t("locationNotListed")}</span>`}
          ${r.url ? `<a class="reservoir-action" href="${escapeHtml(r.url)}" target="_blank" rel="noopener">${t("officialPage")}</a>` : ""}
        </div>
      </div>
    </article>`;
  }

  function renderReservoirSummary() {
    if (!refs.reservoirSummary) return;
    const items = state.reservoirs.items;
    if (!items.length) {
      refs.reservoirSummary.innerHTML = "";
      return;
    }
    const counts = reservoirCounts();
    refs.reservoirSummary.innerHTML = [
      "spilling", "releasing", "holding", "nodata",
    ].map((key) =>
      `<span class="reservoir-chip is-${key}" title="${t("reportedStatusCount")}"><i aria-hidden="true"></i><b>${counts[key]}</b> ${reservoirLabel(key)}</span>`
    ).concat(
      `<span class="reservoir-chip is-total">${t("resReported", { n: items.length })}</span>`
    ).join("");
  }

  function renderReservoirFeedLine() {
    const statusEl = refs.reservoirFeedStatus;
    if (!statusEl) return;
    const { feed, loading, error, loaded, items, fetchedAt } = state.reservoirs;
    statusEl.classList.remove("is-loading", "is-live", "is-warn", "is-error");
    let label = t("resLoading");
    if (loading) {
      statusEl.classList.add("is-loading");
      label = items.length ? t("resRefreshing") : t("resLoading");
    } else if (error) {
      statusEl.classList.add(items.length ? "is-warn" : "is-error");
      label = items.length ? t("resFailedSaved") : t("resUnavailable");
    } else if (loaded) {
      statusEl.classList.add("is-live");
      label = t("resLive");
    } else {
      statusEl.classList.add("is-loading");
    }
    if (refs.reservoirFeedStatusText) refs.reservoirFeedStatusText.textContent = label;

    if (!refs.reservoirFeedMeta) return;
    const bits = [];
    if (items.length) bits.push(t("resReported", { n: items.length }));
    if (feed?.generatedAt) bits.push(t("resUpdated", { t: formatObservedAt(feed.generatedAt) }));
    bits.push(t("resIrrigationReport", { d: feed?.irrigationSheetDay ? formatFullDate(feed.irrigationSheetDay) : t("notListed") }));
    bits.push(t("resMahaweliReport", { d: feed?.mahaweliReportDay ? formatFullDate(feed.mahaweliReportDay) : t("notListed") }));
    if (fetchedAt) bits.push(t("resChecked", { t: clockTimeFormatter.format(fetchedAt) }));
    refs.reservoirFeedMeta.textContent = bits.length
      ? bits.join(" · ")
      : t("resReportTimes");
  }

  function renderReservoirs() {
    const { items, loading, error, loaded, onlyActive, fetchedAt } = state.reservoirs;
    const visible = getVisibleReservoirs();
    const showLoading = !error && !items.length && (loading || !loaded);

    if (refs.reservoirActiveToggle) refs.reservoirActiveToggle.checked = onlyActive;
    if (refs.reservoirActiveLabel) {
      refs.reservoirActiveLabel.textContent = onlyActive
        ? t("resActiveOnly")
        : t("resAll");
    }
    if (refs.reservoirMarkerToggle) refs.reservoirMarkerToggle.checked = state.reservoirs.markers;
    if (refs.reservoirRetry) refs.reservoirRetry.hidden = !error;

    if (refs.reservoirLoading) refs.reservoirLoading.hidden = !showLoading;
    if (refs.reservoirError) refs.reservoirError.hidden = !error;
    if (refs.reservoirErrorText) {
      refs.reservoirErrorText.textContent = error
        ? items.length && fetchedAt
          ? t("resErrorStale", { e: error, t: clockTimeFormatter.format(fetchedAt) })
          : `${error}.`
        : "";
    }

    renderReservoirFeedLine();
    renderReservoirSummary();

    if (refs.reservoirList) {
      refs.reservoirList.innerHTML = visible.map(reservoirCardTemplate).join("");
      refs.reservoirList.classList.toggle("is-stale", Boolean(error) && items.length > 0);
      refs.reservoirList.setAttribute("aria-busy", String(Boolean(loading)));
    }
    if (refs.reservoirEmpty) {
      refs.reservoirEmpty.hidden = !(
        loaded && !loading && !error && items.length > 0 && visible.length === 0
      );
    }
  }

  async function loadReservoirs() {
    if (state.reservoirs.loading) return null;
    state.reservoirs.loading = true;
    renderReservoirs();

    try {
      const payload = await fetchJson(CONFIG.RESERVOIRS_API);
      const rows = Array.isArray(payload?.reservoirs) ? payload.reservoirs : [];
      if (!rows.length) throw new Error(t("resFeedNoRecords"));

      const items = rows.map(normalizeReservoir).filter(Boolean);
      if (!items.length) throw new Error(t("resFeedNoUsable"));

      state.reservoirs.items = items;
      state.reservoirs.feed = {
        generatedAt: payload?.generatedAt || null,
        irrigationSheetDay: payload?.irrigationSheetDay || null,
        mahaweliReportDay: payload?.mahaweliReportDay || null,
        count: toNumber(payload?.count),
        source: payload?.source || null,
        license: payload?.license || null,
        notes: Array.isArray(payload?.notes) ? payload.notes.map(String) : [],
      };
      state.reservoirs.fetchedAt = new Date();
      state.reservoirs.loaded = true;
      state.reservoirs.error = null;
      state.reservoirs.loading = false;
      saveReservoirCache();

      renderReservoirs();
      updateReservoirMapData();
      startReservoirFx();
      updateOfflineBanner();
      return {
        ok: true,
        total: items.length,
        active: items.filter((item) => item.active).length,
      };
    } catch (error) {
      state.reservoirs.loading = false;
      state.reservoirs.error = error?.message || t("resFeedFailed");
      // Keep the last successful list visible as stale, but never show its old
      // statuses on the map as if they were current.
      if (state.map?.getSource("reservoirs")) {
        state.map.getSource("reservoirs").setData(EMPTY_FC);
      }
      stopReservoirFx();
      if (!state.reservoirs.items.length) {
        const cache = readOfflineCache();
        if (cache && applyCachedReservoirs(cache)) {
          state.offlineCacheUsed = true;
          state.offlineCacheSavedAt = cache.savedAt || null;
        }
      }
      renderReservoirs();
      updateOfflineBanner();
      return { ok: false, error: state.reservoirs.error };
    }
  }

  function reservoirPopupHtml(r) {
    const meta = RESERVOIR_STATUS_META[r.status] || RESERVOIR_STATUS_META.nodata;
    const storage = isNum(r.storagePercent) ? `${formatNumber(r.storagePercent, 1)}%` : t("na");
    const flow = isNum(r.flow) ? `${formatNumber(r.flow, 0)} ${t("cusecs")}` : t("notListed");
    const day = r.readingDay ? formatFullDate(r.readingDay) : t("notListed");
    return `<div class="reservoir-popup-card status-${r.status}">
      <div class="reservoir-popup-head">
        <p class="reservoir-popup-kicker">${t("resKicker")}</p>
        <h3 class="reservoir-popup-title">${escapeHtml(r.name)}</h3>
        <p class="reservoir-popup-place">${escapeHtml(reservoirTypeLabel(r.type))} <span class="sep">·</span> ${escapeHtml(reservoirPlace(r))}</p>
      </div>
      <span class="reservoir-badge status-${r.status}"><i aria-hidden="true"></i>${escapeHtml(reservoirLabel(r.status))}</span>
      <dl class="reservoir-popup-metrics">
        <div><dt>${t("storage")}</dt><dd>${storage}</dd></div>
        <div><dt>${t("releaseFlow")}</dt><dd>${flow}</dd></div>
        <div><dt>${t("reportDate")}</dt><dd>${day}</dd></div>
      </dl>
      <p class="reservoir-popup-note">${escapeHtml(t("resPopupNote", { s: r.source || t("notListed").toLowerCase() }))}</p>
      ${r.url ? `<a class="reservoir-popup-link" href="${escapeHtml(r.url)}" target="_blank" rel="noopener">${t("resSource")}</a>` : ""}
    </div>`;
  }

  function closeReservoirPopup() {
    state.activeReservoirId = null;
    state.reservoirPopup?.remove();
  }

  function ensureReservoirPopup() {
    if (state.reservoirPopup) return state.reservoirPopup;
    if (typeof window.maplibregl === "undefined") return null;
    state.reservoirPopup = new window.maplibregl.Popup({
      offset: 14,
      closeButton: true,
      closeOnClick: false,
      maxWidth: "290px",
      className: "reservoir-popup",
    });
    state.reservoirPopup.on("close", () => {
      state.activeReservoirId = null;
    });
    return state.reservoirPopup;
  }

  function openReservoirPopup(r) {
    if (!state.map || !r?.hasLocation) return;
    const popup = ensureReservoirPopup();
    if (!popup) return;
    state.popup?.remove();
    state.activeReservoirId = r.id;
    popup.setLngLat([r.lon, r.lat]).setHTML(reservoirPopupHtml(r)).addTo(state.map);
  }

  function updateReservoirPopup() {
    if (!state.activeReservoirId || !state.reservoirPopup?.isOpen()) return;
    const reservoir = state.reservoirs.items.find((item) => item.id === state.activeReservoirId);
    if (reservoir) openReservoirPopup(reservoir);
  }

  function focusReservoir(id) {
    const reservoir = state.reservoirs.items.find((item) => item.id === id);
    if (!reservoir) return;
    if (!reservoir.hasLocation) {
      showToast(t("resLocateToast"), { error: true });
      return;
    }
    if (!state.map || !state.mapReady) {
      showToast(t("resMapNotReady"), { error: true });
      return;
    }
    openReservoirPopup(reservoir);
    const reducedMotion = prefersReducedMotion();
    state.map.flyTo({
      center: [reservoir.lon, reservoir.lat],
      zoom: 10.4,
      pitch: state.view3d ? 55 : 0,
      bearing: state.view3d ? -16 : 0,
      duration: reducedMotion ? 0 : 1500,
      essential: true,
    });
    scrollMapIntoView();
  }

  async function loadAllData({ manual = false } = {}) {
    if (state.loading) return;
    setBusy(true);
    state.offlineCacheUsed = false;
    state.offlineCacheSavedAt = null;

    // 1. Official gauge feed — failure keeps the previous verified feed intact.
    let gaugeOk = false;
    try {
      state.levels = await loadOfficialLevels();
      gaugeOk = state.levels.size > 0;
      if (gaugeOk) saveGaugeCache();
    } catch (error) {
      console.warn("[LankaFlood] Official gauge feed unavailable:", error);
    }

    if (!gaugeOk) {
      const cache = readOfflineCache();
      if (state.levels.size === 0 && cache && applyCachedLevels(cache)) {
        state.offlineCacheSavedAt = cache.savedAt || null;
      }
      if (state.levels.size > 0) {
        state.offlineCacheUsed = true;
        state.offlineCacheSavedAt = state.offlineCacheSavedAt ||
          cache?.savedAt ||
          state.lastUpdated ||
          null;
      }
    }

    updateGaugeTrends();
    refreshStations();
    renderAll();

    // 2. Live Open-Meteo telemetry per gauge (discharge + rainfall in parallel).
    const results = await mapWithConcurrency(STATIONS, CONFIG.FETCH_CONCURRENCY, async (base) => {
      const telemetry = await fetchTelemetry(base);
      state.telemetry.set(base.id, telemetry);
      return telemetry;
    });

    const liveTelemetry = results.filter(
      (telemetry) => telemetry?.floodOk || telemetry?.rainOk
    ).length;

    state.floodCount = results.filter((telemetry) => telemetry?.floodOk).length;
    state.rainCount = results.filter((telemetry) => telemetry?.rainOk).length;
    state.dataReady = true;

    if (liveTelemetry > 0) {
      saveTelemetryCache();
    } else {
      const cache = readOfflineCache();
      if (cache && applyCachedTelemetry(cache)) {
        state.offlineCacheSavedAt = state.offlineCacheSavedAt || cache.savedAt || null;
      }
      if (state.telemetry.size) {
        state.offlineCacheUsed = true;
        state.offlineCacheSavedAt = state.offlineCacheSavedAt ||
          cache?.savedAt ||
          state.lastUpdated ||
          null;
      }
    }

    refreshStations();
    updateLastUpdated(new Date());
    updateLiveBadge();
    updateOfflineBanner();
    renderAll();
    updateMapData();
    updateUserLocation();
    setBusy(false);

    if (manual) {
      if (state.floodCount === STATIONS.length) {
        showToast(
          t("refreshAll", { a: state.floodCount, b: STATIONS.length, c: state.gaugeCount })
        );
      } else if (state.floodCount > 0) {
        showToast(
          t("refreshPartial", { a: state.floodCount, b: STATIONS.length, c: state.gaugeCount }),
          { duration: 4200 }
        );
      } else {
        showToast(
          t("refreshFail"),
          { error: true, duration: 4600 }
        );
      }
    }
  }

  /* ===========================================================================
     9. FILTERING, KPI SUMMARY & CARD RENDERING
     =========================================================================== */
  const STATUS_ORDER = ["all", "normal", "alert", "minor", "major"];

  function countStatuses(stations) {
    return stations.reduce((counts, station) => {
      counts[station.status] = (counts[station.status] || 0) + 1;
      return counts;
    }, { normal: 0, alert: 0, minor: 0, major: 0, unknown: 0 });
  }

  function matchesText(station, needle) {
    if (!needle) return true;
    const haystack = [
      station.station,
      station.sinhalaName,
      station.district,
      station.river,
      station.riverSi,
      ...station.affectedAreas,
    ].join(" ").toLowerCase();
    return haystack.includes(needle);
  }

  function matchesScope(station) {
    const { district, river, query } = state.filters;
    if (district !== "all" && station.district !== district) return false;
    if (river !== "all" && station.river !== river) return false;
    return matchesText(station, query.trim().toLowerCase());
  }

  /** Counts for status pills: everyone matching district/river/search, ignoring status. */
  function getPillScopeStations() {
    return state.stations.filter(matchesScope);
  }

  function getVisibleStations() {
    const { status } = state.filters;
    const list = state.stations.filter((station) => {
      if (!matchesScope(station)) return false;
      if (status !== "all" && station.status !== status) return false;
      return true;
    });

    return list.sort((a, b) => {
      if (state.sortByDistance && state.geo) {
        const distanceA = isNum(a.distanceKm) ? a.distanceKm : Number.POSITIVE_INFINITY;
        const distanceB = isNum(b.distanceKm) ? b.distanceKm : Number.POSITIVE_INFINITY;
        if (distanceA !== distanceB) return distanceA - distanceB;
      }
      const rank = STATUS_META[a.status].rank - STATUS_META[b.status].rank;
      if (rank !== 0) return rank;
      return a.station.localeCompare(b.station);
    });
  }

  function populateFilters() {
    const districts = new Map();
    const rivers = new Map();

    STATIONS.forEach((station) => {
      districts.set(station.district, (districts.get(station.district) || 0) + 1);
      rivers.set(station.river, (rivers.get(station.river) || 0) + 1);
    });

    if (refs.districtFilter) {
      refs.districtFilter.innerHTML = [
        `<option value="all">${t("allDistricts")}</option>`,
        ...[...districts.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([name, count]) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${count})</option>`),
      ].join("");
      refs.districtFilter.value = state.filters.district;
    }

    if (refs.riverFilter) {
      refs.riverFilter.innerHTML = [
        `<option value="all">${t("allRivers")}</option>`,
        ...[...rivers.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([name, count]) => {
            const si = RIVER_SI[name] ? ` · ${RIVER_SI[name]}` : "";
            return `<option value="${escapeHtml(name)}">${escapeHtml(name + si)} (${count})</option>`;
          }),
      ].join("");
      refs.riverFilter.value = state.filters.river;
    }
  }

  function updatePillCounts() {
    const counts = countStatuses(getPillScopeStations());
    const scopeTotal = getPillScopeStations().length;
    const setText = (id, value) => {
      const element = document.getElementById(id);
      if (element) element.textContent = String(value);
    };
    setText("pillAllCount", scopeTotal);
    setText("pillNormalCount", counts.normal);
    setText("pillAlertCount", counts.alert);
    setText("pillMinorCount", counts.minor);
    setText("pillMajorCount", counts.major);

    if (refs.statusPills) {
      refs.statusPills.querySelectorAll(".filter-pill").forEach((button) => {
        const active = button.dataset.status === state.filters.status;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    }
  }

  function renderKpis(visible) {
    const counts = countStatuses(visible);
    const readings = visible.filter((station) => station.hasReading);
    const readingCount = readings.length;
    const districts = new Set(visible.map((station) => station.district)).size;
    const rivers = new Set(visible.map((station) => station.river)).size;

    if (refs.kpiStations) refs.kpiStations.textContent = String(visible.length);
    if (refs.kpiBasins) refs.kpiBasins.textContent = String(rivers);
    if (refs.kpiDistricts) refs.kpiDistricts.textContent = String(districts);
    if (refs.kpiReadingCount) refs.kpiReadingCount.textContent = String(readingCount);
    if (refs.heroGaugeCount) refs.heroGaugeCount.textContent = String(state.gaugeCount);

    if (refs.kpiStationsSub) {
      refs.kpiStationsSub.innerHTML =
        `${t("liveUpdates")} <b id="kpiReadingCount">${readingCount}</b> ${t("of")} ${visible.length} ${visible.length === 1 ? t("stationOne") : t("stationMany")} ${t("resultsShownSuffix")}`;
      refs.kpiReadingCount = document.getElementById("kpiReadingCount");
    }
    if (refs.kpiNormal) refs.kpiNormal.textContent = String(counts.normal);
    if (refs.kpiNormalSub) {
      if (!readingCount) {
        refs.kpiNormalSub.textContent = t("waitingReadings");
      } else if (counts.normal === 0) {
        refs.kpiNormalSub.textContent = t("noBelowAlert");
      } else {
        refs.kpiNormalSub.textContent = t("readingsBelow", { a: counts.normal, b: readingCount });
      }
    }
    if (refs.kpiAlertMinor) refs.kpiAlertMinor.textContent = String(counts.alert + counts.minor);
    if (refs.kpiAlertSub) {
      refs.kpiAlertSub.textContent = t("alertMinorCount", { a: counts.alert, b: counts.minor });
    }
    if (refs.kpiMajor) refs.kpiMajor.textContent = String(counts.major);
    if (refs.kpiMajorSub) {
      refs.kpiMajorSub.textContent = counts.major
        ? t(counts.major === 1 ? "aboveMajorOne" : "aboveMajorMany", { n: counts.major })
        : t("noMajor");
    }
  }

  function updateFilterSummary(visible) {
    if (!refs.filterSummary) return;

    const parts = [];
    if (state.filters.district !== "all") parts.push(state.filters.district);
    if (state.filters.river !== "all") parts.push(state.filters.river);
    if (state.filters.status !== "all") parts.push(statusLabel(state.filters.status));
    if (state.filters.query.trim()) parts.push(`“${state.filters.query.trim()}”`);
    if (state.sortByDistance && state.geo) parts.push(t("nearestFirst"));

    const total = state.stations.length;
    const prefix = visible.length === total
      ? t("showingAll", { n: total })
      : t("showingSome", { a: visible.length, b: total });

    refs.filterSummary.textContent = parts.length
      ? `${prefix} · ${parts.join(" · ")}`
      : `${prefix} · ${t("allDistrictsBasins")}`;

    if (refs.resultsCount) {
      refs.resultsCount.textContent = `${visible.length} ${visible.length === 1 ? t("stationOne") : t("stationMany")}`;
    }
    if (refs.resultsSub) {
      const readings = visible.filter((station) => station.hasReading).length;
      refs.resultsSub.textContent = t("resultsShown", { a: visible.length, b: readings });
    }
  }

  function statusBadgeHtml(status, withMeaning = false) {
    const meta = STATUS_META[status] || STATUS_META.unknown;
    const label = statusLabel(status);
    const full = `${label} — ${statusDesc(status)}`;
    const badge = `<span class="status-badge status-${meta.key}" title="${escapeHtml(full)}" aria-label="${escapeHtml(full)}"><span class="dot"></span>${escapeHtml(label)}</span>`;
    if (!withMeaning) return badge;
    return `<span class="status-stack">${badge}<span class="status-meaning">${escapeHtml(statusDesc(status))}</span></span>`;
  }

  function thresholdBlockHtml(station) {
    const marks = [
      { key: "alert", label: t("alertShort"), value: station.alertLevel },
      { key: "minor", label: t("minorShort"), value: station.minorFloodLevel },
      { key: "major", label: t("majorShort"), value: station.majorFloodLevel },
    ];
    const numeric = marks.filter((mark) => isNum(mark.value));

    if (!numeric.length) {
      return `<div class="threshold-block">
        <p class="threshold-empty">${t("thresholdEmpty")}</p>
      </div>`;
    }

    const domain = Math.max(
      1,
      ...numeric.map((mark) => mark.value),
      station.hasReading ? station.officialLevel : 0
    ) * 1.12;
    const percent = (value) => `${clamp((value / domain) * 100, 0, 100).toFixed(1)}%`;

    const ticks = numeric.map((mark) => `
      <span class="threshold-tick is-${mark.key}" style="left:${percent(mark.value)}"
        title="${mark.label} ${t("level")} ${mark.value.toFixed(2)} ${station.officialUnit}"></span>`).join("");

    const legends = marks.map((mark) => `
      <span class="threshold-item ${mark.key}" title="${mark.label} ${t("level")}">
        <i></i>${mark.label} <b>${isNum(mark.value) ? mark.value.toFixed(1) : "—"}</b>
      </span>`).join("");

    const fill = station.hasReading
      ? `<div class="threshold-fill" style="width:${percent(station.officialLevel)}"></div>`
      : "";

    const aria = station.hasReading
      ? t("officialLevelAgainst", {
          level: `${station.officialLevel.toFixed(2)} ${station.officialUnit}`,
          marks: numeric.map((m) => `${m.label} ${m.value.toFixed(2)}`).join(", "),
        })
      : t("thresholdMarkersOnly", {
          marks: numeric.map((m) => `${m.label} ${m.value.toFixed(2)} ${station.officialUnit}`).join(", "),
        });

    return `<div class="threshold-block">
      <div class="threshold-track" role="img" aria-label="${escapeHtml(aria)}">
        ${fill}${ticks}
      </div>
      <div class="threshold-legend">${legends}</div>
      ${station.hasReading ? "" : `<p class="threshold-note">${t("thresholdNote")}</p>`}
    </div>`;
  }

  function readingBlockHtml(station) {
    if (station.hasReading) {
      const convertedNote = station.convertedFromFeet && isNum(station.rawLevel)
        ? `<span class="gauge-converted">${t("ftHigh", { n: station.rawLevel.toFixed(2) })}</span><span class="meta-sep" aria-hidden="true">·</span>`
        : "";
      return `<div class="reading-block has-reading">
        <div class="reading-top">
          <p class="gauge-label">${t("currentLevel")}</p>
          ${trendBadgeHtml(station)}
        </div>
        <p class="gauge-value">${station.officialLevel.toFixed(2)}<span class="gauge-unit">${escapeHtml(station.officialUnit)}</span></p>
        <p class="gauge-meta">
          ${convertedNote}
          <span>${escapeHtml(t("updated", { t: formatUpdatedAt(station.observedAt) }))}</span>
        </p>
      </div>`;
    }

    return `<div class="reading-block">
      <div class="reading-top">
        <p class="gauge-label">${t("currentLevel")}</p>
      </div>
      <p class="gauge-none">${t("unknown")}</p>
      <p class="gauge-none-sub">${t("noVerified")}</p>
    </div>`;
  }

  function telemetryGridHtml(station) {
    const telemetry = station.telemetry;

    if (!telemetry && !state.dataReady) {
      return `<div class="telemetry-grid" aria-hidden="true">
        <div class="telemetry-item"><p class="t-label">${t("riverFlow")}</p><p class="t-value"><span class="skeleton skeleton-value"></span></p><p class="t-sub">${t("m3sLoading")}</p></div>
        <div class="telemetry-item"><p class="t-label">${t("rain24")}</p><p class="t-value"><span class="skeleton skeleton-value"></span></p><p class="t-sub">${t("mmLoading")}</p></div>
        <div class="telemetry-item"><p class="t-label">${t("rain7")}</p><p class="t-value"><span class="skeleton skeleton-value"></span></p><p class="t-sub">${t("mmLoading")}</p></div>
      </div>`;
    }

    const discharge = telemetry?.floodOk ? telemetry.discharge[0] : null;
    const rain24 = telemetry?.rainOk ? telemetry.rain24 : null;
    const rain7 = telemetry?.rainOk ? telemetry.rain7 : null;
    const value = (number, digits, unit, label) => isNum(number)
      ? `<p class="t-value">${formatNumber(number, digits)}<small>${unit}</small></p>`
      : `<p class="t-value is-muted">—<small>${unit}</small></p>`;

    return `<div class="telemetry-grid">
      <div class="telemetry-item" title="${t("flowTitle")}">
        <p class="t-label">${t("riverFlow")}</p>
        ${value(discharge, 1, "m³/s")}
        <p class="t-sub">${telemetry?.floodOk ? t("latestEstimate") : t("unavailable")}</p>
      </div>
      <div class="telemetry-item" title="${t("rain24Title")}">
        <p class="t-label">${t("rain24")}</p>
        ${value(rain24, 1, "mm")}
        <p class="t-sub">${telemetry?.rainOk ? t("last24h") : t("unavailable")}</p>
      </div>
      <div class="telemetry-item" title="${t("rain7Title")}">
        <p class="t-label">${t("rain7")}</p>
        ${value(rain7, 0, "mm")}
        <p class="t-sub">${telemetry?.rainOk ? t("next7days") : t("unavailable")}</p>
      </div>
    </div>`;
  }

  function stationCardTemplate(station, index) {
    const selected = station.id === state.selectedId;
    const areas = station.affectedAreas;
    const visibleAreas = areas.slice(0, 3);
    const moreAreas = areas.length - visibleAreas.length;
    return `
      <article class="station-card status-${station.status}${selected ? " is-selected" : ""}"
        style="--i:${index}" data-reveal data-station-id="${station.id}" role="button" tabindex="0"
        aria-pressed="${selected}">
        <header class="card-head">
          <div class="card-title-wrap">
            <h3 class="station-name">${escapeHtml(station.station)}
              <span class="station-name-si" lang="si">${escapeHtml(station.sinhalaName)}</span>
            </h3>
            <p class="station-loc">
              ${escapeHtml(station.district)} <span class="sep">·</span>
              <span title="${escapeHtml(station.river)}">${escapeHtml(station.river)}</span>
              <span class="station-river-si" lang="si">${escapeHtml(station.riverSi)}</span>
              ${isNum(station.distanceKm) ? `<span class="sep">·</span><span class="distance-chip">${t("kmAway", { n: formatNumber(station.distanceKm, 1) })}</span>` : ""}
            </p>
          </div>
          ${statusBadgeHtml(station.status, true)}
        </header>

        <div class="card-gauge">
          ${readingBlockHtml(station)}
          ${thresholdBlockHtml(station)}
        </div>

        ${telemetryGridHtml(station)}
        ${impactNoteHtml(station)}

        <footer class="card-foot">
          <div class="affected">
            <span class="affected-label">${t("areas")}</span>
            ${visibleAreas.map((area) => `<span class="area-chip">${escapeHtml(area)}</span>`).join("")}
            ${moreAreas > 0 ? `<span class="area-chip more" title="${escapeHtml(areas.join(", "))}">+${moreAreas}</span>` : ""}
          </div>

          <div class="card-actions">
            <div class="official-links">
              <a href="${OFFICIAL_PORTALS.irrigation}" target="_blank" rel="noopener" title="${t("officialGaugeTitle")}">${t("irrigationLink")}</a>
              <a href="${OFFICIAL_PORTALS.dmc}" target="_blank" rel="noopener" title="${t("officialDmcTitle")}">${t("dmcLink")}</a>
            </div>
          </div>
        </footer>
      </article>`;
  }

  function renderStations(visible) {
    if (!refs.stationGrid) return;

    if (!visible.length) {
      refs.stationGrid.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path d="m21 21-4.35-4.35" /><path d="M8 11h6" />
            </svg>
          </div>
          <h3>${t("emptyTitle")}</h3>
          <p>${t("emptyBody")}</p>
          <button type="button" class="empty-reset" data-reset-filters>${t("resetFilters")}</button>
        </div>`;
      return;
    }

    refs.stationGrid.innerHTML = visible.map(stationCardTemplate).join("");
  }

  function paintSelectedCards() {
    if (!refs.stationGrid) return;
    refs.stationGrid.querySelectorAll(".station-card").forEach((card) => {
      const selected = card.dataset.stationId === state.selectedId;
      card.classList.toggle("is-selected", selected);
      card.setAttribute("aria-pressed", String(selected));
    });
  }

  function renderAll() {
    const visible = getVisibleStations();
    if (visible.length && !visible.some((station) => station.id === state.selectedId)) {
      state.selectedId = visible[0].id;
    } else if (!state.selectedId && state.stations.length) {
      state.selectedId = state.stations[0].id;
    }

    renderKpis(visible);
    updatePillCounts();
    renderStations(visible);
    updateFilterSummary(visible);
    paintSelectedCards();

    const selected = byId(state.selectedId);
    if (selected) updateChart(selected);
    updateMapData();
    updateMapPopup();
  }

  /* ===========================================================================
     10. CHART.JS — live discharge (m³/s) + rainfall (mm), thresholds kept separate
     =========================================================================== */
  function ensureChart() {
    if (state.chart) return state.chart;
    if (typeof window.Chart === "undefined" || !refs.trendChart) return null;

    window.Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    window.Chart.defaults.color = "#94a3b8";

    state.chart = new window.Chart(refs.trendChart, {
      type: "bar",
      data: { labels: [], datasets: [] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 620, easing: "easeOutQuart" },
        interaction: { mode: "index", intersect: false },
        layout: { padding: { top: 6, right: 2, bottom: 0, left: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "rgba(9, 15, 29, 0.97)",
            borderColor: "rgba(148, 163, 184, 0.26)",
            borderWidth: 1,
            titleColor: "#f1f5f9",
            bodyColor: "#cbd5e1",
            bodySpacing: 5,
            padding: 10,
            cornerRadius: 9,
            displayColors: true,
            boxWidth: 7,
            boxHeight: 7,
            usePointStyle: true,
            callbacks: {
              title: (items) => {
                const chart = items[0]?.chart;
                const date = chart?.$station?.telemetry?.dates?.[items[0].dataIndex];
                return date ? formatFullDate(date) : items[0]?.label || "";
              },
              label: (context) => {
                const value = context.parsed.y;
                if (value === null || value === undefined) return `${context.dataset.label}${t("noDataSuffix")}`;
                if (context.dataset.yAxisID === "y1") {
                  return `${t("rainLabel")}: ${formatNumber(value, 1)} mm`;
                }
                return `${t("riverFlowLabel")}: ${formatNumber(value, 1)} m³/s`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: "#7c8ba1",
              font: { size: 9.5, weight: "500" },
              maxRotation: 0,
              autoSkip: false,
            },
          },
          y: {
            position: "left",
            beginAtZero: true,
            suggestedMax: 10,
            grid: { color: "rgba(148, 163, 184, 0.1)", drawTicks: false },
            border: { display: false },
            title: {
              display: true,
              text: t("flowAxis"),
              color: "#64748b",
              font: { size: 9, weight: "600" },
              padding: { bottom: 2 },
            },
            ticks: {
              color: "#7c8ba1",
              font: { size: 9 },
              padding: 4,
              maxTicksLimit: 5,
              callback: (value) => (Math.abs(value) >= 1000 ? `${Math.round(value / 1000)}k` : formatNumber(value)),
            },
          },
          y1: {
            position: "right",
            beginAtZero: true,
            suggestedMax: 5,
            display: true,
            grid: { display: false, drawTicks: false },
            border: { display: false },
            title: {
              display: true,
              text: t("rainAxis"),
              color: "#64748b",
              font: { size: 9, weight: "600" },
              padding: { bottom: 2 },
            },
            ticks: {
              color: "#8b7fc4",
              font: { size: 8.5 },
              maxTicksLimit: 5,
              padding: 3,
            },
          },
        },
      },
    });

    return state.chart;
  }

  function thresholdChipsHtml(station) {
    const marks = [
      { key: "alert", label: t("alertShort"), value: station.alertLevel },
      { key: "minor", label: t("minorShort"), value: station.minorFloodLevel },
      { key: "major", label: t("majorShort"), value: station.majorFloodLevel },
    ];

    if (!marks.some((mark) => isNum(mark.value))) {
      return `<span class="threshold-chip is-empty">${t("thresholdNotPublished")}</span>`;
    }

    return marks.map((mark) => `
      <span class="threshold-chip ${mark.key}" title="${escapeHtml(t("thresholdChipTitle", { label: mark.label, unit: station.officialUnit }))}">
        <i></i>${mark.label} <b>${isNum(mark.value) ? `${mark.value.toFixed(1)} ${station.officialUnit}` : "—"}</b>
      </span>`).join("");
  }

  function updateChart(station) {
    if (!station) return;

    if (refs.chartTitle) {
      refs.chartTitle.innerHTML =
        `${escapeHtml(station.station)} <span class="ml-1 text-[11px] font-normal text-slate-400" lang="si">${escapeHtml(station.sinhalaName)}</span>`;
    }
    if (refs.chartStationRiver) {
      const line = `${station.river} · ${station.riverSi} · ${station.district}`;
      refs.chartStationRiver.textContent = line;
      refs.chartStationRiver.title = line;
    }
    if (refs.chartStatusBadge) {
      refs.chartStatusBadge.className = `status-badge status-${station.status}`;
      const label = statusLabel(station.status);
      const full = `${label} — ${statusDesc(station.status)}`;
      refs.chartStatusBadge.innerHTML =
        `<span class="dot"></span>${escapeHtml(label)}`;
      refs.chartStatusBadge.title = full;
      refs.chartStatusBadge.setAttribute("aria-label", full);
    }
    if (refs.chartThresholds) {
      refs.chartThresholds.innerHTML = thresholdChipsHtml(station);
    }

    const telemetry = station.telemetry;
    const chart = ensureChart();

    if (!chart) {
      if (refs.chartFallback) {
        refs.chartFallback.hidden = false;
        refs.chartFallback.innerHTML =
          `<p><b>${escapeHtml(t("chartFallbackShort"))}</b>${escapeHtml(t("chartFallbackRest"))}</p>`;
      }
      if (refs.chartLoading) refs.chartLoading.classList.add("is-hidden");
      if (refs.chartInsight) {
        refs.chartInsight.textContent = t("chartCantLoad");
      }
      if (refs.trendChart) refs.trendChart.style.display = "none";
      return;
    }

    if (refs.trendChart) refs.trendChart.style.display = "";

    if (!telemetry) {
      chart.$station = station;
      chart.data.labels = [];
      chart.data.datasets = [];
      chart.update("none");

      if (state.dataReady) {
        if (refs.chartLoading) refs.chartLoading.classList.add("is-hidden");
        if (refs.chartFallback) {
          refs.chartFallback.hidden = false;
          refs.chartFallback.innerHTML =
            `<p><b>${escapeHtml(t("chartNoUpdatesGauge"))}</b>${escapeHtml(t("chartRainNoArrive"))}</p>`;
        }
        if (refs.chartInsight) {
          refs.chartInsight.textContent =
            `${station.hasReading ? t("currentLevelAvailable") : t("currentLevelMissing")}${t("telemetryUnavailableGauge")}`;
        }
      } else {
        if (refs.chartFallback) refs.chartFallback.hidden = true;
        if (refs.chartLoading) refs.chartLoading.classList.remove("is-hidden");
        if (refs.chartInsight) {
          refs.chartInsight.textContent = t("chartLoading");
        }
      }
      updateChartSourceNote(station);
      return;
    }

    if (refs.chartLoading) refs.chartLoading.classList.add("is-hidden");

    const hasSeries = telemetry.floodOk || telemetry.rainOk;
    if (refs.chartFallback) {
      refs.chartFallback.hidden = hasSeries;
      if (!hasSeries) {
        refs.chartFallback.innerHTML =
          `<p><b>${escapeHtml(t("chartUnavailable"))}</b></p>`;
      }
    }

    const labels = telemetry.dates.map(formatDay);
    const discharge = telemetry.dates.map((date, index) => (
      telemetry.floodOk && isNum(telemetry.discharge[index]) ? telemetry.discharge[index] : null
    ));
    const rain = telemetry.dates.map((date, index) => (
      telemetry.rainOk && isNum(telemetry.rain[index]) ? telemetry.rain[index] : null
    ));

    const peakDischarge = discharge.reduce((peak, value) => (isNum(value) && value > peak ? value : peak), 0);
    const peakRain = rain.reduce((peak, value) => (isNum(value) && value > peak ? value : peak), 0);

    chart.$station = station;
    chart.data.labels = labels;
    chart.data.datasets = [
      {
        type: "bar",
        label: t("riverFlowLabel"),
        data: discharge,
        yAxisID: "y",
        backgroundColor: "rgba(56, 189, 248, 0.42)",
        hoverBackgroundColor: "rgba(56, 189, 248, 0.62)",
        borderColor: "rgba(56, 189, 248, 0.62)",
        borderWidth: 1,
        borderRadius: 4,
        borderSkipped: false,
        barPercentage: 0.56,
        categoryPercentage: 0.74,
        order: 2,
      },
      {
        type: "line",
        label: t("dailyRain"),
        data: rain,
        yAxisID: "y1",
        borderColor: "#c4b5fd",
        backgroundColor: "rgba(196, 181, 253, 0.12)",
        borderWidth: 2,
        tension: 0.34,
        fill: true,
        pointRadius: 2,
        pointHoverRadius: 4,
        pointBackgroundColor: "#0f172a",
        pointBorderColor: "#c4b5fd",
        pointBorderWidth: 1.6,
        spanGaps: true,
        order: 1,
      },
    ];

    chart.options.scales.y.suggestedMax = Math.max(1, peakDischarge * 1.25);
    chart.options.scales.y1.display = telemetry.rainOk;
    chart.options.scales.y1.suggestedMax = Math.max(2, peakRain * 1.4);
    chart.update();

    if (refs.chartInsight) {
      const parts = [];
      if (telemetry.floodOk && peakDischarge > 0) {
        const peakIndex = discharge.indexOf(peakDischarge);
        const peakDate = telemetry.dates[peakIndex]
          ? formatFullDate(telemetry.dates[peakIndex])
          : t("forecastWindow");
        parts.push(t("peakFlow", { v: formatNumber(peakDischarge, 1), d: peakDate }));
      }
      if (telemetry.rainOk) {
        const rain24 = isNum(telemetry.rain24)
          ? t("rain24Label", { v: formatNumber(telemetry.rain24, 1) })
          : t("rain24Missing");
        parts.push(t("rainTotal", { v: formatNumber(telemetry.rain7, 1), r: rain24 }));
      }
      if (!parts.length) parts.push(t("chartBothUnavailable"));
      if (!station.hasReading) {
        parts.push(t("noLevelInferred"));
      }
      refs.chartInsight.textContent = parts.join(" ");
    }

    updateChartSourceNote(station);
  }

  function updateChartSourceNote(station) {
    if (!refs.chartSourceNote) return;
    const telemetry = station.telemetry;

    if (!telemetry) {
      refs.chartSourceNote.innerHTML =
        `<span class="source-dot is-warn"></span><span>${escapeHtml(t(state.dataReady ? "noDataGauge" : "connecting"))}</span>`;
      return;
    }
    if (telemetry.floodOk && telemetry.rainOk) {
      refs.chartSourceNote.innerHTML =
        `<span class="source-dot"></span><span>${escapeHtml(t("flowRainSource"))}</span>`;
    } else if (telemetry.floodOk) {
      refs.chartSourceNote.innerHTML =
        `<span class="source-dot"></span><span>${escapeHtml(t("flowOnlySource"))}</span>`;
    } else if (telemetry.rainOk) {
      refs.chartSourceNote.innerHTML =
        `<span class="source-dot is-warn"></span><span>${escapeHtml(t("rainOnlySource"))}</span>`;
    } else {
      refs.chartSourceNote.innerHTML =
        `<span class="source-dot is-warn"></span><span>${escapeHtml(t("noDataGauge"))}</span>`;
    }
  }

  /* ===========================================================================
     11. MAPLIBRE GL — keyless vector basemap, 3D pitch, fly-to selection
     =========================================================================== */
  const EMPTY_FC = { type: "FeatureCollection", features: [] };

  // Self-contained fallback used only if the OpenFreeMap style cannot load.
  // Official OpenStreetMap raster tiles: keyless, no watermark, attribution below.
  function buildRasterFallbackStyle() {
    return {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          minzoom: 0,
          maxzoom: 19,
          // Attribution is supplied once via AttributionControl.customAttribution.
        },
      },
      layers: [
        {
          id: "background",
          type: "background",
          paint: { "background-color": HYDRO_MAP.background },
        },
        {
          id: "osm-raster",
          type: "raster",
          source: "osm",
          paint: {
            // Tint the light OSM tiles toward the green-and-blue hydro palette.
            "raster-opacity": 0.92,
            "raster-saturation": -0.35,
            "raster-contrast": 0.2,
            "raster-hue-rotate": -12,
            "raster-brightness-min": 0.02,
            "raster-brightness-max": 0.62,
          },
        },
      ],
    };
  }

  function setBasemapBadge(label) {
    if (refs.mapBasemapBadge) refs.mapBasemapBadge.textContent = label;
  }

  /* ===========================================================================
     11a. HYDRO BASEMAP THEME — green land / blue water / slate roads
     ---------------------------------------------------------------------------
     Keyless: this only repaints layers that already exist in the OpenFreeMap
     style. It never adds data or a tile source, so markers, popups and the data
     lanes stay exactly as they are. Safe to call repeatedly: every write is
     idempotent.
     =========================================================================== */
  function paintLayers(layerId, entries) {
    const map = state.map;
    if (!map || !map.getLayer(layerId)) return;
    entries.forEach(([property, value]) => {
      try {
        map.setPaintProperty(layerId, property, value);
      } catch (error) {
        // Ignore: style variants may not expose every paint property.
      }
    });
  }

  function removeHydroBuildings3d() {
    if (state.map && state.map.getLayer("hydro-building-3d")) {
      state.map.removeLayer("hydro-building-3d");
    }
  }

  function addHydroBuildings3d() {
    const map = state.map;
    if (!map || !map.getLayer("building") || map.getLayer("hydro-building-3d")) return;
    const layers = map.getStyle()?.layers || [];
    const index = layers.findIndex((layer) => layer.id === "building");
    const beforeId = index > -1 ? layers[index + 1]?.id : null;
    if (!beforeId) return;
    try {
      map.addLayer(
        {
          id: "hydro-building-3d",
          type: "fill-extrusion",
          source: "openmaptiles",
          "source-layer": "building",
          minzoom: 12,
          filter: ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false],
          paint: {
            "fill-extrusion-color": HYDRO_MAP.building3d,
            "fill-extrusion-opacity": 0.55,
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 10],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-vertical-gradient": true,
          },
        },
        beforeId
      );
    } catch (error) {
      console.warn("[LankaFlood] 3D basemap extrusion skipped:", error);
    }
  }

  function applyHydroMapStyle() {
    const map = state.map;
    if (!map) return;
    let layers = [];
    try {
      layers = map.getStyle()?.layers || [];
    } catch (error) {
      return;
    }
    if (!layers.length) return;

    paintLayers("background", [["background-color", HYDRO_MAP.background]]);
    paintLayers("water", [
      ["fill-color", HYDRO_MAP.water],
      ["fill-opacity", 1],
    ]);
    paintLayers("waterway", [
      ["line-color", HYDRO_MAP.waterway],
      ["line-opacity", 1],
    ]);
    initRiverFlowLayers(map, layers);
    paintLayers("landuse_residential", [
      ["fill-color", HYDRO_MAP.residential],
      ["fill-opacity", 0.55],
    ]);
    paintLayers("landcover_ice_shelf", [["fill-color", HYDRO_MAP.ice]]);
    paintLayers("landcover_glacier", [["fill-color", HYDRO_MAP.ice]]);
    paintLayers("landuse_park", [["fill-color", HYDRO_MAP.park]]);
    if (map.getLayer("landcover_wood")) {
      // The dark style ships a missing wood pattern (made transparent by the
      // styleimagemissing handler), so clearing it reveals a real green fill.
      paintLayers("landcover_wood", [
        ["fill-pattern", null],
        ["fill-color", HYDRO_MAP.wood],
        ["fill-opacity", 0.8],
      ]);
    }

    paintLayers("building", [
      ["fill-color", HYDRO_MAP.building],
      ["fill-outline-color", HYDRO_MAP.buildingOutline],
    ]);
    paintLayers("aeroway-area", [["fill-color", HYDRO_MAP.building]]);
    paintLayers("aeroway-runway", [["line-color", HYDRO_MAP.majorInner]]);

    paintLayers("highway_path", [["line-color", HYDRO_MAP.path], ["line-opacity", 0.75]]);
    paintLayers("highway_minor", [["line-color", HYDRO_MAP.minorRoad], ["line-opacity", 0.9]]);
    paintLayers("highway_major_subtle", [["line-color", HYDRO_MAP.majorInner]]);
    paintLayers("highway_motorway_subtle", [["line-color", HYDRO_MAP.motorwayInner]]);
    paintLayers("highway_major_casing", [["line-color", HYDRO_MAP.majorCasing]]);
    paintLayers("highway_major_inner", [["line-color", HYDRO_MAP.majorInner]]);
    paintLayers("highway_motorway_casing", [["line-color", HYDRO_MAP.motorwayCasing]]);
    paintLayers("highway_motorway_inner", [["line-color", HYDRO_MAP.motorwayInner]]);
    paintLayers("railway", [["line-color", HYDRO_MAP.railway]]);
    paintLayers("railway_transit", [["line-color", HYDRO_MAP.railway]]);
    paintLayers("railway_minor", [["line-color", HYDRO_MAP.railway]]);

    ["boundary_state", "boundary_country_z0-4", "boundary_country_z5-"].forEach((id) => {
      paintLayers(id, [["line-color", HYDRO_MAP.boundary], ["line-opacity", 0.9]]);
    });

    paintLayers("water_name", [
      ["text-color", HYDRO_MAP.waterLabel],
      ["text-halo-color", "rgba(3, 20, 30, 0.9)"],
      ["text-halo-width", 1.3],
    ]);
    paintLayers("highway_name_other", [
      ["text-color", HYDRO_MAP.roadLabel],
      ["text-halo-color", HYDRO_MAP.labelHalo],
      ["text-halo-width", 1.1],
    ]);
    paintLayers("highway_name_motorway", [
      ["text-color", HYDRO_MAP.labelMuted],
      ["text-halo-color", HYDRO_MAP.labelHalo],
      ["text-halo-width", 1.1],
    ]);

    layers.forEach((layer) => {
      if (layer.type !== "symbol" || !layer.id.startsWith("place_")) return;
      const muted = layer.id === "place_other";
      paintLayers(layer.id, [
        ["text-color", muted ? HYDRO_MAP.labelMuted : HYDRO_MAP.label],
        ["text-halo-color", HYDRO_MAP.labelHalo],
        ["text-halo-width", 1.2],
      ]);
    });

    // 3D mode gets a subtle green building extrusion; 2D keeps the flat fill.
    if (state.view3d) addHydroBuildings3d();
    else removeHydroBuildings3d();
  }

  function stationFeatureCollection() {
    return {
      type: "FeatureCollection",
      features: state.stations.map((station) => {
        const fx = FLOOD_FX_SCALE[station.status] || FLOOD_FX_SCALE.unknown;
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [station.lon, station.lat] },
          properties: {
            id: station.id,
            status: station.status,
            color: STATUS_META[station.status].hex,
            name: station.station,
            district: station.district,
            // Animation layers require a real official reading; discharge and
            // rainfall never set this flag.
            hasReading: station.hasReading === true,
            pulseScale: fx.pulseScale,
            pulseWidth: fx.pulseWidth,
            haloScale: fx.haloScale,
          },
        };
      }),
    };
  }

  function initMap() {
    if (!refs.map || typeof window.maplibregl === "undefined") {
      if (refs.mapFallback) refs.mapFallback.hidden = false;
      return;
    }

    try {
      state.map = new window.maplibregl.Map({
        container: refs.map,
        style: MAP_BASEMAP.styleUrl,
        center: MAP_CENTER,
        zoom: MAP_DEFAULT.zoom,
        pitch: MAP_DEFAULT.pitch,
        bearing: MAP_DEFAULT.bearing,
        minZoom: 5,
        maxZoom: 13,
        maxPitch: 70,
        attributionControl: false,
        antialias: true,
      });
    } catch (error) {
      console.warn("[LankaFlood] MapLibre failed to start:", error);
      if (refs.mapFallback) refs.mapFallback.hidden = false;
      return;
    }

    state.map.addControl(
      new window.maplibregl.NavigationControl({ visualizePitch: true, showCompass: true }),
      "top-right"
    );
    state.map.addControl(
      new window.maplibregl.ScaleControl({ unit: "metric", maxWidth: 80 }),
      "bottom-left"
    );
    state.map.addControl(
      new window.maplibregl.AttributionControl({
        compact: true,
        customAttribution: MAP_BASEMAP.attribution,
      }),
      "bottom-right"
    );

    // The OpenFreeMap sprite omits a few legacy icon ids; supply a transparent
    // 1×1 pixel so MapLibre does not warn about (or fail to draw) them.
    state.map.on("styleimagemissing", (event) => {
      const id = event?.id;
      if (!id || !state.map || state.map.hasImage(id)) return;
      state.map.addImage(id, {
        width: 1,
        height: 1,
        data: new Uint8Array([0, 0, 0, 0]),
      });
    });

    // If the OpenFreeMap style never loads (CDN/network failure), swap to the
    // self-contained OSM raster style before any station layers are added.
    state.map.on("error", (event) => {
      if (state.mapReady || state.basemapFallback || state.basemapFallbackTimer) return;
      const message = String(event?.error?.message || "");
      if (!/style|fetch|network|load|xmlhttprequest/i.test(message)) return;
      state.basemapFallbackTimer = window.setTimeout(() => {
        state.basemapFallbackTimer = null;
        if (!state.map || state.mapReady || state.basemapFallback) return;
        state.basemapFallback = true;
        console.warn(
          "[LankaFlood] OpenFreeMap basemap unavailable — using OpenStreetMap raster tiles:",
          message
        );
        setBasemapBadge(t(MAP_BASEMAP.fallbackLabelKey));
        state.map.setStyle(buildRasterFallbackStyle());
      }, 2500);
    });

    // Re-apply the green/blue skin whenever a new style finishes loading,
    // including the keyless raster fallback.
    state.map.on("style.load", () => {
      if (!state.map) return;
      applyHydroMapStyle();
      // setStyle() drops every custom source/layer, so rebuild the reservoir
      // markers on the new style once the map is live.
      if (state.mapReady) {
        ensureReservoirLayers();
        updateReservoirMapData();
      }
    });

    state.map.on("load", () => {
      if (!state.map) return;
      state.mapReady = true;
      if (!state.basemapFallback) setBasemapBadge(t(MAP_BASEMAP.labelKey));
      applyHydroMapStyle();

      // MapLibre v4 defines the sky through setSky(), not a style layer.
      try {
        state.map.setSky({
          "sky-color": "#0c231b",
          "sky-horizon-blend": 0.55,
          "horizon-color": "#1f5743",
          "horizon-fog-blend": 0.55,
          "fog-color": "#0c231b",
          "fog-ground-blend": 0.75,
        });
      } catch (error) {
        console.warn("[LankaFlood] Sky styling skipped:", error);
      }

      state.map.addSource("stations", { type: "geojson", data: EMPTY_FC });
      state.map.addSource("user", { type: "geojson", data: EMPTY_FC });

      // Flood FX layers. Filters require BOTH an official reading and an active
      // status, so Normal / No Reading stations can never show a flood pulse.
      const activeFloodFilter = [
        "all",
        ["==", ["get", "hasReading"], true],
        ["in", ["get", "status"], ["literal", ["alert", "minor", "major"]]],
      ];
      const haloFilter = [
        "all",
        ["==", ["get", "hasReading"], true],
        ["in", ["get", "status"], ["literal", ["minor", "major"]]],
      ];

      state.map.addLayer({
        id: "flood-halo-b",
        type: "circle",
        source: "stations",
        filter: haloFilter,
        paint: {
          "circle-radius": ["*", ["get", "haloScale"], 26],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.1,
          "circle-stroke-width": 1.1,
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-opacity": 0.22,
        },
      });

      state.map.addLayer({
        id: "flood-halo",
        type: "circle",
        source: "stations",
        filter: haloFilter,
        paint: {
          "circle-radius": ["*", ["get", "haloScale"], 20],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.14,
          "circle-stroke-width": 1.1,
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-opacity": 0.3,
        },
      });

      state.map.addLayer({
        id: "station-pulse-b",
        type: "circle",
        source: "stations",
        filter: haloFilter,
        paint: {
          "circle-radius": ["*", ["get", "pulseScale"], 10],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.14,
          "circle-stroke-width": ["get", "pulseWidth"],
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-opacity": 0.38,
        },
      });

      state.map.addLayer({
        id: "station-pulse",
        type: "circle",
        source: "stations",
        filter: activeFloodFilter,
        paint: {
          "circle-radius": ["*", ["get", "pulseScale"], 11],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.24,
          "circle-stroke-width": ["get", "pulseWidth"],
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-opacity": 0.55,
        },
      });

      state.map.addLayer({
        id: "station-halo",
        type: "circle",
        source: "stations",
        filter: ["==", ["get", "id"], state.selectedId || "__none__"],
        paint: {
          "circle-radius": 16,
          "circle-color": ["get", "color"],
          "circle-opacity": 0.16,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-opacity": 0.65,
        },
      });

      state.map.addLayer({
        id: "station-circles",
        type: "circle",
        source: "stations",
        paint: {
          "circle-radius": ["case", ["==", ["get", "id"], state.selectedId || "__none__"], 9.5, 6.5],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.95,
          "circle-stroke-width": 1.6,
          "circle-stroke-color": "#071019",
          "circle-stroke-opacity": 0.95,
        },
      });

      state.map.addLayer({
        id: "user-dot",
        type: "circle",
        source: "user",
        paint: {
          "circle-radius": 6,
          "circle-color": "#38bdf8",
          "circle-opacity": 0.95,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#f8fafc",
          "circle-stroke-opacity": 0.9,
        },
      });

      ensureReservoirLayers();
      updateReservoirMapData();

      updateMapData();
      updateUserLocation();
      applyFloodFxVisibility();
      startFloodFx();
      startRiverFlowFx();
      updateRainFx();

      state.map.on("move", syncRainOverlayOnMap);
      state.map.on("zoom", syncRainOverlayOnMap);
      state.map.on("render", syncRainOverlayOnMap);

      state.map.on("click", (event) => {
        const hitBox = [
          [event.point.x - 8, event.point.y - 8],
          [event.point.x + 8, event.point.y + 8],
        ];
        // queryRenderedFeatures throws when a named layer is missing (e.g. during
        // a basemap swap), so only query layers that currently exist.
        const stationHits = state.map.getLayer("station-circles")
          ? state.map.queryRenderedFeatures(hitBox, { layers: ["station-circles"] })
          : [];
        const reservoirHits = state.map.getLayer("reservoir-core")
          ? state.map.queryRenderedFeatures(hitBox, { layers: ["reservoir-core"] })
          : [];

        if (stationHits.length) {
          const id = stationHits[0]?.properties?.id;
          if (id) selectStation(id, { fromMap: true, fly: false, openPopup: true });
        } else {
          state.popup?.remove();
        }

        if (reservoirHits.length) {
          const id = reservoirHits[0]?.properties?.id;
          if (id) focusReservoir(id);
        } else {
          closeReservoirPopup();
        }
      });

      state.map.on("mouseenter", "station-circles", () => {
        if (state.map) state.map.getCanvas().style.cursor = "pointer";
      });
      state.map.on("mouseleave", "station-circles", () => {
        if (state.map) state.map.getCanvas().style.cursor = "";
      });

      state.map.on("mouseenter", "reservoir-core", () => {
        if (state.map) state.map.getCanvas().style.cursor = "pointer";
      });
      state.map.on("mouseleave", "reservoir-core", () => {
        if (state.map) state.map.getCanvas().style.cursor = "";
      });

      state.map.on("click", "station-circles", (event) => {
        const id = event.features?.[0]?.properties?.id;
        if (id) selectStation(id, { fromMap: true, fly: false, openPopup: true });
      });

      state.map.on("click", "reservoir-core", (event) => {
        const id = event.features?.[0]?.properties?.id;
        if (id) focusReservoir(id);
      });

      window.setTimeout(() => state.map?.resize(), 160);
    });

    state.map.on("error", (event) => {
      // Tile/CDN errors should not replace the map; only log them once.
      if (!state.mapReady) {
        console.warn("[LankaFlood] Map error:", event?.error?.message || event?.error);
      }
    });
  }

  function updateMapData() {
    if (!state.map || !state.mapReady) return;
    const source = state.map.getSource("stations");
    if (source) source.setData(stationFeatureCollection());

    if (state.map.getLayer("station-halo")) {
      state.map.setFilter("station-halo", ["==", ["get", "id"], state.selectedId || "__none__"]);
    }
    if (state.map.getLayer("station-circles")) {
      state.map.setPaintProperty("station-circles", "circle-radius", [
        "case", ["==", ["get", "id"], state.selectedId || "__none__"], 9.5, 6.5,
      ]);
    }

    // Status data changed: keep flood pulses and rain intensity in sync.
    if (state.fx.flood) startFloodFx();
    updateRainFx();
  }

  /* --- Reservoir markers: reported spilling / releasing only --------------- */
  function reservoirFeatureCollection() {
    return {
      type: "FeatureCollection",
      features: state.reservoirs.items
        .filter((item) => item.active && item.hasLocation)
        .map((item) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [item.lon, item.lat] },
          properties: {
            id: item.id,
            name: item.name,
            status: item.status,
            color: (RESERVOIR_STATUS_META[item.status] || RESERVOIR_STATUS_META.nodata).hex,
            flow: isNum(item.flow) ? item.flow : null,
          },
        })),
    };
  }

  function reservoirMarkersAllowed() {
    return (
      state.reservoirs.markers &&
      !state.reservoirs.error &&
      state.reservoirs.items.some((item) => item.active && item.hasLocation)
    );
  }

  function reservoirFxFilter() {
    // Both reported spilling (over the spillway) and gate/outlet releases pulse;
    // the marker colour property distinguishes the two statuses.
    return ["in", ["get", "status"], ["literal", ["spilling", "releasing"]]];
  }

  function ensureReservoirLayers() {
    const map = state.map;
    if (!map || !state.mapReady) return;
    try {
      if (!map.getSource("reservoirs")) {
        map.addSource("reservoirs", { type: "geojson", data: EMPTY_FC });
      }
      if (!map.getLayer("reservoir-halo-b")) {
        map.addLayer({
          id: "reservoir-halo-b",
          type: "circle",
          source: "reservoirs",
          filter: reservoirFxFilter(),
          paint: {
            "circle-radius": 34,
            "circle-color": ["get", "color"],
            "circle-opacity": 0.08,
            "circle-stroke-width": 1,
            "circle-stroke-color": ["get", "color"],
            "circle-stroke-opacity": 0.18,
          },
        });
      }
      if (!map.getLayer("reservoir-halo")) {
        map.addLayer({
          id: "reservoir-halo",
          type: "circle",
          source: "reservoirs",
          filter: reservoirFxFilter(),
          paint: {
            "circle-radius": 24,
            "circle-color": ["get", "color"],
            "circle-opacity": 0.12,
            "circle-stroke-width": 1,
            "circle-stroke-color": ["get", "color"],
            "circle-stroke-opacity": 0.28,
          },
        });
      }
      if (!map.getLayer("reservoir-pulse-b")) {
        map.addLayer({
          id: "reservoir-pulse-b",
          type: "circle",
          source: "reservoirs",
          filter: reservoirFxFilter(),
          paint: {
            "circle-radius": 13,
            "circle-color": ["get", "color"],
            "circle-opacity": 0.12,
            "circle-stroke-width": 1.2,
            "circle-stroke-color": ["get", "color"],
            "circle-stroke-opacity": 0.32,
          },
        });
      }
      if (!map.getLayer("reservoir-pulse")) {
        map.addLayer({
          id: "reservoir-pulse",
          type: "circle",
          source: "reservoirs",
          filter: reservoirFxFilter(),
          paint: {
            "circle-radius": 12,
            "circle-color": ["get", "color"],
            "circle-opacity": 0.18,
            "circle-stroke-width": 1.6,
            "circle-stroke-color": ["get", "color"],
            "circle-stroke-opacity": 0.5,
          },
        });
      }
      if (!map.getLayer("reservoir-core")) {
        map.addLayer({
          id: "reservoir-core",
          type: "circle",
          source: "reservoirs",
          paint: {
            "circle-radius": 7,
            "circle-color": ["get", "color"],
            "circle-opacity": 0.98,
            "circle-stroke-width": 2,
            "circle-stroke-color": "#f8fafc",
            "circle-stroke-opacity": 0.92,
          },
        });
      }
    } catch (error) {
      console.warn("[LankaFlood] Reservoir marker layers skipped:", error);
    }
  }

  function applyReservoirMarkerVisibility() {
    const map = state.map;
    if (!map || !state.mapReady) return;
    const visible = reservoirMarkersAllowed() ? "visible" : "none";
    ["reservoir-halo-b", "reservoir-halo", "reservoir-pulse-b", "reservoir-pulse", "reservoir-core"].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible);
    });
  }

  function updateReservoirMapData() {
    const map = state.map;
    if (!map || !state.mapReady) return;
    ensureReservoirLayers();
    const source = map.getSource("reservoirs");
    if (source) source.setData(reservoirMarkersAllowed() ? reservoirFeatureCollection() : EMPTY_FC);
    applyReservoirMarkerVisibility();
    if (reservoirMarkersAllowed() && !prefersReducedMotion()) startReservoirFx();
    else stopReservoirFx();
  }

  function setReservoirMarkers(enabled) {
    state.reservoirs.markers = Boolean(enabled);
    paintReservoirToggles();
    updateReservoirMapData();
    if (!state.reservoirs.markers) closeReservoirPopup();
  }

  function setReservoirOnlyActive(enabled) {
    state.reservoirs.onlyActive = Boolean(enabled);
    renderReservoirs();
  }

  function paintReservoirToggles() {
    if (refs.reservoirActiveToggle) refs.reservoirActiveToggle.checked = state.reservoirs.onlyActive;
    if (refs.reservoirMarkerToggle) refs.reservoirMarkerToggle.checked = state.reservoirs.markers;
    if (refs.reservoirActiveLabel) {
      refs.reservoirActiveLabel.textContent = state.reservoirs.onlyActive
        ? t("resActiveOnly")
        : t("resAll");
    }
  }

  function hasReservoirFxTargets() {
    return reservoirMarkersAllowed();
  }

  function animateReservoirFx(now) {
    const map = state.map;
    if (!map || !map.getLayer("reservoir-pulse")) return;
    const period = 3400;
    const t = (now % period) / period;
    const t2 = (t + 0.5) % 1;
    const h = (t + 0.14) % 1;
    const h2 = (h + 0.5) % 1;

    map.setPaintProperty("reservoir-pulse", "circle-radius", 7 + t * 20);
    map.setPaintProperty("reservoir-pulse", "circle-opacity", 0.26 * (1 - t));
    map.setPaintProperty("reservoir-pulse", "circle-stroke-opacity", 0.78 * (1 - t));

    if (map.getLayer("reservoir-pulse-b")) {
      map.setPaintProperty("reservoir-pulse-b", "circle-radius", 7 + t2 * 20);
      map.setPaintProperty("reservoir-pulse-b", "circle-opacity", 0.16 * (1 - t2));
      map.setPaintProperty("reservoir-pulse-b", "circle-stroke-opacity", 0.5 * (1 - t2));
    }
    if (map.getLayer("reservoir-halo")) {
      map.setPaintProperty("reservoir-halo", "circle-radius", 14 + h * 30);
      map.setPaintProperty("reservoir-halo", "circle-opacity", 0.13 * (1 - h));
      map.setPaintProperty("reservoir-halo", "circle-stroke-opacity", 0.34 * (1 - h));
    }
    if (map.getLayer("reservoir-halo-b")) {
      map.setPaintProperty("reservoir-halo-b", "circle-radius", 14 + h2 * 30);
      map.setPaintProperty("reservoir-halo-b", "circle-opacity", 0.08 * (1 - h2));
      map.setPaintProperty("reservoir-halo-b", "circle-stroke-opacity", 0.22 * (1 - h2));
    }
  }

  function stopReservoirFx() {
    if (state.reservoirFxFrame) window.cancelAnimationFrame(state.reservoirFxFrame);
    state.reservoirFxFrame = null;
    state.reservoirFxLastTick = 0;
  }

  function startReservoirFx() {
    if (!state.map || !state.mapReady || !reservoirMarkersAllowed() || document.hidden) return;
    applyReservoirMarkerVisibility();
    if (!hasReservoirFxTargets()) {
      stopReservoirFx();
      return;
    }
    if (prefersReducedMotion()) {
      stopReservoirFx();
      return;
    }
    if (state.reservoirFxFrame) return;

    const tick = (now) => {
      if (!reservoirMarkersAllowed() || document.hidden || !state.mapReady) {
        state.reservoirFxFrame = null;
        return;
      }
      state.reservoirFxFrame = window.requestAnimationFrame(tick);
      if (now - state.reservoirFxLastTick < 33) return;
      state.reservoirFxLastTick = now;
      animateReservoirFx(now);
    };
    state.reservoirFxFrame = window.requestAnimationFrame(tick);
  }

  function updateUserLocation() {
    if (!state.map || !state.mapReady) return;
    const source = state.map.getSource("user");
    if (!source) return;
    source.setData(state.geo ? {
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        geometry: { type: "Point", coordinates: [state.geo.lon, state.geo.lat] },
        properties: { label: "Your location" },
      }],
    } : EMPTY_FC);
  }

  /* ===========================================================================
     11b. MAP FX — official-status flood pulses + Open-Meteo rain overlay
     ---------------------------------------------------------------------------
     Flood FX is driven only by station.status/hasReading, which come from the
     official gauge lane. Rain FX is driven only by Open-Meteo rain24 (mm).
     Neither lane is derived from river discharge, and discharge never feeds a
     water level, depth or flood status.
     =========================================================================== */
  const FLOOD_FX_PERIOD = 3000;
  const RAIN_FX_MIN_MM = 0.1;

  const prefersReducedMotion = () =>
    Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  function hasFloodFxTargets() {
    return state.stations.some(
      (station) => station.hasReading && station.status !== "normal" && station.status !== "unknown"
    );
  }

  function paintFxButtons() {
    [[refs.floodFxBtn, state.fx.flood], [refs.rainFxBtn, state.fx.rain]].forEach(([button, enabled]) => {
      if (!button) return;
      button.classList.toggle("is-active", enabled);
      button.setAttribute("aria-pressed", String(enabled));
      button.dataset.state = enabled ? "on" : "off";
    });
  }

  function applyFloodFxVisibility() {
    if (!state.map || !state.mapReady) return;
    const visibility = state.fx.flood ? "visible" : "none";
    ["flood-halo-b", "flood-halo", "station-pulse-b", "station-pulse"].forEach((id) => {
      if (state.map.getLayer(id)) state.map.setLayoutProperty(id, "visibility", visibility);
    });
  }

  function setFloodFxPaint(pulseBase, pulseFill, pulseStroke, haloBase, haloFill, haloStroke) {
    const map = state.map;
    if (!map) return;
    if (map.getLayer("station-pulse")) {
      map.setPaintProperty("station-pulse", "circle-radius", ["*", ["get", "pulseScale"], pulseBase]);
      map.setPaintProperty("station-pulse", "circle-opacity", pulseFill);
      map.setPaintProperty("station-pulse", "circle-stroke-opacity", pulseStroke);
    }
    if (map.getLayer("station-pulse-b")) {
      map.setPaintProperty("station-pulse-b", "circle-radius", ["*", ["get", "pulseScale"], pulseBase - 2]);
      map.setPaintProperty("station-pulse-b", "circle-opacity", pulseFill * 0.6);
      map.setPaintProperty("station-pulse-b", "circle-stroke-opacity", pulseStroke * 0.65);
    }
    if (map.getLayer("flood-halo")) {
      map.setPaintProperty("flood-halo", "circle-radius", ["*", ["get", "haloScale"], haloBase]);
      map.setPaintProperty("flood-halo", "circle-opacity", haloFill);
      map.setPaintProperty("flood-halo", "circle-stroke-opacity", haloStroke);
    }
    if (map.getLayer("flood-halo-b")) {
      map.setPaintProperty("flood-halo-b", "circle-radius", ["*", ["get", "haloScale"], haloBase + 6]);
      map.setPaintProperty("flood-halo-b", "circle-opacity", haloFill * 0.7);
      map.setPaintProperty("flood-halo-b", "circle-stroke-opacity", haloStroke * 0.75);
    }
  }

  function animateFloodFx(now) {
    const map = state.map;
    if (!map || !state.mapReady || !map.getLayer("station-pulse")) return;

    const t = (now % FLOOD_FX_PERIOD) / FLOOD_FX_PERIOD;
    const t2 = (t + 0.5) % 1;
    const h = (t + 0.12) % 1;
    const h2 = (h + 0.5) % 1;

    map.setPaintProperty("station-pulse", "circle-radius", ["*", ["get", "pulseScale"], 7 + t * 17]);
    map.setPaintProperty("station-pulse", "circle-opacity", 0.3 * (1 - t));
    map.setPaintProperty("station-pulse", "circle-stroke-opacity", 0.82 * (1 - t));

    if (map.getLayer("station-pulse-b")) {
      map.setPaintProperty("station-pulse-b", "circle-radius", ["*", ["get", "pulseScale"], 7 + t2 * 17]);
      map.setPaintProperty("station-pulse-b", "circle-opacity", 0.18 * (1 - t2));
      map.setPaintProperty("station-pulse-b", "circle-stroke-opacity", 0.55 * (1 - t2));
    }

    if (map.getLayer("flood-halo")) {
      map.setPaintProperty("flood-halo", "circle-radius", ["*", ["get", "haloScale"], 12 + h * 28]);
      map.setPaintProperty("flood-halo", "circle-opacity", 0.15 * (1 - h));
      map.setPaintProperty("flood-halo", "circle-stroke-opacity", 0.38 * (1 - h));
    }
    if (map.getLayer("flood-halo-b")) {
      map.setPaintProperty("flood-halo-b", "circle-radius", ["*", ["get", "haloScale"], 12 + h2 * 28]);
      map.setPaintProperty("flood-halo-b", "circle-opacity", 0.1 * (1 - h2));
      map.setPaintProperty("flood-halo-b", "circle-stroke-opacity", 0.26 * (1 - h2));
    }
  }

  function stopFloodFx() {
    if (state.floodFxFrame) window.cancelAnimationFrame(state.floodFxFrame);
    state.floodFxFrame = null;
    state.floodFxLastTick = 0;
  }

  let riverFlowFrame = null;
  let riverFlowLastTick = 0;
  let riverFlowStep = 0;
  const RIVER_FLOW_DASHES = [
    [0, 1.5, 2, 1.5],
    [0.5, 1.5, 2, 1],
    [1, 1.5, 2, 0.5],
    [1.5, 1.5, 2, 0],
    [0, 0.5, 1.5, 3],
    [0, 1, 1.5, 2.5],
  ];

  function initRiverFlowLayers(map, layers) {
    if (!map || !Array.isArray(layers)) return;
    const riverPattern = /waterway|river|stream|canal|drain/i;
    layers.forEach((layer) => {
      if (layer.type !== "line" || !layer.id) return;
      if (layer.id.startsWith("waterway-flow-")) return;
      const srcLayer = String(layer["source-layer"] || "");
      if (!riverPattern.test(layer.id) && !riverPattern.test(srcLayer)) return;
      const flowId = `waterway-flow-${layer.id}`;
      if (map.getLayer(flowId)) return;
      try {
        const def = {
          id: flowId,
          type: "line",
          source: layer.source,
          "source-layer": layer["source-layer"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#93c5fd",
            "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.0, 12, 2.2],
            "line-opacity": 0.45,
            "line-dasharray": RIVER_FLOW_DASHES[0],
          },
        };
        if (layer.filter) def.filter = layer.filter;
        map.addLayer(def, layer.id);
        map.moveLayer(layer.id, flowId);
      } catch (_err) {
        // Ignore if style layer cannot be cloned
      }
    });
  }

  function stopRiverFlowFx() {
    if (riverFlowFrame) window.cancelAnimationFrame(riverFlowFrame);
    riverFlowFrame = null;
    riverFlowLastTick = 0;
  }

  function startRiverFlowFx() {
    if (!state.map || !state.mapReady || document.hidden) return;
    if (prefersReducedMotion()) {
      stopRiverFlowFx();
      return;
    }
    if (riverFlowFrame) return;

    const tick = (now) => {
      if (!state.map || !state.mapReady || document.hidden || prefersReducedMotion()) {
        riverFlowFrame = null;
        return;
      }
      riverFlowFrame = window.requestAnimationFrame(tick);
      if (now - riverFlowLastTick < 90) return;
      riverFlowLastTick = now;

      riverFlowStep = (riverFlowStep + 1) % RIVER_FLOW_DASHES.length;
      const dash = RIVER_FLOW_DASHES[riverFlowStep];
      const layers = state.map.getStyle()?.layers || [];
      for (const layer of layers) {
        if (layer.id && layer.id.startsWith("waterway-flow-")) {
          state.map.setPaintProperty(layer.id, "line-dasharray", dash);
        }
      }
    };
    riverFlowFrame = window.requestAnimationFrame(tick);
  }

  function startFloodFx() {
    if (!state.map || !state.mapReady || !state.fx.flood || document.hidden) return;
    applyFloodFxVisibility();
    if (!hasFloodFxTargets()) {
      stopFloodFx();
      return;
    }
    if (prefersReducedMotion()) {
      stopFloodFx();
      setFloodFxPaint(15, 0.18, 0.55, 30, 0.08, 0.22);
      return;
    }
    if (state.floodFxFrame) return;

    const tick = (now) => {
      if (!state.fx.flood || document.hidden || !state.mapReady) {
        state.floodFxFrame = null;
        return;
      }
      state.floodFxFrame = window.requestAnimationFrame(tick);
      if (now - state.floodFxLastTick < 33) return;
      state.floodFxLastTick = now;
      animateFloodFx(now);
    };
    state.floodFxFrame = window.requestAnimationFrame(tick);
  }

  function setFloodFx(enabled) {
    state.fx.flood = Boolean(enabled);
    paintFxButtons();
    if (refs.floodFxBtn) {
      refs.floodFxBtn.title = state.fx.flood ? t("floodZonesTitle") : t("floodZonesTitleOff");
    }
    if (!state.map || !state.mapReady) return;
    applyHydroMapStyle();
    applyFloodFxVisibility();
    if (state.fx.flood) startFloodFx();
    else stopFloodFx();
  }

  function rain24For(station) {
    const telemetry = station?.telemetry;
    return telemetry?.rainOk && isNum(telemetry.rain24) ? telemetry.rain24 : null;
  }

  /** Selected station's live 24 h rain if it is raining there, else the wettest
      station in the current filter scope. Never uses discharge. */
  function resolveRainFx() {
    const selected = byId(state.selectedId);
    const selectedRain = rain24For(selected);

    if (selectedRain !== null && selectedRain > RAIN_FX_MIN_MM) {
      return { mm: selectedRain, station: selected.station, scope: "selected" };
    }

    let best = null;
    getVisibleStations().forEach((station) => {
      const mm = rain24For(station);
      if (mm !== null && mm > RAIN_FX_MIN_MM && (!best || mm > best.mm)) {
        best = { mm, station: station.station, scope: "filtered" };
      }
    });
    if (best) return best;

    return {
      mm: selectedRain !== null ? selectedRain : 0,
      station: selected?.station || null,
      scope: "idle",
    };
  }

  function syncRainCanvas() {
    const canvas = refs.rainCanvas;
    if (!canvas) return false;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return false;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (
      state.rainFxSize.width !== width ||
      state.rainFxSize.height !== height ||
      state.rainFxSize.dpr !== dpr
    ) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      state.rainFxSize = { width, height, dpr };
      state.rainFxParticles = [];
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    state.rainFxCtx = ctx;
    return true;
  }

  function clearRainCanvas() {
    const ctx = state.rainFxCtx;
    if (!ctx) return;
    const { width, height } = state.rainFxSize;
    ctx.clearRect(0, 0, width, height);
  }

  function makeRainParticle(spawnAnywhere) {
    const { width, height } = state.rainFxSize;
    return {
      x: Math.random() * (width + 80) - 40,
      y: spawnAnywhere ? Math.random() * height : -10 - Math.random() * height * 0.3,
      speed: 0.75 + Math.random() * 0.6,
      length: 0.75 + Math.random() * 0.7,
      alpha: 0.55 + Math.random() * 0.45,
      pale: Math.random() < 0.3,
      width: Math.random() < 0.25 ? 1.3 : 0.9,
    };
  }

  const rainStormState = new Map();

  function getStormState(stationId) {
    let entry = rainStormState.get(stationId);
    if (!entry) {
      entry = {
        phase: Math.random() * Math.PI * 2,
        nextFlashAt: 1.2 + Math.random() * 4.5,
        flashElapsed: 0,
        flashDuration: 0.22,
        flashing: false,
        boltSeed: Math.random(),
        drops: [],
      };
      rainStormState.set(stationId, entry);
    }
    return entry;
  }

  function drawLayeredCloud(ctx, x, y, scale, heavy, flashAlpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    // Atmospheric under-glow during lightning
    if (flashAlpha > 0.01) {
      const glow = ctx.createRadialGradient(0, 4, 3, 0, 4, 52);
      glow.addColorStop(0, `rgba(186, 230, 253, ${0.34 * flashAlpha})`);
      glow.addColorStop(0.5, `rgba(125, 211, 252, ${0.14 * flashAlpha})`);
      glow.addColorStop(1, "rgba(125, 211, 252, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 4, 52, 0, Math.PI * 2);
      ctx.fill();
    }

    // Soft ground/terrain drop shadow
    ctx.shadowColor = heavy ? "rgba(10, 15, 28, 0.38)" : "rgba(15, 23, 42, 0.2)";
    ctx.shadowBlur = heavy ? 14 : 9;
    ctx.shadowOffsetY = 5;

    // Volumetric 3D-shaded cloud lobes (no cartoon outlines)
    const lobes = [
      { cx: -16, cy: 2, rx: 14, ry: 9.5, top: 0.75 },
      { cx: 16, cy: 2.5, rx: 13.5, ry: 9, top: 0.7 },
      { cx: -4, cy: -4, rx: 16, ry: 12, top: 1.0 },
      { cx: 7, cy: -1.5, rx: 14, ry: 10.5, top: 0.88 },
    ];

    for (const lobe of lobes) {
      ctx.save();
      ctx.translate(lobe.cx, lobe.cy);
      ctx.scale(1, lobe.ry / lobe.rx);
      const r = lobe.rx;
      const grad = ctx.createRadialGradient(-r * 0.25, -r * 0.35, r * 0.1, 0, r * 0.15, r * 1.15);

      if (heavy) {
        const lum = Math.round(148 + flashAlpha * 65 * lobe.top);
        grad.addColorStop(0, `rgba(${lum}, ${lum + 14}, ${Math.min(255, lum + 32)}, 0.66)`);
        grad.addColorStop(0.5, "rgba(71, 85, 105, 0.68)");
        grad.addColorStop(1, "rgba(24, 33, 48, 0.74)");
      } else {
        const lum = Math.round(236 + flashAlpha * 18);
        grad.addColorStop(0, `rgba(${lum}, ${Math.min(255, lum + 6)}, 250, 0.56)`);
        grad.addColorStop(0.55, "rgba(148, 163, 184, 0.48)");
        grad.addColorStop(1, "rgba(82, 98, 120, 0.52)");
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Reset shadow for subtle underbelly ambient occlusion
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    const aoGrad = ctx.createLinearGradient(0, 2, 0, 12);
    aoGrad.addColorStop(0, "rgba(15, 23, 42, 0)");
    aoGrad.addColorStop(1, heavy ? "rgba(15, 23, 42, 0.32)" : "rgba(51, 65, 85, 0.16)");
    ctx.fillStyle = aoGrad;
    ctx.beginPath();
    ctx.ellipse(0, 6, 26, 5.5, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawLightningBolt(ctx, x, y, scale, seed, alpha, heavy) {
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    const offsetX = (seed - 0.5) * 14;
    const len = heavy ? 34 : 25;
    const p1x = offsetX - 3.5;
    const p1y = 6 + len * 0.34;
    const p2x = offsetX + 2.5;
    const p2y = 6 + len * 0.41;
    const p3x = offsetX - 3;
    const p3y = 6 + len * 0.76;
    const p4x = offsetX + 1;
    const p4y = 6 + len;

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = `rgba(125, 211, 252, ${0.85 * alpha})`;
    ctx.shadowBlur = heavy ? 9 : 5;
    ctx.strokeStyle = `rgba(224, 242, 254, ${0.9 * alpha})`;
    ctx.lineWidth = heavy ? 1.35 : 1.0;

    ctx.beginPath();
    ctx.moveTo(offsetX, 6);
    ctx.lineTo(p1x, p1y);
    ctx.lineTo(p2x, p2y);
    ctx.lineTo(p3x, p3y);
    ctx.lineTo(p4x, p4y);
    ctx.stroke();

    // Subtle micro-branch for realism
    if (heavy) {
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(p2x, p2y);
      ctx.lineTo(p2x + 5.5, p2y + len * 0.24);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawStationRain(ctx, x, y, scale, mm, storm, dt, animate) {
    const heavy = mm >= 15;
    const targetDrops = heavy ? 14 : 7;
    const curtainWidth = 44 * scale;
    const curtainHeight = (heavy ? 54 : 38) * scale;

    while (storm.drops.length < targetDrops) {
      storm.drops.push({
        ox: (Math.random() - 0.5) * curtainWidth,
        oy: Math.random() * curtainHeight,
        speed: 0.8 + Math.random() * 0.5,
        len: (heavy ? 8 : 6) + Math.random() * 5,
        alpha: 0.45 + Math.random() * 0.45,
      });
    }
    if (storm.drops.length > targetDrops) storm.drops.length = targetDrops;

    const baseSpeed = (heavy ? 120 : 82) * scale;
    const baseAlpha = heavy ? 0.42 : 0.28;
    const slant = 0.16;

    ctx.lineCap = "round";
    ctx.lineWidth = heavy ? 1.15 : 0.9;

    for (const drop of storm.drops) {
      if (animate) {
        drop.oy += baseSpeed * drop.speed * dt;
        drop.ox += baseSpeed * drop.speed * slant * dt;
        if (drop.oy > curtainHeight) {
          drop.oy = 0;
          drop.ox = (Math.random() - 0.5) * curtainWidth;
        }
      }
      const px = x + drop.ox;
      const py = y + 8 * scale + drop.oy;
      const fade = 1 - clamp(drop.oy / curtainHeight, 0, 1) * 0.55;
      const alpha = clamp(baseAlpha * drop.alpha * fade, 0.06, 0.55);

      ctx.strokeStyle = heavy
        ? `rgba(125, 211, 252, ${alpha})`
        : `rgba(186, 230, 253, ${alpha})`;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - drop.len * slant, py - drop.len);
      ctx.stroke();
    }
  }

  function getValidLngLat(item) {
    if (!item || typeof item !== "object") return null;
    let rawLng = item.lng ?? item.lon ?? item.longitude ?? item.x;
    let rawLat = item.lat ?? item.latitude ?? item.y;

    if ((rawLng === undefined || rawLat === undefined) && Array.isArray(item.coordinates) && item.coordinates.length >= 2) {
      rawLng = rawLng ?? item.coordinates[0];
      rawLat = rawLat ?? item.coordinates[1];
    } else if ((rawLng === undefined || rawLat === undefined) && item.location && typeof item.location === "object") {
      rawLng = rawLng ?? item.location.lng ?? item.location.lon ?? item.location.longitude;
      rawLat = rawLat ?? item.location.lat ?? item.location.latitude;
    }

    const lng = Number(rawLng);
    const lat = Number(rawLat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
    return [lng, lat];
  }

  function drawRainFx(dt, animate = true) {
    if (!syncRainCanvas()) return;
    const ctx = state.rainFxCtx;
    if (!ctx) return;
    const { width, height } = state.rainFxSize;
    ctx.clearRect(0, 0, width, height);

    if (!state.map || !state.mapReady || !state.fx.rain) return;

    const zoom = typeof state.map.getZoom === "function" ? state.map.getZoom() : 7.5;
    const zoomScale = clamp(0.68 + (zoom - 6.5) * 0.11, 0.62, 1.15);
    const margin = 100;

    getVisibleStations().forEach((station) => {
      const mm = rain24For(station);
      if (mm === null || mm <= RAIN_FX_MIN_MM) return;

      const lngLat = getValidLngLat(station);
      if (!lngLat) return;

      const projected = state.map.project(lngLat);
      if (
        !projected ||
        projected.x < -margin ||
        projected.x > width + margin ||
        projected.y < -margin ||
        projected.y > height + margin
      ) {
        return;
      }

      const heavy = mm >= 15;
      const storm = getStormState(station.id);

      if (animate) {
        storm.phase += dt * (heavy ? 1.8 : 1.1);
        if (storm.flashing) {
          storm.flashElapsed += dt;
          if (storm.flashElapsed >= storm.flashDuration) {
            storm.flashing = false;
            storm.flashElapsed = 0;
            storm.nextFlashAt = heavy ? 1.4 + Math.random() * 3.2 : 4.0 + Math.random() * 7.5;
          }
        } else {
          storm.nextFlashAt -= dt;
          if (storm.nextFlashAt <= 0) {
            storm.flashing = true;
            storm.flashElapsed = 0;
            storm.flashDuration = heavy ? 0.24 : 0.16;
            storm.boltSeed = Math.random();
          }
        }
      }

      const bobY = animate ? Math.sin(storm.phase) * 1.6 : 0;
      const cloudX = projected.x;
      const cloudY = projected.y - 30 * zoomScale + bobY;

      let flashAlpha = 0;
      if (animate && storm.flashing) {
        const progress = storm.flashElapsed / storm.flashDuration;
        flashAlpha = Math.sin(progress * Math.PI);
      }

      drawStationRain(ctx, cloudX, cloudY, zoomScale, mm, storm, dt, animate);
      drawLayeredCloud(ctx, cloudX, cloudY, zoomScale, heavy, flashAlpha);
      if (flashAlpha > 0.05) {
        drawLightningBolt(ctx, cloudX, cloudY, zoomScale, storm.boltSeed, flashAlpha, heavy);
      }
    });
  }

  function stopRainFx() {
    if (state.rainFxFrame) window.cancelAnimationFrame(state.rainFxFrame);
    state.rainFxFrame = null;
    state.rainFxLastTime = 0;
    state.rainFxParticles = [];
    clearRainCanvas();
  }

  function startRainFx() {
    if (!refs.rainCanvas) return;
    if (!syncRainCanvas()) return;
    state.rainFxCount = Math.round(clamp(20 + state.rainFxMm * 8, 20, 200));
    if (state.rainFxFrame) return;

    const tick = (now) => {
      if (!state.fx.rain || document.hidden || !state.mapReady) {
        state.rainFxFrame = null;
        clearRainCanvas();
        return;
      }
      state.rainFxFrame = window.requestAnimationFrame(tick);
      const elapsed = state.rainFxLastTime ? (now - state.rainFxLastTime) / 1000 : 0.016;
      // Cap the overlay at ~30 fps; dt keeps streak speed consistent.
      if (state.rainFxLastTime && elapsed < 0.028) return;
      const dt = state.rainFxLastTime ? Math.min(elapsed, 0.05) : 0.016;
      state.rainFxLastTime = now;
      drawRainFx(dt);
    };
    state.rainFxFrame = window.requestAnimationFrame(tick);
  }

  function syncRainOverlayOnMap() {
    if (!state.fx.rain || !state.mapReady || document.hidden) return;
    const raining = getVisibleStations().some((s) => {
      const mm = rain24For(s);
      return mm !== null && mm > RAIN_FX_MIN_MM;
    });
    if (!raining) {
      clearRainCanvas();
      return;
    }
    if (prefersReducedMotion()) {
      drawRainFx(0, false);
    } else if (!state.rainFxFrame) {
      drawRainFx(0, false);
    }
  }

  let diagnosticsLogged = false;
  function logTelemetryDiagnostics() {
    if (diagnosticsLogged || !state.dataReady) return;
    diagnosticsLogged = true;

    const stations = Array.isArray(state.stations) ? state.stations : [];
    const raining = [];
    const rainKeys = new Set();

    stations.forEach((s) => {
      if (s && typeof s === "object") {
        Object.keys(s).forEach((k) => {
          if (/rain/i.test(k)) rainKeys.add(`station.${k}`);
        });
        if (s.telemetry && typeof s.telemetry === "object") {
          Object.keys(s.telemetry).forEach((k) => {
            if (/rain/i.test(k)) rainKeys.add(`telemetry.${k}`);
          });
        }
      }
      const mm = rain24For(s);
      if (mm !== null && mm > RAIN_FX_MIN_MM) {
        raining.push({ station: s.station, rain24_mm: Number(mm.toFixed(1)) });
      }
    });

    const mapLayers = state.map && state.mapReady ? state.map.getStyle()?.layers || [] : [];
    const waterwayLayers = mapLayers
      .filter((l) => l.id && l.id.includes("waterway") && !l.id.startsWith("waterway-flow-"))
      .map((l) => l.id);
    const flowLayers = mapLayers
      .filter((l) => l.id && l.id.startsWith("waterway-flow-"))
      .map((l) => l.id);

    console.info("[LankaFlood Diagnostics]", {
      totalStations: stations.length,
      rainingStationsCount: raining.length,
      rainingStations: raining,
      rainfallProperties: Array.from(rainKeys),
      waterwayLayersCount: waterwayLayers.length,
      waterwayFlowLayersCount: flowLayers.length,
    });
  }

  function updateRainFx() {
    logTelemetryDiagnostics();
    const rain = resolveRainFx();
    const reducedMotion = prefersReducedMotion();
    state.rainFxMm = rain.mm;
    state.rainFxSource = rain.station;

    const raining = getVisibleStations().some((s) => {
      const mm = rain24For(s);
      return mm !== null && mm > RAIN_FX_MIN_MM;
    });
    const active = state.fx.rain && state.mapReady && !document.hidden && !reducedMotion && raining;

    if (refs.rainFxBtn) {
      let title;
      const at = rain.station ? t("atStation", { s: rain.station }) : "";
      if (!state.fx.rain) {
        title = t("rainEffectTitleOff");
      } else if (reducedMotion && raining) {
        title = t("rainPausedReduced", { v: formatNumber(rain.mm, 1), at });
      } else if (raining) {
        title = t("rainOnAt", { v: formatNumber(rain.mm, 1), at });
      } else {
        title = t("rainOnNone");
      }
      refs.rainFxBtn.title = title;
    }

    if (active) {
      startRainFx();
    } else {
      stopRainFx();
      if (state.fx.rain && state.mapReady && !document.hidden && reducedMotion && raining) {
        drawRainFx(0, false);
      }
    }
  }

  function setRainFx(enabled) {
    state.fx.rain = Boolean(enabled);
    paintFxButtons();
    if (state.map && state.mapReady) applyHydroMapStyle();
    if (!state.fx.rain) {
      stopRainFx();
      if (refs.rainFxBtn) refs.rainFxBtn.title = t("rainEffectTitleOff");
      return;
    }
    updateRainFx();
  }


  function popupHtml(station) {
    const telemetry = station.telemetry;
    const discharge = telemetry?.floodOk && isNum(telemetry.discharge[0])
      ? `${formatNumber(telemetry.discharge[0], 1)} m³/s`
      : "—";
    const rain24Value = telemetry?.rainOk && isNum(telemetry.rain24) ? telemetry.rain24 : null;
    const rain24 = rain24Value !== null ? `${formatNumber(rain24Value, 1)} mm` : "—";
    const rain7 = telemetry?.rainOk && isNum(telemetry.rain7)
      ? `${formatNumber(telemetry.rain7, 1)} mm`
      : "—";

    const cardRain = rain24Value !== null && rain24Value > RAIN_FX_MIN_MM;
    const cardFlood = station.hasReading && CARD_FLOOD_STATUSES.includes(station.status);
    const floodFx = cardFlood
      ? `<div class="popup-flood-fx" aria-hidden="true">
           <span class="popup-flood-glow"></span>
           <span class="popup-flood-wave wave-a"></span>
           <span class="popup-flood-wave wave-b"></span>
         </div>`
      : "";

    const convertedNote = station.hasReading && station.convertedFromFeet && isNum(station.rawLevel)
      ? `<span class="popup-converted">${t("ftHigh", { n: station.rawLevel.toFixed(2) })}</span><span class="meta-sep" aria-hidden="true">·</span>`
      : "";
    const readingBlock = station.hasReading
      ? `<p class="popup-reading-value">${station.officialLevel.toFixed(2)}<span>${escapeHtml(station.officialUnit)}</span></p>
         <p class="popup-reading-meta">
           ${convertedNote}
           <span>${escapeHtml(t("updated", { t: formatUpdatedAt(station.observedAt) }))}</span>
         </p>`
      : `<p class="popup-none">${t("unknown")}</p>
         <p class="popup-reading-meta">${t("popupNoVerified")}</p>`;

    const thresholdRow = [station.alertLevel, station.minorFloodLevel, station.majorFloodLevel].some(isNum)
      ? `<div class="popup-thresholds">
          <span>${t("alertShort")} <b>${isNum(station.alertLevel) ? station.alertLevel.toFixed(1) : "—"}</b></span>
          <span>${t("minorShort")} <b>${isNum(station.minorFloodLevel) ? station.minorFloodLevel.toFixed(1) : "—"}</b></span>
          <span>${t("majorShort")} <b>${isNum(station.majorFloodLevel) ? station.majorFloodLevel.toFixed(1) : "—"}</b></span>
          <span>${t("unit")} <b>${escapeHtml(station.officialUnit)}</b></span>
        </div>`
      : `<div class="popup-thresholds"><span>${t("thresholdNotPublished")}</span></div>`;

    return `<div class="map-popup status-${station.status}${cardRain ? " has-rain-fx" : ""}${cardFlood ? " has-flood-fx" : ""}" data-rain24="${rain24Value !== null ? rain24Value : ""}">
      <div class="popup-head">
        <div class="min-w-0">
          <div class="popup-name">${escapeHtml(station.station)} <span class="popup-si" lang="si">${escapeHtml(station.sinhalaName)}</span></div>
          <p class="popup-river">${escapeHtml(station.river)} <span lang="si">${escapeHtml(station.riverSi)}</span> · <span class="popup-district">${escapeHtml(station.district)}</span></p>
        </div>
        ${statusBadgeHtml(station.status)}
      </div>
      <div class="popup-reading${station.hasReading ? " has-reading" : ""}${cardFlood ? " has-flood-fx" : ""}">
        <p class="popup-reading-label">${t("currentLevel")}</p>
        ${readingBlock}
        ${floodFx}
      </div>
      <div class="popup-telemetry">
        <div class="popup-tel">
          <span class="popup-tel-label">${t("riverFlow")}</span>
          <strong class="popup-tel-value">${discharge}</strong>
        </div>
        <div class="popup-tel">
          <span class="popup-tel-label">${t("rain24")}</span>
          <strong class="popup-tel-value">${rain24}</strong>
        </div>
        <div class="popup-tel">
          <span class="popup-tel-label">${t("rain7")}</span>
          <strong class="popup-tel-value">${rain7}</strong>
        </div>
      </div>
      ${thresholdRow}
      <div class="popup-areas" aria-label="${t("affectedAreas")}">
        ${station.affectedAreas.map((area) => `<span class="popup-area">${escapeHtml(area)}</span>`).join("")}
      </div>
      <div class="popup-links">
        <a href="${OFFICIAL_PORTALS.irrigation}" target="_blank" rel="noopener">${t("irrigationShort")}</a>
        <a href="${OFFICIAL_PORTALS.dmc}" target="_blank" rel="noopener">${t("dmcShort")}</a>
      </div>
    </div>`;
  }

  // Keep the whole popup inside the map viewport. MapLibre anchors the popup
  // to the marker but never pans the camera, so a tall popup can be clipped.
  function ensurePopupVisible() {
    if (!state.map || !state.popup || !state.popup.isOpen()) return;
    const mapEl = state.map.getContainer();
    const popupEl = state.popup.getElement();
    if (!mapEl || !popupEl) return;
    const mapRect = mapEl.getBoundingClientRect();
    const popupRect = popupEl.getBoundingClientRect();
    const pad = 10;
    let moveX = 0;
    let moveY = 0;
    if (popupRect.left < mapRect.left + pad) moveX = mapRect.left + pad - popupRect.left;
    else if (popupRect.right > mapRect.right - pad) moveX = mapRect.right - pad - popupRect.right;
    if (popupRect.top < mapRect.top + pad) moveY = mapRect.top + pad - popupRect.top;
    else if (popupRect.bottom > mapRect.bottom - pad) moveY = mapRect.bottom - pad - popupRect.bottom;
    if (Math.abs(moveX) < 1 && Math.abs(moveY) < 1) return;
    // panBy moves map features in the opposite direction to its offset.
    state.map.panBy([-moveX, -moveY], { duration: 300 });
  }

  function openStationPopup(station) {
    if (!state.map || typeof window.maplibregl === "undefined") return;
    if (!state.popup) {
      state.popup = new window.maplibregl.Popup({
        offset: 15,
        closeButton: true,
        closeOnClick: false,
        maxWidth: "300px",
        className: "gauge-popup",
      });
      state.popup.on("close", handlePopupClosed);
    }
    stopPopupRainFx();
    state.popup
      .setLngLat([station.lon, station.lat])
      .setHTML(popupHtml(station))
      .addTo(state.map);
    applyPopupStationFx(station);
    if (!state.map.isMoving()) {
      window.requestAnimationFrame(ensurePopupVisible);
    }
  }

  function updateMapPopup() {
    if (!state.popup || !state.popup.isOpen()) return;
    const station = byId(state.selectedId);
    if (station) {
      stopPopupRainFx();
      state.popup.setLngLat([station.lon, station.lat]).setHTML(popupHtml(station));
      applyPopupStationFx(station);
      if (state.map && !state.map.isMoving()) {
        window.requestAnimationFrame(ensurePopupVisible);
      }
    }
  }

  /* ---------------------------------------------------------------------------
     Selected-station details FX — rain + flood waves inside the popup card
     ---------------------------------------------------------------------------
     Rain is driven only by the selected station's Open-Meteo rain24 (mm) and is
     absent at ≤ 0.1 mm. Flood waves are driven only by an official reading whose
     status is Alert / Minor Flood / Major Flood. Neither layer derives a water
     level, and both are visual-only, pointer-transparent overlays.
     --------------------------------------------------------------------------- */
  function popupContentEl() {
    return state.popup?.getElement()?.querySelector(".maplibregl-popup-content") || null;
  }

  function removePopupRainLayer() {
    const layer = popupContentEl()?.querySelector(".popup-weather-fx");
    if (layer) layer.remove();
  }

  function stopPopupRainFx() {
    if (state.popupRainFrame) {
      window.cancelAnimationFrame(state.popupRainFrame);
      state.popupRainFrame = null;
    }
    state.popupRainLast = 0;
    state.popupRainParticles = [];
    state.popupRainCount = 0;
    state.popupRainMm = 0;
    if (state.popupRainObserver) {
      state.popupRainObserver.disconnect();
      state.popupRainObserver = null;
    }
    if (state.popupRainCtx) {
      state.popupRainCtx.clearRect(0, 0, state.popupRainSize.width, state.popupRainSize.height);
    }
    state.popupRainCtx = null;
    state.popupRainCanvas = null;
  }

  function syncPopupRainCanvas() {
    const canvas = state.popupRainCanvas;
    if (!canvas || !canvas.isConnected) return false;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return false;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const needsResize =
      state.popupRainSize.canvas !== canvas ||
      state.popupRainSize.width !== width ||
      state.popupRainSize.height !== height ||
      state.popupRainSize.dpr !== dpr;

    if (needsResize) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      state.popupRainSize = { width, height, dpr, canvas };
      state.popupRainParticles = [];
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    state.popupRainCtx = ctx;
    return true;
  }

  function makePopupRainParticle() {
    const { width, height } = state.popupRainSize;
    return {
      x: Math.random() * (width + 60) - 30,
      y: Math.random() * height,
      speed: 0.7 + Math.random() * 0.7,
      length: 0.7 + Math.random() * 0.6,
      alpha: 0.55 + Math.random() * 0.45,
      pale: Math.random() < 0.3,
      width: Math.random() < 0.25 ? 1.2 : 0.85,
    };
  }

  function drawPopupRainFx(dt, still) {
    if (!syncPopupRainCanvas()) return;
    const ctx = state.popupRainCtx;
    if (!ctx) return;
    const { width, height } = state.popupRainSize;
    ctx.clearRect(0, 0, width, height);

    const mm = state.popupRainMm;
    const particles = state.popupRainParticles;
    while (particles.length < state.popupRainCount) particles.push(makePopupRainParticle());
    if (particles.length > state.popupRainCount) particles.length = state.popupRainCount;

    const speed = 190 + Math.min(mm, 30) * 10;
    const lengthBase = 7 + Math.min(mm, 30) * 0.45;
    const alphaBase = 0.1 + Math.min(mm / 25, 1) * 0.16;
    const slant = 0.2;

    ctx.lineCap = "round";
    for (const particle of particles) {
      const velocity = speed * particle.speed;
      if (!still) {
        particle.y += velocity * dt;
        particle.x += velocity * slant * dt;
      }

      const length = lengthBase * particle.length;
      if (particle.y - length > height + 12) {
        particle.y = -length - Math.random() * 24;
        particle.x = Math.random() * (width + 60) - 30;
      } else if (particle.x > width + 20) {
        particle.x = -12;
      }

      const alpha = clamp(alphaBase * particle.alpha, 0.04, 0.32);
      ctx.strokeStyle = particle.pale
        ? `rgba(224, 242, 254, ${alpha})`
        : `rgba(125, 211, 252, ${alpha})`;
      ctx.lineWidth = particle.width;
      ctx.beginPath();
      ctx.moveTo(particle.x, particle.y);
      ctx.lineTo(particle.x - length * slant, particle.y - length);
      ctx.stroke();
    }
  }

  function startPopupRainFx(mm) {
    const content = popupContentEl();
    if (!content) return;

    let layer = content.querySelector(".popup-weather-fx");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "popup-weather-fx";
      layer.setAttribute("aria-hidden", "true");
      const mist = document.createElement("div");
      mist.className = "popup-mist";
      const canvas = document.createElement("canvas");
      canvas.className = "popup-rain-canvas";
      layer.append(mist, canvas);
      content.appendChild(layer);
    }
    layer.classList.add("is-rain");

    state.popupRainMm = mm;
    state.popupRainCanvas = layer.querySelector(".popup-rain-canvas");
    state.popupRainCount = Math.round(clamp(10 + mm * 2.4, 10, 44));
    state.popupRainParticles = [];
    if (!syncPopupRainCanvas()) return;

    // Reduced motion: draw one still, faint rain texture and never start rAF.
    if (prefersReducedMotion()) {
      for (let i = 0; i < state.popupRainCount; i += 1) {
        state.popupRainParticles.push(makePopupRainParticle());
      }
      drawPopupRainFx(0, true);
      return;
    }

    for (let i = 0; i < state.popupRainCount; i += 1) {
      state.popupRainParticles.push(makePopupRainParticle());
    }

    if ("ResizeObserver" in window) {
      state.popupRainObserver = new window.ResizeObserver(() => {
        if (state.popupRainMm <= RAIN_FX_MIN_MM) return;
        state.popupRainParticles = [];
        if (syncPopupRainCanvas() && !state.popupRainFrame) drawPopupRainFx(0, true);
      });
      state.popupRainObserver.observe(layer);
    }

    const tick = (now) => {
      if (
        !state.popup?.isOpen() ||
        !state.popupRainCanvas?.isConnected ||
        document.hidden ||
        state.popupRainMm <= RAIN_FX_MIN_MM
      ) {
        state.popupRainFrame = null;
        return;
      }
      state.popupRainFrame = window.requestAnimationFrame(tick);
      const elapsed = state.popupRainLast ? (now - state.popupRainLast) / 1000 : 0.016;
      // Cap the in-card overlay at ~30 fps, same as the map rain layer.
      if (state.popupRainLast && elapsed < 0.028) return;
      const dt = state.popupRainLast ? Math.min(elapsed, 0.05) : 0.016;
      state.popupRainLast = now;
      drawPopupRainFx(dt, false);
    };
    state.popupRainFrame = window.requestAnimationFrame(tick);
  }

  function applyPopupStationFx(station) {
    stopPopupRainFx();
    if (!station || !state.popup?.isOpen()) return;

    const mm = rain24For(station);
    if (mm !== null && mm > RAIN_FX_MIN_MM) {
      startPopupRainFx(mm);
    } else {
      removePopupRainLayer();
    }
  }

  function handlePopupClosed() {
    stopPopupRainFx();
    removePopupRainLayer();
  }

  function flyToStation(station) {
    if (!state.map || !state.mapReady) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    state.map.flyTo({
      center: [station.lon, station.lat],
      zoom: 10.2,
      pitch: state.view3d ? 58 : 0,
      bearing: state.view3d ? -18 : 0,
      duration: reducedMotion ? 0 : 1500,
      essential: true,
    });
    if (state.popupMoveHandler) state.map.off("moveend", state.popupMoveHandler);
    state.popupMoveHandler = () => {
      state.popupMoveHandler = null;
      ensurePopupVisible();
    };
    state.map.once("moveend", state.popupMoveHandler);
  }

  function scrollMapIntoView() {
    const shell = refs.map?.closest(".map-panel");
    if (!shell || window.innerWidth >= 1080) return;
    const rect = shell.getBoundingClientRect();
    const inView = rect.top < window.innerHeight * 0.75 && rect.bottom > 40;
    if (!inView) {
      shell.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function selectStation(id, { fly = true, openPopup = true, fromMap = false, scroll = true } = {}) {
    const station = byId(id);
    if (!station) return;

    state.selectedId = station.id;
    closeReservoirPopup();
    paintSelectedCards();
    updateChart(station);
    updateMapData();

    if (state.map && state.mapReady) {
      if (fly) flyToStation(station);
      if (openPopup) openStationPopup(station);
      if (scroll && !fromMap) scrollMapIntoView();
    }
    updateMapPopup();
  }

  function setViewMode(threeD) {
    state.view3d = threeD;
    if (refs.view3dBtn) {
      refs.view3dBtn.classList.toggle("is-active", threeD);
      refs.view3dBtn.setAttribute("aria-pressed", String(threeD));
    }
    if (refs.view2dBtn) {
      refs.view2dBtn.classList.toggle("is-active", !threeD);
      refs.view2dBtn.setAttribute("aria-pressed", String(!threeD));
    }
    if (state.map) {
      state.map.easeTo({
        pitch: threeD ? MAP_DEFAULT.pitch : 0,
        bearing: threeD ? MAP_DEFAULT.bearing : 0,
        duration: 900,
      });
      applyHydroMapStyle();
    }
  }

  function resetMapView() {
    if (!state.map) return;
    state.map.flyTo({
      center: MAP_CENTER,
      zoom: MAP_DEFAULT.zoom,
      pitch: state.view3d ? MAP_DEFAULT.pitch : 0,
      bearing: state.view3d ? MAP_DEFAULT.bearing : 0,
      duration: 1400,
      essential: true,
    });
    state.popup?.remove();
    closeReservoirPopup();
  }

  /* ===========================================================================
     12. FILTER ACTIONS, GPS & EVENTS
     =========================================================================== */
  function resetFilters() {
    state.filters = { district: "all", river: "all", status: "all", query: "" };
    state.sortByDistance = false;
    state.geo = null;

    if (refs.districtFilter) refs.districtFilter.value = "all";
    if (refs.riverFilter) refs.riverFilter.value = "all";
    if (refs.stationSearch) refs.stationSearch.value = "";
    if (refs.clearSearch) refs.clearSearch.hidden = true;
    refs.stationSearch?.closest(".search-wrap")?.classList.remove("has-value");
    if (refs.nearMeBtn) {
      refs.nearMeBtn.classList.remove("is-active", "is-loading");
      refs.nearMeBtn.disabled = false;
      refs.nearMeBtn.setAttribute("aria-pressed", "false");
    }

    updateUserLocation();
    refreshStations();
    renderAll();
  }

  function stopNearMe({ silent = false } = {}) {
    state.sortByDistance = false;
    state.geo = null;
    if (refs.nearMeBtn) {
      refs.nearMeBtn.classList.remove("is-active", "is-loading");
      refs.nearMeBtn.disabled = false;
      refs.nearMeBtn.setAttribute("aria-pressed", "false");
    }
    updateUserLocation();
    refreshStations();
    renderAll();
    if (!silent) showToast(t("nearCleared"));
  }

  function handleNearMe() {
    if (state.sortByDistance) {
      stopNearMe();
      return;
    }

    if (!("geolocation" in navigator)) {
      showToast(t("locationUnsupported"), { error: true });
      return;
    }

    if (refs.nearMeBtn) {
      refs.nearMeBtn.classList.add("is-loading");
      refs.nearMeBtn.disabled = true;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        state.geo = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracy: position.coords.accuracy,
        };
        state.sortByDistance = true;

        if (refs.nearMeBtn) {
          refs.nearMeBtn.classList.remove("is-loading");
          refs.nearMeBtn.classList.add("is-active");
          refs.nearMeBtn.disabled = false;
          refs.nearMeBtn.setAttribute("aria-pressed", "true");
        }

        refreshStations();
        renderAll();
        updateUserLocation();

        const nearest = getVisibleStations()[0];
        if (nearest && isNum(nearest.distanceKm)) {
          showToast(
            t("nearFound", { s: nearest.station, d: formatNumber(nearest.distanceKm, 1) })
          );
        } else {
          showToast(t("nearClear"), { duration: 4200 });
        }
      },
      (error) => {
        if (refs.nearMeBtn) {
          refs.nearMeBtn.classList.remove("is-loading");
          refs.nearMeBtn.disabled = false;
        }
        const messages = { 1: "err1", 2: "err2", 3: "err3" };
        showToast(t(messages[error.code] || "errOther"), { error: true, duration: 4200 });
      },
      { enableHighAccuracy: false, maximumAge: 300000, timeout: 12000 }
    );
  }

  function updateClock() {
    const now = new Date();
    if (refs.localDate) refs.localDate.textContent = clockDateFormatter.format(now);
    if (refs.localTime) refs.localTime.textContent = `${clockTimeFormatter.format(now)} SLST`;
    refreshOfflineBannerAge();
  }

  function scheduleAutoRefresh() {
    if (state.refreshTimer) {
      window.clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
    if (!state.autoRefresh) return;
    state.refreshTimer = window.setInterval(
      () => loadAllData(),
      CONFIG.REFRESH_MINUTES * 60 * 1000
    );
  }

  function scheduleReservoirRefresh() {
    if (state.reservoirTimer) {
      window.clearInterval(state.reservoirTimer);
      state.reservoirTimer = null;
    }
    state.reservoirTimer = window.setInterval(() => {
      if (document.hidden || !navigator.onLine) return;
      loadReservoirs();
    }, CONFIG.RESERVOIR_REFRESH_MINUTES * 60 * 1000);
  }

  function bindEvents() {
    refs.refreshBtn?.addEventListener("click", () => {
      loadAllData({ manual: true });
      loadReservoirs();
    });

    refs.reservoirActiveToggle?.addEventListener("change", (event) => {
      setReservoirOnlyActive(event.target.checked);
    });

    refs.reservoirMarkerToggle?.addEventListener("change", (event) => {
      setReservoirMarkers(event.target.checked);
    });

    refs.reservoirRetry?.addEventListener("click", () => loadReservoirs());

    refs.reservoirList?.addEventListener("click", (event) => {
      const locate = event.target.closest("[data-reservoir-locate]");
      if (locate) focusReservoir(locate.dataset.reservoirLocate);
    });

    refs.autoRefreshToggle?.addEventListener("change", (event) => {
      state.autoRefresh = event.target.checked;
      scheduleAutoRefresh();
      const label = refs.autoRefreshToggle.closest(".auto-refresh")?.querySelector(".auto-refresh-label");
      if (label) label.textContent = state.autoRefresh ? t("auto15m") : t("autoOffLabel");
      showToast(
        state.autoRefresh
          ? t("autoOn", { n: CONFIG.REFRESH_MINUTES })
          : t("autoOff")
      );
    });

    refs.districtFilter?.addEventListener("change", (event) => {
      state.filters.district = event.target.value;
      renderAll();
    });

    refs.riverFilter?.addEventListener("change", (event) => {
      state.filters.river = event.target.value;
      renderAll();
    });

    refs.statusPills?.addEventListener("click", (event) => {
      const button = event.target.closest(".filter-pill");
      if (!button) return;
      state.filters.status = button.dataset.status || "all";
      renderAll();
    });

    refs.stationSearch?.addEventListener("input", (event) => {
      const value = event.target.value;
      state.filters.query = value;
      if (refs.clearSearch) refs.clearSearch.hidden = !value;
      refs.stationSearch.closest(".search-wrap")?.classList.toggle("has-value", Boolean(value));
      window.clearTimeout(state.searchTimer);
      state.searchTimer = window.setTimeout(() => renderAll(), 140);
    });

    refs.clearSearch?.addEventListener("click", () => {
      state.filters.query = "";
      if (refs.stationSearch) {
        refs.stationSearch.value = "";
        refs.stationSearch.focus();
      }
      if (refs.clearSearch) refs.clearSearch.hidden = true;
      refs.stationSearch?.closest(".search-wrap")?.classList.remove("has-value");
      renderAll();
    });

    refs.nearMeBtn?.addEventListener("click", handleNearMe);
    refs.resetFilters?.addEventListener("click", resetFilters);

    refs.stationGrid?.addEventListener("click", (event) => {
      if (event.target.closest("[data-reset-filters]")) {
        resetFilters();
        return;
      }
      const card = event.target.closest(".station-card");
      if (card) selectStation(card.dataset.stationId);
    });

    refs.stationGrid?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const card = event.target.closest(".station-card");
      if (!card) return;
      event.preventDefault();
      selectStation(card.dataset.stationId);
    });

    refs.view3dBtn?.addEventListener("click", () => setViewMode(true));
    refs.view2dBtn?.addEventListener("click", () => setViewMode(false));
    refs.floodFxBtn?.addEventListener("click", () => setFloodFx(!state.fx.flood));
    refs.rainFxBtn?.addEventListener("click", () => setRainFx(!state.fx.rain));
    refs.mapResetBtn?.addEventListener("click", resetMapView);

    // Pause both animations when the tab is hidden; resume only the enabled one.
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopFloodFx();
        stopRainFx();
        stopPopupRainFx();
        stopReservoirFx();
        return;
      }
      if (state.fx.flood) startFloodFx();
      updateRainFx();

      state.map.on("move", syncRainOverlayOnMap);
      state.map.on("zoom", syncRainOverlayOnMap);
      state.map.on("render", syncRainOverlayOnMap);
      startReservoirFx();
      if (state.popup?.isOpen()) applyPopupStationFx(byId(state.selectedId));
      const lastFetch = state.reservoirs.fetchedAt;
      if (
        navigator.onLine &&
        state.reservoirs.loaded &&
        (!lastFetch || Date.now() - lastFetch.getTime() > CONFIG.RESERVOIR_REFRESH_MINUTES * 60 * 1000)
      ) {
        loadReservoirs();
      }
    });

    document.addEventListener("keydown", (event) => {
      const target = event.target;
      const isTyping =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable;

      if (event.key === "/" && !isTyping && refs.stationSearch) {
        event.preventDefault();
        refs.stationSearch.focus();
        refs.stationSearch.select();
      }

      if (event.key === "Escape" && document.activeElement === refs.stationSearch) {
        if (refs.stationSearch.value) {
          refs.stationSearch.value = "";
          state.filters.query = "";
          if (refs.clearSearch) refs.clearSearch.hidden = true;
          refs.stationSearch.closest(".search-wrap")?.classList.remove("has-value");
          renderAll();
        } else {
          refs.stationSearch.blur();
        }
      }
    });

    window.addEventListener("online", () => {
      state.offlineCacheUsed = false;
      state.offlineCacheSavedAt = null;
      hideOfflineBanner();
      showToast(t("restored"));
      loadAllData();
      loadReservoirs();
    });

    window.addEventListener("offline", () => {
      state.offlineCacheUsed = true;
      state.offlineCacheSavedAt = state.offlineCacheSavedAt ||
        readOfflineCache()?.savedAt ||
        state.lastUpdated ||
        null;
      updateOfflineBanner();
      if (!state.dataReady) return;
      setLiveBadge(
        "offline",
        t("liveOfflineTitle"),
        t("liveOfflineDesc")
      );
      showToast(
        t("offlineToast"),
        { error: true, duration: 4200 }
      );
    });

    let resizeTimer;
    window.addEventListener("resize", () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => state.map?.resize(), 180);
    });
  }

  /* ===========================================================================
     13. UI-only scroll-chapter reveal hook
     No telemetry, storage, fetch, station or map state is read or changed here.
     =========================================================================== */
  let revealObserver = null;
  let revealTicking = false;

  function revealInView() {
    revealTicking = false;
    if (document.documentElement.dataset.motion === "lite") return;
    document.querySelectorAll("[data-reveal]:not(.is-revealed)").forEach((target) => {
      if (target.getBoundingClientRect().top < window.innerHeight * 0.92) {
        target.classList.add("is-revealed");
        if (revealObserver) revealObserver.unobserve(target);
      }
    });
  }

  function isLiteRequested(motionQuery) {
    return Boolean(
      (motionQuery && motionQuery.matches) ||
      new URLSearchParams(window.location.search).has("lite") ||
      (navigator.connection && navigator.connection.saveData)
    );
  }

  function resetReveals() {
    document.documentElement.classList.remove("motion-ready");
    if (revealObserver) {
      revealObserver.disconnect();
      revealObserver = null;
    }
    document.querySelectorAll("[data-reveal]").forEach((target) => {
      target.classList.remove("is-revealed");
    });
  }

  function syncReveals() {
    const root = document.documentElement;
    const motionQuery = window.matchMedia
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    if (isLiteRequested(motionQuery)) {
      root.dataset.motion = "lite";
      resetReveals();
      return;
    }

    root.dataset.motion = "full";
    root.classList.add("motion-ready");
    if (!revealObserver && "IntersectionObserver" in window) {
      revealObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-revealed");
          revealObserver.unobserve(entry.target);
        });
      }, { threshold: 0.12 });
    }
    document.querySelectorAll("[data-reveal]").forEach((target) => {
      if (revealObserver) revealObserver.observe(target);
    });
    revealInView();
  }

  function initUIReveal() {
    const motionQuery = window.matchMedia
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    if (motionQuery) {
      const onMotionChange = () => syncReveals();
      if (motionQuery.addEventListener) motionQuery.addEventListener("change", onMotionChange);
      else if (motionQuery.addListener) motionQuery.addListener(onMotionChange);
    }

    window.addEventListener("scroll", () => {
      if (!revealTicking) {
        revealTicking = true;
        window.requestAnimationFrame(revealInView);
      }
    }, { passive: true });

    if ("MutationObserver" in window) {
      const observer = new MutationObserver(() => syncReveals());
      ["stationGrid", "reservoirList"].forEach((id) => {
        const host = document.getElementById(id);
        if (host) observer.observe(host, { childList: true });
      });
    }

    syncReveals();
  }

  /* ===========================================================================
     14. BOOT
     =========================================================================== */
  function init() {
    if (refs.footerYear) refs.footerYear.textContent = String(new Date().getFullYear());

    initUIReveal();
    updateClock();
    window.setInterval(updateClock, 30000);

    // Offline first paint: restore the last saved snapshot so the dashboard
    // never opens with blank cards when the device has no connection.
    if (!navigator.onLine) {
      const cache = readOfflineCache();
      if (cache) {
        const levels = applyCachedLevels(cache);
        const telemetry = applyCachedTelemetry(cache);
        const reservoirs = applyCachedReservoirs(cache);
        if (levels || telemetry || reservoirs) {
          state.offlineCacheUsed = true;
          state.offlineCacheSavedAt = cache.savedAt || null;
          state.dataReady = levels > 0 || telemetry > 0;
        }
      }
    }

    state.stations = buildStations();
    state.selectedId = state.stations[0]?.id || null;

    populateFilters();
    initMap();
    paintFxButtons();
    paintReservoirToggles();
    renderAll();
    updateOfflineBanner();
    bindEvents();
    scheduleAutoRefresh();
    scheduleReservoirRefresh();

    loadAllData();
    loadReservoirs();
  }

  window.LankaFlood = {
    config: CONFIG,
    stations: STATIONS,
    getState: () => state,
    getFxState: () => ({
      ...state.fx,
      rainMm: state.rainFxMm,
      rainSource: state.rainFxSource,
      rainCount: state.rainFxCount,
      rainRunning: Boolean(state.rainFxFrame),
      floodRunning: Boolean(state.floodFxFrame),
      reservoirRunning: Boolean(state.reservoirFxFrame),
      reducedMotion: prefersReducedMotion(),
    }),
    setFloodFx: (enabled) => setFloodFx(Boolean(enabled)),
    setRainFx: (enabled) => setRainFx(Boolean(enabled)),
    refresh: () => loadAllData({ manual: true }),
    selectStation: (id) => selectStation(id),
    setView: (threeD) => setViewMode(Boolean(threeD)),
    resetMap: resetMapView,
    getTrends: () => Object.fromEntries(state.trends),
    getOfflineMode: () => ({
      used: state.offlineCacheUsed,
      savedAt: state.offlineCacheSavedAt,
      online: navigator.onLine,
      bannerVisible: Boolean(refs.offlineBanner && !refs.offlineBanner.hidden),
    }),
    getReservoirs: () => state.reservoirs,
    refreshReservoirs: () => loadReservoirs(),
    focusReservoir: (id) => focusReservoir(id),
    setReservoirMarkers: (enabled) => setReservoirMarkers(Boolean(enabled)),
    setReservoirOnlyActive: (enabled) => setReservoirOnlyActive(Boolean(enabled)),
  };

  // Language changes are UI-only: re-render from data already in memory and
  // refresh any open popup in place. No fetch, no map flyTo, no zoom/center reset.
  window.addEventListener("lankaflood:languagechange", () => {
    if (!I18N) return;

    populateFilters();
    renderAll();
    renderReservoirs();
    paintFxButtons();
    paintReservoirToggles();
    updateLiveBadge();

    if (refs.floodFxBtn) {
      refs.floodFxBtn.title = state.fx.flood ? t("floodZonesTitle") : t("floodZonesTitleOff");
    }
    if (state.fx.rain) updateRainFx();
    else if (refs.rainFxBtn) refs.rainFxBtn.title = t("rainEffectTitleOff");
    if (state.basemapFallback) setBasemapBadge(t(MAP_BASEMAP.fallbackLabelKey));
    else setBasemapBadge(t(MAP_BASEMAP.labelKey));

    updateMapPopup();
    updateReservoirPopup();

    // Re-apply after dynamic markup is rebuilt so bilingual spans and RTL
    // isolation rules cover the new cards, popups and filter labels too.
    I18N.applyStaticTranslations();
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
