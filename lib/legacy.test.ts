import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed } from "./db";
import { migrateLegacyDatabase, migrateLegacyStorage } from "./legacy";
import { newId } from "./sync/ids";

const LEGACY_DB = "toque-personal";

const STORES = {
  wallets: "id, name, archived, createdAt",
  categories: "id, kind, parentId",
  transactions: "id, date, walletId, categoryId, type, createdAt",
  budgets: "id, period, categoryId",
  debts: "id, settled, createdAt",
  recurring: "id, nextDate, active",
};

/** Builds the old database shape and fills it, as a pre-rename install would be. */
async function seedLegacy() {
  const legacy = new Dexie(LEGACY_DB);
  legacy.version(4).stores(STORES);
  await legacy.open();
  await legacy.table("wallets").bulkPut([
    { id: "w1", name: "Efectivo", kind: "cash", color: "g", currency: "CRC", createdAt: "2026-01-01" },
    { id: "w2", name: "Visa", kind: "card", color: "b", currency: "CRC", createdAt: "2026-01-01" },
  ]);
  await legacy.table("categories").put({ id: "c1", name: "Comida", icon: "x", color: "r", kind: "expense" });
  await legacy.table("transactions").put({
    id: "t1", type: "expense", amount: 100, currency: "CRC",
    walletId: "w1", categoryId: "c1", date: "2026-01-02", createdAt: "2026-01-02",
  });
  legacy.close();
}

/**
 * The pre-UUID shape: auto-increment integers. A database that never ran the
 * re-key still looks like this, and the copy must not carry integers across.
 */
async function seedLegacyNumericIds() {
  const legacy = new Dexie(LEGACY_DB);
  legacy.version(2).stores({
    wallets: "++id, name, archived, createdAt",
    categories: "++id, kind, parentId",
    transactions: "++id, date, walletId, categoryId, type, createdAt",
    budgets: "++id, period, categoryId",
    debts: "++id, settled, createdAt",
    recurring: "++id, nextDate, active",
  });
  await legacy.open();
  const wid = await legacy.table("wallets").add({ name: "Efectivo", kind: "cash", color: "g", currency: "CRC", createdAt: "2026-01-01" });
  const cid = await legacy.table("categories").add({ name: "Comida", icon: "x", color: "r", kind: "expense" });
  await legacy.table("categories").add({ name: "Restaurante", icon: "x", color: "r", kind: "expense", parentId: cid });
  await legacy.table("transactions").add({
    type: "expense", amount: 100, currency: "CRC",
    walletId: wid, categoryId: cid, date: "2026-01-02", createdAt: "2026-01-02",
  });
  legacy.close();
  return { wid, cid };
}

async function legacyExists(): Promise<boolean> {
  const names = await indexedDB.databases();
  return names.some((e) => e.name === LEGACY_DB);
}

function storageStub() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as unknown as Storage;
  (globalThis as unknown as { localStorage: Storage }).localStorage = storage;
  return store;
}

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  setHooksSuppressed(false);
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(LEGACY_DB);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
});

describe("migrateLegacyDatabase", () => {
  it("moves the whole ledger across and removes the old database", async () => {
    await seedLegacy();
    await migrateLegacyDatabase();

    expect(await db.wallets.count()).toBe(2);
    expect(await db.categories.count()).toBe(1);
    expect(await db.transactions.count()).toBe(1);

    // Ids are re-keyed on the way in, so look rows up by name, not by the
    // literal they had in the old database.
    const efectivo = (await db.wallets.toArray()).find((w) => w.name === "Efectivo")!;
    const tx = (await db.transactions.toArray())[0];
    expect(tx.walletId).toBe(efectivo.id);
    expect(await db.wallets.get(tx.walletId)).toBeDefined();
    expect(await legacyExists()).toBe(false);
  });

  it("does nothing when there is no old database", async () => {
    await migrateLegacyDatabase();
    expect(await db.wallets.count()).toBe(0);
  });

  it("never overwrites a ledger that already has data", async () => {
    await db.wallets.put({ id: newId(), name: "Mine", kind: "cash", color: "g", currency: "CRC", createdAt: "2026-02-02" });
    await seedLegacy();
    await migrateLegacyDatabase();

    expect(await db.wallets.count()).toBe(1);
    expect((await db.wallets.toArray())[0].name).toBe("Mine");
  });

  it("is idempotent", async () => {
    await seedLegacy();
    await migrateLegacyDatabase();
    await migrateLegacyDatabase();
    expect(await db.wallets.count()).toBe(2);
    expect(await db.transactions.count()).toBe(1);
  });

  it("re-keys integer ids so the copied ledger obeys the UUID invariant", async () => {
    await seedLegacyNumericIds();
    await migrateLegacyDatabase();

    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const wallets = await db.wallets.toArray();
    const cats = await db.categories.toArray();
    const txs = await db.transactions.toArray();

    for (const row of [...wallets, ...cats, ...txs]) {
      expect(typeof row.id).toBe("string");
      expect(row.id).toMatch(UUID);
    }

    // Every foreign key still points at the same logical row.
    const restaurante = cats.find((c) => c.name === "Restaurante")!;
    const comida = cats.find((c) => c.name === "Comida")!;
    expect(restaurante.parentId).toBe(comida.id);
    expect(txs[0].walletId).toBe(wallets[0].id);
    expect(txs[0].categoryId).toBe(comida.id);
  });
});

describe("migrateLegacyStorage", () => {
  it("moves each key across and clears the old one", () => {
    const store = storageStub();
    store.set("toque:dark", "1");
    store.set("toque:lastWallet", "w1");
    store.set("toque:lastBackupAt", "2026-01-01");

    migrateLegacyStorage();

    expect(store.get("blink:dark")).toBe("1");
    expect(store.get("blink:lastWallet")).toBe("w1");
    expect(store.get("blink:lastBackupAt")).toBe("2026-01-01");
    expect(store.has("toque:dark")).toBe(false);
    expect(store.has("toque:lastWallet")).toBe(false);
    expect(store.has("toque:lastBackupAt")).toBe(false);
  });

  it("keeps an existing new value rather than clobbering it", () => {
    const store = storageStub();
    store.set("toque:dark", "1");
    store.set("blink:dark", "0");

    migrateLegacyStorage();

    expect(store.get("blink:dark")).toBe("0");
    expect(store.has("toque:dark")).toBe(false);
  });

  it("is a no-op when there is nothing to move", () => {
    const store = storageStub();
    migrateLegacyStorage();
    expect(store.size).toBe(0);
  });
});
