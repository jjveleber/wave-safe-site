import { M_TO_FT, state } from './state.js';

// --- Coordinate Utilities ---
export function decimalToDDM(val, isLat) {
  const abs = Math.abs(val);
  let deg = Math.floor(abs);
  let min = (abs - deg) * 60;
  if (min >= 59.9995) {
    deg += 1;
    min = 0;
  }
  const dir = isLat ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
  return { deg, min, dir };
}

export function ddmToDecimal(deg, min, dir) {
  const d = Math.max(0, Number(deg) || 0);
  const m = Math.max(0, Math.min(59.9999, Number(min) || 0));
  const sign = (dir === 'S' || dir === 'W') ? -1 : 1;
  return sign * (d + m / 60);
}

export function formatDDM(lat, lon) {
  const la = decimalToDDM(lat, true);
  const lo = decimalToDDM(lon, false);
  return `${la.deg}° ${la.min.toFixed(3)}' ${la.dir}, ${lo.deg}° ${lo.min.toFixed(3)}' ${lo.dir}`;
}

export function degToCompass(deg) {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const norm = ((deg % 360) + 360) % 360;
  return dirs[Math.round(norm / 22.5) % 16];
}

export function formatHeight(meters) {
  if (meters == null || isNaN(meters)) return '-';
  if (state.unit === 'ft') {
    return `${(meters * M_TO_FT).toFixed(1)} ft`;
  }
  return `${meters.toFixed(2)} m`;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function lerpAngleRad(current, target, alpha) {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

export function lerpAngle(a, b, t) {
  let diff = ((b - a + 540) % 360) - 180;
  return (a + diff * t + 360) % 360;
}
