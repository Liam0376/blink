import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed, type Installment } from "./db";
import { computeBalances, nextCyclePreview, statementAmount, statementCycleKey } from "./balances";
import { recurringFromInstallment, remainingRecurringDates } from "./recurring-schedule";
import { payInstallmentEarly } from "./installment-early-pay";
import { recurringTransactionKey, stableId } from "./sync/ids";

const cardId = "c1";
const catId = "cat-1";
const now = new Date(2026, 11, 17, 12);

function migrated(over: Partial<Installment> = {}): Installment {
  const next = new Date(2026, 11, 20, 12).toISOString();
  return {
    id: "inst-1", label: "Trail shoes", walletId: cardId, totalAmount: 1600, months: 4,
    firstPaymentDate: "2026-12-20", kind: "recurring", amount: 400, currency: "MXN",
    frequency: "monthly", nextDate: next, anchorDay: 20, endDate: "2027-03-20",
    active: true, categoryId: catId, ...over,
  };
}

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  await db.wallets.add({
    id: cardId, name: "Card", kind: "card", color: "b", currency: "MXN",
    openingBalance: 0, dueDay: 30, corteDay: 10, createdAt: "2026-01-01",
  });
  await db.categories.add({ id: catId, name: "Shopping", icon: "x", color: "a", kind: "expense" });
  await db.transactions.add({
    id: "old-tx", type: "expense", amount: 1000, currency: "MXN", walletId: cardId,
    date: new Date(2026, 11, 5, 12).toISOString(),
    createdAt: new Date(2026, 11, 5, 12).toISOString(), note: "Existing charge",
  });
  await db.installments.add(migrated());
  setHooksSuppressed(false);
});

describe("payInstallmentEarly", () => {
  it("posts the next occurrence now and adds it to the current statement cycle", async () => {
    const beforeTx = await db.transactions.toArray();
    expect(statementAmount((await db.wallets.get(cardId))!, beforeTx, now)).toBe(1000);

    const result = await payInstallmentEarly("inst-1", { now });

    const expectedId = await stableId(recurringTransactionKey("inst-1", migrated().nextDate!));
    expect(result).toEqual({
      amount: 400, transactionId: expectedId, addedToCurrentCycle: true,
      nextDate: new Date(2027, 0, 20, 12).toISOString(),
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(2);
    const posted = txs.find((t) => t.id === expectedId)!;
    expect(posted).toMatchObject({
      type: "expense", amount: 400, currency: "MXN", walletId: cardId,
      categoryId: catId, note: "Trail shoes", date: now.toISOString(),
    });
    const card = (await db.wallets.get(cardId))!;
    expect(card.statementOverride).toBe(1400);
    expect(card.statementOverrideCycle).toBe(statementCycleKey(10, now));
    expect(statementAmount(card, txs, now)).toBe(1400);

    const owed = -(computeBalances([card], txs, now).get(cardId) ?? 0);
    expect(owed).toBe(1400);
    expect(nextCyclePreview(owed, statementAmount(card, txs, now), 0)).toBe(0);

    const inst = (await db.installments.get("inst-1"))!;
    expect(inst.nextDate).toBe(new Date(2027, 0, 20, 12).toISOString());
    expect(inst.active).toBe(true);
    const remaining = remainingRecurringDates(recurringFromInstallment(inst)!)!;
    expect(remaining).toMatchObject({ count: 3, firstDate: "2027-01-20" });
    expect(inst.amount).toBe(400);
  });

  it("leaves a settled statement settled and puts the early charge in the next cycle", async () => {
    await db.transactions.add({
      id: "card-payment", type: "transfer", amount: 1000, currency: "MXN",
      walletId: "bank", toWalletId: cardId,
      date: new Date(2026, 11, 12, 12).toISOString(),
      createdAt: new Date(2026, 11, 12, 12).toISOString(),
    });
    const result = await payInstallmentEarly("inst-1", { now });
    expect(result.addedToCurrentCycle).toBe(false);
    const card = (await db.wallets.get(cardId))!;
    expect(card.statementOverride).toBeUndefined();
    const txs = await db.transactions.toArray();
    expect(statementAmount(card, txs, now)).toBe(1000);
    const owed = -(computeBalances([card], txs, now).get(cardId) ?? 0);
    expect(owed).toBe(400);
    expect(nextCyclePreview(owed, statementAmount(card, txs, now), 1000)).toBe(400);
  });

  it("keeps the row in installments and preserves tag/purchase fields", async () => {
    await db.installments.put({
      ...migrated(),
      id: "inst-tag",
      tag: "Membership",
      purchaseTransactionId: "keep-me",
      totalAmount: 1600,
      months: 4,
    });
    await payInstallmentEarly("inst-tag", { now });
    const inst = (await db.installments.get("inst-tag"))!;
    expect(inst).toMatchObject({
      kind: "recurring", tag: "Membership", purchaseTransactionId: "keep-me",
      totalAmount: 1600, months: 4,
    });
    expect(await db.recurring.count()).toBe(0);
    expect(await db.installments.count()).toBe(2);
    expect(await db.transactions.count()).toBe(2);
  });

  it("adds to remaining due while leaving a nonzero next-cycle preview unchanged", async () => {
    const postCut = new Date(2026, 11, 12, 12).toISOString();
    await db.transactions.bulkAdd([
      { id: "new-charge", type: "expense", amount: 300, currency: "MXN", walletId: cardId, date: postCut, createdAt: postCut },
      { id: "card-payment", type: "transfer", amount: 200, currency: "MXN", walletId: "bank", toWalletId: cardId, date: new Date(2026, 11, 13, 12).toISOString(), createdAt: new Date(2026, 11, 13, 12).toISOString() },
    ]);
    const beforeCard = (await db.wallets.get(cardId))!;
    const beforeTxs = await db.transactions.toArray();
    const beforeStatement = statementAmount(beforeCard, beforeTxs, now)!;
    const paid = 200;
    const owedBefore = -(computeBalances([beforeCard], beforeTxs, now).get(cardId) ?? 0);
    const nextBefore = nextCyclePreview(owedBefore, beforeStatement, paid);

    await payInstallmentEarly("inst-1", { now });
    const card = (await db.wallets.get(cardId))!;
    const txs = await db.transactions.toArray();
    const statementAfter = statementAmount(card, txs, now)!;
    const owedAfter = -(computeBalances([card], txs, now).get(cardId) ?? 0);
    expect(statementAfter - beforeStatement).toBe(400);
    expect(nextCyclePreview(owedAfter, statementAfter, paid)).toBe(nextBefore);
  });

  it("deactivates and completes when the final occurrence is paid early", async () => {
    const final: Installment = migrated({
      id: "inst-final", label: "airbnb", amount: 200, totalAmount: 200, months: 1,
      firstPaymentDate: "2026-12-23", nextDate: new Date(2026, 11, 23, 12).toISOString(),
      anchorDay: 23, endDate: "2026-12-23",
    });
    await db.installments.put(final);
    await payInstallmentEarly("inst-final", { now });
    const inst = (await db.installments.get("inst-final"))!;
    expect(inst.active).toBe(false);
    expect(remainingRecurringDates(recurringFromInstallment(inst)!)).toBeNull();
    await expect(payInstallmentEarly("inst-final", { now })).rejects.toThrow(/completed/i);
  });

  it("does not duplicate an already-posted occurrence", async () => {
    const inst = migrated();
    const existingId = await stableId(recurringTransactionKey("inst-1", inst.nextDate!));
    await db.transactions.add({
      id: existingId, type: "expense", amount: 400, currency: "MXN", walletId: cardId,
      categoryId: catId, note: "Trail shoes", date: now.toISOString(), createdAt: now.toISOString(),
    });
    await expect(payInstallmentEarly("inst-1", { now })).rejects.toThrow(/already logged/i);
    expect(await db.transactions.count()).toBe(2);
    expect((await db.installments.get("inst-1"))?.nextDate).toBe(inst.nextDate);
    expect((await db.wallets.get(cardId))?.statementOverride).toBeUndefined();
  });

  it("posts without a cycle override when the card has no cut day", async () => {
    await db.wallets.update(cardId, { corteDay: undefined });
    const result = await payInstallmentEarly("inst-1", { now });
    expect(result.addedToCurrentCycle).toBe(false);
    expect(await db.transactions.count()).toBe(2);
    const card = (await db.wallets.get(cardId))!;
    expect(card.statementOverride).toBeUndefined();
    expect(statementAmount(card, await db.transactions.toArray(), now)).toBeUndefined();
  });

  it("queues only the installment update for sync, never a recurring row", async () => {
    await db.outbox.clear();
    await payInstallmentEarly("inst-1", { now });
    for (let i = 0; i < 50; i++) {
      if (await db.outbox.get("installments:inst-1")) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const keys = (await db.outbox.toArray()).map((r) => String(r.key));
    expect(keys).toContain("installments:inst-1");
    expect(keys.some((key) => key.startsWith("recurring:"))).toBe(false);
    expect(await db.recurring.count()).toBe(0);
  });

  it("rejects purchase-kind installments", async () => {
    await db.installments.put({
      id: "purchase-1", label: "Laptop", walletId: cardId, totalAmount: 1200, months: 2,
      firstPaymentDate: "2026-12-20", createdAt: "2026-12-01T00:00:00.000Z",
    });
    await expect(payInstallmentEarly("purchase-1", { now })).rejects.toThrow(/recurring/i);
    expect(await db.transactions.count()).toBe(1);
  });
});
