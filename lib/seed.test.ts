import { describe, expect, it } from "vitest";
import { shouldSeed } from "./seed";

describe("shouldSeed", () => {
  it("seeds an empty device that is not linked", () => {
    expect(shouldSeed(false, 0, 0)).toBe(true);
  });

  it("seeds when only one of the two tables is empty", () => {
    expect(shouldSeed(false, 0, 5)).toBe(true);
    expect(shouldSeed(false, 5, 0)).toBe(true);
  });

  it("leaves a populated device alone", () => {
    expect(shouldSeed(false, 3, 9)).toBe(false);
  });

  it("never seeds a linked device, even when empty", () => {
    // The ledger is about to arrive from the account; starter rows here would
    // be pushed into it as strays.
    expect(shouldSeed(true, 0, 0)).toBe(false);
    expect(shouldSeed(true, 0, 9)).toBe(false);
  });
});
