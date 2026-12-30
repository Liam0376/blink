/**
 * One-time move off the pre-Blink names.
 *
 * Renaming the database and the storage keys would otherwise look like data
 * loss: the app would open an empty ledger. This copies the ledger across,
 * verifies it, and only then removes the old database. If anything fails the
 * old database is left untouched and the next launch retries.
 *
 * Delete this file once every device has launched at least once on Blink.
 */

import { db, setHooksSuppressed } from "./db";
import { LEGACY_PREFIX, PREFIX } from "./keys";
import { remapIds, type LegacyBooks } from "./sync/ids";

const LEGACY_DB = "toque-personal";

/** Keys carried over verbatim; the suffix is the same on both sides. */
const STORAGE_SUFFIXES = ["dark", "lastWallet", "lastCategory", "lastBackupAt"];

const LEDGER_TABLES = [
  "wallets",
  "categories",
  "transactions",
  "budgets",
  "debts",
  "recurring",
] as const;

/** Moves the localStorage keys. Safe to call repeatedly. */
export function migrateLegacyStorage(): void {
  for (const suffix of STORAGE_SUFFIXES) {
    const from = `${LEGACY_PREFIX}${suffix}`;
    const to = `${PREFIX}${suffix}`;
    try {
      const value = localStorage.getItem(from);
      if (value === null) continue;
      if (localStorage.getItem(to) === null) localStorage.setItem(to, value);
      localStorage.removeItem(from);
    } catch {
      /* private mode — nothing persisted either way */
    }
  }
}

function openWithoutUpgrade(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    // No version argument: opens at the stored version, so this can never
    // trigger a Dexie schema change against the old data.
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function readAll(source: IDBDatabase, table: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    if (!source.objectStoreNames.contains(table)) {
      resolve([]);
      return;
    }
    const request = source.transaction(table, "readonly").objectStore(table).getAll();
    request.onsuccess = () => resolve(request.result as unknown[]);
    request.onerror = () => reject(request.error);
  });
}

async function legacyDatabaseExists(): Promise<boolean> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return false;
  const names = await indexedDB.databases();
  return names.some((entry) => entry.name === LEGACY_DB);
}

/**
 * Copies the ledger from the old database into the new one, verifies the row
 * counts, and only then deletes the old one. A no-op when there is nothing to
 * move or the new database already holds data.
 */
export async function migrateLegacyDatabase(): Promise<void> {
  if (!(await legacyDatabaseExists())) return;

  const legacy = await openWithoutUpgrade(LEGACY_DB);
  if (!legacy) return;

  try {
    const existing = await Promise.all(LEDGER_TABLES.map((t) => db.table(t).count()));
    if (existing.some((count) => count > 0)) return; // already migrated or already in use

    // Ids are UUID strings everywhere. The old database may predate the
    // re-key entirely, so run the same remap the migration uses rather than
    // copying integers across.
    const collected: Record<string, Array<Record<string, unknown>>> = { installments: [], savingsGoals: [], goalContributions: [] };
    for (const table of LEDGER_TABLES) {
      collected[table] = (await readAll(legacy, table)) as Array<Record<string, unknown>>;
    }
    const { books: source } = remapIds(collected as LegacyBooks);

    setHooksSuppressed(true);
    try {
      for (const table of LEDGER_TABLES) {
        const rows = source[table];
        if (rows.length > 0) await db.table(table).bulkPut(rows);
      }
    } finally {
      setHooksSuppressed(false);
    }

    const copied = await Promise.all(LEDGER_TABLES.map((t) => db.table(t).count()));
    const expected = LEDGER_TABLES.map((t) => source[t].length);
    const complete = copied.every((count, i) => count === expected[i]);
    if (!complete) {
      // Leave the old database in place; the next launch retries.
      console.error("Legacy ledger copy incomplete — old database kept", { expected, copied });
      return;
    }

    legacy.close();
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(LEGACY_DB);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  } finally {
    try {
      legacy.close();
    } catch {
      /* already closed */
    }
  }
}
