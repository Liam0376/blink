import { describe, expect, it } from "vitest";
import { MAX_PHOTO_FILE_BYTES, PHOTO_ERRORS, scaledPhotoSize, validatePhotoFile } from "./photo";

describe("scaledPhotoSize", () => {
  it("caps the longest edge at 1000 and keeps the aspect ratio", () => {
    expect(scaledPhotoSize(900, 1200)).toEqual({ width: 750, height: 1000 });
    expect(scaledPhotoSize(2000, 1000)).toEqual({ width: 1000, height: 500 });
  });

  it("does not upscale a small photo", () => {
    expect(scaledPhotoSize(400, 300)).toEqual({ width: 400, height: 300 });
    expect(scaledPhotoSize(1000, 1000)).toEqual({ width: 1000, height: 1000 });
  });

  it("never rounds a dimension down to zero", () => {
    expect(scaledPhotoSize(1, 100_000)).toEqual({ width: 1, height: 1000 });
  });

  it("rejects zero, negative or non-finite dimensions", () => {
    expect(scaledPhotoSize(0, 100)).toBeNull();
    expect(scaledPhotoSize(100, -5)).toBeNull();
    expect(scaledPhotoSize(Number.NaN, 100)).toBeNull();
    expect(scaledPhotoSize(Number.POSITIVE_INFINITY, 100)).toBeNull();
  });
});

describe("validatePhotoFile", () => {
  it("accepts a normal image within limits", () => {
    expect(validatePhotoFile({ size: 1024, type: "image/jpeg" })).toBeNull();
    expect(validatePhotoFile({ size: 1024, type: "image/png" })).toBeNull();
  });

  it("allows a missing MIME type so the decoder can try it", () => {
    expect(validatePhotoFile({ size: 1024, type: "" })).toBeNull();
  });

  it("rejects files over the 8 MB cap", () => {
    expect(validatePhotoFile({ size: MAX_PHOTO_FILE_BYTES + 1, type: "image/jpeg" })).toBe(PHOTO_ERRORS.tooLarge);
  });

  it("rejects non-image MIME types", () => {
    expect(validatePhotoFile({ size: 1024, type: "application/pdf" })).toBe(PHOTO_ERRORS.notImage);
  });

  it("rejects empty files", () => {
    expect(validatePhotoFile({ size: 0, type: "image/jpeg" })).toBe(PHOTO_ERRORS.empty);
  });
});
