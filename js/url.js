// Pure URL helpers (no DOM): shareable ?lat&lon / ?route= query and v1 path redirects.

function num(s) {
  if (typeof s !== 'string' || s.trim() === '') return NaN;
  return Number(s);
}

function validPoint(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

// Most waypoints a route may have. A longer ?route= is invalid (never truncated: a verdict
// for part of the trip would read as one for all of it).
export const MAX_ROUTE_POINTS = 50;

// Returns { route: [{lat, lon}, ...] } or { lat, lon } or null. Route wins over lat/lon.
// A present but invalid route is ignored in favor of a valid lat/lon, else null.
export function parseSearch(search) {
  const q = new URLSearchParams(search || '');
  const rawRoute = q.get('route');
  if (rawRoute !== null) {
    const pts = rawRoute.split(';').map(s => {
      const parts = s.split(',');
      if (parts.length !== 2) return null;
      const lat = num(parts[0]);
      const lon = num(parts[1]);
      return validPoint(lat, lon) ? { lat, lon } : null;
    });
    if (pts.length >= 2 && pts.length <= MAX_ROUTE_POINTS && pts.every(Boolean)) return { route: pts };
  }
  const lat = num(q.get('lat'));
  const lon = num(q.get('lon'));
  if (validPoint(lat, lon)) return { lat, lon };
  return null;
}

export const NWPS_DEFAULT = 'https://wave-safe-api.jeremyveleber.com/nwps';

// NWPS CG1 grid boxes the proxy serves (SEW, PQR). Must equal OFFICES in worker/src/nwps.js;
// a Worker test checks this. Points outside them skip the proxy call.
export const NWPS_BOXES = [
  { s: 46.10, n: 49.19, w: -125.99, e: -122.00 },
  { s: 43.50, n: 47.15, w: -126.28, e: -123.30 }
];

export function nwpsCovers(lat, lon) {
  return NWPS_BOXES.some(b => lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e);
}

// NWPS proxy endpoint. ?nwps=<base> points it at a local proxy, honoured only when the page itself
// runs locally, so a shared link cannot feed the site another server's wave data.
export function nwpsProxyUrl(search, hostname) {
  const base = new URLSearchParams(search || '').get('nwps');
  const local = hostname === 'localhost' || hostname === '127.0.0.1';
  return base && local ? `${base}/nwps` : NWPS_DEFAULT;
}

const f4 = n => n.toFixed(4);

export function buildPointSearch(lat, lon) {
  return `?lat=${f4(lat)}&lon=${f4(lon)}`;
}

export function buildRouteSearch(points) {
  return '?route=' + points.map(p => `${f4(p.lat)},${f4(p.lon)}`).join(';');
}

// v1 path "/<lat>/<lon>" (optional trailing slash) -> {lat, lon} or null.
export function parseLegacyPath(pathname) {
  const m = /^\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/?$/.exec(pathname || '');
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return validPoint(lat, lon) ? { lat, lon } : null;
}

// Where 404.html sends a visitor: legacy point link or the home page.
export function redirectTarget(pathname) {
  const p = parseLegacyPath(pathname);
  return p ? `/?lat=${p.lat}&lon=${p.lon}` : '/';
}

// Replace the address bar query without adding a history entry.
export function replaceSearch(search) {
  if (typeof history === 'undefined' || location.search === search) return;
  history.replaceState(null, '', location.pathname + search + location.hash);
}
