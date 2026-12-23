import { el } from './dom.js';
import { computeRouteMeta, formatDurationHrs } from './forecast.js';
import { BUOY_46087_LAT, BUOY_46087_LON, DEFAULT_LAT, DEFAULT_LON, state } from './state.js';
import { readCoordsFromInputs } from './ui.js';
import { MAX_ROUTE_POINTS } from './url.js';
import { formatDDM } from './util.js';

// --- Interactive Leaflet Map Picker (Keyless ArcGIS Tiles) ---
export let pickerMap = null;
export let pickerMarker = null;
export let satLayer = null;
export let streetLayer = null;
export let noaaChartWms = null;
export let noaaEcdisWms = null;
let routeLayerGroup = null;
export let draftLat = DEFAULT_LAT;
export let draftLon = DEFAULT_LON;

export function updateMapPreview(lat, lon) {
  draftLat = lat;
  draftLon = lon;
  const ddmStr = formatDDM(lat, lon);
  const ddStr = `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? 'E' : 'W'}`;
  el.mapCoordsPreview.firstChild.textContent = ddmStr + ' ';
  el.mapDdPreview.textContent = ddStr;
}

function initPickerMap() {
  if (pickerMap || typeof L === 'undefined') return;

  satLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { attribution: 'Tiles &copy; Esri', maxZoom: 18 }
  );
  streetLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}',
    { attribution: 'Esri, GEBCO, NOAA', maxZoom: 16 }
  );

  // Official NOAA Chart Display Service (traditional paper chart symbology:
  // depth contours, soundings, shoals, reefs, rocks, cables, TSS lanes, buoys & lights)
  noaaChartWms = L.tileLayer.wms(
    'https://gis.charttools.noaa.gov/arcgis/rest/services/MCS/NOAAChartDisplay/MapServer/exts/MaritimeChartService/WMSServer',
    {
      layers: '0,1,2,3',
      format: 'image/png',
      transparent: true,
      opacity: 0.58,
      version: '1.3.0',
      attribution: 'NOAA Office of Coast Survey (ENC)'
    }
  );

  // Official NOAA ENC Online (IHO S-52 ECDIS symbology)
  noaaEcdisWms = L.tileLayer.wms(
    'https://gis.charttools.noaa.gov/arcgis/rest/services/MCS/ENCOnline/MapServer/exts/MaritimeChartService/WMSServer',
    {
      layers: '0,1,2,3',
      format: 'image/png',
      transparent: true,
      opacity: 0.58,
      version: '1.3.0',
      attribution: 'NOAA Office of Coast Survey (ECDIS)'
    }
  );

  pickerMap = L.map('picker-map', {
    center: [state.lat, state.lon],
    zoom: 10,
    layers: [streetLayer, noaaChartWms]
  });

  // Reference marker for verified NDBC Station 46087
  const buoyMarker = L.circleMarker([BUOY_46087_LAT, BUOY_46087_LON], {
    radius: 6,
    fillColor: '#f59e0b',
    color: '#fef3c7',
    weight: 2,
    fillOpacity: 0.95
  }).addTo(pickerMap);
  buoyMarker.bindTooltip('NDBC 46087', {
    permanent: true,
    direction: 'top',
    offset: [0, -6],
    className: 'buoy-label-tooltip'
  });

  // Draggable selected location pin
  routeLayerGroup = L.layerGroup().addTo(pickerMap);
  pickerMarker = L.marker([state.lat, state.lon], { draggable: true }).addTo(pickerMap);
  pickerMarker.on('drag', (e) => {
    const p = e.target.getLatLng();
    updateMapPreview(p.lat, p.lng);
  });
  pickerMarker.on('dragend', (e) => {
    const p = e.target.getLatLng();
    updateMapPreview(p.lat, p.lng);
  });

  pickerMap.on('click', (e) => {
    const { lat, lng } = e.latlng;
    if (state.mapMode === 'route') {
      // Same cap as a shared ?route= link, so every drawn route can be shared and reloaded.
      if (state.draftRoute.length >= MAX_ROUTE_POINTS) return;
      state.draftRoute.push({ lat, lon: lng });
      renderRouteOnMap();
    } else {
      pickerMarker.setLatLng([lat, lng]);
      updateMapPreview(lat, lng);
    }
  });
}

export function renderRouteOnMap() {
  if (!pickerMap || !routeLayerGroup) return;
  routeLayerGroup.clearLayers();
  const pts = state.draftRoute;
  if (pts.length >= 2) {
    L.polyline(pts.map(p => [p.lat, p.lon]), {
      color: '#38bdf8',
      weight: 3,
      dashArray: '7 6',
      opacity: 0.95
    }).addTo(routeLayerGroup);
  }
  pts.forEach((p, i) => {
    const m = L.marker([p.lat, p.lon], {
      draggable: true,
      icon: L.divIcon({
        className: '',
        html: `<div class="wp-badge">${i + 1}</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11]
      })
    }).addTo(routeLayerGroup);
    m.on('dragend', (ev) => {
      const ll = ev.target.getLatLng();
      state.draftRoute[i] = { lat: ll.lat, lon: ll.lng };
      renderRouteOnMap();
    });
  });

  if (state.mapMode === 'route') {
    const meta = computeRouteMeta(pts);
    const durStr = formatDurationHrs(meta.totalNm / Math.max(1, state.boatSpeedKts));
    el.mapCoordsPreview.firstChild.textContent = pts.length >= 2
      ? `${pts.length} waypoints • ${meta.totalNm.toFixed(1)} NM `
      : `${pts.length} waypoint${pts.length === 1 ? '' : 's'} placed `;
    el.mapDdPreview.textContent = pts.length >= 2
      ? `ETA ${durStr} @ ${state.boatSpeedKts.toFixed(1)} kts`
      : 'Click map to add 2+ waypoints';
    el.mapConfirmBtn.textContent = 'Use Route';
  } else {
    el.mapConfirmBtn.textContent = 'Use Location';
  }
}

export function setMapPickMode(mode) {
  state.mapMode = mode;
  el.modePoint.classList.toggle('active', mode === 'point');
  el.modeRoute.classList.toggle('active', mode === 'route');
  el.mapUndoBtn.style.display = mode === 'route' ? 'inline-flex' : 'none';
  el.mapClearBtn.style.display = mode === 'route' ? 'inline-flex' : 'none';
  if (pickerMarker) pickerMarker.setOpacity(mode === 'point' ? 1 : 0.25);
  if (mode === 'route') {
    if (!state.draftRoute.length && state.route.length >= 2) {
      state.draftRoute = state.route.map(p => ({ lat: p.lat, lon: p.lon }));
    }
    renderRouteOnMap();
  } else {
    updateMapPreview(draftLat, draftLon);
    el.mapConfirmBtn.textContent = 'Use Location';
  }
}

export function openMapPicker() {
  readCoordsFromInputs();
  el.mapBackdrop.classList.add('open');
  initPickerMap();
  updateMapPreview(state.lat, state.lon);
  if (pickerMap && pickerMarker) {
    pickerMarker.setLatLng([state.lat, state.lon]);
    pickerMap.setView([state.lat, state.lon], Math.max(pickerMap.getZoom(), 9));
    setTimeout(() => pickerMap.invalidateSize(), 60);
  }
}

export function closeMapPicker() {
  el.mapBackdrop.classList.remove('open');
}
