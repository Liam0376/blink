export const MAX_PHOTO_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_PHOTO_EDGE = 1000;
export const PHOTO_JPEG_QUALITY = 0.65;
export const MAX_PHOTO_DATA_URL_LENGTH = 1_400_000;

export const PHOTO_ERRORS = {
  tooLarge: "That photo is too large (max 8 MB). Pick a smaller one.",
  tooLargeAfterCompression: "That photo is still too large after compression. Try a simpler shot.",
  notImage: "That file isn't an image Blink can read. Try a JPEG or PNG.",
  empty: "That file is empty. Pick a photo.",
  unreadable: "Couldn't read that photo. Try a different JPEG or PNG.",
  processFailed: "Couldn't process that photo on this device. Try a different image.",
} as const;

/** Returns a user-facing error for an obviously invalid pick, or null to try decoding it. */
export function validatePhotoFile(file: { size: number; type?: string }): string | null {
  if (file.size > MAX_PHOTO_FILE_BYTES) return PHOTO_ERRORS.tooLarge;
  if (file.size === 0) return PHOTO_ERRORS.empty;
  if (file.type && !file.type.startsWith("image/")) return PHOTO_ERRORS.notImage;
  return null;
}

/** Fit inside MAX_PHOTO_EDGE while keeping aspect ratio; never upscale. */
export function scaledPhotoSize(width: number, height: number): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
