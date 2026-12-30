/** Pure sync engine: apply ordering, last-write-wins, tombstones, record codec. */

export const SCHEMA_VERSION = 1;

/**
 * Parents first: IndexedDB enforces no foreign keys, so applying children
 * before parents is the only thing that can leave a first sync dangling.
 */
export const TABLE_ORDER = [
  "wallets",
  "categories",
  "transactions",
  "budgets",
  "debts",
  "recurring",
  "installments",
  "savingsGoals",
  "goalContributions",
] as const;

export type SyncTable = (typeof TABLE_ORDER)[number];

export interface RemoteRecord {
  table: SyncTable;
  id: string;
  payload: Record<string, unknown> | null;
  deleted: boolean;
  seq: number;
}

export interface OutboxRow {
  key: string;
  table: SyncTable;
  id: string;
  deleted: boolean;
}

/** Outbox primary key — namespaces by table so ids cannot collide. */
export function outboxKey(table: SyncTable, id: string): string {
  return `${table}:${id}`;
}

/** Sort by table dependency, then seq. Pure — returns a new array. */
export function sortByDependency(rows: RemoteRecord[]): RemoteRecord[] {
  return [...rows].sort(
    (a, b) =>
      TABLE_ORDER.indexOf(a.table) - TABLE_ORDER.indexOf(b.table) || a.seq - b.seq,
  );
}

/** Last-write-wins: apply when there is no local copy or the remote is newer. */
export function shouldApply(
  localSeq: number | undefined,
  remoteSeq: number,
): boolean {
  return localSeq === undefined || remoteSeq > localSeq;
}

/** Shallow copy without `image` — the receipt photo never leaves the device. */
export function stripLocalOnly<T extends Record<string, unknown>>(row: T): T {
  const out = { ...row };
  delete out.image;
  return out;
}

/**
 * Local row → push record. Tombstones (`deleted: true`) carry `payload: null`;
 * everything else carries the row itself, minus `image`.
 */
export function encodePushRecord(
  table: SyncTable,
  id: string,
  row: Record<string, unknown>,
  baseSeq: number,
): { table: SyncTable; id: string; payload: Record<string, unknown> | null; deleted: boolean; baseSeq: number } {
  if (row.deleted === true) return { table, id, payload: null, deleted: true, baseSeq };
  return { table, id, payload: stripLocalOnly(row), deleted: false, baseSeq };
}

/** Push record → row. Tombstones decode to `null`; apply clears the local row. */
export function decodeRemoteRecord(
  record: RemoteRecord,
): Record<string, unknown> | null {
  if (record.deleted || record.payload === null) return null;
  return record.payload;
}
