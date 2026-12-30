import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed, type Installment, type Recurring, type Wallet } from "./db";
import { computeBalances } from "./balances";
import {
  canLogRecurringPayment,
  collectLegacyRecurringPayments,
  collectRecurringPayments,
  deleteRecurringPayment,
  logRecurringPayment,
  normalizeRecurringTag,
  saveRecurringPayment,
  toRecurringShape,
  updateRecurringPayment,
} from "./recurring-payments";
import { monthlyCommitments, monthlyEquivalent, recurringMonthlyTotals } from "./monthly-commitments";

const card: Wallet = {
  id: "card-1", name: "Card", kind: "card", color: "b", currency: "MXN",
  openingBalance: 0, dueDay: 20, corteDay: 10, createdAt: "2026-01-01",
};
const cash: Wallet = {
  id: "cash-1", name: "Cash", kind: "cash", color: "g", currency: "MXN",
  openingBalance: 1000, createdAt: "2026-01-01",
};
const usdCard: Wallet = {
  id: "card-usd", name: "USD Card", kind: "card", color: "u", currency: "USD",
  openingBalance: 0, createdAt: "2026-01-01",
};

function recurringRow(over: Partial<Recurring> & { id: string }): Recurring {
  return {
    label: "Apple Music", type: "expense", amount: 75, currency: "MXN", walletId: "card-1",
    nextDate: "2027-01-06T12:00:00.000Z", frequency: "monthly", active: true, anchorDay: 6,
    ...over,
  };
}

function legacyRow(over: Partial<Installment> & { id: string }): Installment {
  return {
    label: "Trail shoes", walletId: "card-1", totalAmount: 1600, months: 4,
    firstPaymentDate: "2026-12-20", kind: "recurring", amount: 400, currency: "MXN",
    frequency: "monthly", nextDate: "2026-12-20T12:00:00.000Z", anchorDay: 20,
    endDate: "2027-03-20", active: true, ...over,
  };
}

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  await db.wallets.bulkAdd([card, cash, usdCard]);
  await db.categories.add({ id: "cat-1", name: "Bills", icon: "x", color: "a", kind: "expense" });
  await db.transactions.add({
    id: "11111111-1111-4111-8111-111111111111", type: "expense", amount: 123.45, currency: "MXN",
    walletId: "card-1", date: "2026-12-01T12:00:00.000Z", createdAt: "2026-12-01T12:00:00.000Z",
    note: "existing",
  });
  setHooksSuppressed(false);
});

describe("collectRecurringPayments", () => {
  it("returns recurring rows only and dedupes duplicate ids within recurring", () => {
    const recurring = [
      recurringRow({ id: "rec-1" }),
      recurringRow({ id: "shared-id", label: "From recurring", amount: 100 }),
      recurringRow({ id: "shared-id", label: "Duplicate recurring", amount: 999 }),
    ];
    const installments = [
      legacyRow({ id: "legacy-1" }),
      legacyRow({ id: "shared-id", label: "From legacy", amount: 999 }),
    ];
    const rows = collectRecurringPayments(recurring, installments, [card, cash]);
    expect(rows.map((p) => `${p.source}:${p.id}`)).toEqual([
      "recurring:rec-1", "recurring:shared-id",
    ]);
    expect(rows.find((p) => p.id === "shared-id")).toMatchObject({
      source: "recurring", label: "From recurring", amount: 100,
    });
    expect(collectRecurringPayments([], [legacyRow({ id: "legacy-1" })], [card])).toEqual([]);
  });

  it("keeps duplicate labels across tables separate: transfer in recurring, expense in installments", () => {
    const recurring = [
      recurringRow({
        id: "transfer-1", label: "Shared transfer", type: "transfer", amount: 1250.5,
        walletId: "cash-1", toWalletId: "card-1", endDate: "2027-05-23",
      }),
    ];
    const installments = [
      legacyRow({
        id: "legacy-shared-transfer", label: "Shared transfer", amount: 1250.5, totalAmount: 6252.5, months: 5,
        endDate: "2027-05-14",
      }),
    ];
    const rows = collectRecurringPayments(recurring, installments, [card, cash]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "transfer-1", source: "recurring", type: "transfer", toWalletId: "card-1",
    });
    expect(rows.some((p) => p.id === "legacy-shared-transfer")).toBe(false);
    expect(monthlyCommitments({ recurring, installments, wallets: [card, cash] })).toEqual([
      {
        currency: "MXN", recurring: 0, installments: 1250.5, total: 1250.5,
        recurringCount: 0, installmentsCount: 1,
      },
    ]);
  });

  it("legacy views stay visible but non-postable for auto-log without feeding the recurring list", () => {
    const missing = legacyRow({ id: "missing-fields", amount: undefined, currency: undefined, frequency: undefined, nextDate: undefined });
    const badDate = legacyRow({ id: "bad-date", nextDate: "not-a-date" });
    const badEnd = legacyRow({ id: "bad-end", endDate: "not-a-date" });
    const all = [missing, badDate, badEnd];
    expect(collectRecurringPayments([], all, [card])).toEqual([]);
    const legacy = collectLegacyRecurringPayments(all, [card]);
    expect(legacy).toHaveLength(3);
    const missingView = legacy.find((p) => p.id === "missing-fields")!;
    expect(missingView.valid).toBe(false);
    expect(missingView.currency).toBe("MXN"); // fallback to linked wallet
    expect(canLogRecurringPayment(missingView)).toBe(false);
    expect(canLogRecurringPayment(legacy.find((p) => p.id === "bad-date")!)).toBe(false);
    expect(canLogRecurringPayment(legacy.find((p) => p.id === "bad-end")!)).toBe(false);
    expect(recurringMonthlyTotals(legacy)).toEqual([]);
  });

  it("keeps malformed recurring rows visible but non-postable", () => {
    const missing = recurringRow({ id: "missing-fields", amount: 0 });
    const badDate = recurringRow({ id: "bad-date", nextDate: "not-a-date" });
    const badEnd = recurringRow({ id: "bad-end", endDate: "not-a-date" });
    const rows = collectRecurringPayments([missing, badDate, badEnd]);
    expect(rows).toHaveLength(3);
    expect(rows.find((p) => p.id === "missing-fields")?.valid).toBe(false);
    expect(canLogRecurringPayment(rows.find((p) => p.id === "missing-fields")!)).toBe(false);
    expect(canLogRecurringPayment(rows.find((p) => p.id === "bad-date")!)).toBe(false);
    expect(canLogRecurringPayment(rows.find((p) => p.id === "bad-end")!)).toBe(false);
    expect(recurringMonthlyTotals(rows)).toEqual([{ currency: "MXN", total: 150, count: 2 }]);
  });

  it("toRecurringShape carries recurring fields and tag", () => {
    const rows = collectRecurringPayments([recurringRow({ id: "rec-1", tag: "Membership" })]);
    expect(toRecurringShape(rows[0])).toMatchObject({
      id: "rec-1", type: "expense", label: "Apple Music", amount: 75, currency: "MXN",
      walletId: "card-1", frequency: "monthly", active: true, tag: "Membership",
    });
  });

  it("normalizes tags to trimmed max-40 strings and clears empty", () => {
    expect(normalizeRecurringTag("  Membership  ")).toBe("Membership");
    expect(normalizeRecurringTag("   ")).toBeUndefined();
    expect(normalizeRecurringTag(undefined)).toBeUndefined();
    expect(normalizeRecurringTag("x".repeat(60))).toHaveLength(40);
  });
});

describe("recurring payment actions", () => {
  it("saves a finite membership in recurring only, without touching installments or ledger", async () => {
    const walletsBefore = await db.wallets.toArray();
    const txsBefore = await db.transactions.toArray();
    const saved = await saveRecurringPayment({
      label: "Gym", type: "expense", amount: 800, currency: "MXN", walletId: "card-1",
      frequency: "monthly", nextDate: "2027-01-15", endDate: "2027-12-15", tag: " Membership ",
    });
    expect(saved).toMatchObject({ label: "Gym", amount: 800, active: true, tag: "Membership", endDate: "2027-12-15" });
    expect(await db.installments.count()).toBe(0);
    expect(await db.recurring.get(saved.id!)).toMatchObject({ label: "Gym", tag: "Membership" });
    expect(await db.wallets.toArray()).toEqual(walletsBefore);
    expect(await db.transactions.toArray()).toEqual(txsBefore);
    const balances = computeBalances(await db.wallets.toArray(), await db.transactions.toArray());
    expect(balances.get("card-1")).toBe(-123.45);
  });

  it("edits recurring in place, preserves anchor on unchanged date, clears tag/endDate", async () => {
    const saved = await saveRecurringPayment({
      label: "Insurance", type: "expense", amount: 1200, currency: "MXN", walletId: "card-1",
      frequency: "yearly", nextDate: "2027-01-31", endDate: "2027-12-31", tag: "Service",
    });
    const rows = collectRecurringPayments(await db.recurring.toArray());
    const edited = await updateRecurringPayment(rows[0], {
      label: "Insurance 2", type: "expense", amount: 1300, currency: "MXN", walletId: "card-1",
      frequency: "yearly", nextDate: "2027-01-31", endDate: undefined, tag: "",
    });
    expect(edited).toMatchObject({ label: "Insurance 2", amount: 1300, anchorDay: 31 });
    expect(edited.tag).toBeUndefined();
    expect(edited.endDate).toBeUndefined();
    expect(await db.installments.count()).toBe(0);
    const raw = (await db.recurring.get(saved.id!))!;
    expect(raw.anchorDay).toBe(31);
    expect(raw.tag).toBeUndefined();
    expect(raw.endDate).toBeUndefined();
  });

  it("rejects legacy installment rows in recurring edit, delete and log actions", async () => {
    await db.installments.add(legacyRow({ id: "legacy-1", tag: "Subscription" }));
    const txsBefore = await db.transactions.toArray();
    const legacy = collectLegacyRecurringPayments(await db.installments.toArray(), [card]);
    const input = {
      label: "Changed", type: "expense" as const, amount: 500, currency: "MXN" as const,
      walletId: "card-1", frequency: "monthly" as const, nextDate: "2026-12-20",
    };
    await expect(updateRecurringPayment(legacy[0], input)).rejects.toThrow(/Installment purchases/i);
    await expect(deleteRecurringPayment(legacy[0])).rejects.toThrow(/Installment purchases/i);
    await expect(logRecurringPayment(legacy[0], { now: new Date(2026, 11, 17, 12), wallets: [card] }))
      .rejects.toThrow(/Installment purchases/i);
    expect(await db.installments.get("legacy-1")).toMatchObject({
      label: "Trail shoes", amount: 400, tag: "Subscription", active: true,
      nextDate: "2026-12-20T12:00:00.000Z",
    });
    expect(await db.recurring.count()).toBe(0);
    expect(await db.transactions.toArray()).toEqual(txsBefore);
  });

  it("deletes only the recurring record and never touches installments or the ledger", async () => {
    await db.recurring.add(recurringRow({ id: "rec-1" }));
    await db.installments.add(legacyRow({ id: "legacy-1" }));
    const txsBefore = await db.transactions.toArray();
    const rows = collectRecurringPayments(await db.recurring.toArray(), await db.installments.toArray(), [card]);
    await deleteRecurringPayment(rows[0]);
    expect(await db.recurring.get("rec-1")).toBeUndefined();
    expect(await db.installments.get("legacy-1")).toBeDefined();
    expect(await db.transactions.toArray()).toEqual(txsBefore);
  });

  it("same id across tables stays separate; deleting the recurring row leaves the installment", async () => {
    await db.recurring.add(recurringRow({ id: "dup" }));
    await db.installments.add(legacyRow({ id: "dup" }));
    const rows = collectRecurringPayments(await db.recurring.toArray(), await db.installments.toArray(), [card]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "dup", source: "recurring" });
    await deleteRecurringPayment(rows[0]);
    expect(await db.recurring.get("dup")).toBeUndefined();
    expect(await db.installments.get("dup")).toBeDefined();
  });

  it("queues outbox entries only for the recurring row edited from Recurring payments", async () => {
    await db.outbox.clear();
    await db.recurring.add(recurringRow({ id: "rec-1" }));
    const waitOutbox = async (key: string) => {
      for (let i = 0; i < 50; i++) {
        if (await db.outbox.get(key)) return;
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    await waitOutbox("recurring:rec-1");
    await db.outbox.clear();
    const rows = collectRecurringPayments(await db.recurring.toArray());
    await updateRecurringPayment(rows[0], {
      label: "Apple Music", type: "expense", amount: 80, currency: "MXN", walletId: "card-1",
      frequency: "monthly", nextDate: "2027-01-06", tag: "Subscription",
    });
    await waitOutbox("recurring:rec-1");
    expect((await db.outbox.toArray()).map((r) => r.key)).toEqual(["recurring:rec-1"]);
    expect(await db.installments.count()).toBe(0);
  });

  it("logs a new recurring row once, advances next date even when future, and leaves installments empty", async () => {
    await db.recurring.add(recurringRow({ id: "rec-1", nextDate: "2027-01-06T12:00:00.000Z" }));
    const now = new Date(2026, 11, 30, 12);
    const rows = collectRecurringPayments(await db.recurring.toArray(), await db.installments.toArray(), [card]);
    const result = await logRecurringPayment(rows[0], { now, wallets: [card, cash, usdCard] });
    expect(result.posted).toBe(true);
    const row = (await db.recurring.get("rec-1"))!;
    expect(row.nextDate).not.toBe("2027-01-06T12:00:00.000Z");
    expect(new Date(row.nextDate).getMonth()).toBe(1);
    expect(result.nextDate).toBe(row.nextDate);
    expect(await db.transactions.count()).toBe(2);
    expect(await db.installments.count()).toBe(0);
  });

  it("does not duplicate a recurring occurrence already posted", async () => {
    await db.recurring.add(recurringRow({ id: "rec-1", nextDate: "2027-01-06T12:00:00.000Z" }));
    const now = new Date(2026, 11, 30, 12);
    const rows = collectRecurringPayments(await db.recurring.toArray());
    await logRecurringPayment(rows[0], { now, wallets: [card, cash, usdCard] });
    const again = collectRecurringPayments(await db.recurring.toArray());
    // Reposting the same occurrence id is impossible after schedule advance,
    // and even a stale view with the old nextDate cannot duplicate it.
    const stale = { ...rows[0] };
    await db.recurring.update("rec-1", { nextDate: "2027-01-06T12:00:00.000Z" });
    await logRecurringPayment(stale, { now, wallets: [card, cash, usdCard] });
    expect(await db.transactions.count()).toBe(2);
    expect(again).toHaveLength(1);
  });
});

// Keep monthlyEquivalent referenced here so tag/frequency helpers stay covered together.
describe("recurring payment helper edges", () => {
  it("monthly equivalent mirrors shared helper", () => {
    expect(monthlyEquivalent(300, "weekly")).toBe(1300);
    expect(monthlyEquivalent(1200, "yearly")).toBe(100);
  });
});
