import "fake-indexeddb/auto";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed, type Installment, type Recurring } from "./db";
import { computeBalances } from "./balances";
import { buildAgenda } from "./agenda";
import { monthlyCommitments } from "./monthly-commitments";
import { collectRecurringPayments } from "./recurring-payments";
import { projectScheduledBalance } from "./projections";
import { recurringSummary } from "./section-summaries";

const WALLET = "11111111-1111-4111-8111-111111111111";

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  setHooksSuppressed(false);
});

describe("no automatic recurring-to-installment migration", () => {
  it("source guard: startup never calls the retired migration", () => {
    const root = resolve(__dirname, "..");
    const page = readFileSync(resolve(root, "app/page.tsx"), "utf8");
    for (const source of [page]) {
      expect(source).not.toContain("migrateFiniteRecurringExpenses");
      expect(source).not.toContain("recurring-migration");
    }
    expect(existsSync(resolve(root, "lib/recurring-migration.ts"))).toBe(false);
  });

  it("reading recurring/legacy views, totals, agenda and projections leaves both tables, wallets and ledger untouched", async () => {
    const now = new Date(2026, 11, 30, 12);
    const wallet = {
      id: WALLET, name: "Card", kind: "card" as const, color: "b", currency: "MXN",
      openingBalance: -500, createdAt: "2026-01-01",
    };
    const recurring: Recurring = {
      id: "22222222-2222-4222-8222-222222222222", label: "Gym", type: "expense",
      amount: 800, currency: "MXN", walletId: WALLET,
      nextDate: "2027-01-15T12:00:00.000Z", frequency: "monthly",
      active: true, anchorDay: 15, endDate: "2027-12-15",
    };
    const legacy: Installment = {
      id: "33333333-3333-4333-8333-333333333333", label: "Trail shoes", walletId: WALLET,
      totalAmount: 1600, months: 4, firstPaymentDate: "2026-12-20", kind: "recurring",
      amount: 400, currency: "MXN", frequency: "monthly",
      nextDate: "2027-01-20T12:00:00.000Z", anchorDay: 20, endDate: "2027-03-20", active: true,
    };
    setHooksSuppressed(true);
    await db.wallets.add(wallet);
    await db.recurring.add(recurring);
    await db.installments.add(legacy);
    await db.transactions.add({
      id: "44444444-4444-4444-8444-444444444444", type: "expense", amount: 100,
      currency: "MXN", walletId: WALLET, date: "2026-12-01T12:00:00.000Z",
      createdAt: "2026-12-01T12:00:00.000Z", note: "existing",
    });
    setHooksSuppressed(false);

    const snapshot = async () => ({
      recurring: await db.recurring.toArray(),
      installments: await db.installments.toArray(),
      wallets: await db.wallets.toArray(),
      transactions: await db.transactions.toArray(),
    });
    const before = await snapshot();
    const balancesBefore = computeBalances(before.wallets, before.transactions);

    const recurringViews = collectRecurringPayments(before.recurring, before.installments, before.wallets);
    expect(recurringViews).toHaveLength(1);
    expect(recurringViews.map((p) => p.source)).toEqual(["recurring"]);
    expect(recurringSummary(recurringViews)).toBe("1 active · MX$800.00/mo");
    expect(monthlyCommitments({
      recurring: before.recurring, installments: before.installments, wallets: before.wallets, now,
    })).toEqual([{
      currency: "MXN", recurring: 800, installments: 400, total: 1200,
      recurringCount: 1, installmentsCount: 1,
    }]);
    buildAgenda({
      now, wallets: before.wallets, installments: before.installments, debts: [],
      recurring: before.recurring,
    });
    projectScheduledBalance({
      wallets: before.wallets,
      availableByWallet: new Map([[WALLET, -500]]),
      recurring: before.recurring,
      installments: before.installments,
      now,
    });

    const after = await snapshot();
    expect(after.recurring).toEqual(before.recurring);
    expect(after.installments).toEqual(before.installments);
    expect(after.wallets).toEqual(before.wallets);
    expect(after.transactions).toEqual(before.transactions);
    expect(computeBalances(after.wallets, after.transactions)).toEqual(balancesBefore);
    expect(after.recurring).toHaveLength(1);
    expect(after.installments).toHaveLength(1);
    expect(after.installments[0].kind).toBe("recurring");
  });
});
