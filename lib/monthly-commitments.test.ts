import { describe, expect, it } from "vitest";
import type { Installment, Recurring, Wallet } from "./db";
import { collectRecurringPayments } from "./recurring-payments";
import {
  installmentMonthlyTotals,
  monthlyCommitments,
  monthlyEquivalent,
  monthlyEquivalentCents,
  recurringMonthlyTotals,
} from "./monthly-commitments";

const now = new Date(2026, 11, 30, 12);

const cardMxn: Wallet = {
  id: "card-mxn", name: "MXN Card", kind: "card", color: "m", currency: "MXN",
  createdAt: "2026-01-01",
};
const cardUsd: Wallet = {
  id: "card-usd", name: "USD Card", kind: "card", color: "u", currency: "USD",
  createdAt: "2026-01-01",
};
const cashMxn: Wallet = {
  id: "cash-mxn", name: "Cash", kind: "cash", color: "c", currency: "MXN",
  createdAt: "2026-01-01",
};

function rec(over: Partial<Recurring> & { id: string }): Recurring {
  return {
    label: "Payment", type: "expense", amount: 100, currency: "MXN", walletId: "card-mxn",
    nextDate: "2027-01-15T12:00:00.000Z", frequency: "monthly", active: true, ...over,
  };
}

function legacy(over: Partial<Installment> & { id: string }): Installment {
  return {
    label: "Legacy", walletId: "card-mxn", totalAmount: 1200, months: 2,
    firstPaymentDate: "2026-12-18", kind: "recurring", amount: 600, currency: "MXN",
    frequency: "monthly", nextDate: "2027-01-18T12:00:00.000Z", endDate: "2027-02-18",
    active: true, ...over,
  };
}

function purchase(over: Partial<Installment> & { id: string }): Installment {
  return {
    label: "Laptop", walletId: "card-mxn", totalAmount: 3600, months: 6,
    firstPaymentDate: "2027-01-18", createdAt: "2026-12-01T00:00:00.000Z", ...over,
  };
}

describe("monthly equivalents", () => {
  it("normalizes monthly, yearly and weekly amounts with cent rounding", () => {
    expect(monthlyEquivalentCents(500, "monthly")).toBe(50000);
    expect(monthlyEquivalent(500, "monthly")).toBe(500);
    expect(monthlyEquivalent(1200, "yearly")).toBe(100);
    expect(monthlyEquivalentCents(100, "weekly")).toBe(43333);
    expect(monthlyEquivalent(100, "weekly")).toBe(433.33);
    expect(monthlyEquivalentCents(300, "weekly")).toBe(130000);
  });

  it("rounds each row before summing: two yearly 100 rows total 16.66", () => {
    const rows = [
      rec({ id: "a", amount: 100, frequency: "yearly" }),
      rec({ id: "b", amount: 100, frequency: "yearly" }),
    ];
    expect(monthlyEquivalent(100, "yearly")).toBe(8.33);
    expect(recurringMonthlyTotals(collectRecurringPayments(rows, [], [cardMxn]))).toEqual([
      { currency: "MXN", total: 16.66, count: 2 },
    ]);
  });

  it("excludes inactive, income, transfer, zero, negative, NaN and missing-field rows", () => {
    const rows: Recurring[] = [
      rec({ id: "ok", amount: 250 }),
      rec({ id: "inactive", amount: 100, active: false }),
      rec({ id: "income", type: "income", amount: 5000 }),
      rec({ id: "transfer", type: "transfer", amount: 500, toWalletId: "cash-mxn" }),
      rec({ id: "zero", amount: 0 }),
      rec({ id: "negative", amount: -50 }),
      rec({ id: "nan", amount: Number.NaN }),
    ];
    const badLegacy = legacy({ id: "missing", amount: undefined, currency: undefined, frequency: undefined, nextDate: undefined });
    const union = collectRecurringPayments(rows, [badLegacy], [cardMxn, cashMxn]);
    expect(recurringMonthlyTotals(union)).toEqual([{ currency: "MXN", total: 250, count: 1 }]);
  });

  it("keeps currencies separate without conversion", () => {
    const rows = [
      rec({ id: "mxn", amount: 500, currency: "MXN" }),
      rec({ id: "usd", amount: 2.99, currency: "USD", walletId: "card-usd" }),
    ];
    expect(recurringMonthlyTotals(collectRecurringPayments(rows, [], [cardMxn, cardUsd]))).toEqual([
      { currency: "MXN", total: 500, count: 1 },
      { currency: "USD", total: 2.99, count: 1 },
    ]);
  });

  it("dedupes recurring ids and ignores legacy installments on the recurring side", () => {
    const legacyRow = legacy({ id: "legacy-1", totalAmount: 800, amount: 400 });
    const duplicate = rec({ id: "legacy-1", amount: 999 });
    const union = collectRecurringPayments([duplicate], [legacyRow], [cardMxn]);
    expect(recurringMonthlyTotals(union)).toEqual([{ currency: "MXN", total: 999, count: 1 }]);
    const legacyOnly = collectRecurringPayments([], [legacyRow], [cardMxn]);
    expect(legacyOnly).toEqual([]);
    expect(recurringMonthlyTotals(legacyOnly)).toEqual([]);
  });
});

describe("installment monthly totals", () => {
  it("sums active purchase installments per linked-card currency", () => {
    const rows = [
      purchase({ id: "p1", totalAmount: 3600, months: 6 }),
      purchase({ id: "p2", walletId: "card-usd", totalAmount: 1200, months: 6 }),
    ];
    expect(installmentMonthlyTotals(rows, [cardMxn, cardUsd], now)).toEqual([
      { currency: "MXN", total: 600, count: 1 },
      { currency: "USD", total: 200, count: 1 },
    ]);
  });

  it("includes legacy recurring rows and excludes completed or invalid schedules", () => {
    const rows = [
      purchase({ id: "p1", totalAmount: 3600, months: 6 }),
      legacy({ id: "legacy-1", totalAmount: 800, amount: 400 }),
      legacy({ id: "legacy-inactive", amount: 500, active: false }),
      purchase({ id: "done", totalAmount: 1200, months: 2, firstPaymentDate: "2025-01-18" }),
      purchase({ id: "bad", totalAmount: Number.NaN, months: 6 }),
    ];
    expect(installmentMonthlyTotals(rows, [cardMxn], now)).toEqual([
      { currency: "MXN", total: 1000, count: 2 },
    ]);
  });

  it("uses regular scheduled monthlyAmount even with a final-payment remainder", () => {
    const rows = [purchase({ id: "odd", totalAmount: 100, months: 3, firstPaymentDate: "2027-01-18" })];
    expect(installmentMonthlyTotals(rows, [cardMxn], new Date(2027, 0, 1))).toEqual([
      { currency: "MXN", total: 33.33, count: 1 },
    ]);
  });

  it("falls back to MXN for a missing card and tolerates it", () => {
    const rows = [purchase({ id: "missing-card", walletId: "gone", totalAmount: 1200, months: 2 })];
    expect(installmentMonthlyTotals(rows, [cardMxn], now)).toEqual([
      { currency: "MXN", total: 600, count: 1 },
    ]);
    expect(installmentMonthlyTotals(rows, [], now)).toEqual([
      { currency: "MXN", total: 600, count: 1 },
    ]);
  });
});

describe("monthlyCommitments", () => {
  it("combines recurring and installments per currency with counts and no FX", () => {
    const recurring = [
      rec({ id: "r1", amount: 500 }),
      rec({ id: "r2", amount: 740 }),
      rec({ id: "r3", amount: 2.99, currency: "USD", walletId: "card-usd" }),
    ];
    const installments = [
      purchase({ id: "p1", totalAmount: 3600, months: 6 }),
      purchase({ id: "p2", walletId: "card-usd", totalAmount: 1200, months: 6 }),
    ];
    expect(monthlyCommitments({ recurring, installments, wallets: [cardMxn, cardUsd], now })).toEqual([
      {
        currency: "MXN", recurring: 1240, installments: 600, total: 1840,
        recurringCount: 2, installmentsCount: 1,
      },
      {
        currency: "USD", recurring: 2.99, installments: 200, total: 202.99,
        recurringCount: 1, installmentsCount: 1,
      },
    ]);
  });

  it("counts legacy rows only on the installments side and never double counts", () => {
    const installments = [legacy({ id: "legacy-1", totalAmount: 800, amount: 400 }), purchase({ id: "p1", totalAmount: 3600, months: 6 })];
    expect(monthlyCommitments({ recurring: [], installments, wallets: [cardMxn], now })).toEqual([
      {
        currency: "MXN", recurring: 0, installments: 1000, total: 1000,
        recurringCount: 0, installmentsCount: 2,
      },
    ]);
  });

  it("excludes inactive and completed rows and returns nothing when empty", () => {
    expect(monthlyCommitments({ recurring: [], installments: [], wallets: [cardMxn], now })).toEqual([]);
    const recurring = [rec({ id: "r1", amount: 100, active: false }), rec({ id: "r2", type: "transfer", amount: 500, toWalletId: "cash-mxn" })];
    const installments = [purchase({ id: "done", totalAmount: 1200, months: 2, firstPaymentDate: "2025-01-18" })];
    expect(monthlyCommitments({ recurring, installments, wallets: [cardMxn, cashMxn], now })).toEqual([]);
  });

  it("mirrors cross-table duplicate labels, finite transfers, inactive rows and distinct ids", () => {
    const recurring = [
      rec({
        id: "transfer-1", label: "Shared label", type: "transfer", amount: 1250.5,
        walletId: "cash-mxn", toWalletId: "card-mxn", endDate: "2027-05-23",
      }),
      rec({ id: "service-1", label: "Service", amount: 312.5 }),
      rec({ id: "inactive-1", label: "Old", amount: 199.99, active: false }),
    ];
    const installments = [
      legacy({
        id: "legacy-shared", label: "Shared label", amount: 1250.5, totalAmount: 6252.5, months: 5,
        endDate: "2027-05-14",
      }),
      legacy({ id: "gym-1", label: "Gym", amount: 800, totalAmount: 9600, months: 12, endDate: "2027-12-18" }),
    ];
    const union = collectRecurringPayments(recurring, installments, [cardMxn, cashMxn]);
    // Recurring view has only the 3 recurring rows; legacy rows stay separate.
    expect(union).toHaveLength(3);
    expect(new Set(union.map((p) => p.id)).size).toBe(3);
    expect(union.every((p) => p.source === "recurring")).toBe(true);
    expect(recurringMonthlyTotals(union)).toEqual([
      { currency: "MXN", total: 312.5, count: 1 },
    ]);
    expect(monthlyCommitments({ recurring, installments, wallets: [cardMxn, cashMxn], now })).toEqual([
      {
        currency: "MXN", recurring: 312.5, installments: 2050.5, total: 2363,
        recurringCount: 1, installmentsCount: 2,
      },
    ]);
  });
});
