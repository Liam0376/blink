import { describe, expect, it } from "vitest";
import type { AgendaResult } from "./agenda";
import type { Debt, GoalContribution, Installment, Recurring, SavingsGoal, Wallet } from "./db";
import { collectLegacyRecurringPayments, collectRecurringPayments } from "./recurring-payments";
import {
  agendaSummary,
  debtsSummary,
  installmentsSummary,
  recurringSummary,
  savingsGoalsSummary,
} from "./section-summaries";

const now = new Date(2026, 11, 16, 12);

const card = (over: Partial<Wallet> = {}): Wallet => ({
  id: "c1", name: "Card", kind: "card", color: "b", currency: "MXN", createdAt: "2026-01-01", ...over,
});
const inst = (over: Partial<Installment> = {}): Installment => ({
  id: "i1", label: "Flights", walletId: "c1", totalAmount: 3600, months: 6,
  firstPaymentDate: "2026-12-18", createdAt: "2026-12-01T00:00:00.000Z", ...over,
});
const goal = (over: Partial<SavingsGoal> = {}): SavingsGoal => ({
  id: "g1", name: "Trip", targetAmount: 1000, currency: "MXN", createdAt: "2026-01-01", ...over,
});
const contrib = (over: Partial<GoalContribution> = {}): GoalContribution => ({
  id: "gc1", goalId: "g1", amount: 250, date: "2026-12-01", createdAt: "2026-12-01", ...over,
});

describe("section summaries", () => {
  it("summarizes the next payment or falls back to totals and empty state", () => {
    const agenda: AgendaResult = {
      items: [{
        source: "debt", sourceId: "d1", label: "Ana", dueDate: "2026-12-18",
        amount: 3000, currency: "MXN", daysUntil: 2, attention: true,
      }],
      totals: [{ currency: "MXN", total: 3000 }],
      nextPayment: {
        source: "debt", sourceId: "d1", label: "Ana", dueDate: "2026-12-18",
        amount: 3000, currency: "MXN", daysUntil: 2, attention: true,
      },
      attention: [],
    };
    expect(agendaSummary(agenda)).toBe("Next Ana · Dec 18 · MX$3,000.00");
    expect(agendaSummary({ items: [], totals: [{ currency: "MXN", total: 3000 }, { currency: "USD", total: 20 }], nextPayment: null, attention: [] }))
      .toBe("Due in 31 days: MX$3,000.00 · $20.00");
    expect(agendaSummary({ items: [], totals: [], nextPayment: null, attention: [] })).toBe("No upcoming payments");
  });

  it("summarizes installments per currency and keeps currencies separate", () => {
    const wallets = [card({ id: "c1", currency: "MXN" }), card({ id: "c2", name: "USD card", currency: "USD" })];
    expect(installmentsSummary([], wallets, now)).toBe("No active installments");
    const rows = [
      inst({ id: "i1", walletId: "c1", totalAmount: 3600, months: 6 }),
      inst({ id: "i2", walletId: "c2", totalAmount: 1200, months: 6 }),
    ];
    const text = installmentsSummary(rows, wallets, now);
    expect(text).toContain("2 active");
    expect(text).toContain("MX$600.00/mo");
    expect(text).toContain("$200.00/mo");
    expect(text).not.toContain("MX$800");
  });

  it("summarizes goals with saved totals per currency and empty state", () => {
    expect(savingsGoalsSummary([], [], now)).toBe("No savings goals");
    const goals = [
      goal({ id: "g1", currency: "MXN" }),
      goal({ id: "g2", name: "USD trip", currency: "USD" }),
    ];
    const contributions = [
      contrib({ id: "a", goalId: "g1", amount: 250 }),
      contrib({ id: "b", goalId: "g2", amount: 40 }),
    ];
    const text = savingsGoalsSummary(goals, contributions, now);
    expect(text).toContain("2 goals");
    expect(text).toContain("MX$250.00");
    expect(text).toContain("$40.00");
  });

  it("summarizes unsettled debt net per currency and ignores settled rows", () => {
    const debts: Debt[] = [
      { id: "d1", person: "Ana", amount: 1000, currency: "MXN", direction: "owed", createdAt: "2026-01-01" },
      { id: "d2", person: "Luis", amount: 400, currency: "MXN", direction: "owe", createdAt: "2026-01-01" },
      { id: "d3", person: "Old", amount: 999, currency: "MXN", direction: "owe", settled: true, createdAt: "2026-01-01" },
      { id: "d4", person: "Sam", amount: 50, currency: "USD", direction: "owe", createdAt: "2026-01-01" },
    ];
    const text = debtsSummary(debts);
    expect(text).toContain("MX$600.00 net");
    expect(text).toContain("-$50.00 net");
    expect(debtsSummary([])).toBe("No open debts");
    expect(debtsSummary([debts[2]])).toBe("No open debts");
  });

  it("summarizes active recurring count and monthly expense total per currency", () => {
    const rows: Recurring[] = [
      { id: "r1", label: "Rent", type: "expense", amount: 100, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "monthly" },
      { id: "r2", label: "Old", type: "expense", amount: 50, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "monthly", active: false },
      { id: "r3", label: "Gym", type: "expense", amount: 30, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "monthly", active: true },
      { id: "r4", label: "USD", type: "expense", amount: 10, currency: "USD", walletId: "w2", nextDate: now.toISOString(), frequency: "monthly", active: true },
      { id: "r5", label: "Salary", type: "income", amount: 5000, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "monthly", active: true },
    ];
    const union = collectRecurringPayments(rows, []);
    expect(recurringSummary(union)).toBe("4 active · MX$130.00/mo · $10.00/mo");
    expect(recurringSummary(collectRecurringPayments([rows[1]], []))).toBe("No active recurring payments");
    expect(recurringSummary([])).toBe("No active recurring payments");
  });

  it("normalizes weekly and yearly recurring amounts and excludes legacy rows", () => {
    const recurring: Recurring[] = [
      { id: "r1", label: "Weekly", type: "expense", amount: 300, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "weekly", active: true },
      { id: "r2", label: "Yearly", type: "expense", amount: 1200, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "yearly", active: true },
    ];
    const legacy: Installment = {
      id: "l1", label: "Trail shoes", walletId: "w1", totalAmount: 800, months: 2,
      firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
      frequency: "monthly", nextDate: now.toISOString(), endDate: "2027-02-18", active: true,
    };
    expect(recurringSummary(collectRecurringPayments(recurring, [legacy]))).toBe("2 active · MX$1,400.00/mo");
    expect(recurringSummary([
      ...collectRecurringPayments(recurring),
      ...collectLegacyRecurringPayments([legacy]),
    ])).toBe("2 active · MX$1,400.00/mo");
  });

  it("counts non-expense recurring rows without adding a monthly amount", () => {
    const recurring: Recurring[] = [
      { id: "r1", label: "Salary", type: "income", amount: 5000, currency: "MXN", walletId: "w1", nextDate: now.toISOString(), frequency: "monthly", active: true },
      { id: "r2", label: "Transfer", type: "transfer", amount: 500, currency: "MXN", walletId: "w1", toWalletId: "w2", nextDate: now.toISOString(), frequency: "monthly", active: true },
    ];
    expect(recurringSummary(collectRecurringPayments(recurring, []))).toBe("2 active");
  });

  it("includes legacy recurring rows in installment summary", () => {
    const wallets = [card({ id: "c1", currency: "MXN" })];
    const legacy: Installment = {
      id: "l1", label: "Trail shoes", walletId: "c1", totalAmount: 800, months: 2,
      firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
      frequency: "monthly", nextDate: now.toISOString(), endDate: "2027-02-18", active: true,
    };
    const legacyTwo: Installment = { ...legacy, id: "l2", label: "Other", amount: 600, totalAmount: 1200 };
    const purchase = inst({ id: "i1", walletId: "c1", totalAmount: 3600, months: 6 });
    expect(installmentsSummary([legacy], wallets, now)).toBe("1 active · MX$400.00/mo");
    expect(installmentsSummary([legacy, purchase], wallets, now))
      .toBe("2 active · MX$1,000.00/mo");
    expect(installmentsSummary([legacy, legacyTwo, purchase], wallets, now))
      .toBe("3 active · MX$1,600.00/mo");
  });
});
