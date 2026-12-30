import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed } from "./db";
import { buildAgenda } from "./agenda";
import { exportJSON, importJSON, parseBackup } from "./format";
import { installmentSchedule, summarizeInstallments } from "./installments";
import { monthlyCommitments } from "./monthly-commitments";
import { collectRecurringPayments } from "./recurring-payments";
import { installmentsSummary, recurringSummary } from "./section-summaries";

const fixtureText = readFileSync(resolve(__dirname, "fixtures/synthetic-legacy-backup.json"), "utf8");
const fixture = JSON.parse(fixtureText) as {
  wallets: Array<{ id: string }>;
  categories: Array<{ id: string }>;
  transactions: Array<{ id: string }>;
  recurring: Array<{ id: string; label: string; active?: boolean }>;
  installments: Array<{ id: string; label: string; kind?: string }>;
};
const now = new Date(2026, 11, 30, 12);
const originalTz = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = originalTz;
});

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  setHooksSuppressed(false);
});

describe("2026-12-30 synthetic legacy installments backup regression", () => {
  it("imports the fixture without moving rows or changing counts", async () => {
    const counts = await importJSON(fixtureText);
    expect(counts).toMatchObject({
      wallets: 8, categories: 11, transactions: 464, budgets: 0, debts: 0,
      recurring: 4, installments: 8, savingsGoals: 0, goalContributions: 0,
    });
    const [wallets, categories, txs, recurring, installments] = await Promise.all([
      db.wallets.toArray(), db.categories.toArray(), db.transactions.toArray(),
      db.recurring.toArray(), db.installments.toArray(),
    ]);
    expect(wallets).toHaveLength(8);
    expect(categories).toHaveLength(11);
    expect(txs).toHaveLength(464);
    expect(recurring).toHaveLength(4);
    expect(installments).toHaveLength(8);
    expect(installments.every((i) => i.kind === "recurring")).toBe(true);
    expect(new Set(installments.map((i) => i.id)).size).toBe(8);
    expect(new Set(recurring.map((i) => i.id)).size).toBe(4);
    expect(new Set(txs.map((i) => i.id)).size).toBe(464);
    expect(recurring.map((r) => r.id).sort()).toEqual(fixture.recurring.map((r) => r.id).sort());
    expect(installments.map((i) => i.id).sort()).toEqual(fixture.installments.map((i) => i.id).sort());
  });

  it("lists 8 legacy installments in Installment purchases with MX$4,900.00/mo", async () => {
    await importJSON(fixtureText);
    const [installments, wallets] = await Promise.all([db.installments.toArray(), db.wallets.toArray()]);
    const expectedLabels = [
      "Jacket", "Shared transfer", "Sneakers", "Running shoes", "Luggage", "Trail shoes", "Backpack", "Hoodie",
    ];
    expect(installments.map((i) => i.label).sort()).toEqual([...expectedLabels].sort());
    expect(installments.every((i) => installmentSchedule(i, now).remainingCount > 0)).toBe(true);
    expect(summarizeInstallments(installments, now)).toMatchObject({
      activeCount: 8,
      monthlyTotal: 4900,
    });
    expect(installmentsSummary(installments, wallets, now)).toBe("8 active · MX$4,900.00/mo");
  });

  it("lists only the 2 active and 2 ended recurring collection rows in Recurring payments", async () => {
    await importJSON(fixtureText);
    const recurring = await db.recurring.toArray();
    const installments = await db.installments.toArray();
    const view = collectRecurringPayments(recurring, installments, await db.wallets.toArray());
    expect(view).toHaveLength(4);
    expect(view.every((p) => p.source === "recurring")).toBe(true);
    const active = view.filter((p) => p.active !== false);
    expect(active.map((p) => p.label).sort()).toEqual(["Phone plan", "Shared transfer"]);
    expect(active.find((p) => p.label === "Shared transfer")).toMatchObject({ type: "transfer" });
    expect(active.find((p) => p.label === "Phone plan")).toMatchObject({ type: "expense", amount: 320 });
    const ended = view.filter((p) => p.active === false);
    expect(ended.map((p) => p.label).sort()).toEqual(["Party fund", "Winter coat"]);
    expect(view.some((p) => installments.some((i) => i.label === p.label && i.id === p.id))).toBe(false);
    expect(recurringSummary(view)).toBe("2 active · MX$320.00/mo");
  });

  it("renders Monthly commitments as 320.00 recurring, 4900.00 installments, 5220.00 total", async () => {
    await importJSON(fixtureText);
    const [recurring, installments, wallets] = await Promise.all([
      db.recurring.toArray(), db.installments.toArray(), db.wallets.toArray(),
    ]);
    expect(monthlyCommitments({ recurring, installments, wallets, now })).toEqual([
      {
        currency: "MXN", recurring: 320, installments: 4900, total: 5220,
        recurringCount: 1, installmentsCount: 8,
      },
    ]);
  });

  it("labels legacy Shared transfer as an Installment and excludes the recurring transfer", async () => {
    await importJSON(fixtureText);
    const [recurring, installments, wallets] = await Promise.all([
      db.recurring.toArray(), db.installments.toArray(), db.wallets.toArray(),
    ]);
    const agenda = buildAgenda({ now, wallets, installments, debts: [], recurring });
    const legacyShared = agenda.items.filter((i) => i.source === "installment" && i.label === "Shared transfer");
    expect(legacyShared).toHaveLength(1);
    expect(legacyShared[0]).toMatchObject({
      source: "installment", dueDate: "2027-01-19", amount: 1200, currency: "MXN",
    });
    expect(agenda.items.some((i) => i.source === "recurring" && i.label === "Shared transfer")).toBe(false);
    const phone = agenda.items.filter((i) => i.source === "recurring" && i.label === "Phone plan");
    expect(phone).toHaveLength(1);
    expect(phone[0]).toMatchObject({ dueDate: "2027-01-16", amount: 320 });
    expect(agenda.items.some((i) => i.source === "recurring" && i.label === "Winter coat")).toBe(false);
    expect(agenda.items.some((i) => i.source === "recurring" && i.label === "Party fund")).toBe(false);
    // Legacy Shared transfer appears in Installment purchases only; no duplicate label from recurring table.
    expect(agenda.items.filter((i) => i.label === "Shared transfer")).toHaveLength(1);
  });

  it("keeps Hoodie due for the current cycle", async () => {
    await importJSON(fixtureText);
    const [wallets, installments, recurring] = await Promise.all([
      db.wallets.toArray(), db.installments.toArray(), db.recurring.toArray(),
    ]);
    const hoodie = installments.find((i) => i.label === "Hoodie")!;
    expect(installmentSchedule(hoodie, now)).toMatchObject({
      paidCount: 0, remainingCount: 3, nextPaymentDate: "2026-12-30",
    });
    const agenda = buildAgenda({ now, wallets, installments, debts: [], recurring });
    expect(agenda.items.find((i) => i.label === "Hoodie")).toMatchObject({
      source: "installment", dueDate: "2026-12-30", amount: 400,
    });
  });

  it("round-trips export/import preserving arrays and 464 transactions", async () => {
    await importJSON(fixtureText);
    const exported = await exportJSON();
    const parsed = parseBackup(exported);
    expect(parsed.installments).toHaveLength(8);
    expect(parsed.installments.every((i) => i.kind === "recurring")).toBe(true);
    expect(parsed.recurring).toHaveLength(4);
    expect(parsed.transactions).toHaveLength(464);
    expect(parsed.installments.map((i) => i.id).sort()).toEqual(fixture.installments.map((i) => i.id).sort());
    expect(parsed.recurring.map((i) => i.id).sort()).toEqual(fixture.recurring.map((i) => i.id).sort());
    expect(new Set(parsed.installments.map((i) => i.id)).size).toBe(8);
    expect(new Set(parsed.recurring.map((i) => i.id)).size).toBe(4);
    expect(new Set(parsed.transactions.map((i) => i.id)).size).toBe(464);

    const counts = await importJSON(exported);
    expect(counts).toMatchObject({ transactions: 464, recurring: 4, installments: 8 });
    expect(await db.transactions.count()).toBe(464);
  });
});
