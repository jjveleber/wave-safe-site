// Score (0 to 2) to color: linear sRGB blend green (0), yellow (1), red (2).

const FILL = [[16, 185, 129], [245, 158, 11], [244, 63, 94]]; // #10b981 #f59e0b #f43f5e
const TEXT = [[110, 231, 183], [252, 211, 77], [253, 164, 175]]; // #6ee7b7 #fcd34d #fda4af

function blend(stops, s) {
  const x = Math.min(2, Math.max(0, s));
  const i = Math.min(1, Math.floor(x));
  const f = x - i;
  const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
  return `rgb(${c.join(', ')})`;
}

export function scoreColor(s) {
  return blend(FILL, s);
}

// Lighter shades for text on dark backgrounds.
export function scoreTextColor(s) {
  return blend(TEXT, s);
}
