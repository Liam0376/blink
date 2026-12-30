/**
 * Storage key names. Kept free of any IndexedDB import so the pre-paint
 * script in the server-rendered layout can read them.
 *
 * The legacy names exist only so the one-time migration in `lib/legacy.ts`
 * can find the old values. Delete both legacy constants once every device
 * has launched on Blink at least once.
 */

export const PREFIX = "blink:";
export const LEGACY_PREFIX = "toque:";

/** Marker written into exported backup files. */
export const APP_ID = "blink";
export const LEGACY_APP_ID = "toque-personal";

export const THEME_KEY = `${PREFIX}dark`;
export const LEGACY_THEME_KEY = `${LEGACY_PREFIX}dark`;
