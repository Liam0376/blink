import { describe, expect, it } from "vitest";
import type { Debt, Installment, Recurring, Wallet } from "./db";
import { debtTotals, netWorthWithDebts, projectScheduledBalance } from "./projections";

const debit = (over: Partial<Debt> = {}): Debt => ({
  id: "d1", person: "Ana", amount: 100, currency: "MXN", direction: "owe", createdAt: "2026-01-01", ...over,
});
const wallet = (over: Partial<Wallet> = {}): Wallet => ({
  id: "w1", name: "Cash", kind: "cash", color: "g", currency: "MXN", createdAt: "2026-01-01", ...over,
});
const rec = (over: Partial<Recurring> = {}): Recurring => ({
  id: "r1", label: "Rent", type: "expense", amount: 1500, currency: "MXN", walletId: "w1",
  nextDate: new Date(2026, 11, 20, 12).toISOString(), frequency: "monthly", active: true, ...over,
});
const now = new Date(2026, 11, 16, 12);

describe("debt projections", () => {
  it("computes net worth with debts and separate receivable/payable totals", () => {
    const debts = debtTotals([
      debit({ direction: "owe", amount: 38800 }),
      debit({ id: "d2", direction: "owed", amount: 960 }),
      debit({ id: "d3", amount: 500, settled: true }),
    ]);
    expect(debts).toEqual([{ currency: "MXN", receivable: 960, payable: 38800 }]);
    expect(netWorthWithDebts([{ currency: "MXN", total: 42788.3 }], debts)).toEqual([
      { currency: "MXN", total: 4948.3 },
    ]);
  });

  it("groups by currency without converting and ignores invalid/settled debts", () => {
    const debts = debtTotals([
      debit({ amount: 100, currency: "MXN" }),
      debit({ id: "d2", amount: 20, currency: "USD", direction: "owed" }),
      debit({ id: "d3", amount: 40, currency: "USD", direction: "owe" }),
      debit({ id: "d4", amount: 0 }),
      debit({ id: "d5", amount: Number.NaN }),
    ]);
    expect(debts).toEqual([
      { currency: "MXN", receivable: 0, payable: 100 },
      { currency: "USD", receivable: 20, payable: 40 },
    ]);
    expect(netWorthWithDebts(
      [{ currency: "MXN", total: 1000 }, { currency: "USD", total: 100 }],
      debts
    )).toEqual([
      { currency: "MXN", total: 900 },
      { currency: "USD", total: 80 },
    ]);
  });

  it("returns empty projections for no data", () => {
    expect(debtTotals([])).toEqual([]);
    expect(netWorthWithDebts([], [])).toEqual([]);
  });
});

describe("scheduled balance projection", () => {
  it("reduces balance for recurring expense and increases for income", () => {
    const w = wallet({ id: "w1" });
    const expense = projectScheduledBalance({
      wallets: [w], availableByWallet: new Map([["w1", 10000]]), recurring: [rec()], now,
    });
    expect(expense).toEqual([{ currency: "MXN", total: 8500 }]);
    const income = projectScheduledBalance({
      wallets: [w], availableByWallet: new Map([["w1", 10000]]),
      recurring: [rec({ type: "income", amount: 2000 })], now,
    });
    expect(income).toEqual([{ currency: "MXN", total: 12000 }]);
  });

  it("treats transfers between spendable wallets as neutral", () => {
    const wallets = [wallet({ id: "w1" }), wallet({ id: "w2", name: "Bank", kind: "bank" })];
    const result = projectScheduledBalance({
      wallets,
      availableByWallet: new Map([["w1", 10000], ["w2", 5000]]),
      recurring: [rec({ type: "transfer", walletId: "w1", toWalletId: "w2", amount: 500 })],
      now,
    });
    expect(result).toEqual([{ currency: "MXN", total: 15000 }]);
  });

  it("reduces available when transferring into an apartado", () => {
    const wallets = [wallet({ id: "w1" }), wallet({ id: "w2", kind: "apartado" })];
    const result = projectScheduledBalance({
      wallets,
      availableByWallet: new Map([["w1", 10000], ["w2", 0]]),
      recurring: [rec({ type: "transfer", walletId: "w1", toWalletId: "w2", amount: 500 })],
      now,
    });
    expect(result).toEqual([{ currency: "MXN", total: 9500 }]);
  });

  it("applies migrated recurring installment occurrences", () => {
    const w = wallet({ id: "w1" });
    const result = projectScheduledBalance({
      wallets: [w],
      availableByWallet: new Map([["w1", 10000]]),
      recurring: [],
      installments: [{
        id: "mig-1", label: "Trail shoes", walletId: "w1", totalAmount: 1440, months: 3,
        firstPaymentDate: "2026-12-20", kind: "recurring", amount: 480, currency: "MXN",
        frequency: "monthly", nextDate: new Date(2026, 11, 20, 12).toISOString(),
        anchorDay: 20, endDate: "2027-02-20", active: true,
      }],
      now,
    });
    expect(result).toEqual([{ currency: "MXN", total: 9520 }]);
  });

  it("projects a finite recurring membership once and ignores purchase installments", () => {
    const w = wallet({ id: "w1" });
    const purchase: Installment = {
      id: "purchase-1", label: "Laptop", walletId: "w1", totalAmount: 3600, months: 6,
      firstPaymentDate: "2026-12-20", createdAt: "2026-12-01T00:00:00.000Z",
    };
    const finite = rec({
      id: "gym", label: "Gym", amount: 800, endDate: "2027-01-20",
      nextDate: new Date(2026, 11, 20, 12).toISOString(),
    });
    const result = projectScheduledBalance({
      wallets: [w], availableByWallet: new Map([["w1", 10000]]),
      recurring: [finite], installments: [purchase], now,
    });
    expect(result).toEqual([{ currency: "MXN", total: 9200 }]);
  });

  it("applies recurring and legacy schedules independently once each", () => {
    const w = wallet({ id: "w1" });
    const legacy: Installment = {
      id: "dup", label: "Legacy", walletId: "w1", totalAmount: 800, months: 2,
      firstPaymentDate: "2026-12-20", kind: "recurring", amount: 400, currency: "MXN",
      frequency: "monthly", nextDate: new Date(2026, 11, 20, 12).toISOString(),
      anchorDay: 20, endDate: "2027-02-20", active: true,
    };
    const result = projectScheduledBalance({
      wallets: [w], availableByWallet: new Map([["w1", 10000]]),
      recurring: [rec({ id: "dup", amount: 400, nextDate: new Date(2026, 11, 20, 12).toISOString() })],
      installments: [legacy],
      now,
    });
    expect(result).toEqual([{ currency: "MXN", total: 9200 }]);
  });

  it("uses the 31-day inclusive window and excludes day 31 ahead", () => {
    const w = wallet({ id: "w1" });
    const inside = new Date(2027, 0, 15, 12).toISOString();
    const outside = new Date(2027, 0, 16, 12).toISOString();
    const result = projectScheduledBalance({
      wallets: [w], availableByWallet: new Map([["w1", 10000]]),
      recurring: [
        rec({ id: "r1", amount: 100, nextDate: inside }),
        rec({ id: "r2", amount: 999, nextDate: outside }),
      ],
      now,
    });
    expect(result).toEqual([{ currency: "MXN", total: 9900 }]);
  });

  it("keeps currencies separate and respects endDate", () => {
    const wallets = [wallet({ id: "w1" }), wallet({ id: "w2", currency: "USD", kind: "bank" })];
    const result = projectScheduledBalance({
      wallets,
      availableByWallet: new Map([["w1", 1000], ["w2", 100]]),
      recurring: [
        rec({ amount: 100 }),
        rec({ id: "r2", walletId: "w2", currency: "USD", amount: 10, endDate: "2026-12-19" }),
      ],
      now,
    });
    expect(result).toEqual([
      { currency: "MXN", total: 900 },
      { currency: "USD", total: 100 },
    ]);
  });
});
