// Pure scene geometry math (no THREE, no DOM) so it can be tested under Node.
import { M_TO_FT as FT_PER_M } from './state.js';

// Matches the 20 ft (7.4 unit) tide staff scale exactly.
export const SCENE_UNITS_PER_FT = 7.4 / 20.0;

// Wave heights are drawn this many times taller than true scale. Wavelength and period stay
// true, so a big sea reads as big (true-scale video of big water looks flat). The staff is
// stretched by the same factor so its labels still read true height.
export const WAVE_HEIGHT_EXAGGERATION = 3;

// Calm-sea ripple: a 0 ft forecast draws as a sea of this true height (staff reads 0.1 ft).
export const CALM_SEA_FLOOR_M = 0.1 / FT_PER_M;

// Drawn amplitude in scene units for a wave height in metres, floored at floorM (true metres)
// and then exaggerated like any other height.
export function drawnWaveAmp(heightM, unitsPerM, floorM) {
  return Math.max(floorM, heightM) * unitsPerM * WAVE_HEIGHT_EXAGGERATION;
}

// Deep-water dispersion: L = g T^2 / (2 pi) ~= 1.56 T^2 metres.
export function wavelengthMeters(periodS) {
  return 1.56 * periodS * periodS;
}

export function sceneUnitsFromMeters(m) {
  return m * FT_PER_M * SCENE_UNITS_PER_FT;
}

// Gerstner steepness from the drawn slope a*k, so lighting and foam match the geometry.
// Clamped below the point where Gerstner crests loop over.
export function gerstnerSteepness(ampUnits, wavelengthUnits) {
  const k = 2 * Math.PI / Math.max(wavelengthUnits, 1.5);
  return Math.min(0.6, ampUnits * k);
}

// Staff board range in display units, symmetric about 0: drawn crests and troughs reach about
// half the Hs. The top is half the peak Hs in view rounded up, plus a margin
// (21.7 ft peak -> +/-12 ft). Labels go on multiples of step. No peak (loading or error): +/-5 ft.
export function staffRange(peakM, unit) {
  const isFt = unit === 'ft';
  const step = isFt ? 5 : 1.5;
  const round = isFt ? 1 : 0.5; // round up to this, then add one more as margin
  if (!(peakM > 0)) return isFt ? { min: -5, max: 5, step } : { min: -1.5, max: 1.5, step };
  const half = (isFt ? peakM * FT_PER_M : peakM) / 2;
  const max = Math.ceil(half / round - 1e-9) * round + round;
  return { min: -max, max, step };
}

// Scene units per display unit on the staff, including the wave height exaggeration.
export function staffUnitsPer(unit) {
  const perFt = SCENE_UNITS_PER_FT * WAVE_HEIGHT_EXAGGERATION;
  return unit === 'ft' ? perFt : perFt * FT_PER_M;
}

// Hull height scale is a fixed fraction of length. The hull mesh is extruded
// 0.16 deep in normalized units, so freeboard = 0.16 * 0.85 = 0.136 of length,
// about 1:7.4, inside the 1:7 to 1:10 range typical of 8 to 200 ft powerboats
// and yachts. 0.85 also reproduces the previous look at the 26 ft default.
export const BOAT_HEIGHT_RATIO = 0.85;

export function boatDimensions(lengthFt, beamFt) {
  const len = Math.max(2.5, lengthFt * SCENE_UNITS_PER_FT);
  const beam = Math.max(1.0, beamFt * SCENE_UNITS_PER_FT);
  return { len, beam, height: len * BOAT_HEIGHT_RATIO };
}

export const BOAT_X = -2.6;
const STAFF_X_MIN = 4.8;
const STAFF_CLEARANCE = 1.5; // scene units between boat footprint and staff board edge
const STAFF_HALF_W = 1.3;    // board half width plus collar

// Normalized boat extents (fractions of length / beam), shared with createBoatMesh
// so the staff clearance uses the real geometry. Hull bow +Z, transom -Z.
const HULL_BEVEL = 0.015; // ExtrudeGeometry bevelSize
export const BOAT_EXTENTS = {
  hullBow: 0.52,
  hullStern: -0.48,
  hullHalfBeam: 0.48,
  hullBevel: HULL_BEVEL,
  motorZ: -0.53,
  motorDepth: 0.10, // cowling depth along Z
  motorX: 0.14,
};
// Furthest points fore and aft (bevel on the hull, motor cowling aft of the transom).
export const BOAT_BOW = BOAT_EXTENTS.hullBow + HULL_BEVEL;
export const BOAT_STERN = Math.min(
  BOAT_EXTENTS.hullStern - HULL_BEVEL,
  BOAT_EXTENTS.motorZ - BOAT_EXTENTS.motorDepth / 2
); // negative
export const BOAT_HALF_BEAM = BOAT_EXTENTS.hullHalfBeam + HULL_BEVEL;

// Circle about the boat origin that covers the footprint at any heading.
export function boatFootprintRadius(lengthFt, beamFt) {
  const { len, beam } = boatDimensions(lengthFt, beamFt);
  return Math.hypot(Math.max(BOAT_BOW, -BOAT_STERN) * len, BOAT_HALF_BEAM * beam);
}

export function staffOffsetX(lengthFt, beamFt) {
  const need = BOAT_X + boatFootprintRadius(lengthFt, beamFt) + STAFF_CLEARANCE + STAFF_HALF_W;
  return Math.max(STAFF_X_MIN, need);
}

// Camera and fog framing multiplier so a large boat stays in view.
export const FRAMING_MAX = 3.2;
export function framingScale(lengthFt) {
  const s = boatDimensions(lengthFt, 0).len / boatDimensions(26, 0).len;
  return Math.max(1, Math.min(FRAMING_MAX, s));
}

// Camera stays within this distance of the boat at every boat size.
export const MAX_CAMERA_DIST = 125;

// Crest speed (scene units/s) for a drawn wave so crests pass at the given period.
// The drawn wavelength is shortened for the look, so speed comes from length / period, not
// deep-water dispersion. A zero or missing period falls back to dispersion for that length.
export function wavePhaseSpeed(lenUnits, periodS) {
  if (periodS > 0) return lenUnits / periodS;
  return Math.sqrt(9.8 * Math.max(lenUnits, 1.5) / (2 * Math.PI));
}

// Staff placement. Small boats keep the staff on the +X side (angle PI/2 about the boat).
// As framing scale grows, the staff swings (shortest arc) toward the camera side of the boat so
// a very large hull never hides it. Radius is fixed, so it clears the footprint at every angle.
export const STAFF_SWING = 0.9; // radians off the camera azimuth when fully swung
export function staffPosition(lengthFt, beamFt, camTheta) {
  const r = staffOffsetX(lengthFt, beamFt) - BOAT_X;
  const w = (framingScale(lengthFt) - 1) / (FRAMING_MAX - 1);
  const target = camTheta + STAFF_SWING;
  let d = (target - Math.PI / 2) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  const a = Math.PI / 2 + w * d;
  return { x: BOAT_X + r * Math.sin(a), z: r * Math.cos(a) };
}
