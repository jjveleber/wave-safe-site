// --- Constants & Default Location ---
export const DEFAULT_LAT = 48.4733274;
export const DEFAULT_LON = -124.7883924;
// Verified NDBC Station 46087: 48.493°N, 124.727°W (Neah Bay, 6 NM N of Cape Flattery, WA)
export const BUOY_46087_LAT = 48.493;
export const BUOY_46087_LON = -124.727;
export const M_TO_FT = 3.28084;

// App State
export const state = {
  lat: DEFAULT_LAT,
  lon: DEFAULT_LON,
  unit: 'ft',
  hourFloat: 0, // index (fractional) into state.hourly, the 7-day hourly span
  timeRange: 'week', // 'week' | 'today': span the timeline shows (see viewWindow)
  playing: false,
  speed: 1,
  showStick: true,
  wireframe: false,
  sourceMode: 'loading', // 'live' | 'error' | 'loading'
  modelName: 'ncep_gfswave016',
  timezone: 'Local',
  gridLat: null,
  gridLon: null,
  seaAspect: 'bow', // 'free' | 'bow' | 'stern' | 'port' | 'stbd'
  alignTo: 'swell', // 'swell' | 'wind'
  boatSpeedKts: 12.0,
  followRouteHeading: true,
  route: [], // [{ lat, lon, cumNm, legBearing, hourly: [rows] }]
  routeTotalNm: 0,
  routeDataVersion: 0, // bumped whenever route forecast data or chart rows are rebuilt (cache key)
  routeStartHour: 0, // hour index (into the 7-day span) the trip departs; set when a route is fetched
  mapMode: 'point', // 'point' | 'route'
  draftRoute: [], // [{ lat, lon }]
  boatHeadingOffset: 0.38,
  boatLengthFt: 26.0,
  boatBeamFt: 8.5,
  waterDepthM: null, // optional depth in meters for H/d nearshore breaking
  foamStrength: 0.45,
  hourly: [] // one row per forecast hour (7 days)
};
