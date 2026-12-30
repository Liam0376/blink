/**
 * Font size (px) for the total inside a donut hole so the amount fits without
 * clipping or wrapping. Widths are conservative per-character em estimates;
 * the result is clamped to a readable range.
 */
export function donutCenterFontSize(text: string, innerDiameter: number): number {
  const MIN = 6;
  const MAX = 14;
  const FIT_RATIO = 0.78;
  if (!(innerDiameter > 0)) return MIN;
  let em = 0;
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") em += 0.62;
    else if (ch === "M" || ch === "W") em += 0.86;
    else if (ch >= "A" && ch <= "Z") em += 0.72;
    else if (ch >= "a" && ch <= "z") em += 0.56;
    else if (ch === " " || ch === "." || ch === "," || ch === ":" || ch === ";" || ch === "'") em += 0.32;
    else if (ch === "$" || ch === "€" || ch === "£" || ch === "¥") em += 0.64;
    else em += 0.6;
  }
  if (em <= 0) return MAX;
  const target = (innerDiameter * FIT_RATIO) / em;
  const clamped = Math.min(MAX, Math.max(MIN, target));
  return Math.floor(clamped * 100) / 100;
}
