import { el } from './dom.js';
import { buildRouteRows, computeRouteMeta, currentHourIndex, formatDurationHrs, isForecastEmpty, isNwpsAnswer, mergeWeather, overlayNwps, parseOpenMeteoHourly, routeDepartureHour } from './forecast.js';
import { renderRouteOnMap } from './map.js';
import { syncAspectButtonsDisabled } from './scene.js';
import { state } from './state.js';
import { renderChart, updateTimelineSafetyGradient } from './timeline.js';
import { buildPointSearch, buildRouteSearch, nwpsCovers, nwpsProxyUrl, replaceSearch } from './url.js';
import { readCoordsFromInputs, setStatus, updateReadouts } from './ui.js';

// NWS NWPS proxy (worker/ in this repo). Read once at load, because the page URL is rewritten later.
const NWPS_PROXY = nwpsProxyUrl(location.search, location.hostname);

// One request in flight at a time (point and route share it). A new fetch aborts
// the previous one; a superseded response is dropped without touching the UI.
let activeRequest = null;
function beginRequest() {
  if (activeRequest) activeRequest.abort();
  activeRequest = new AbortController();
  return activeRequest;
}

// fetch() plus the body read, with a per-attempt timeout linked to the shared request signal.
// The timer and listener stay alive until the body has been read, so a stalled body times
// out too. A timeout aborts only this attempt (the caller falls through to the next model);
// supersession aborts request.signal, which callers check separately. No AbortSignal.any/timeout
// (older browsers). Returns { res, body }; body is the parsed JSON, or null for a non-OK
// response without a JSON body.
async function fetchJsonWithTimeout(url, request, ms) {
  const attempt = new AbortController();
  const onAbort = () => attempt.abort();
  if (request.signal.aborted) attempt.abort();
  else request.signal.addEventListener('abort', onAbort);
  const timer = setTimeout(() => attempt.abort(), ms);
  try {
    const res = await fetch(url, { signal: attempt.signal });
    let body = null;
    try {
      body = await res.json();
    } catch (e) {
      if (res.ok) throw e; // an error body is optional, a good response needs one
    }
    return { res, body };
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', onAbort);
  }
}

// Seven days of hourly data from the location's today (timezone=auto), so no browser date
// is involved. The one place the date part of the request is built.
function dateParams() {
  return 'forecast_days=7';
}

// Error state: no verdict, no strip, flat sea labelled "No data". Never substitutes values.
function showNoData(text, tag) {
  setStatus('error', text, '');
  el.kpiModel.textContent = '-';
  el.kpiGrid.textContent = '-';
  state.timezone = 'Local';
  el.tzLabel.textContent = 'Local';
  el.timeDateTag.textContent = tag;
  renderChart();
  updateTimelineSafetyGradient();
  updateReadouts();
}

// Request in flight: badge LOADING, strip cleared, no verdict from the previous data.
function showLoading() {
  updateTimelineSafetyGradient();
  updateReadouts();
}

function httpError(res, body) {
  const reason = (body && body.reason) || '';
  return new Error(reason ? `HTTP ${res.status}, ${reason}` : `HTTP ${res.status}`);
}

// --- NOAA NCEP GFS Wave Fetch (via Open-Meteo Marine CORS API) ---
export async function fetchWavePrediction() {
  // A point request always leaves route mode (route rows are not point data).
  if (state.route.length) resetRoute();
  readCoordsFromInputs();
  replaceSearch(buildPointSearch(state.lat, state.lon));
  const request = beginRequest();
  setStatus('loading', 'Fetching NOAA GFS Wave…', '');
  showLoading();

  const preferredModel = (state.lat >= -15 && state.lat <= 52.5) ? 'ncep_gfswave016' : 'ncep_gfswave025';
  const modelsToTry = preferredModel === 'ncep_gfswave016'
    ? ['ncep_gfswave016', 'ncep_gfswave025']
    : ['ncep_gfswave025'];

  const hourlyVars = [
    'wave_height', 'wave_direction', 'wave_period',
    'wind_wave_height', 'wind_wave_direction', 'wind_wave_period',
    'swell_wave_height', 'swell_wave_direction', 'swell_wave_period'
  ].join(',');

  // NWPS answer for this point, fetched once alongside Open-Meteo. Points outside the proxy's grids
  // skip the call. Any failure (NOAA down, proxy unreachable or slow) resolves to null and the forecast stays GFS.
  const nwpsAnswer = !nwpsCovers(state.lat, state.lon) ? Promise.resolve(null) : fetchJsonWithTimeout(`${NWPS_PROXY}?lat=${state.lat.toFixed(4)}&lon=${state.lon.toFixed(4)}`, request, 8000)
    .then(({ res, body }) => {
      if (res.ok && isNwpsAnswer(body)) return body;
      if (res.status !== 404) console.warn(`NWPS proxy: unusable answer (HTTP ${res.status}), using GFS`);
      return null;
    })
    .catch(err => {
      if (!request.signal.aborted) console.warn('NWPS proxy unavailable, using GFS', err);
      return null;
    });

  let lastError = null;
  for (const model of modelsToTry) {
    try {
      const url = `https://marine-api.open-meteo.com/v1/marine?latitude=${state.lat.toFixed(5)}&longitude=${state.lon.toFixed(5)}&hourly=${hourlyVars}&models=${model}&timezone=auto&${dateParams()}&cell_selection=sea`;
      const { res, body: data } = await fetchJsonWithTimeout(url, request, 9000);

      if (!res.ok) throw httpError(res, data);
      if (request.signal.aborted) return;
      if (!data.hourly || !Array.isArray(data.hourly.wave_height)) {
        throw new Error('Missing hourly wave array');
      }

      // Overlay before the emptiness check, so a point where GFS is all null still gets NWPS.
      const rows = parseOpenMeteoHourly(data);
      const nwps = await nwpsAnswer;
      if (request.signal.aborted) return;
      const overlaid = nwps ? overlayNwps(rows, nwps, data.utc_offset_seconds || 0) > 0 : false;
      if (isForecastEmpty(rows)) {
        const anyWave = data.hourly.wave_height.some(v => v !== null && !isNaN(v));
        lastError = new Error(anyWave ? 'No forecast data for this point' : 'Selected point has no ocean wave grid data (may be inland).');
        continue;
      }

      state.modelName = model;
      state.gridLat = overlaid ? nwps.cell.lat : data.latitude;
      state.gridLon = overlaid ? nwps.cell.lon : data.longitude;
      state.timezone = data.timezone_abbreviation || data.timezone || 'UTC';

      state.hourly = rows;
      state.hourFloat = currentHourIndex(rows, data.utc_offset_seconds || 0, Date.now());
      const gfsRes = model === 'ncep_gfswave016' ? '0.16°' : '0.25°';
      const shortModel = overlaid ? `NWS NWPS + GFS ${gfsRes}` : `NOAA GFS Wave ${gfsRes}`;
      setStatus('live', `${shortModel} • Live`, '');
      el.kpiModel.textContent = shortModel;
      el.kpiGrid.textContent = `${state.gridLat.toFixed(2)}°, ${state.gridLon.toFixed(2)}°`;
      el.tzLabel.textContent = state.timezone;
      el.timeDateTag.textContent = state.timezone;
      renderChart();
      updateTimelineSafetyGradient();
      updateReadouts();
      fetchWeather(rows, request); // sky only; not awaited, failures leave the default sky
      return;
    } catch (err) {
      if (request.signal.aborted) return;
      lastError = err;
    }
  }
  if (request.signal.aborted) return;

  state.hourly = [];
  state.gridLat = null;
  state.gridLon = null;
  state.timezone = 'Local';
  el.tzLabel.textContent = 'Local';
  showNoData(`No data: ${lastError ? lastError.message : 'forecast unavailable'}`, 'No data');
}

// Cloud cover, day/night and visibility for the 3D sky, merged into the point rows by local time.
// Best effort: on any failure, or if newer data replaced these rows, nothing changes.
async function fetchWeather(rows, request) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${state.lat.toFixed(5)}&longitude=${state.lon.toFixed(5)}&hourly=cloud_cover,is_day,visibility&timezone=auto&${dateParams()}`;
  try {
    const { res, body } = await fetchJsonWithTimeout(url, request, 9000);
    if (!res.ok || request.signal.aborted || state.hourly !== rows) return;
    state.hourly = mergeWeather(rows, body);
    updateReadouts();
  } catch (e) {
    // keep the default sky
  }
}

// Keep the trip start inside the span (leaves 1.5 h after it); 0 when there is no span.
function clampRouteStart(start, spanLen) {
  return Math.max(0, Math.min(start, spanLen - 1.5));
}

// Rebuild state.hourly (the route-mode chart rows) and clamp the start to its span. Call after
// the route data arrives or the boat speed changes.
export function rebuildRouteRows() {
  state.routeDataVersion++;
  const span = Math.max(0, ...state.route.map(p => (p.hourly ? p.hourly.length : 0)));
  state.routeStartHour = clampRouteStart(state.routeStartHour, span);
  state.hourly = buildRouteRows(state.route, state.routeTotalNm, state.boatSpeedKts, state.routeStartHour);
}

// Re-apply a changed boat speed to the route-mode chart and strip.
export function refreshRoute() {
  if (state.route.length < 2 || state.sourceMode === 'error') return;
  rebuildRouteRows();
  renderChart();
  updateTimelineSafetyGradient();
}

export async function fetchRoutePredictions(rawPts) {
  const meta = computeRouteMeta(rawPts);
  state.route = meta.waypoints;
  replaceSearch(buildRouteSearch(state.route));
  state.routeTotalNm = meta.totalNm;
  state.routeStartHour = Math.max(0, Math.floor(state.hourFloat));
  state.hourFloat = state.routeStartHour;
  state.hourly = [];

  el.routeActiveInfo.style.display = 'flex';
  el.routeEmptyHint.style.display = 'none';
  el.routeDistLbl.textContent = `${state.routeTotalNm.toFixed(1)} NM`;
  el.routeDurLbl.textContent = formatDurationHrs(state.routeTotalNm / Math.max(1, state.boatSpeedKts));

  const request = beginRequest();
  setStatus('loading', `Loading route forecast (${state.route.length} pts)…`, '');
  syncAspectButtonsDisabled();
  renderChart();
  showLoading();

  const lats = state.route.map(p => p.lat.toFixed(4)).join(',');
  const lons = state.route.map(p => p.lon.toFixed(4)).join(',');
  const model = state.route.every(p => p.lat >= -15 && p.lat <= 52.5) ? 'ncep_gfswave016' : 'ncep_gfswave025';
  const hourlyVars = [
    'wave_height', 'wave_direction', 'wave_period',
    'wind_wave_height', 'wind_wave_direction', 'wind_wave_period',
    'swell_wave_height', 'swell_wave_direction', 'swell_wave_period'
  ].join(',');

  try {
    const url = `https://marine-api.open-meteo.com/v1/marine?latitude=${lats}&longitude=${lons}&hourly=${hourlyVars}&models=${model}&timezone=auto&${dateParams()}&cell_selection=sea`;
    const { res, body: json } = await fetchJsonWithTimeout(url, request, 11000);
    if (!res.ok) throw httpError(res, json);
    if (request.signal.aborted) return;
    const arr = Array.isArray(json) ? json : [json];

    arr.forEach((entry, idx) => {
      if (state.route[idx] && entry && entry.hourly && Array.isArray(entry.hourly.wave_height)) {
        const rows = parseOpenMeteoHourly(entry);
        state.route[idx].hourly = isForecastEmpty(rows) ? null : rows;
      }
    });
    // Depart no earlier than the current hour at the first waypoint with data (whose times
    // the chart rows use, see buildRouteRows).
    const firstIdx = state.route.findIndex(p => p.hourly);
    if (firstIdx >= 0) {
      state.routeStartHour = routeDepartureHour(state.hourFloat, state.route[firstIdx].hourly,
        (arr[firstIdx] && arr[firstIdx].utc_offset_seconds) || 0, Date.now());
    }
    // Chart rows follow the boat along the route (see buildRouteRows).
    rebuildRouteRows();
    state.hourFloat = state.routeStartHour;
    if (!state.hourly.length) {
      showNoData('No verdict: no waypoint has data', 'Route Trip');
    } else {
      // A waypoint without data no longer errors the whole route: the trip verdict is withheld
      // (named in the badge) and only hours with data get a current-hour level.
      const shortModel = model === 'ncep_gfswave016' ? 'NOAA GFS Wave 0.16°' : 'NOAA GFS Wave 0.25°';
      setStatus('live', `${shortModel} • Route Live`, '');
      el.kpiModel.textContent = shortModel;
      const first = arr.find(e => e && e.timezone_abbreviation);
      state.timezone = first ? first.timezone_abbreviation : 'LOCAL';
      el.tzLabel.textContent = state.timezone;
      el.timeDateTag.textContent = 'Route Trip';
    }
  } catch (err) {
    if (request.signal.aborted) return;
    state.route.forEach(p => { p.hourly = null; });
    state.hourly = [];
    state.routeStartHour = clampRouteStart(state.routeStartHour, 0);
    state.hourFloat = state.routeStartHour;
    showNoData(`No verdict: route fetch failed (${err.message})`, 'Route Trip');
  }

  syncAspectButtonsDisabled();
  renderChart();
  updateTimelineSafetyGradient();
  updateReadouts();
}

// Leave route mode: no route, no route chart rows (they are not point data).
function resetRoute() {
  state.route = [];
  state.hourly = [];
  renderChart();
  syncAspectButtonsDisabled();
  state.routeTotalNm = 0;
  state.draftRoute = [];
  el.routeActiveInfo.style.display = 'none';
  el.routeEmptyHint.style.display = 'block';
  renderRouteOnMap();
}

export function clearRoute() {
  resetRoute();
  updateReadouts();
}
