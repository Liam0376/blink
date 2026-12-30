import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed } from "./db";
import { dedupeStarterDuplicates, seedIfEmpty } from "./seed";
import { newId } from "./sync/ids";

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  setHooksSuppressed(false);
});

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not reached");
}

/** Add an untouched copy of the starter ledger with provably larger ids. */
async function duplicateStarterLedger() {
  await seedIfEmpty(false);
  const wallets = await db.wallets.toArray();
  const categories = await db.categories.toArray();

  const cloneCatId = new Map<string, string>();
  categories.forEach((category, index) => {
    cloneCatId.set(category.id!, `ffffffff-ffff-4fff-8fff-${String(index + 1).padStart(12, "0")}`);
  });

  setHooksSuppressed(true);
  try {
    await db.categories.bulkAdd(
      categories.map((category) => ({
        ...category,
        id: cloneCatId.get(category.id!)!,
        ...(category.parentId ? { parentId: cloneCatId.get(category.parentId) } : {}),
      })),
    );
    await db.wallets.bulkAdd(
      wallets.map((w, index) => ({
        ...w,
        id: `ffffffff-ffff-4fff-8fff-${String(index + 101).padStart(12, "0")}`,
        createdAt: "2099-01-01T00:00:00.000Z",
      })),
    );
  } finally {
    setHooksSuppressed(false);
  }

  return { wallets, categories, cloneCatId };
}

describe("dedupeStarterDuplicates", () => {
  it("removes untouched starter clones and remaps every foreign key to the survivor", async () => {
    const { wallets, categories, cloneCatId } = await duplicateStarterLedger();
    const cash = wallets.find((w) => w.name === "Cash")!;
    const card = wallets.find((w) => w.name === "Main card")!;
    const food = categories.find((c) => c.name === "Food")!;

    const allWallets = await db.wallets.toArray();
    const cloneCash = allWallets.find((w) => w.name === "Cash" && w.id !== cash.id)!;
    const cloneCard = allWallets.find((w) => w.name === "Main card" && w.id !== card.id)!;
    const cloneFoodId = cloneCatId.get(food.id!)!;

    const tx = {
      id: newId(),
      type: "expense" as const,
      amount: 125,
      currency: "MXN",
      walletId: cloneCash.id!,
      toWalletId: cloneCard.id!,
      categoryId: cloneFoodId,
      date: "2026-12-01",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const budget = {
      id: newId(), label: "Food", period: "month" as const, limit: 1000, currency: "MXN", categoryId: cloneFoodId,
    };
    const recurring = {
      id: newId(), label: "Rent", type: "transfer" as const, amount: 50, currency: "MXN",
      walletId: cloneCash.id!, toWalletId: cloneCard.id!, categoryId: cloneFoodId,
      nextDate: "2027-01-01", frequency: "monthly" as const,
    };
    setHooksSuppressed(true);
    await db.transactions.add(tx);
    await db.budgets.add(budget);
    await db.recurring.add(recurring);
    setHooksSuppressed(false);

    const changed = await dedupeStarterDuplicates();
    expect(changed).toBe(17);

    const survivingWallets = await db.wallets.toArray();
    const survivingCategories = await db.categories.toArray();
    expect(survivingWallets.map((w) => w.id).sort()).toEqual(wallets.map((w) => w.id).sort());
    expect(survivingCategories.map((c) => c.id).sort()).toEqual(categories.map((c) => c.id).sort());

    expect((await db.transactions.get(tx.id))?.walletId).toBe(cash.id);
    expect((await db.transactions.get(tx.id))?.toWalletId).toBe(card.id);
    expect((await db.transactions.get(tx.id))?.categoryId).toBe(food.id);
    expect((await db.budgets.get(budget.id))?.categoryId).toBe(food.id);
    expect((await db.recurring.get(recurring.id))?.walletId).toBe(cash.id);
    expect((await db.recurring.get(recurring.id))?.toWalletId).toBe(card.id);
    expect((await db.recurring.get(recurring.id))?.categoryId).toBe(food.id);

    await until(async () => (await db.outbox.get(`categories:${cloneFoodId}`))?.deleted === true);
    expect((await db.outbox.get(`wallets:${cloneCash.id}`))?.deleted).toBe(true);
    expect((await db.outbox.get(`transactions:${tx.id}`))?.deleted).toBe(false);
    expect((await db.outbox.get(`budgets:${budget.id}`))?.deleted).toBe(false);
    expect((await db.outbox.get(`recurring:${recurring.id}`))?.deleted).toBe(false);

    const outboxSize = await db.outbox.count();
    expect(await dedupeStarterDuplicates()).toBe(0);
    expect(await db.outbox.count()).toBe(outboxSize);
  });

  it("keeps edited duplicates alone and only deletes untouched starter clones", async () => {
    const { wallets, categories, cloneCatId } = await duplicateStarterLedger();
    const food = categories.find((c) => c.name === "Food")!;
    const cloneFoodId = cloneCatId.get(food.id!)!;
    setHooksSuppressed(true);
    await db.categories.update(cloneFoodId, { icon: "🍕" });
    setHooksSuppressed(false);

    await dedupeStarterDuplicates();

    expect(await db.wallets.count()).toBe(wallets.length);
    expect((await db.categories.get(food.id!))).toBeDefined();
    expect((await db.categories.get(cloneFoodId))?.icon).toBe("🍕");
    expect(await db.categories.count()).toBe(categories.length + 1);
  });
});
