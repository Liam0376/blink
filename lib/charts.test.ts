import { describe, expect, it } from "vitest";
import { donutCenterFontSize } from "./charts";

// Mirrors the helper's conservative width estimate to prove the fitted text
// stays inside the usable inner circle.
function estimatedWidth(text: string, size: number): number {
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
  return em * size;
}

describe("donutCenterFontSize", () => {
  it("fits MX$4,744.14 at 136px and 112px donuts", () => {
    const big = donutCenterFontSize("MX$4,744.14", 136 - 28);
    const small = donutCenterFontSize("MX$4,744.14", 112 - 28);
    expect(big).toBeGreaterThanOrEqual(6);
    expect(big).toBeLessThanOrEqual(14);
    expect(small).toBeGreaterThanOrEqual(6);
    expect(small).toBeLessThanOrEqual(14);
    expect(estimatedWidth("MX$4,744.14", big)).toBeLessThanOrEqual((136 - 28) * 0.78 + 1e-6);
    expect(estimatedWidth("MX$4,744.14", small)).toBeLessThanOrEqual((112 - 28) * 0.78 + 1e-6);
    expect(big).toBeGreaterThan(small);
  });

  it("fits million-scale totals within both inner diameters", () => {
    const texts = ["MX$1,234,567.89", "MX$12,345,678.90", "USD 1,000,000.00"];
    for (const text of texts) {
      for (const size of [136, 112]) {
        const inner = size - 28;
        const font = donutCenterFontSize(text, inner);
        expect(font).toBeGreaterThanOrEqual(6);
        expect(font).toBeLessThanOrEqual(14);
        expect(estimatedWidth(text, font)).toBeLessThanOrEqual(inner * 0.78 + 1e-6);
      }
    }
  });

  it("scales monotonically down as text gets longer", () => {
    const inner = 136 - 28;
    const fonts = ["$1", "$12", "$1,234", "MX$1,234,567.89"].map((t) => donutCenterFontSize(t, inner));
    for (let i = 1; i < fonts.length; i++) {
      expect(fonts[i]).toBeLessThanOrEqual(fonts[i - 1]);
    }
    expect(fonts[0]).toBeGreaterThan(fonts[fonts.length - 1]);
  });

  it("clamps to readable bounds for tiny and huge circles or text", () => {
    expect(donutCenterFontSize("$1", 1000)).toBe(14);
    expect(donutCenterFontSize("MX$999,999,999,999.99", 20)).toBe(6);
    expect(donutCenterFontSize("", 100)).toBe(14);
    expect(donutCenterFontSize("$1", 0)).toBe(6);
  });
});
