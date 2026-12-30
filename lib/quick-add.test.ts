import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed } from "./db";
import { saveQuickAddTransaction } from "./quick-add";
import { newId } from "./sync/ids";

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  setHooksSuppressed(false);
});

describe("saveQuickAddTransaction", () => {
  it("rejects invalid input without writing a transaction", async () => {
    await expect(saveQuickAddTransaction({
      type: "expense", amount: 100, walletId: "missing", date: "2026-12-16T12:00", wallets: [],
    })).rejects.toThrow(/Invalid card/);
    expect(await db.transactions.count()).toBe(0);
  });

  it("waits for the deterministic cashback id before opening the write transaction", async () => {
    const card = {
      id: newId(), name: "Card", kind: "card" as const, color: "b", currency: "MXN",
      openingBalance: 0, cashbackPct: 2, createdAt: "2026-01-01",
    };
    const cash = {
      id: newId(), name: "Cash", kind: "cash" as const, color: "g", currency: "MXN",
      openingBalance: 0, createdAt: "2026-01-01",
    };
    const cat = { id: newId(), name: "Food", icon: "x", color: "a", kind: "expense" as const };
    await db.wallets.bulkAdd([card, cash]);
    await db.categories.add(cat);

    // Simulate a browser whose crypto digest resolves after the current task:
    // awaiting it inside db.transaction auto-committed the expense, then the
    // cashback add failed and QuickAdd showed the false "Couldn't save" error.
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    const digest = crypto.subtle.digest;
    crypto.subtle.digest = ((...args: Parameters<typeof realDigest>) =>
      new Promise((resolve) => setTimeout(() => resolve(realDigest(...args)), 50))) as typeof realDigest;
    try {
      await saveQuickAddTransaction({
        type: "expense",
        amount: 100,
        walletId: card.id,
        categoryId: cat.id,
        date: "2026-12-16T12:00",
        wallets: [card, cash],
      });
    } finally {
      crypto.subtle.digest = digest;
    }

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(2);
    expect(txs.find((t) => t.type === "expense")).toMatchObject({ amount: 100, cashbackEarned: 2 });
    expect(txs.find((t) => t.note === "Cashback")).toMatchObject({ amount: 2, walletId: cash.id });
  });
});
