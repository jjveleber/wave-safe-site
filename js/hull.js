// Boat and wave geometry for the boat-relative checks. Lengths in ft unless named M.

// Below this partition height (ft) the steepness, thrown-around and breaking checks score 0.
export function sizeGateFt(lenFt) {
  return 0.077 * lenFt;
}

// A breaking partition at or above this height (ft) is DANGER.
export function breakingDangerFt(lenFt) {
  return 0.15 * lenFt;
}

// Estimated freeboard (ft), low on purpose: side min(0.09 L, 0.3 B), bow 1.4x, stern 0.8x.
export function freeboardFt(lenFt, beamFt) {
  const side = Math.min(0.09 * lenFt, 0.3 * beamFt);
  return { bow: 1.4 * side, side, stern: 0.8 * side };
}

// Wavelength (m). Deep water 1.5613 * T^2; with a depth, solve L = L0 * tanh(2 PI d / L)
// by damped fixed-point steps (the plain iteration oscillates in shallow water).
export function wavelengthM(periodS, depthM) {
  const l0 = 1.5613 * periodS * periodS;
  if (depthM === null || depthM === undefined || !(depthM > 0)) return l0;
  let l = l0;
  for (let i = 0; i < 40; i++) l = (l + l0 * Math.tanh((2 * Math.PI * depthM) / l)) / 2;
  return l;
}

// Which aspects a relative wave angle (deg, 0 = head sea, 180 = following) counts as.
// Bow <= 35, beam 60 to 120, stern >= 145; the quarters between take both neighbours.
export function aspectWeights(relAngleDeg) {
  const a = relAngleDeg;
  return { bow: a < 60 ? 1 : 0, beam: a > 35 && a < 145 ? 1 : 0, stern: a > 120 ? 1 : 0 };
}
