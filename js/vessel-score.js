// Boat-relative wave checks. Each returns { score, reason } with score in [0, 2].
// boat is { lenFt, beamFt, depthM }; aspect is 'bow', 'beam' or 'stern'.
import { breakingDangerFt, freeboardFt, sizeGateFt, wavelengthM } from './hull.js';
import { M_TO_FT } from './state.js';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const SEA = { bow: 'head sea', beam: 'beam sea', stern: 'following sea' };
const THROWN_CAP = 1.85; // being thrown around alone never reaches DANGER

// Breaking fades in over steepness 0.055 to 0.065 instead of switching on at 0.065.
export function breakingWeight(steepness) {
  return clamp((steepness - 0.055) / 0.01, 0, 1);
}

// Thrown around and breaking for one partition (swell or wind sea) of height hM at periodS.
// 0 at or below the size gate. Breaking reaches DANGER at 0.15 L; thrown around grows with
// height past the gate and with steepness, for waves about 1 to 12 boat lengths long.
export function partitionScore({ hM, periodS }, aspect, boat) {
  const hFt = hM * M_TO_FT;
  const gate = sizeGateFt(boat.lenFt);
  if (!(hFt > gate)) return { score: 0, reason: null };
  const lambda = wavelengthM(periodS, boat.depthM);
  const st = hM / lambda;
  const r = lambda / (boat.lenFt / M_TO_FT);
  const over = (hFt - gate) / (breakingDangerFt(boat.lenFt) - gate);
  const bw = breakingWeight(st);
  const breaking = 2 * Math.min(1, over) * bw;
  // Ramps in from 1 to 1.25 boat lengths, fades out from 6 to 12 (long waves lift the boat).
  const lengthWeight = clamp((r - 1) / 0.25, 0, 1) * clamp((12 - r) / 6, 0, 1);
  const thrown = Math.min(THROWN_CAP, over * (0.4 + 20 * st) * lengthWeight);
  const desc = `${hFt.toFixed(1)} ft at ${periodS.toFixed(1)} s`;
  if (breaking <= 0 && thrown <= 0) return { score: 0, reason: null };
  if (breaking >= thrown) {
    return { score: breaking, reason: `Breaking waves: ${desc} (steepness ${st.toFixed(3)})` };
  }
  return { score: thrown, reason: `Thrown around in a ${SEA[aspect]}: ${desc}` };
}

// Rise against the hull as a share of the wave, by wavelength in boat lengths: short waves lap
// the hull, 1 to 2 boat lengths pitch the boat against the sea, long waves lift it.
function riseFactor(r) {
  if (r <= 1) return 0.6;
  if (r <= 2) return 0.6 + 0.4 * (r - 1);
  return Math.max(0.4, 1 - 0.1 * (r - 2));
}

// Water coming aboard from the total height hsM at periodS. bw is the largest breaking weight
// of the partitions (breaking crests rise higher). Compared with the aspect's freeboard.
export function waterAboardScore({ hsM, periodS, bw }, aspect, boat) {
  const h10Ft = 1.27 * hsM * M_TO_FT;
  const r = wavelengthM(periodS, boat.depthM) / (boat.lenFt / M_TO_FT);
  const rise = riseFactor(r) * h10Ft * (1 + 0.3 * bw);
  const fb = freeboardFt(boat.lenFt, boat.beamFt)[aspect === 'beam' ? 'side' : aspect];
  const score = clamp(rise / fb / 2.05, 0, 2);
  const where = { bow: 'bow', beam: 'side', stern: 'stern' }[aspect];
  return { score, reason: `Water over the ${where}: 1-in-10 waves ${h10Ft.toFixed(1)} ft vs ${fb.toFixed(1)} ft freeboard` };
}
