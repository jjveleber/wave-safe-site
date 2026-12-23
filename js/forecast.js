import { state } from './state.js';
import { lerp, lerpAngle } from './util.js';

function isNum(v) {
  return typeof v === 'number' && !isNaN(v);
}
// --- Route Geodesy & Spatial-Temporal Interpolation ---
function haversineNm(lat1, lon1, lat2, lon2) {
  const R = 3440.065; // Earth radius in nautical miles
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function initialBearingDeg(lat1, lon1, lat2, lon2) {
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const dλ = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function formatDurationHrs(hrs) {
  const totalMin = Math.max(1, Math.round(hrs * 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function computeRouteMeta(pts) {
  let cum = 0;
  const out = pts.map((p, i) => {
    let legBearing = 0;
    if (i > 0) {
      cum += haversineNm(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon);
      legBearing = initialBearingDeg(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon);
    }
    return {
      lat: p.lat,
      lon: p.lon,
      cumNm: cum,
      legBearing: i === 0 && pts.length > 1 ? initialBearingDeg(p.lat, p.lon, pts[1].lat, pts[1].lon) : legBearing,
      hourly: p.hourly || null
    };
  });
  return { waypoints: out, totalNm: cum };
}

/** Trip duration in hours for a route length and boat speed. */
export function tripDurationHrs(totalNm, speedKts) {
  return Math.max(0.05, totalNm / Math.max(1, speedKts));
}

/**
 * Boat position along a route at forecast hour hFloat (index into the hourly span).
 * Before departure the boat is held at the first waypoint, after arrival at the last
 * (frac is clamped to 0..1). Pure: everything it needs is passed in.
 */
export function routePositionAt(route, totalNm, speedKts, startHour, hFloat) {
  if (route.length < 2 || totalNm <= 0.001) return null;
  const durHrs = tripDurationHrs(totalNm, speedKts);
  const elapsed = hFloat - startHour;
  const frac = Math.max(0, Math.min(1, elapsed / durHrs));
  const distNm = frac * totalNm;

  let idx = 0;
  while (idx < route.length - 2 && route[idx + 1].cumNm < distNm) idx++;
  const a = route[idx];
  const b = route[idx + 1];
  const segLen = Math.max(0.0001, b.cumNm - a.cumNm);
  const segT = Math.max(0, Math.min(1, (distNm - a.cumNm) / segLen));

  return {
    lat: lerp(a.lat, b.lat, segT),
    lon: lerp(a.lon, b.lon, segT),
    bearing: b.legBearing,
    frac,
    legIndex: idx,
    segT,
    a,
    b
  };
}

export function getRoutePositionAtHour(hFloat) {
  return routePositionAt(state.route, state.routeTotalNm, state.boatSpeedKts, state.routeStartHour, hFloat);
}

const NO_DATA_STATE = {
  noData: true, hs: null, period: null, dir: null,
  swellH: null, swellP: null, swellD: null,
  windH: null, windP: null, windD: null, windNone: false
};

function lerpOrNull(x, y, t) {
  return (x === null || y === null) ? null : lerp(x, y, t);
}
function lerpAngleOrNull(x, y, t) {
  return (x === null || y === null) ? null : lerpAngle(x, y, t);
}

// Wind sea blend. "none" on one side is real data (zero height): fade the
// height to 0 and take period/direction from the side that has a wind sea.
function blendWind(a, b, t) {
  if (a.windNone && b.windNone) return { windH: null, windP: null, windD: null, windNone: true };
  if (a.windNone || b.windNone) {
    const w = a.windNone ? b : a;
    if (w.windH === null) return { windH: null, windP: null, windD: null, windNone: false };
    const k = a.windNone ? t : 1 - t;
    return { windH: w.windH * k, windP: w.windP, windD: w.windD, windNone: false };
  }
  return {
    windH: lerpOrNull(a.windH, b.windH, t),
    windP: lerpOrNull(a.windP, b.windP, t),
    windD: lerpAngleOrNull(a.windD, b.windD, t),
    windNone: false
  };
}

// Blend two states. Any null input (no data / missing partition) yields null.
function blendStates(a, b, t) {
  if (t <= 0) b = a;
  else if (t >= 1) a = b;
  if (!a || !b || a.noData || b.noData) return { ...NO_DATA_STATE };
  return {
    noData: false,
    hs: lerp(a.hs, b.hs, t),
    period: lerp(a.period, b.period, t),
    dir: lerpAngle(a.dir, b.dir, t),
    swellH: lerpOrNull(a.swellH, b.swellH, t),
    swellP: lerpOrNull(a.swellP, b.swellP, t),
    swellD: lerpAngleOrNull(a.swellD, b.swellD, t),
    ...blendWind(a, b, t)
  };
}

function interpolateHourlyRow(rows, hFloat) {
  if (!rows || !rows.length) return { ...NO_DATA_STATE };
  const last = rows.length - 1;
  const clamped = Math.max(0, Math.min(last, hFloat));
  const i0 = Math.floor(clamped);
  const i1 = Math.min(last, i0 + 1);
  return blendStates(rows[i0], rows[i1], clamped - i0);
}

/**
 * Parse an Open-Meteo marine response into one row per returned hour (7 days). No substitute
 * values are ever invented: null means "no data".
 *
 * Row shape: { time, noData, hs, period, dir, swellH, swellP, swellD,
 *              windH, windP, windD, windNone }
 * - noData: true (hour gets no verdict) when wave_height, wave_period or
 *   wave_direction is null, OR the swell partition is missing, OR the wind-wave
 *   partition is missing. A wind sea of "none" is not missing.
 * - Null hour (height/period/direction): all numeric fields are null, no
 *   carry-forward.
 * - Missing partition: that partition's H/P/D are all null (any null input
 *   makes it missing); the other fields keep their parsed values.
 * - Wind sea "none": height or period is 0 (whatever the other wind fields
 *   are). windH/P/D are null and windNone is true; noData stays false.
 */
export function parseOpenMeteoHourly(data) {
  const h = data.hourly;
  const rows = [];
  for (let i = 0; i < h.time.length; i++) {
    const time = h.time[i];
    const hs = h.wave_height[i];
    const period = h.wave_period[i];
    const dir = h.wave_direction[i];
    if (!isNum(hs) || !isNum(period) || !isNum(dir)) {
      rows.push({ time, ...NO_DATA_STATE });
      continue;
    }
    const sH = h.swell_wave_height[i];
    const sP = h.swell_wave_period[i];
    const sD = h.swell_wave_direction[i];
    const swellOk = isNum(sH) && isNum(sP) && isNum(sD);
    const wH = h.wind_wave_height[i];
    const wP = h.wind_wave_period[i];
    const wD = h.wind_wave_direction[i];
    const windOk = isNum(wH) && isNum(wP) && isNum(wD);
    const windNone = wH === 0 || wP === 0;
    const windUsable = windOk && !windNone;
    const windMissing = !windNone && !windOk;
    rows.push({
      time,
      noData: !swellOk || windMissing,
      hs,
      period,
      dir,
      swellH: swellOk ? sH : null,
      swellP: swellOk ? sP : null,
      swellD: swellOk ? sD : null,
      windH: windUsable ? wH : null,
      windP: windUsable ? wP : null,
      windD: windUsable ? wD : null,
      windNone
    });
  }
  return rows;
}

/**
 * Current date and hour at a location, from its UTC offset (seconds, as
 * returned by Open-Meteo) and a UTC epoch in ms. Independent of the browser zone.
 * Returns { date: 'YYYY-MM-DD', hour: 0..23.99 }.
 */
export function locationNow(utcOffsetSeconds, nowMs) {
  const d = new Date(nowMs + utcOffsetSeconds * 1000);
  return {
    date: d.toISOString().slice(0, 10),
    hour: d.getUTCHours() + d.getUTCMinutes() / 60
  };
}

/** True when there is no usable hour at all (no rows, or every row is no data). */
export function isForecastEmpty(rows) {
  return !rows || !rows.length || rows.every(r => r.noData);
}

/** True for a well-formed wave-safe-api answer: numeric cell position and an array of timed hours. */
export function isNwpsAnswer(body) {
  return !!body && !!body.cell && isNum(body.cell.lat) && isNum(body.cell.lon) &&
    Array.isArray(body.hours) && body.hours.every(h => !!h && typeof h.time === 'string');
}

/**
 * Overlay NWS NWPS hours (the wave-safe-api JSON) onto parsed rows, in place. Returns the number
 * of hours overlaid. NWPS UTC hours are keyed with Open-Meteo's utc_offset_seconds, because
 * timezone=auto labels the whole series with that one fixed offset, even across a DST change. An NWPS hour with a null Hs, Tp or direction leaves its row as it was, and
 * so does every row NWPS does not cover.
 * - hs, period, dir from NWPS (Tp, peak direction).
 * - Swell height min(NWPS swell, Hs); swell period/direction from the row when it has a swell
 *   period above 0, else NWPS Tp/direction.
 * - Wind sea sqrt(Hs^2 - swell^2) with NWPS Tp/direction; windNone when it is 0.
 */
export function overlayNwps(rows, nwps, utcOffsetSeconds) {
  const byLocal = new Map();
  for (const h of nwps.hours) {
    byLocal.set(new Date(Date.parse(h.time) + utcOffsetSeconds * 1000).toISOString().slice(0, 13) + ':00', h);
  }
  let n = 0;
  for (const r of rows) {
    const h = byLocal.get(r.time);
    if (!h || !isNum(h.hs) || !isNum(h.tp) || !isNum(h.dir)) continue;
    const swellH = Math.min(isNum(h.swellH) ? h.swellH : 0, h.hs);
    const windH = Math.sqrt(Math.max(0, h.hs * h.hs - swellH * swellH));
    const gfsSwell = r.swellP > 0;
    const wind = windH > 0;
    Object.assign(r, {
      noData: false, hs: h.hs, period: h.tp, dir: h.dir,
      swellH, swellP: gfsSwell ? r.swellP : h.tp, swellD: gfsSwell ? r.swellD : h.dir,
      windH: wind ? windH : null, windP: wind ? h.tp : null, windD: wind ? h.dir : null, windNone: !wind
    });
    n++;
  }
  return n;
}

/**
 * Sea state at the boat's position at forecast hour hFloat: { rp, state }, or null without a
 * route. The two waypoints of the current leg are blended in space (segT) and read at hFloat in
 * time. A waypoint without data never borrows values from another one, but is only needed
 * while the boat is actually on its side of the leg (at segT 0 only the leg start matters).
 * dataHour (default hFloat) is the forecast time read, so a position can be paired with another hour.
 */
export function routeStateAt(route, totalNm, speedKts, startHour, hFloat, dataHour = hFloat) {
  const rp = routePositionAt(route, totalNm, speedKts, startHour, hFloat);
  if (!rp) return null;
  const needA = rp.segT < 1;
  const needB = rp.segT > 0;
  if ((needA && !rp.a.hourly) || (needB && !rp.b.hourly)) return { rp, state: { ...NO_DATA_STATE } };
  // Hours past the end of a waypoint's series are no data, never a repeat of its last row.
  const past = (w) => dataHour > w.hourly.length - 1 + 1e-9;
  if ((needA && past(rp.a)) || (needB && past(rp.b))) return { rp, state: { ...NO_DATA_STATE } };
  const sa = needA ? interpolateHourlyRow(rp.a.hourly, dataHour) : null;
  const sb = needB ? interpolateHourlyRow(rp.b.hourly, dataHour) : null;
  return { rp, state: blendStates(sa || sb, sb || sa, rp.segT) };
}

/**
 * Chart rows for route mode: one row per forecast hour (times from the first waypoint with
 * data) holding the sea state at the boat's position at that hour. Outside the trip window the
 * position is held at the departure waypoint (before) and the arrival waypoint (after), so the
 * chart shows conditions at the start before departure and at the end after arrival. Hours
 * without data are no-data rows. Empty when no waypoint has any data.
 */
export function buildRouteRows(route, totalNm, speedKts, startHour) {
  const src = route.find(p => p.hourly && p.hourly.length);
  if (!src) return [];
  return src.hourly.map((r, i) => {
    const at = routeStateAt(route, totalNm, speedKts, startHour, i);
    return { time: r.time, ...(at ? at.state : { ...NO_DATA_STATE }) };
  });
}

/**
 * Copies Open-Meteo weather (hourly cloud_cover %, is_day 0/1, visibility m) onto forecast rows
 * with the same local time string, as cloud, isDay, visM. Missing values are null. Used only to
 * draw the sky; no safety logic reads them.
 */
export function mergeWeather(rows, weather) {
  const h = weather && weather.hourly;
  if (!h || !Array.isArray(h.time)) return rows;
  const at = new Map(h.time.map((t, i) => [t, i]));
  const val = (arr, i) => (arr && isNum(arr[i]) ? arr[i] : null);
  return rows.map(r => {
    const i = at.get(r.time);
    if (i === undefined) return r;
    return { ...r, cloud: val(h.cloud_cover, i), isDay: val(h.is_day, i), visM: val(h.visibility, i) };
  });
}

/** Weather at fractional index hFloat, each field linearly blended; null where either side lacks it. */
export function weatherAt(rows, hFloat) {
  const none = { cloud: null, day: null, visM: null };
  if (!rows || !rows.length) return none;
  const i = Math.max(0, Math.min(rows.length - 1, Math.floor(hFloat)));
  const j = Math.min(rows.length - 1, i + 1);
  const t = Math.max(0, Math.min(1, hFloat - i));
  const mix = (a, b) => (isNum(a) && isNum(b) ? a + (b - a) * t : null);
  return {
    cloud: mix(rows[i].cloud, rows[j].cloud),
    day: mix(rows[i].isDay, rows[j].isDay),
    visM: mix(rows[i].visM, rows[j].visM)
  };
}

export function getInterpolatedState(hFloat) {
  if (state.sourceMode === 'error') return { ...NO_DATA_STATE };
  const at = routeStateAt(state.route, state.routeTotalNm, state.boatSpeedKts, state.routeStartHour, hFloat);
  if (at) return at.state;
  return interpolateHourlyRow(state.hourly, hFloat);
}

// --- Timeline helpers. hFloat is an index (fractional) into the hourly rows, whose
// time strings are local to the forecast location. Nothing here reads the browser clock.

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 'YYYY-MM-DD' to 'Mon 22' (weekday and day of month). Empty string if malformed. */
export function dayLabel(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return '';
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (isNaN(d.getTime())) return '';
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}`;
}

/** Local date ('YYYY-MM-DD') of the row nearest at or below hFloat, or '' when no rows. */
export function dateAtIndex(rows, hFloat) {
  if (!rows || !rows.length) return '';
  const i = Math.max(0, Math.min(rows.length - 1, Math.floor(hFloat)));
  return (rows[i].time || '').slice(0, 10);
}

/** Where each local day starts: [{ index, date, label }], first row included. */
export function dayBoundaries(rows) {
  const out = [];
  let prev = null;
  (rows || []).forEach((r, index) => {
    const date = (r.time || '').slice(0, 10);
    if (date && date !== prev) out.push({ index, date, label: dayLabel(date) });
    prev = date;
  });
  return out;
}

/**
 * Index range the timeline shows: 'week' is every row; 'today' is the first local day,
 * midnight to the next midnight (inclusive) so the chart ends on the day line.
 */
export function viewWindow(rows, range) {
  const last = Math.max(0, (rows || []).length - 1);
  if (range !== 'today') return { start: 0, end: last };
  const days = dayBoundaries(rows);
  return { start: 0, end: days.length > 1 ? days[1].index : last };
}

/** Highest Hs within one local day: { index, hs, hour: 'HH:00' }, or null when the day has no Hs. */
export function peakForDay(rows, date) {
  let best = null;
  (rows || []).forEach((r, index) => {
    if ((r.time || '').slice(0, 10) !== date || r.hs === null || r.hs === undefined) return;
    if (!best || r.hs > best.hs) best = { index, hs: r.hs, hour: clock12(parseInt(r.time.slice(11, 13), 10) * 60) };
  });
  return best;
}

/** 12-hour clock text for minutes after local midnight: 0 -> '12:00 AM', 930 -> '3:30 PM'. */
export function clock12(totalMin) {
  const m = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Local hour of day (0..24, fractional) at index hFloat, from the row's time string. */
export function hourOfDayAt(rows, hFloat) {
  if (!rows || !rows.length) return ((hFloat % 24) + 24) % 24;
  const i = Math.max(0, Math.min(rows.length - 1, Math.floor(hFloat)));
  const hh = parseInt((rows[i].time || '').slice(11, 13), 10);
  const frac = Math.max(0, Math.min(1, hFloat - i));
  return (isNaN(hh) ? i % 24 : hh) + frac;
}

/** 'HH:MM' local time at index hFloat. */
export function formatTimeAt(rows, hFloat) {
  const totalMin = Math.round(hourOfDayAt(rows, hFloat) * 60) % 1440;
  return clock12(totalMin);
}

/**
 * Index of the row for the location's current hour. Before the first row gives 0,
 * after the last row gives the last index.
 */
export function currentHourIndex(rows, utcOffsetSeconds, nowMs) {
  if (!rows || !rows.length) return 0;
  const now = locationNow(utcOffsetSeconds, nowMs);
  const target = `${now.date}T${String(Math.floor(now.hour)).padStart(2, '0')}:00`;
  const idx = rows.findIndex(r => r.time === target);
  if (idx >= 0) return idx;
  return target < rows[0].time ? 0 : rows.length - 1;
}

/**
 * Departure hour (index) for a route whose forecast rows just arrived: the slider hour (floored)
 * or the location's current hour, whichever is later, so a shared link or a reload after an
 * error does not depart at the first row (00:00 local today).
 */
export function routeDepartureHour(hourFloat, rows, utcOffsetSeconds, nowMs) {
  return Math.max(Math.max(0, Math.floor(hourFloat)), currentHourIndex(rows, utcOffsetSeconds, nowMs));
}
