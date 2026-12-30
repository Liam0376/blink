import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed, type Installment } from "./db";
import { computeBalances } from "./balances";
import {
  cardInstallmentTotals, createInstallment, installmentSchedule, summarizeInstallments,
  updateInstallment, validateInstallmentInput,
} from "./installments";
import { newId } from "./sync/ids";

const inst = (over: Partial<Installment> = {}): Installment => ({
  id: newId(),
  label: "Flights",
  walletId: "card-1",
  totalAmount: 3600,
  months: 6,
  firstPaymentDate: "2027-01-18",
  createdAt: "2026-12-16T00:00:00.000Z",
  ...over,
});

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  setHooksSuppressed(false);
});

describe("installmentSchedule", () => {
  it("derives monthly amount, progress, remaining balance, and payoff date", () => {
    const s = installmentSchedule(inst(), new Date(2027, 1, 18, 12));
    expect(s.monthlyAmount).toBe(600);
    expect(s.finalPaymentAmount).toBe(600);
    expect(s.paidCount).toBe(1);
    expect(s.remainingCount).toBe(5);
    expect(s.remainingTotal).toBe(3000);
    expect(s.payoffDate).toBe("2027-06-18");
  });

  it("clamps month-end dates without drifting to the 28th", () => {
    const i = inst({ months: 3, firstPaymentDate: "2027-01-31", totalAmount: 300 });
    expect(installmentSchedule(i, new Date(2027, 0, 31, 12)).payoffDate).toBe("2027-03-31");
    const march = installmentSchedule(i, new Date(2027, 2, 1, 12));
    expect(march.paidCount).toBe(2);
    expect(march.nextPaymentDate).toBe("2027-03-31");
  });

  it("adjusts the final payment so cents sum to the total", () => {
    const s = installmentSchedule(inst({ totalAmount: 100, months: 3 }), new Date(2026, 11, 16));
    expect(s.monthlyAmount).toBe(33.33);
    expect(s.finalPaymentAmount).toBe(33.34);
    expect(s.remainingTotal).toBe(100);
    const afterFirst = installmentSchedule(inst({ totalAmount: 100, months: 3 }), new Date(2027, 1, 18));
    expect(afterFirst.remainingTotal).toBe(66.67);
  });

  it("marks completed schedules with zero remaining", () => {
    const s = installmentSchedule(inst(), new Date(2027, 5, 19));
    expect(s.paidCount).toBe(6);
    expect(s.remainingCount).toBe(0);
    expect(s.remainingTotal).toBe(0);
    expect(s.nextPaymentDate).toBeNull();
  });

  it("counts a payment made only on the next local day", () => {
    const i = inst({ firstPaymentDate: "2027-01-18" });
    expect(installmentSchedule(i, new Date(2027, 0, 18, 23, 59)).paidCount).toBe(0);
    expect(installmentSchedule(i, new Date(2027, 0, 19, 0, 1)).paidCount).toBe(1);
  });

  it("aggregates monthly, remaining, and latest payoff across installments", () => {
    const now = new Date(2026, 11, 16, 12);
    const list = [
      inst({ label: "Flights", totalAmount: 3600, months: 6, firstPaymentDate: "2026-12-18" }),
      inst({ label: "Screen", totalAmount: 12000, months: 12, firstPaymentDate: "2026-12-18" }),
      inst({ label: "Phone", totalAmount: 9600, months: 12, firstPaymentDate: "2026-12-18" }),
    ];
    const s = summarizeInstallments(list, now);
    expect(s).toEqual({ activeCount: 3, monthlyTotal: 2400, remainingTotal: 25200, payoffDate: "2027-11-18" });
  });

  it("derives legacy recurring schedule progress and includes legacy rows in totals", () => {
    const recurringKind: Installment = {
      ...inst({ totalAmount: 600, months: 3 }),
      kind: "recurring", amount: 200, currency: "MXN", frequency: "monthly",
      nextDate: "2026-12-18T12:00:00.000Z", anchorDay: 18, endDate: "2027-02-18", active: true,
    };
    const now = new Date(2026, 11, 16);
    expect(installmentSchedule(recurringKind, now)).toMatchObject({
      monthlyAmount: 200,
      paidCount: 0,
      remainingCount: 3,
      remainingTotal: 600,
      nextPaymentDate: "2026-12-18",
      nextPaymentAmount: 200,
    });
    expect(cardInstallmentTotals([inst({ totalAmount: 600, months: 3 }), recurringKind], "card-1", now)).toEqual({
      remainingTotal: 1200, currentMonthly: 400,
    });
    expect(summarizeInstallments([recurringKind], now)).toEqual({
      activeCount: 1, monthlyTotal: 200, remainingTotal: 600, payoffDate: "2027-03-18",
    });
    expect(summarizeInstallments([
      inst({ totalAmount: 3600, months: 6, firstPaymentDate: "2027-01-18" }),
      recurringKind,
    ], now)).toEqual({
      activeCount: 2, monthlyTotal: 800, remainingTotal: 4200, payoffDate: "2027-06-18",
    });
  });

  it("treats inactive or exhausted legacy recurring rows as completed", () => {
    const now = new Date(2026, 11, 30, 12);
    const inactive: Installment = {
      ...inst({ totalAmount: 600, months: 3 }),
      kind: "recurring", amount: 200, currency: "MXN", frequency: "monthly",
      nextDate: "2026-12-18T12:00:00.000Z", anchorDay: 18, endDate: "2027-02-18", active: false,
    };
    const exhausted: Installment = {
      ...inactive,
      id: newId(), active: true, nextDate: "2027-03-18T12:00:00.000Z", endDate: "2027-02-18",
    };
    expect(installmentSchedule(inactive, now)).toMatchObject({
      remainingCount: 0, remainingTotal: 0, nextPaymentDate: null, nextPaymentAmount: null,
    });
    expect(installmentSchedule(exhausted, now)).toMatchObject({
      remainingCount: 0, remainingTotal: 0, nextPaymentDate: null, nextPaymentAmount: null,
    });
    expect(summarizeInstallments([inactive, exhausted], now)).toEqual({
      activeCount: 0, monthlyTotal: 0, remainingTotal: 0, payoffDate: null,
    });
  });

  it("computes card-level remaining and monthly totals", () => {
    const list = [
      inst({ walletId: "card-1", totalAmount: 1200, months: 6, firstPaymentDate: "2026-12-18" }),
      inst({ walletId: "card-2", totalAmount: 5000, months: 5, firstPaymentDate: "2026-12-18" }),
    ];
    expect(cardInstallmentTotals(list, "card-1", new Date(2026, 11, 16))).toEqual({ remainingTotal: 1200, currentMonthly: 200 });
  });
});

describe("installment creation", () => {
  async function seed() {
    const card = { id: newId(), name: "Card", kind: "card" as const, color: "b", currency: "MXN", openingBalance: 0, createdAt: "2026-01-01" };
    const cash = { id: newId(), name: "Cash", kind: "cash" as const, color: "g", currency: "MXN", openingBalance: 0, createdAt: "2026-01-01" };
    const cat = { id: newId(), name: "Travel", icon: "x", color: "a", kind: "expense" as const };
    await db.wallets.bulkAdd([card, cash]);
    await db.categories.add(cat);
    return { card, cash, cat };
  }

  it("posts one linked card expense by default and leaves balance math to the ledger", async () => {
    const { card, cat } = await seed();
    const saved = await createInstallment({
      label: "Flights", walletId: card.id, totalAmount: 3600, months: 6,
      firstPaymentDate: "2027-01-18", categoryId: cat.id,
    });
    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ type: "expense", amount: 3600, walletId: card.id, categoryId: cat.id });
    expect(saved.purchaseTransactionId).toBe(txs[0].id);
    expect(computeBalances([card], txs).get(card.id)).toBe(-3600);
  });

  it("supports tracking-only creation", async () => {
    const { card } = await seed();
    const saved = await createInstallment({
      label: "Flights", walletId: card.id, totalAmount: 3600, months: 6,
      firstPaymentDate: "2027-01-18", postPurchase: false,
    });
    expect(saved.purchaseTransactionId).toBeUndefined();
    expect(await db.transactions.count()).toBe(0);
  });

  it("edits schedule metadata without duplicating or removing the posted transaction", async () => {
    const { card } = await seed();
    const saved = await createInstallment({
      label: "Flights", walletId: card.id, totalAmount: 3600, months: 6, firstPaymentDate: "2027-01-18",
    });
    const txId = saved.purchaseTransactionId;
    const edited = await updateInstallment(saved.id!, {
      label: "Flights 2", walletId: card.id, totalAmount: 4200, months: 7, firstPaymentDate: "2027-02-18",
    });
    expect(edited).toMatchObject({ label: "Flights 2", totalAmount: 4200, months: 7, purchaseTransactionId: txId });
    expect(await db.transactions.count()).toBe(1);
    expect((await db.transactions.get(txId!))?.amount).toBe(3600);
  });

  it("refuses purchase editing on a legacy recurring schedule", async () => {
    await db.installments.add({
      id: "mig-1", label: "Trail shoes", walletId: "card-1", totalAmount: 800, months: 2,
      firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
      frequency: "monthly", nextDate: "2026-12-18T12:00:00.000Z", endDate: "2027-01-18", active: true,
    });
    await expect(updateInstallment("mig-1", {
      label: "Changed", walletId: "card-1", totalAmount: 800, months: 2, firstPaymentDate: "2026-12-18",
    })).rejects.toThrow(/cannot be edited/i);
  });

  it("rejects non-card wallets, bad input, and missing categories", async () => {
    const { card, cash } = await seed();
    expect(validateInstallmentInput({ label: "", walletId: card.id, totalAmount: 10, months: 1, firstPaymentDate: "2027-01-18" })).toMatch(/name/i);
    expect(validateInstallmentInput({ label: "x", walletId: card.id, totalAmount: 0, months: 1, firstPaymentDate: "2027-01-18" })).toMatch(/amount/i);
    expect(validateInstallmentInput({ label: "x", walletId: card.id, totalAmount: 10, months: 1.5, firstPaymentDate: "2027-01-18" })).toMatch(/months/i);
    expect(validateInstallmentInput({ label: "x", walletId: card.id, totalAmount: 10, months: 1, firstPaymentDate: "2027-02-30" })).toMatch(/date/i);
    await expect(createInstallment({ label: "x", walletId: cash.id, totalAmount: 10, months: 1, firstPaymentDate: "2027-01-18" })).rejects.toThrow(/credit card/i);
    await expect(createInstallment({ label: "x", walletId: card.id, totalAmount: 10, months: 1, firstPaymentDate: "2027-01-18", categoryId: "missing" })).rejects.toThrow(/category/i);
  });
});
