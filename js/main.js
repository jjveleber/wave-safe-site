import { cam } from './cam.js';
import { fetchWavePrediction } from './data.js';
import { initDisclaimer } from './disclaimer.js';
import { wireEvents } from './events.js';
import { getInterpolatedState } from './forecast.js';
import { getBoatYawForAspect } from './safety.js';
import { initWebGL, restartLoop, updateCameraPosition } from './scene.js';
import { state } from './state.js';
import { syncInputsFromState } from './ui.js';
import { parseSearch } from './url.js';

// Restore a shared point from the URL; invalid input keeps the defaults. Route links are
// ignored while route mode is hidden (they open the default point).
const shared = parseSearch(location.search);
if (shared && !shared.route) {
  state.lat = shared.lat;
  state.lon = shared.lon;
}
syncInputsFromState();
wireEvents();
initDisclaimer();
if (initWebGL()) {
  restartLoop();
}
fetchWavePrediction().finally(() => {
  const cur = getInterpolatedState(state.hourFloat);
  cam.theta = getBoatYawForAspect(cur) + 1.15;
  cam.phi = 0.36;
  updateCameraPosition();
});
