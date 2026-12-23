import { cam } from './cam.js';
import { clearRoute, fetchRoutePredictions, fetchWavePrediction, refreshRoute } from './data.js';
import { el } from './dom.js';
import { getInterpolatedState } from './forecast.js';
import { closeMapPicker, draftLat, draftLon, noaaChartWms, noaaEcdisWms, openMapPicker, pickerMap, pickerMarker, renderRouteOnMap, satLayer, setMapPickMode, streetLayer, updateMapPreview } from './map.js';
import { getBoatYawForAspect } from './safety.js';
import { applyBoatScale, buoyGroup, oceanMaterial, syncAspectButtonsDisabled, updateCameraPosition, updateHeadingUI, updateStaffTexture } from './scene.js';
import { BUOY_46087_LAT, BUOY_46087_LON, DEFAULT_LAT, DEFAULT_LON, M_TO_FT, state } from './state.js';
import { currentWindow, renderChart, updateTimelineSafetyGradient } from './timeline.js';
import { readCoordsFromInputs, syncInputsFromState, updateReadouts } from './ui.js';

// --- UI Event Listeners ---
export function wireEvents() {
  [el.latDeg, el.latMin, el.latDir, el.lonDeg, el.lonMin, el.lonDir].forEach(inp => {
    inp.addEventListener('input', readCoordsFromInputs);
  });

  el.ddPaste.addEventListener('change', () => {
    const raw = el.ddPaste.value.trim();
    const m = raw.match(/(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/);
    if (!m) return;
    const lat = parseFloat(m[1]);
    const lon = parseFloat(m[2]);
    if (isNaN(lat) || isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    state.lat = lat;
    state.lon = lon;
    syncInputsFromState();
    el.ddPaste.value = '';
    fetchWavePrediction();
  });

  el.presetDefault.addEventListener('click', () => {
    state.lat = DEFAULT_LAT;
    state.lon = DEFAULT_LON;
    syncInputsFromState();
    fetchWavePrediction();
  });

  el.presetBuoy.addEventListener('click', () => {
    state.lat = BUOY_46087_LAT;
    state.lon = BUOY_46087_LON;
    syncInputsFromState();
    fetchWavePrediction();
  });

  el.openMapTop.addEventListener('click', openMapPicker);
  el.openMapPanel.addEventListener('click', () => { openMapPicker(); setMapPickMode('point'); });
  el.openRoutePanel.addEventListener('click', () => { openMapPicker(); setMapPickMode('route'); });
  el.modePoint.addEventListener('click', () => setMapPickMode('point'));
  el.modeRoute.addEventListener('click', () => setMapPickMode('route'));
  el.mapUndoBtn.addEventListener('click', () => {
    state.draftRoute.pop();
    renderRouteOnMap();
  });
  el.mapClearBtn.addEventListener('click', () => {
    state.draftRoute = [];
    renderRouteOnMap();
  });
  el.boatSpeedKts.addEventListener('input', () => {
    const v = parseFloat(el.boatSpeedKts.value);
    if (!isNaN(v) && v >= 1) state.boatSpeedKts = Math.min(60, v);
    if (state.mapMode === 'route') renderRouteOnMap();
    refreshRoute();
    updateReadouts();
  });
  el.hdgRoute.addEventListener('click', () => {
    state.followRouteHeading = true;
    el.hdgRoute.classList.add('active');
    el.hdgSea.classList.remove('active');
    updateReadouts();
  });
  el.hdgSea.addEventListener('click', () => {
    state.followRouteHeading = false;
    el.hdgSea.classList.add('active');
    el.hdgRoute.classList.remove('active');
    updateReadouts();
  });
  el.clearRouteBtn.addEventListener('click', () => {
    clearRoute();
    fetchWavePrediction(); // back to the point at the coordinate inputs (and its ?lat&lon URL)
  });
  el.closeMapBtn.addEventListener('click', closeMapPicker);
  el.mapCancelBtn.addEventListener('click', closeMapPicker);
  el.mapBackdrop.addEventListener('click', (e) => {
    if (e.target === el.mapBackdrop) closeMapPicker();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.mapBackdrop.classList.contains('open')) closeMapPicker();
  });

  const setMapMode = (mode) => {
    if (!pickerMap) return;
    [streetLayer, satLayer, noaaChartWms, noaaEcdisWms].forEach(l => {
      if (l && pickerMap.hasLayer(l)) pickerMap.removeLayer(l);
    });
    if (mode === 'noaa') {
      pickerMap.addLayer(streetLayer);
      pickerMap.addLayer(noaaChartWms);
    } else if (mode === 'ecdis') {
      pickerMap.addLayer(streetLayer);
      pickerMap.addLayer(noaaEcdisWms);
    } else {
      pickerMap.addLayer(satLayer);
    }
    el.layerMap.classList.toggle('active', mode === 'noaa');
    el.layerEcdis.classList.toggle('active', mode === 'ecdis');
    el.layerSat.classList.toggle('active', mode === 'sat');
  };

  el.layerMap.addEventListener('click', () => setMapMode('noaa'));
  el.layerEcdis.addEventListener('click', () => setMapMode('ecdis'));
  el.layerSat.addEventListener('click', () => setMapMode('sat'));

  const setChartDetail = (full) => {
    const lyrList = full ? '0,1,2,3,4,5,6,7,8,9,10,11,12' : '0,1,2,3';
    const opac = full ? 0.96 : 0.58;
    [noaaChartWms, noaaEcdisWms].forEach(w => {
      if (w) {
        w.setParams({ layers: lyrList });
        w.setOpacity(opac);
      }
    });
    el.detailClean.classList.toggle('active', !full);
    el.detailFull.classList.toggle('active', full);
  };
  el.detailClean.addEventListener('click', () => setChartDetail(false));
  el.detailFull.addEventListener('click', () => setChartDetail(true));

  el.mapBuoyBtn.addEventListener('click', () => {
    updateMapPreview(BUOY_46087_LAT, BUOY_46087_LON);
    if (pickerMap && pickerMarker) {
      pickerMarker.setLatLng([BUOY_46087_LAT, BUOY_46087_LON]);
      pickerMap.setView([BUOY_46087_LAT, BUOY_46087_LON], 11);
    }
  });

  el.mapConfirmBtn.addEventListener('click', () => {
    if (state.mapMode === 'route' && state.draftRoute.length >= 2) {
      const pts = state.draftRoute.slice();
      closeMapPicker();
      fetchRoutePredictions(pts);
      return;
    }
    clearRoute();
    state.lat = Math.max(-89.9, Math.min(89.9, draftLat));
    state.lon = Math.max(-179.9, Math.min(179.9, draftLon));
    syncInputsFromState();
    closeMapPicker();
    fetchWavePrediction();
  });

  el.fetchBtn.addEventListener('click', fetchWavePrediction);

  const handleBoatDimInput = () => {
    const l = parseFloat(el.boatLength.value);
    const b = parseFloat(el.boatBeam.value);
    if (!isNaN(l) && l > 0) state.boatLengthFt = state.unit === 'ft' ? Math.max(8, Math.min(200, l)) : Math.max(8, Math.min(200, l * M_TO_FT));
    if (!isNaN(b) && b > 0) state.boatBeamFt = state.unit === 'ft' ? Math.max(3, Math.min(60, b)) : Math.max(3, Math.min(60, b * M_TO_FT));
    applyBoatScale();
    updateTimelineSafetyGradient();
    updateReadouts();
  };
  el.boatLength.addEventListener('input', handleBoatDimInput);
  el.boatBeam.addEventListener('input', handleBoatDimInput);

  el.waterDepth.addEventListener('input', () => {
    const v = parseFloat(el.waterDepth.value);
    if (isNaN(v) || v <= 0) {
      state.waterDepthM = null;
    } else {
      state.waterDepthM = state.unit === 'ft' ? v / M_TO_FT : v;
    }
    updateTimelineSafetyGradient();
    updateReadouts();
  });

  el.unitFt.addEventListener('click', () => {
    state.unit = 'ft';
    el.unitFt.classList.add('active');
    el.unitM.classList.remove('active');
    el.depthUnitLabel.textContent = 'ft';
    el.vesselUnitLbls.forEach(s => s.textContent = 'ft');
    el.boatLength.value = state.boatLengthFt.toFixed(1);
    el.boatBeam.value = state.boatBeamFt.toFixed(1);
    applyBoatScale();
    if (state.waterDepthM !== null) el.waterDepth.value = Math.round(state.waterDepthM * M_TO_FT);
    updateStaffTexture();
    updateReadouts();
  });

  el.unitM.addEventListener('click', () => {
    state.unit = 'm';
    el.unitM.classList.add('active');
    el.unitFt.classList.remove('active');
    el.depthUnitLabel.textContent = 'm';
    el.vesselUnitLbls.forEach(s => s.textContent = 'm');
    el.boatLength.value = (state.boatLengthFt / M_TO_FT).toFixed(1);
    el.boatBeam.value = (state.boatBeamFt / M_TO_FT).toFixed(1);
    applyBoatScale();
    if (state.waterDepthM !== null) el.waterDepth.value = state.waterDepthM.toFixed(1);
    updateStaffTexture();
    updateReadouts();
  });

  el.toggleStick.addEventListener('click', () => {
    state.showStick = !state.showStick;
    if (window.__waveStaffGroup) window.__waveStaffGroup.visible = state.showStick;
    el.toggleStick.classList.toggle('active', state.showStick);
  });

  el.toggleWire.addEventListener('click', () => {
    state.wireframe = !state.wireframe;
    if (oceanMaterial) oceanMaterial.wireframe = state.wireframe;
    el.toggleWire.classList.toggle('active', state.wireframe);
  });

  const viewButtons = [el.viewBow, el.viewStern, el.viewPort, el.viewStbd];
  const setBoatView = (offset, activeBtn, phi = 0.32, radius = 29) => {
    state.boatHeadingOffset = offset;
    cam.phi = phi;
    cam.radius = radius;
    viewButtons.forEach(b => b.classList.toggle('active', b === activeBtn));
    updateCameraPosition();
  };

  const setSeaAspect = (aspect, activeBtn) => {
    state.seaAspect = aspect;
    const cur = getInterpolatedState(state.hourFloat);
    const yaw = getBoatYawForAspect(cur);
    if (buoyGroup) buoyGroup.rotation.y = yaw;
    // Place camera in a crisp profile/3-4 shot so the pointed bow & incoming wave face are unmistakable
    cam.theta = yaw + (aspect === 'port' ? -1.15 : 1.15);
    cam.phi = aspect === 'stern' ? 0.44 : 0.34;
    cam.radius = 29;
    viewButtons.forEach(b => b.classList.toggle('active', b === activeBtn));
    updateHeadingUI(cur);
    updateTimelineSafetyGradient();
    updateReadouts();
    updateCameraPosition();
  };

  const setAlignSource = (srcType) => {
    state.alignTo = srcType;
    el.alignSwell.classList.toggle('active', srcType === 'swell');
    el.alignWind.classList.toggle('active', srcType === 'wind');
    const cur = getInterpolatedState(state.hourFloat);
    const yaw = getBoatYawForAspect(cur);
    if (buoyGroup) buoyGroup.rotation.y = yaw;
    cam.theta = yaw + (state.seaAspect === 'port' ? -1.15 : 1.15);
    updateHeadingUI(cur);
    updateTimelineSafetyGradient();
    updateReadouts();
    updateCameraPosition();
  };
  el.alignSwell.addEventListener('click', () => setAlignSource('swell'));
  el.alignWind.addEventListener('click', () => setAlignSource('wind'));

  el.viewBow.addEventListener('click', () => setSeaAspect('bow', el.viewBow));
  el.viewStern.addEventListener('click', () => setSeaAspect('stern', el.viewStern));
  el.viewPort.addEventListener('click', () => setSeaAspect('port', el.viewPort));
  el.viewStbd.addEventListener('click', () => setSeaAspect('stbd', el.viewStbd));

  el.resetCam.addEventListener('click', () => {
    state.seaAspect = 'bow';
    const cur = getInterpolatedState(state.hourFloat);
    const yaw = getBoatYawForAspect(cur);
    cam.theta = yaw + 1.15;
    cam.phi = 0.36;
    cam.radius = 31;
    viewButtons.forEach(b => b.classList.toggle('active', b === el.viewBow));
    updateHeadingUI(cur);
    updateReadouts();
    updateCameraPosition();
  });

  el.togglePanel.addEventListener('click', () => {
    el.sidePanel.classList.toggle('collapsed');
  });

  el.playBtn.addEventListener('click', () => {
    state.playing = !state.playing;
    syncAspectButtonsDisabled();
    el.playIcon.innerHTML = state.playing
      ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
      : '<polygon points="6,4 20,12 6,20"/>';
  });

  el.speedBtn.addEventListener('click', () => {
    state.speed = state.speed === 1 ? 2 : state.speed === 2 ? 4 : 1;
    el.speedBtn.textContent = `${state.speed}x`;
  });

  const setTimeRange = (range) => {
    state.timeRange = range;
    el.rangeWeek.classList.toggle('active', range === 'week');
    el.rangeToday.classList.toggle('active', range === 'today');
    const win = currentWindow();
    state.hourFloat = Math.max(win.start, Math.min(win.end, state.hourFloat));
    renderChart();
    updateTimelineSafetyGradient();
    updateReadouts();
  };
  el.rangeWeek.addEventListener('click', () => setTimeRange('week'));
  el.rangeToday.addEventListener('click', () => setTimeRange('today'));

  el.timeSlider.addEventListener('input', () => {
    state.hourFloat = parseFloat(el.timeSlider.value);
    updateReadouts();
  });

  // Interactive click/drag scrubbing on the 7-day SVG chart
  let chartDragging = false;
  const scrubChart = (e) => {
    const rect = el.chartContainer.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const win = currentWindow();
    state.hourFloat = win.start + frac * (win.end - win.start);
    updateReadouts();
  };
  el.chartContainer.addEventListener('pointerdown', (e) => {
    chartDragging = true;
    scrubChart(e);
  });
  window.addEventListener('pointermove', (e) => {
    if (chartDragging) scrubChart(e);
  });
  window.addEventListener('pointerup', () => {
    chartDragging = false;
  });
}
