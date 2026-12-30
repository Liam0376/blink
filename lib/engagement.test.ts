import { describe, expect, it } from "vitest";
import type { Category, Transaction, Wallet } from "./db";
import { loggingStreak, monthlyBudgetSpent } from "./stats";
import { orderActiveWallets, orderVisibleCategories } from "./quick-add";

const localIso = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const tx = (over: Partial<Transaction>): Transaction => ({
  id: "t1", type: "expense", amount: 100, currency: "MXN", walletId: "w1",
  date: localIso(2026, 12, 16), createdAt: localIso(2026, 12, 16), ...over,
});
const wallet = (over: Partial<Wallet>): Wallet => ({
  id: "w1", name: "Cash", kind: "cash", color: "g", currency: "MXN", createdAt: "2026-01-01", ...over,
});
const category = (over: Partial<Category>): Category => ({
  id: "c1", name: "Food", icon: "x", color: "r", kind: "expense", ...over,
});

describe("loggingStreak", () => {
  const now = new Date(2026, 11, 16, 12);

  it("counts consecutive local days ending today", () => {
    expect(loggingStreak([
      tx({ date: localIso(2026, 12, 16) }),
      tx({ date: localIso(2026, 12, 15) }),
      tx({ date: localIso(2026, 12, 14) }),
    ], now)).toBe(3);
  });

  it("allows today to be unlogged yet when yesterday is logged", () => {
    expect(loggingStreak([
      tx({ date: localIso(2026, 12, 15) }),
      tx({ date: localIso(2026, 12, 14) }),
    ], now)).toBe(2);
  });

  it("resets after a missed full day", () => {
    expect(loggingStreak([tx({ date: localIso(2026, 12, 13) })], now)).toBe(0);
  });

  it("counts multiple same-day entries once", () => {
    expect(loggingStreak([
      tx({ date: localIso(2026, 12, 16, 8) }),
      tx({ date: localIso(2026, 12, 16, 9) }),
      tx({ date: localIso(2026, 12, 16, 10) }),
    ], now)).toBe(1);
  });

  it("ignores transfers, future dates, and invalid dates", () => {
    expect(loggingStreak([
      tx({ type: "transfer", date: localIso(2026, 12, 16, 8) }),
      tx({ date: localIso(2026, 12, 17) }),
      tx({ date: "not-a-date" }),
    ], now)).toBe(0);
  });
});

describe("monthlyBudgetSpent", () => {
  const categories = [category({ id: "food", name: "Food" }), category({ id: "groc", name: "Groceries", parentId: "food" }), category({ id: "fun", name: "Fun" })];
  const budget = { currency: "MXN", categoryId: "food" };

  it("uses the selected local month and rolls up subcategories", () => {
    const txs = [
      tx({ id: "a", amount: 50, categoryId: "groc", date: localIso(2026, 11, 30, 23) }),
      tx({ id: "b", amount: 20, categoryId: "food", date: localIso(2026, 12, 1, 0) }),
      tx({ id: "c", amount: 10, categoryId: "fun", date: localIso(2026, 11, 15) }),
      tx({ id: "d", amount: 999, currency: "USD", categoryId: "food", date: localIso(2026, 11, 15) }),
    ];
    expect(monthlyBudgetSpent(budget, txs, categories, new Date(2026, 10, 1), new Date(2026, 11, 16))).toBe(50);
  });

  it("excludes future-dated rows in the current month", () => {
    const txs = [
      tx({ id: "a", amount: 75, categoryId: "food", date: localIso(2026, 12, 10) }),
      tx({ id: "b", amount: 100, categoryId: "food", date: localIso(2026, 12, 20) }),
    ];
    expect(monthlyBudgetSpent(budget, txs, categories, new Date(2026, 11, 1), new Date(2026, 11, 16, 12))).toBe(75);
  });

  it("counts all expense categories when categoryId is null", () => {
    const txs = [
      tx({ id: "a", amount: 20, categoryId: "food", date: localIso(2026, 11, 2) }),
      tx({ id: "b", amount: 30, categoryId: "fun", date: localIso(2026, 11, 3) }),
      tx({ id: "c", amount: 40, type: "income", categoryId: "food", date: localIso(2026, 11, 4) }),
    ];
    expect(monthlyBudgetSpent({ currency: "MXN", categoryId: null }, txs, categories, new Date(2026, 10, 1))).toBe(50);
  });
});

describe("recent-first quick add ordering", () => {
  it("moves the last-used active wallet first and skips archived", () => {
    const wallets = [
      wallet({ id: "w1", name: "One" }),
      wallet({ id: "w2", name: "Two" }),
      wallet({ id: "w3", name: "Archived", archived: true }),
    ];
    expect(orderActiveWallets(wallets, "w2").map((w) => w.id)).toEqual(["w2", "w1"]);
    expect(orderActiveWallets(wallets, "w3").map((w) => w.id)).toEqual(["w1", "w2"]);
    expect(orderActiveWallets(wallets, "missing").map((w) => w.id)).toEqual(["w1", "w2"]);
  });

  it("filters categories by type and puts a visible recent category first", () => {
    const cats = [
      category({ id: "food", name: "Food", kind: "expense" }),
      category({ id: "fun", name: "Fun", kind: "expense" }),
      category({ id: "groc", name: "Groceries", kind: "expense", parentId: "food" }),
      category({ id: "salary", name: "Salary", kind: "income" }),
    ];
    expect(orderVisibleCategories(cats, "expense", "fun").map((c) => c.id)).toEqual(["fun", "food", "groc"]);
    expect(orderVisibleCategories(cats, "income", "fun").map((c) => c.id)).toEqual(["salary"]);
    expect(orderVisibleCategories(cats, "transfer", "fun")).toEqual([]);
    expect(orderVisibleCategories(cats, "expense", "groc").map((c) => c.id)).toEqual(["groc", "food", "fun"]);
  });
});
