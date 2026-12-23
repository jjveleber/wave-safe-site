import { el } from './dom.js';
import { dayBoundaries, getInterpolatedState, viewWindow } from './forecast.js';
import { scoreColor } from './color.js';
import { computeBreakingMetrics, computeWorstCaseSafety, routeHourSafety } from './safety.js';
import { state } from './state.js';

// --- 7-Day / Today SVG Sparkline Chart, safety strip and day markers ---

/** Hour-index range the timeline currently shows (state.timeRange). */
export function currentWindow() {
  return viewWindow(state.hourly, state.timeRange);
}

// Chart y-scale: the biggest Hs or swell inside the window, plus headroom.
function chartMaxH(rows, win) {
  let maxH = 0.5;
  for (let i = win.start; i <= win.end && i < rows.length; i++) {
    const r = rows[i];
    if (r.hs !== null && r.hs > maxH) maxH = r.hs;
    if (r.swellH !== null && r.swellH > maxH) maxH = r.swellH;
  }
  return maxH * 1.15;
}

// Tick marks: each local midnight for the week, every 3 hours (labelled by local clock) for today.
function windowTicks(rows, win) {
  const days = dayBoundaries(rows).filter(d => d.index >= win.start && d.index <= win.end);
  if (state.timeRange !== 'today') return days;
  const ticks = [];
  for (let i = win.start; i < win.end && i < rows.length; i++) {
    const h = parseInt((rows[i].time || '').slice(11, 13), 10);
    if (!Number.isFinite(h) || h % 3 !== 0) continue;
    const day = days.find(d => d.index === i);
    ticks.push({ index: i, label: day ? day.label : `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}` });
  }
  return ticks;
}
export function updateTimelineSafetyGradient() {
  if (!el.timeSlider && !el.safetyStrip) return;
  if (state.sourceMode === 'error' || state.sourceMode === 'loading') {
    if (el.safetyStrip) el.safetyStrip.style.background = '';
    if (el.timeSlider) el.timeSlider.style.backgroundImage = '';
    return;
  }
  const samples = state.hourly.length;
  if (samples < 2) {
    if (el.safetyStrip) el.safetyStrip.style.background = '';
    if (el.timeSlider) el.timeSlider.style.backgroundImage = '';
    return;
  }
  const routeMode = state.route.length >= 2 && state.routeTotalNm > 0.001;
  const win = currentWindow();
  const span = Math.max(1, win.end - win.start);
  const stops = [];
  for (let i = win.start; i <= win.end && i < samples; i++) {
    const pct = (((i - win.start) / span) * 100).toFixed(2);
    // Route mode uses the same per-hour function as the Now badge and trip verdict (leg bearing);
    // a single point uses the heading-free worst case.
    const sf = routeMode
      ? routeHourSafety(state.route, state.routeTotalNm, state.boatSpeedKts, state.routeStartHour, i)
      : (() => { const s = getInterpolatedState(i); return s.noData ? { level: 'nodata' } : computeWorstCaseSafety(s, computeBreakingMetrics(s)); })();
    if (sf.level === 'nodata' || typeof sf.score !== 'number') { stops.push(`#475569 ${pct}%`); continue; }
    stops.push(`${scoreColor(sf.score)} ${pct}%`);
  }
  const grad = `linear-gradient(to right, ${stops.join(', ')})`;
  if (el.safetyStrip) el.safetyStrip.style.background = grad;
  if (el.timeSlider) el.timeSlider.style.backgroundImage = grad;
}

export function renderChart() {
  const rows = state.hourly;
  if (state.sourceMode === 'error' || !rows.length) {
    el.chartSvg.innerHTML = '';
    el.dayTicks.innerHTML = '';
    return;
  }
  const win = currentWindow();
  const span = Math.max(1, win.end - win.start);
  el.timeSlider.min = String(win.start);
  el.timeSlider.max = String(win.start + span);
  const W = 960;
  const H = 72;
  const padTop = 8;
  const padBot = 6;
  const plotH = H - padTop - padBot;

  const maxH = chartMaxH(rows, win);

  const xOf = (i) => ((i - win.start) / span) * W;
  const yOf = (v) => padTop + plotH - (Math.max(0, v) / maxH) * plotH;

  // Null values leave a gap in the line (new "M" after each gap).
  const makePath = (key) => {
    let pen = false;
    return rows.map((r, i) => {
      if (i < win.start || i > win.end) return '';
      if (r[key] === null) { pen = false; return ''; }
      const cmd = pen ? 'L' : 'M';
      pen = true;
      return `${cmd}${xOf(i).toFixed(1)},${yOf(r[key]).toFixed(1)}`;
    }).filter(Boolean).join(' ');
  };
  const hsPath = makePath('hs');
  const hsArea = hsPath ? `${hsPath} L${W},${H} L0,${H} Z` : '';
  const swellPath = makePath('swellH');
  const windPath = makePath('windH');

  const curX = xOf(state.hourFloat);
  const cur = getInterpolatedState(state.hourFloat);
  const curY = cur.noData ? H : yOf(cur.hs);

  // Markers: a line at each tick plus a short label under the slider.
  const days = windowTicks(rows, win);
  const dayLines = days.filter(d => d.index > win.start).map(d =>
    `<line x1="${xOf(d.index).toFixed(1)}" y1="0" x2="${xOf(d.index).toFixed(1)}" y2="${H}" stroke="rgba(147,180,204,0.3)" stroke-width="1" vector-effect="non-scaling-stroke" />`
  ).join('');
  el.dayTicks.innerHTML = days.map(d =>
    `<span style="left:${(((d.index - win.start) / span) * 100).toFixed(2)}%">${d.label}</span>`
  ).join('');

  el.chartSvg.innerHTML = `
    <defs>
      <linearGradient id="hsFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34" />
        <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02" />
      </linearGradient>
    </defs>
    <line x1="0" y1="${yOf(maxH * 0.5).toFixed(1)}" x2="${W}" y2="${yOf(maxH * 0.5).toFixed(1)}" stroke="rgba(147,180,204,0.14)" stroke-dasharray="4 6" />
    ${dayLines}
    <path d="${hsArea}" fill="url(#hsFill)" />
    <path d="${windPath}" fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-opacity="0.88" />
    <path d="${swellPath}" fill="none" stroke="#2dd4bf" stroke-width="2.0" stroke-opacity="0.92" />
    <path d="${hsPath}" fill="none" stroke="#38bdf8" stroke-width="2.6" />
    <line id="chart-cursor" x1="${curX.toFixed(1)}" y1="0" x2="${curX.toFixed(1)}" y2="${H}" stroke="#eaf4fc" stroke-width="1.6" stroke-dasharray="3 3" />
    <circle id="chart-dot" cx="${curX.toFixed(1)}" cy="${curY.toFixed(1)}" r="4.8" fill="#38bdf8" stroke="#eaf4fc" stroke-width="2" />
  `;
}

export function updateChartCursor() {
  const rows = state.hourly;
  if (!rows.length) return;
  const win = currentWindow();
  const maxH = chartMaxH(rows, win);
  const curX = ((state.hourFloat - win.start) / Math.max(1, win.end - win.start)) * 960;
  const cur = getInterpolatedState(state.hourFloat);
  const curY = cur.noData ? 72 : 8 + (72 - 14) - (Math.max(0, cur.hs) / maxH) * (72 - 14);
  const cursor = document.getElementById('chart-cursor');
  const dot = document.getElementById('chart-dot');
  if (cursor) {
    cursor.setAttribute('x1', curX.toFixed(1));
    cursor.setAttribute('x2', curX.toFixed(1));
  }
  if (dot) {
    dot.setAttribute('cx', curX.toFixed(1));
    dot.setAttribute('cy', curY.toFixed(1));
  }
}
