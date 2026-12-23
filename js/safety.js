import { cam } from './cam.js';
import { getRoutePositionAtHour, routePositionAt, tripDurationHrs } from './forecast.js';
import { M_TO_FT, state } from './state.js';
import { aspectWeights, breakingDangerFt, sizeGateFt, wavelengthM } from './hull.js';
import { breakingWeight, partitionScore, waterAboardScore } from './vessel-score.js';

// v1 xy_to_color_array copied verbatim from wave_safe.py (git show v1-flask:wave_safe.py).
// Row = wave height in ft - 1, column = period in s - 1. 0 = GO, 1 = CAUTION, 2 = DANGER.
export const XY_TO_COLOR_ARRAY = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [2, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [2, 2, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [2, 2, 2, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
]

// Matrix level from total significant height (ft) and period (s).
// Out of range (marked for review in the spec): height < 0.5 ft uses row 0,
// height > 18.5 ft is DANGER, period < 0.5 s uses column 0, period past the
// last column uses the last column.
export function matrixLevel(hsFt, periodS) {
  if (hsFt > 18.5) return 2;
  const row = Math.max(0, Math.round(hsFt) - 1);
  const col = Math.min(XY_TO_COLOR_ARRAY[0].length - 1, Math.max(0, Math.round(periodS) - 1));
  return XY_TO_COLOR_ARRAY[Math.min(row, XY_TO_COLOR_ARRAY.length - 1)][col];
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Band of a score in [0, 2]: GO below 1, CAUTION below 2, DANGER at 2.
export function scoreToLevel(s) {
  return s >= 2 ? 'danger' : s >= 1 ? 'caution' : 'go';
}

// Matrix score: the matrix level, plus the position inside the band for the rounded period
// column. GO edge g = last GO row in ft + 0.5, DANGER edge d = first DANGER row in ft - 0.5.
// Every column runs GO, then CAUTION, then DANGER, with all three present.
export function matrixScore(hsFt, periodS) {
  const level = matrixLevel(hsFt, periodS);
  if (level === 2) return 2;
  const col = Math.min(XY_TO_COLOR_ARRAY[0].length - 1, Math.max(0, Math.round(periodS) - 1));
  const column = XY_TO_COLOR_ARRAY.map((row) => row[col]);
  const g = column.lastIndexOf(0) + 1 + 0.5;
  const d = column.indexOf(2) + 1 - 0.5;
  if (level === 0) return clamp(hsFt / g, 0, 0.99);
  return 1 + clamp((hsFt - g) / (d - g), 0, 0.99);
}

export function computeBreakingMetrics(cur) {
  if (cur.noData) {
    return { swellSteep: null, windSteep: null, maxSteep: 0, depthRatio: null, label: 'No data', cls: 'nodata', foamStrength: 0.2 };
  }
  // Deep-water wavelength: L = g * T^2 / (2 * PI) ≈ 1.5613 * T^2 (meters)
  // A missing or absent partition (null) contributes no steepness.
  const swellL = cur.swellP === null ? null : 1.5613 * Math.max(2.0, cur.swellP) * Math.max(2.0, cur.swellP);
  const windL = cur.windP === null ? null : 1.5613 * Math.max(1.5, cur.windP) * Math.max(1.5, cur.windP);
  const swellSteep = swellL === null ? null : cur.swellH / swellL;
  const windSteep = windL === null ? null : cur.windH / windL;
  const maxSteep = Math.max(swellSteep ?? 0, windSteep ?? 0);

  let depthRatio = null;
  if (state.waterDepthM !== null && state.waterDepthM > 0.2) {
    depthRatio = cur.hs / state.waterDepthM;
  }

  // Determine breaking regime & 3D foam strength (0..1.4)
  let label = 'Smooth';
  let cls = '';
  let foamStrength = 0.2;

  if ((depthRatio !== null && depthRatio >= 0.78) || maxSteep >= 0.065) {
    label = 'Breaking';
    cls = 'breaking';
    foamStrength = 1.35;
  } else if ((depthRatio !== null && depthRatio >= 0.55) || maxSteep >= 0.04) {
    label = 'Active Whitecaps';
    cls = 'active';
    foamStrength = 0.95;
  } else if (maxSteep >= 0.025 || (depthRatio !== null && depthRatio >= 0.35)) {
    label = 'Light Whitecaps';
    cls = 'light';
    foamStrength = 0.62;
  }

  return { swellSteep, windSteep, maxSteep, depthRatio, label, cls, foamStrength };
}

const NODATA_SAFETY = { level: 'nodata', label: 'NO DATA', score: null, h10M: null, hmaxM: null, summary: 'No forecast data for this hour' };

// Reference sea direction (deg FROM) used to define headings.
function referenceSeaDeg(cur) {
  return (state.alignTo === 'wind' ? cur.windD : cur.swellD) ?? cur.dir;
}

// Boat heading (deg, 0=N) for a named aspect into the reference sea. Pure: 'free' has no
// defined heading, so the caller must pass the boat's actual heading instead.
export function headingForAspect(cur, aspect) {
  const ref = referenceSeaDeg(cur);
  const off = { bow: 0, stern: 180, port: 90, stbd: -90 }[aspect];
  return off === undefined ? null : (((ref + off) % 360) + 360) % 360;
}

// Boat yaw (scene radians) to heading in degrees.
export function yawToHeadingDeg(yaw) {
  return (((180 - (yaw * 180) / Math.PI) % 360) + 360) % 360;
}

const ALL_ASPECTS = ['bow', 'beam', 'stern'];

// Relative wave angle (deg) of a sea coming FROM dirDeg to a boat heading hdgDeg:
// 0 = head sea, 90 = beam, 180 = following.
function relAngleDeg(dirDeg, hdgDeg) {
  return Math.abs((((dirDeg - hdgDeg) + 540) % 360) - 180);
}

function aspectsAt(dirDeg, hdgDeg) {
  const w = aspectWeights(relAngleDeg(dirDeg, hdgDeg));
  return ALL_ASPECTS.filter((a) => w[a]);
}

// Heading-free verdict: each partition at its worst aspect, water aboard at its worst aspect,
// plus the matrix and the floors. Reads no view or aspect state.
export function computeWorstCaseSafety(cur, bm) {
  if (cur.noData) return NODATA_SAFETY;
  return vesselSafety(cur, bm, () => ALL_ASPECTS);
}

// Point-mode level for forecast time t (fractional index into rows): the worse of the
// heading-free worst case over the actual rows floor(t) and ceil(t), never the time-interpolated
// state, so it is never below either neighbouring hour (same principle as routeHourSafety).
// A missing or no-data row gives no data. Readouts stay interpolated; only the level uses this.
export function pointHourSafety(rows, t) {
  if (!rows || !rows.length) return NODATA_SAFETY;
  const c = Math.max(0, Math.min(rows.length - 1, t));
  const hours = Math.floor(c) === c ? [c] : [Math.floor(c), Math.ceil(c)];
  let worst = null;
  for (const h of hours) {
    const row = rows[h];
    if (!row || row.noData) return NODATA_SAFETY;
    const r = computeWorstCaseSafety(row, computeBreakingMetrics(row));
    if (!worst || r.score > worst.score) worst = r;
  }
  return worst;
}

// Per-heading verdict for an explicit boat heading in degrees (0=N). Each partition is judged
// at its own relative angle (swellD or windD, else dir); water aboard uses cur.dir.
export function computeVesselSafetyAtHeading(cur, bm, hdgDeg) {
  if (cur.noData) return NODATA_SAFETY;
  return vesselSafety(cur, bm, (dirDeg) => aspectsAt(dirDeg, hdgDeg));
}

// Score = max(matrix score, boat-relative checks, floors), clamped to [0, 2]. aspectsFor(dirDeg)
// gives the aspects a sea from dirDeg counts as. Reasons: the matrix line first, then each check
// or floor scoring strictly above the matrix score, highest first.
function vesselSafety(cur, bm, aspectsFor) {
  const hsFt = cur.hs * M_TO_FT;
  const h10M = cur.hs * 1.27;
  const hmaxM = cur.hs * 1.86;
  const h10Ft = h10M * M_TO_FT;
  const lenFt = state.boatLengthFt;
  const boat = { lenFt, beamFt: state.boatBeamFt, depthM: state.waterDepthM !== null && state.waterDepthM > 0.2 ? state.waterDepthM : null };
  const gate = sizeGateFt(lenFt);

  const matrix = matrixScore(hsFt, cur.period);
  const checks = [];
  const flag = (score, reason) => checks.push({ score, reason });

  // Per partition: thrown around and breaking at its worst counted aspect. A missing partition
  // (null height or period) is skipped. The breaking weight passed to water aboard is scaled by how
  // far past the gate the partition is, so chop under the gate adds nothing.
  let bw = 0;
  const parts = [[cur.swellH, cur.swellP, cur.swellD], [cur.windH, cur.windP, cur.windD]];
  for (const [hM, periodS, d] of parts) {
    if (hM === null || hM === undefined || periodS === null || periodS === undefined || !(hM > 0)) continue;
    let best = null;
    for (const a of aspectsFor(d ?? cur.dir)) {
      const r = partitionScore({ hM, periodS }, a, boat);
      if (!best || r.score > best.score) best = r;
    }
    if (best && best.score > 0) flag(best.score, best.reason);
    const over = Math.min(1, Math.max(0, (hM * M_TO_FT - gate) / (breakingDangerFt(lenFt) - gate)));
    bw = Math.max(bw, breakingWeight(hM / wavelengthM(periodS, boat.depthM)) * over);
  }

  // Water aboard: total height, against the freeboard of the aspect the total sea meets.
  let water = null;
  for (const a of aspectsFor(cur.dir)) {
    const r = waterAboardScore({ hsM: cur.hs, periodS: cur.period, bw }, a, boat);
    if (!water || r.score > water.score) water = r;
  }
  if (water) flag(water.score, water.reason);

  // Absolute floors: can only raise the score.
  if (bm.depthRatio !== null && bm.depthRatio >= 0.78 && hsFt > gate) {
    flag(2, `Breaking shoals (Hs/d ${bm.depthRatio.toFixed(2)})`);
  }
  if (hsFt >= lenFt * 0.45 || h10Ft >= lenFt * 0.65) {
    flag(2, `Seas oversized for ${lenFt.toFixed(0)}' hull`);
  }
  if (hsFt >= 18.0) {
    flag(2, 'Hazardous seas ≥ 18 ft');
  } else if (hsFt >= 10.0) {
    flag(1, 'SCA seas ≥ 10 ft');
  }
  if (hsFt >= lenFt * 0.25) {
    flag(1, `Elevated seas for ${lenFt.toFixed(0)}' hull`);
  }

  const score = Math.min(2, Math.max(matrix, ...checks.map((c) => c.score)));
  const level = scoreToLevel(score);
  const reasons = [`Matrix ${scoreToLevel(matrix).toUpperCase()} (${hsFt.toFixed(1)} ft @ ${cur.period.toFixed(1)} s)`];
  for (const c of [...checks].sort((x, y) => y.score - x.score)) if (c.score > matrix) reasons.push(c.reason);

  return {
    level,
    label: level.toUpperCase(),
    score,
    h10M,
    hmaxM,
    reasons,
    summary: reasons.slice(0, 3).join(' • ')
  };
}

// Level for forecast time t (the one per-hour route function shared by the trip verdict, the
// "Now" badge and the safety strip). Computed only from actual hourly rows, never from the
// time-interpolated or space-blended state: the worst of {waypoint A row, waypoint B row of the
// current leg} x {floor(t) row, ceil(t) row}, each with the current leg bearing (and at a turn
// also the adjacent leg's bearing). A waypoint is skipped only when the boat sits exactly at the
// other end of the leg. Any needed row that is missing or no data makes the level no data.
// This is deliberately more conservative than "at the interpolated position" (a leg takes the
// worse of its two end waypoints), and it makes the level piecewise constant: it can change only
// at whole hours, waypoint arrival times, and the start, so the trip verdict can check it
// exhaustively. Readouts (Hs, period, 3D sea) stay interpolated; only levels use this.
// Returns the worst per-heading result plus { rp, legIndex of the worst heading }, or
// NODATA_SAFETY plus { rp }. Null without a route.
export function routeHourSafety(route, totalNm, speedKts, startHour, t) {
  const rp = routePositionAt(route, totalNm, speedKts, startHour, t);
  if (!rp) return null;
  const bearings = [{ brg: rp.bearing, leg: rp.legIndex }];
  if (rp.segT >= 1 - 1e-9 && rp.legIndex + 2 < route.length) bearings.push({ brg: route[rp.legIndex + 2].legBearing, leg: rp.legIndex + 1 });
  if (rp.segT <= 1e-9 && rp.legIndex > 0) bearings.push({ brg: rp.a.legBearing, leg: rp.legIndex - 1 });
  const wps = [];
  if (rp.segT < 1) wps.push(rp.a);
  if (rp.segT > 0) wps.push(rp.b);
  const hours = Math.floor(t) === t ? [t] : [Math.floor(t), Math.ceil(t)];
  let worst = null;
  for (const w of wps) {
    for (const h of hours) {
      const row = w.hourly ? w.hourly[h] : undefined;
      if (!row || row.noData) return { ...NODATA_SAFETY, rp };
      const bm = computeBreakingMetrics(row);
      for (const { brg, leg } of bearings) {
        const r = computeVesselSafetyAtHeading(row, bm, brg);
        if (!worst || r.score > worst.score) worst = { ...r, legIndex: leg };
      }
    }
  }
  return { ...worst, rp };
}

// Trip verdict: worst routeHourSafety over the trip, which runs from startHour for the route
// duration, cut off at the last forecast hour (cutOff true, endHour is where it stops).
// routeHourSafety is piecewise constant between breakpoints (start, end, whole forecast hours,
// waypoint arrivals), so evaluating every breakpoint and the midpoint of every interval between
// consecutive breakpoints is exhaustive.
// Withheld (level 'nodata', no GO/CAUTION/DANGER) when any waypoint has no data, naming them
// in `missing`, or when any sampled time of the trip has no data (`missing` stays empty).
export function computeTripVerdict(route, totalNm, speedKts, startHour) {
  const missing = route.map((p, i) => (p.hourly ? 0 : i + 1)).filter(Boolean);
  const spanLast = Math.max(0, ...route.map(p => (p.hourly ? p.hourly.length - 1 : 0)));
  const start = Math.max(0, Math.min(startHour, spanLast));
  const wantEnd = start + tripDurationHrs(totalNm, speedKts);
  const end = Math.min(wantEnd, spanLast);
  const base = { withheld: true, missing, cutOff: wantEnd > spanLast, startHour: start, endHour: end,
    level: 'nodata', score: null, worstHour: null, legIndex: null, reasons: [] };
  if (missing.length) {
    return { ...base, label: `No verdict: WP ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no data`,
      summary: 'No verdict for the trip' };
  }
  const bp = new Set([start, end]);
  for (let h = Math.floor(start) + 1; h < end; h++) bp.add(h);
  // Arrival times use the same (floored) duration as routePositionAt, not distance / speed.
  const dur = tripDurationHrs(totalNm, speedKts);
  for (const w of route) {
    const t = start + (w.cumNm / totalNm) * dur;
    if (t > start && t < end) bp.add(t);
  }
  const sorted = [...bp].sort((x, y) => x - y);
  const set = new Set(sorted);
  for (let i = 0; i + 1 < sorted.length; i++) set.add((sorted[i] + sorted[i + 1]) / 2);
  const times = [...set].sort((x, y) => x - y);

  let worst = null;
  for (const t of times) {
    const r = routeHourSafety(route, totalNm, speedKts, start, t);
    if (!r) return { ...base, label: 'No verdict: no route', summary: 'No verdict for the trip' };
    if (r.level === 'nodata') {
      return { ...base, label: 'No verdict: no data for part of the trip', summary: 'No verdict for the trip' };
    }
    if (!worst || r.score > worst.r.score) {
      worst = { r, t, legIndex: r.rp.legIndex };
    }
  }
  return { ...base, withheld: false, level: worst.r.level, label: worst.r.label, score: worst.r.score, worstHour: worst.t,
    legIndex: worst.r.legIndex, reasons: worst.r.reasons, summary: worst.r.summary };
}

export function getBoatYawForAspect(cur) {
  if (state.route.length >= 2 && state.followRouteHeading) {
    const rp = getRoutePositionAtHour(state.hourFloat);
    if (rp) return Math.PI - (rp.bearing * Math.PI) / 180;
  }
  if (!cur || cur.noData) return cam.theta + state.boatHeadingOffset;
  // Align to primary swell or wind-wave FROM direction (0=N, 90=E, 180=S, 270=W)
  const refDeg = (state.alignTo === 'wind' ? cur.windD : cur.swellD) ?? cur.dir;
  const headSeaYaw = Math.PI - (refDeg * Math.PI) / 180;
  if (state.seaAspect === 'bow')   return headSeaYaw;
  if (state.seaAspect === 'stern') return headSeaYaw + Math.PI;
  if (state.seaAspect === 'port')  return headSeaYaw - Math.PI / 2;
  if (state.seaAspect === 'stbd')  return headSeaYaw + Math.PI / 2;
  return cam.theta + state.boatHeadingOffset;
}
