import { el } from './dom.js';
import { dateAtIndex, dayLabel, formatDurationHrs, formatTimeAt, getInterpolatedState, getRoutePositionAtHour, peakForDay, tripDurationHrs } from './forecast.js';
import { scoreColor, scoreTextColor } from './color.js';
import { computeBreakingMetrics, computeTripVerdict, computeWorstCaseSafety, pointHourSafety, routeHourSafety, computeVesselSafetyAtHeading, yawToHeadingDeg, getBoatYawForAspect } from './safety.js';
import { buoyGroup, updateHeadingUI, updateShaderUniforms } from './scene.js';
import { state } from './state.js';
import { updateChartCursor } from './timeline.js';
import { ddmToDecimal, decimalToDDM, degToCompass, formatDDM, formatHeight, lerpAngleRad } from './util.js';

export function syncInputsFromState() {
  const la = decimalToDDM(state.lat, true);
  const lo = decimalToDDM(state.lon, false);
  el.latDeg.value = la.deg;
  el.latMin.value = la.min.toFixed(3);
  el.latDir.value = la.dir;
  el.lonDeg.value = lo.deg;
  el.lonMin.value = lo.min.toFixed(3);
  el.lonDir.value = lo.dir;
  updateCoordDisplays();
}

function updateCoordDisplays() {
  const ddm = formatDDM(state.lat, state.lon);
  el.locationSubtitle.textContent = ddm;
  const latLabel = `${Math.abs(state.lat).toFixed(4)}° ${state.lat >= 0 ? 'N' : 'S'}`;
  const lonLabel = `${Math.abs(state.lon).toFixed(4)}° ${state.lon >= 0 ? 'E' : 'W'}`;
  el.ddDisplay.textContent = `${latLabel}, ${lonLabel}`;
}

export function readCoordsFromInputs() {
  const lat = ddmToDecimal(el.latDeg.value, el.latMin.value, el.latDir.value);
  const lon = ddmToDecimal(el.lonDeg.value, el.lonMin.value, el.lonDir.value);
  state.lat = Math.max(-89.9, Math.min(89.9, lat));
  state.lon = Math.max(-179.9, Math.min(179.9, lon));
  updateCoordDisplays();
}
export function setStatus(mode, text, notice) {
  state.sourceMode = mode;
  el.statusDot.className = 'status-dot ' + mode;
  el.statusText.textContent = text;
  if (notice) {
    el.noticeBox.textContent = notice;
    el.noticeBox.classList.add('visible');
  } else {
    el.noticeBox.classList.remove('visible');
  }
}
// Trip verdict cache: recomputed only when something it depends on changes, not every frame.
let tripCache = { key: '', verdict: null };
function tripVerdict() {
  const sig = state.route.map(p => `${p.lat},${p.lon},${p.hourly ? p.hourly.length : 0}`).join(';');
  const key = [sig, state.routeStartHour, state.boatSpeedKts, state.routeTotalNm, state.boatLengthFt,
    state.boatBeamFt, state.routeDataVersion, state.alignTo, state.waterDepthM, state.modelName].join('|');
  if (tripCache.key !== key) {
    tripCache = { key, verdict: computeTripVerdict(state.route, state.routeTotalNm, state.boatSpeedKts, state.routeStartHour) };
  }
  return tripCache.verdict;
}

// Class gives the band (and the DANGER glow); inline colors come from the exact score. A null
// score (LOADING, NO DATA, withheld) clears them so the class colors show.
function setBadge(node, textNode, text, level, score = null) {
  textNode.textContent = text;
  node.className = node.className.replace(/\s*\b(caution|danger|nodata)\b/g, '') + (level === 'go' ? '' : ' ' + level);
  const has = typeof score === 'number';
  const c = has ? scoreColor(score) : '';
  node.style.background = has ? `color-mix(in srgb, ${c} 24%, transparent)` : '';
  node.style.borderColor = has ? `color-mix(in srgb, ${c} 60%, transparent)` : '';
  node.style.color = has ? scoreTextColor(score) : '';
}

export function updateReadouts() {
  const cur = getInterpolatedState(state.hourFloat);
  const hhmm = formatTimeAt(state.hourly, state.hourFloat);
  el.timeReadout.textContent = hhmm;
  el.panelHourLabel.textContent = hhmm;
  el.timeSlider.value = state.hourFloat.toFixed(2);

  el.kpiHs.textContent = formatHeight(cur.hs);
  const partMeta = (p, d) => (p === null || d === null) ? '' : `${p.toFixed(1)}s • ${Math.round(d)}° ${degToCompass(d)}`;
  el.kpiSwell.textContent = formatHeight(cur.swellH);
  el.kpiSwellMeta.textContent = partMeta(cur.swellP, cur.swellD);
  el.kpiWind.textContent = cur.windNone ? 'none' : formatHeight(cur.windH);
  el.kpiWindMeta.textContent = partMeta(cur.windP, cur.windD);
  el.kpiPeriod.textContent = cur.period === null ? '-' : `${cur.period.toFixed(1)} s`;
  el.kpiDir.textContent = cur.dir === null ? '-' : `From ${Math.round(cur.dir)}° (${degToCompass(cur.dir)})`;

  const isError = state.sourceMode === 'error';
  const isLoading = state.sourceMode === 'loading';
  el.noDataLabel.classList.toggle('visible', isError);
  el.safetyStrip.style.display = (isError || isLoading) ? 'none' : '';

  // Peak in view: the highest Hs on the day the slider is on, labelled with that day.
  const day = dateAtIndex(state.hourly, state.hourFloat);
  const dayText = dayLabel(day);
  const peak = (isError || !day) ? null : peakForDay(state.hourly, day);
  el.kpiPeakLabel.textContent = (!isError && dayText) ? `Peak in view, ${dayText}` : 'Peak in view';
  if (peak) {
    el.kpiPeak.textContent = formatHeight(peak.hs);
    el.kpiPeakTime.textContent = `@ ${peak.hour}`;
  } else {
    el.kpiPeak.textContent = '-';
    el.kpiPeakTime.textContent = '';
  }
  if (!isError && dayText) {
    el.timeDateTag.textContent = `${dayText} (${state.route.length >= 2 ? 'Route Trip' : state.timezone})`;
  }

  // Compass Rose (arrows show direction wave comes FROM pointing toward center)
  // Arrow for a null partition (missing or no wind sea) is hidden.
  el.arrowSwell.style.display = cur.swellD === null ? 'none' : '';
  el.arrowWind.style.display = cur.windD === null ? 'none' : '';
  if (cur.swellD !== null) el.arrowSwell.setAttribute('transform', `rotate(${cur.swellD.toFixed(1)} 50 50)`);
  if (cur.windD !== null) el.arrowWind.setAttribute('transform', `rotate(${cur.windD.toFixed(1)} 50 50)`);

  const bm = computeBreakingMetrics(cur);
  state.foamStrength = bm.foamStrength;
  el.steepWind.textContent = cur.windNone ? 'none' : (bm.windSteep === null ? '-' : bm.windSteep.toFixed(3));
  el.steepSwell.textContent = bm.swellSteep === null ? '-' : bm.swellSteep.toFixed(3);
  el.breakPill.textContent = bm.label;
  el.breakPill.className = 'break-pill' + (bm.cls ? ' ' + bm.cls : '');
  if (bm.depthRatio !== null) {
    el.depthRatioRow.style.display = 'flex';
    el.depthRatioVal.textContent = bm.depthRatio.toFixed(2);
    el.depthRatioVal.style.color = bm.depthRatio >= 0.78 ? '#fda4af' : bm.depthRatio >= 0.55 ? '#fcd34d' : '#7dd3fc';
  } else {
    el.depthRatioRow.style.display = 'none';
  }

  const routeMode = !isError && !isLoading && state.route.length >= 2 && state.routeTotalNm > 0.001;
  const safety = computeWorstCaseSafety(cur, bm);
  el.kpiH10.textContent = formatHeight(safety.h10M);
  el.kpiHmax.textContent = formatHeight(safety.hmaxM);
  el.hourBadge.style.display = routeMode ? '' : 'none';
  if (isLoading) {
    // A request is in flight: no verdict from the previous data or a half-loaded route.
    setBadge(el.safetyBadge, el.safetyBadgeText, 'LOADING', 'nodata');
    el.safetyReason.textContent = 'Loading forecast…';
    el.noticeBox.classList.remove('visible');
  } else if (routeMode) {
    // Headline = trip verdict (worst over the trip, heading = leg bearing). Next to it, the level
    // at the boat's position for the slider hour, also at the leg bearing.
    const trip = tripVerdict();
    const hourSafety = routeHourSafety(state.route, state.routeTotalNm, state.boatSpeedKts, state.routeStartHour, state.hourFloat);
    const durHrs = tripDurationHrs(state.routeTotalNm, state.boatSpeedKts);
    const phase = state.hourFloat < state.routeStartHour - 1e-6 ? ', before departure'
      : state.hourFloat > state.routeStartHour + durHrs + 1e-6 ? ', after arrival' : '';
    setBadge(el.safetyBadge, el.safetyBadgeText, trip.label, trip.level, trip.score);
    setBadge(el.hourBadge, el.hourBadgeText, `Now: ${hourSafety.label}${phase}`, hourSafety.level, hourSafety.score);
    if (trip.withheld) {
      el.safetyReason.textContent = hourSafety.level === 'nodata' ? 'No data at the boat for this hour' : hourSafety.summary;
    } else {
      const day = dayLabel(dateAtIndex(state.hourly, trip.worstHour));
      el.safetyReason.textContent = `Trip worst ${day} ${formatTimeAt(state.hourly, trip.worstHour)}, WP${trip.legIndex + 1} to WP${trip.legIndex + 2}: ${trip.summary}`;
    }
    if (trip.cutOff) {
      el.noticeBox.textContent = `Trip runs past the end of the forecast (verdict covers up to ${dayLabel(dateAtIndex(state.hourly, trip.endHour))} ${formatTimeAt(state.hourly, trip.endHour)})`;
      el.noticeBox.classList.add('visible');
    } else {
      el.noticeBox.classList.remove('visible');
    }
  } else {
    // Level from the actual rows either side of the slider hour (worse of the two), not the
    // interpolated readout state, so it never reads lower than both neighbouring hours.
    const level = isError ? safety : pointHourSafety(state.hourly, state.hourFloat);
    setBadge(el.safetyBadge, el.safetyBadgeText, level.label, level.level, level.score);
    el.safetyReason.textContent = level.summary;
    el.noticeBox.classList.remove('visible');
  }
  const sel = computeVesselSafetyAtHeading(cur, bm, yawToHeadingDeg(getBoatYawForAspect(cur)));
  el.safetyHeading.style.display = (isError || isLoading) ? 'none' : '';
  el.safetyHeading.textContent = `At selected heading: ${sel.label}`;
  el.safetyHeading.className = 'safety-heading' + (sel.level === 'go' ? '' : ' ' + sel.level);
  el.safetyHeading.style.color = typeof sel.score === 'number' ? scoreTextColor(sel.score) : '';

  if (buoyGroup && state.seaAspect !== 'free') {
    const targetYaw = getBoatYawForAspect(cur);
    buoyGroup.rotation.y = lerpAngleRad(buoyGroup.rotation.y, targetYaw, state.playing ? 0.12 : 0.35);
  }
  const rp = getRoutePositionAtHour(state.hourFloat);
  if (rp) {
    state.lat = rp.lat;
    state.lon = rp.lon;
    updateCoordDisplays();
    el.routeLegLbl.textContent = `WP${rp.legIndex + 1}→WP${rp.legIndex + 2} (${Math.round(rp.bearing)}°)`;
    el.routeProgLbl.textContent = `${Math.round(rp.frac * 100)}%`;
    el.routeDurLbl.textContent = formatDurationHrs(state.routeTotalNm / Math.max(1, state.boatSpeedKts));
  }
  updateHeadingUI(cur);

  updateChartCursor();
  updateShaderUniforms(cur);
}
