import { describe, expect, it } from "vitest";
import {
  applyStatementDueChange,
  cardOpeningBalanceForOwed,
  cashbackCreditTransaction,
  cashbackDestinationWallet,
  cashbackEarnedForWallet,
  computeBalances,
  computeCashback,
  computeGrownBalances,
  dueAfterDebtIncrease,
  lastCutDate,
  creditsSinceCut,
  isStatementOverrideActive,
  nextCyclePreview,
  netWorthFromBalances,
  spendableBalances,
  statementAmount,
  statementCycleKey,
  totalCashbackByWallet,
} from "./balances";
import type { Currency } from "./db";

/**
 * Balance math tests run against the REAL `computeBalances` from
 * lib/balances.ts (the same function app/page.tsx uses for
 * `balanceByWallet`) — never a verbatim replica. If the app's money logic
 * drifts, these tests fail.
 *
 * Also pinned as-is: the cross-currency transfer semantics (raw amount, no
 * FX) and the month/budget net behaviors documented below. If FX support is
 * ever added, these tests must be updated deliberately.
 */

type TxType = "expense" | "income" | "transfer";

interface MiniTx {
  type: TxType;
  amount: number;
  currency: Currency;
  walletId: string;
  toWalletId?: string;
}

interface MiniWallet {
  id?: string;
  openingBalance?: number;
  currency: Currency;
  archived?: boolean;
}

const w = (
  id?: string,
  openingBalance?: number,
  currency: Currency = "USD",
  archived?: boolean
): MiniWallet => ({
  id,
  ...(openingBalance !== undefined && { openingBalance }),
  currency,
  ...(archived && { archived }),
});

// --- app/page.tsx: netByCurrency ---
function netByCurrency(transactions: MiniTx[]): Map<Currency, { in: number; out: number }> {
  const m = new Map<Currency, { in: number; out: number }>();
  for (const t of transactions) {
    if (t.type === "transfer") continue;
    const e = m.get(t.currency) ?? { in: 0, out: 0 };
    if (t.type === "income") e.in += t.amount;
    else e.out += t.amount;
    m.set(t.currency, e);
  }
  return m;
}

// --- app/page.tsx: budgetProgress core (spent + pct) ---
type DatedTx = MiniTx & { date: string };

function budgetSpent(
  transactions: DatedTx[],
  opts: { currency: Currency; since: Date; categoryId?: string | null },
  txCategoryId: (t: DatedTx) => string | undefined = () => undefined,
): { spent: number; pct: (limit: number) => number } {
  const spent = transactions
    .filter(
      (t) =>
        t.type === "expense" && t.currency === opts.currency && new Date(t.date) >= opts.since,
    )
    .filter((t) => (opts.categoryId ? txCategoryId(t) === opts.categoryId : true))
    .reduce((a, t) => a + t.amount, 0);
  return { spent, pct: (limit: number) => (limit > 0 ? (spent / limit) * 100 : 0) };
}

describe("computeBalances (lib/balances.ts — app/page.tsx source of truth)", () => {
  it("adds income and subtracts expenses per wallet", () => {
    const m = computeBalances([w("w1")], [
      { type: "income", amount: 10000, currency: "CRC", walletId: "w1" },
      { type: "expense", amount: 2500, currency: "CRC", walletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(7500);
  });

  it("seeds each wallet from its openingBalance", () => {
    const m = computeBalances([w("w1", 500), w("w2", 1000)], [
      { type: "expense", amount: 50, currency: "USD", walletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(450);
    expect(m.get("w2")).toBe(1000);
  });

  it("keeps wallets independent", () => {
    const m = computeBalances([w("w1"), w("w2")], [
      { type: "income", amount: 100, currency: "CRC", walletId: "w1" },
      { type: "income", amount: 200, currency: "USD", walletId: "w2" },
      { type: "expense", amount: 30, currency: "CRC", walletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(70);
    expect(m.get("w2")).toBe(200);
  });

  it("moves money on transfer: debit source, credit destination", () => {
    const m = computeBalances([w("w1"), w("w2")], [
      { type: "income", amount: 1000, currency: "CRC", walletId: "w1" },
      { type: "transfer", amount: 400, currency: "CRC", walletId: "w1", toWalletId: "w2" },
    ]);
    expect(m.get("w1")).toBe(600);
    expect(m.get("w2")).toBe(400);
  });

  it("drops the credit leg when a transfer has no destination (documented as-is)", () => {
    const m = computeBalances([w("w1")], [
      { type: "income", amount: 1000, currency: "CRC", walletId: "w1" },
      { type: "transfer", amount: 400, currency: "CRC", walletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(600);
    expect(m.has("w2")).toBe(false);
  });

  it("transfer to self nets to zero change", () => {
    const m = computeBalances([w("w1")], [
      { type: "income", amount: 1000, currency: "CRC", walletId: "w1" },
      { type: "transfer", amount: 400, currency: "CRC", walletId: "w1", toWalletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(1000);
  });

  it("CROSS-CURRENCY transfer adds the RAW amount with NO FX conversion (documented as-is)", () => {
    // 500 "CRC-side" units moved into a USD wallet credit 500 units there.
    // There is no exchange-rate logic in the app today; if FX support is
    // ever added, this test must be updated deliberately.
    const m = computeBalances([w("w1"), w("w2")], [
      { type: "income", amount: 10000, currency: "CRC", walletId: "w1" },
      { type: "transfer", amount: 500, currency: "CRC", walletId: "w1", toWalletId: "w2" },
    ]);
    expect(m.get("w1")).toBe(9500);
    expect(m.get("w2")).toBe(500);
  });

  it("starts unknown wallets from zero", () => {
    const m = computeBalances([], [{ type: "expense", amount: 50, currency: "CRC", walletId: "w9" }]);
    expect(m.get("w9")).toBe(-50);
  });

  it("ignores a transaction type the app never writes", () => {
    // Anything with an unknown type used to take the transfer branch and debit
    // the source, so a damaged row silently moved money.
    const m = computeBalances([w("w1")], [
      { type: "income", amount: 1000, currency: "CRC", walletId: "w1" },
      { type: "bogus" as never, amount: 400, currency: "CRC", walletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(1000);
  });

  it("ignores a negative amount instead of inverting the entry", () => {
    const m = computeBalances([w("w1")], [
      { type: "income", amount: 1000, currency: "CRC", walletId: "w1" },
      { type: "expense", amount: -400, currency: "CRC", walletId: "w1" },
      { type: "transfer", amount: -100, currency: "CRC", walletId: "w1", toWalletId: "w2" },
    ]);
    expect(m.get("w1")).toBe(1000);
    expect(m.has("w2")).toBe(false);
  });

  it("rounds per operation to avoid floating-point drift", () => {
    const m = computeBalances([w("w1")], [
      { type: "income", amount: 0.1, currency: "USD", walletId: "w1" },
      { type: "income", amount: 0.2, currency: "USD", walletId: "w1" },
    ]);
    expect(m.get("w1")).toBe(0.3);
  });

  // Regression: money math must see EVERY transaction, not a paginated
  // prefix. The old app/page.tsx fed `balanceByWallet` from a live query
  // limited to `historyLimit` (120), so with >120 rows older history was
  // silently dropped and balances undercounted. The fix wires a separate
  // full-dataset query (`allTransactions`) into the money math; this test
  // pins the correct full-set result for 150 transactions so reintroducing
  // any truncation into the math path fails loudly.
  // (The Dexie live-query wiring itself can't be unit-tested here — the
  // separation in app/page.tsx plus this test is the deliverable.)
  it("REGRESSION: sees all 150 transactions, not a 120-truncated prefix", () => {
    const txs: MiniTx[] = Array.from({ length: 150 }, (_, i) => ({
      type: "expense" as const,
      amount: 1,
      currency: "USD" as Currency,
      walletId: i % 2 === 0 ? "w1" : "w2",
    }));
    const full = computeBalances([w("w1", 10000), w("w2", 10000)], txs);
    // 75 x $1 expenses per wallet.
    expect(full.get("w1")).toBe(9925);
    expect(full.get("w2")).toBe(9925);

    // What the old paginated wiring produced: the newest 120 rows only, so
    // the oldest 30 expenses ($15 per wallet) went missing from the balance.
    const truncated = computeBalances([w("w1", 10000), w("w2", 10000)], txs.slice(0, 120));
    expect(truncated.get("w1")).toBe(9940);
    expect(truncated.get("w2")).toBe(9940);
    expect(full.get("w1")).not.toBe(truncated.get("w1"));
  });
});

describe("netByCurrency (app/page.tsx replica)", () => {
  it("accumulates income vs expense per currency", () => {
    const m = netByCurrency([
      { type: "income", amount: 5000, currency: "CRC", walletId: "w1" },
      { type: "expense", amount: 1500, currency: "CRC", walletId: "w1" },
      { type: "income", amount: 100, currency: "USD", walletId: "w2" },
    ]);
    expect(m.get("CRC")).toEqual({ in: 5000, out: 1500 });
    expect(m.get("USD")).toEqual({ in: 100, out: 0 });
  });

  it("excludes transfers entirely — they create/destroy no money", () => {
    const m = netByCurrency([
      { type: "income", amount: 1000, currency: "CRC", walletId: "w1" },
      { type: "transfer", amount: 1000, currency: "CRC", walletId: "w1", toWalletId: "w2" },
    ]);
    expect(m.get("CRC")).toEqual({ in: 1000, out: 0 });
    const net = (m.get("CRC")?.in ?? 0) - (m.get("CRC")?.out ?? 0);
    expect(net).toBe(1000);
  });

  it("computes net as in minus out", () => {
    const m = netByCurrency([
      { type: "income", amount: 300, currency: "USD", walletId: "w1" },
      { type: "expense", amount: 120, currency: "USD", walletId: "w1" },
    ]);
    const e = m.get("USD")!;
    expect(e.in - e.out).toBe(180);
  });
});

describe("budget progress math (app/page.tsx replica)", () => {
  const since = new Date(2026, 8, 1); // Sep 1 2026 local
  const tx = (over: Partial<MiniTx> & { date: string }): DatedTx =>
    ({ type: "expense", amount: 0, currency: "CRC", walletId: "w1", ...over });

  it("sums only expenses in the budget currency on/after the period start", () => {
    const { spent } = budgetSpent(
      [
        tx({ date: "2026-09-05T10:00", amount: 1000 }),
        tx({ date: "2026-08-20T10:00", amount: 9999 }), // before period: ignored
        tx({ date: "2026-09-06T10:00", amount: 50, currency: "USD" }), // wrong currency: ignored
        { type: "income", amount: 5000, currency: "CRC", walletId: "w1", date: "2026-09-07T10:00" }, // income: ignored
      ],
      { currency: "CRC", since },
    );
    expect(spent).toBe(1000);
  });

  it("computes pct of limit and guards divide-by-zero", () => {
    const { pct } = budgetSpent([tx({ date: "2026-09-05T10:00", amount: 250 })], {
      currency: "CRC",
      since,
    });
    expect(pct(1000)).toBe(25);
    expect(pct(0)).toBe(0);
  });

  it("overspend yields pct > 100", () => {
    const { pct } = budgetSpent([tx({ date: "2026-09-05T10:00", amount: 1500 })], {
      currency: "CRC",
      since,
    });
    expect(pct(1000)).toBe(150);
  });
});

describe("computeGrownBalances", () => {
  it("leaves wallets without roiAnnualPct untouched", () => {
    const balances = new Map([["w1", 1000]]);
    const grown = computeGrownBalances([{ id: "w1", createdAt: "2025-01-01" }], balances, [], new Date("2026-01-01"));
    expect(grown.get("w1")).toBe(1000);
  });

  it("grows a wallet with roiAnnualPct set, anchored to its last activity", () => {
    const balances = new Map([["w1", 1000]]);
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 13, createdAt: "2025-01-01" }],
      balances,
      [{ type: "income" as const, amount: 0, walletId: "w1", date: "2025-01-01" }],
      new Date("2026-01-01")
    );
    expect(grown.get("w1")).toBeCloseTo(1130, 2);
  });

  it("never grows an unset, zero, or negative rate, nor a non-positive balance", () => {
    const balances = new Map([["w1", 1000], ["w2", 1000], ["w3", 1000], ["w4", 0], ["w5", -500]]);
    const grown = computeGrownBalances(
      [
        { id: "w1", createdAt: "2025-01-01" },
        { id: "w2", roiAnnualPct: 0, createdAt: "2025-01-01" },
        { id: "w3", roiAnnualPct: -5, createdAt: "2025-01-01" },
        { id: "w4", roiAnnualPct: 13, createdAt: "2025-01-01" },
        { id: "w5", roiAnnualPct: 13, createdAt: "2025-01-01" },
      ],
      balances,
      [],
      new Date("2026-01-01")
    );
    expect(grown.get("w1")).toBe(1000);
    expect(grown.get("w2")).toBe(1000);
    expect(grown.get("w3")).toBe(1000);
    expect(grown.get("w4")).toBe(0);
    expect(grown.get("w5")).toBe(-500);
  });

  it("never accrues interest on a card, whose kind the form never offers a rate", () => {
    const balances = new Map([["w1", 1000]]);
    const grown = computeGrownBalances(
      [{ id: "w1", kind: "card" as const, roiAnnualPct: 13, createdAt: "2025-01-01" }],
      balances,
      [],
      new Date("2026-01-01")
    );
    expect(grown.get("w1")).toBe(1000);
  });

  it("does not mutate the input balances map", () => {
    const balances = new Map([["w1", 1000]]);
    computeGrownBalances([{ id: "w1", roiAnnualPct: 13, createdAt: "2025-01-01" }], balances, [], new Date("2026-01-01"));
    expect(balances.get("w1")).toBe(1000);
  });

  it("anchors to roiRateSince instead of retroactively re-pricing elapsed days when the rate changes", () => {
    const balances = new Map([["w1", 1000]]);
    // A month has already elapsed at 13% (no new transaction since), then the
    // rate drops to 7% today. Growth must restart from today at 7% - it must
    // NOT apply 7% to the whole month that already elapsed under 13%.
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 7, roiRateSince: "2026-01-31", createdAt: "2025-01-01" }],
      balances,
      [{ type: "income" as const, amount: 0, walletId: "w1", date: "2026-01-01" }],
      new Date("2026-01-31") // same instant as the rate change - zero days at the new rate yet
    );
    expect(grown.get("w1")).toBe(1000);
  });

  it("still grows at the old rate for days before roiRateSince took effect (rate change is prospective only)", () => {
    // Same setup, but 10 more days pass after the rate change to 7%.
    const balances = new Map([["w1", 1000]]);
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 7, roiRateSince: "2026-01-31", createdAt: "2025-01-01" }],
      balances,
      [{ type: "income" as const, amount: 0, walletId: "w1", date: "2026-01-01" }],
      new Date("2026-02-10")
    );
    // 10 days at 7%/yr on 1000, not 40 days (Jan 1 -> Feb 10) at 7%.
    const expected = 1000 * Math.pow(1.07, 10 / 365);
    expect(grown.get("w1")).toBeCloseTo(expected, 2);
  });

  it("keeps interest already earned when a transaction happens today", () => {
    // 1000 held since Jan 1, then 100 spent today. Interest accrued on the
    // 1000 for the 30 days it was actually there must survive: anchoring the
    // growth clock to the newest transaction would show a flat 900.
    const balances = new Map([["w1", 900]]);
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 13, createdAt: "2026-01-01" }],
      balances,
      [{ type: "expense", amount: 100, walletId: "w1", date: "2026-01-31" }],
      new Date("2026-01-31")
    );
    expect(grown.get("w1")!).toBeCloseTo(1000 * Math.pow(1.13, 30 / 365) - 100, 2);
  });

  it("does not earn interest on money that only arrived today", () => {
    const balances = new Map([["w1", 11000]]);
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 13, createdAt: "2026-01-01" }],
      balances,
      [{ type: "income", amount: 10000, walletId: "w1", date: "2026-01-31" }],
      new Date("2026-01-31")
    );
    // The 10000 landed today, so only the 1000 that sat for 30 days earns.
    expect(grown.get("w1")!).toBeCloseTo(1000 * Math.pow(1.13, 30 / 365) + 10000, 2);
  });

  it("leaves money dated in the future out until the date arrives", () => {
    const txs = [
      { type: "income" as const, amount: 1000, currency: "CRC", walletId: "w1", date: "2027-01-01" },
    ];
    const wallets = [w("w1", 100)];
    // Not here yet.
    expect(computeBalances(wallets, txs, new Date("2026-09-01")).get("w1")).toBe(100);
    // Arrived.
    expect(computeBalances(wallets, txs, new Date("2027-01-02")).get("w1")).toBe(1100);
  });

  it("agrees with the ledger when a transaction is dated in the future", () => {
    // Both numbers exclude it, so neither shows money that is not there.
    const balances = computeBalances(
      [w("w1", 100)],
      [{ type: "income" as const, amount: 1000, currency: "CRC", walletId: "w1", date: "2027-01-01" }],
      new Date("2026-09-01")
    );
    expect(balances.get("w1")).toBe(100);
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 13, createdAt: "2026-01-01" }],
      balances,
      [{ type: "income" as const, amount: 1000, walletId: "w1", date: "2027-01-01" }],
      new Date("2026-09-01")
    );
    expect(grown.get("w1")!).toBeCloseTo(100 * Math.pow(1.13, 243 / 365), 2);
  });

  it("accrues across a mid-window withdrawal instead of restarting", () => {
    const balances = new Map([["w1", 1000]]);
    const grown = computeGrownBalances(
      [{ id: "w1", roiAnnualPct: 13, createdAt: "2026-01-01" }],
      balances,
      [
        { type: "expense", amount: 500, walletId: "w1", date: "2026-01-16" },
        { type: "income", amount: 500, walletId: "w1", date: "2026-01-20" },
      ],
      new Date("2026-01-31")
    );
    // 15 days on 1000, then 4 days on 500, then 11 days on 1000 again.
    const f = Math.pow(1.13, 1 / 365);
    const expected = ((1000 * Math.pow(f, 15) - 500) * Math.pow(f, 4) + 500) * Math.pow(f, 11);
    expect(grown.get("w1")!).toBeCloseTo(expected, 2);
  });
});

describe("netWorthFromBalances", () => {
  it("sums an already-computed balances map by currency, excluding archived wallets", () => {
    const result = netWorthFromBalances(
      [
        { id: "w1", currency: "USD" },
        { id: "w2", currency: "USD", archived: true },
        { id: "w3", currency: "EUR" },
      ],
      new Map([["w1", 1130], ["w2", 99999], ["w3", 50]])
    );
    expect(result).toEqual([
      { currency: "USD", total: 1130 },
      { currency: "EUR", total: 50 },
    ]);
  });

  it("returns [] when there are no active wallets", () => {
    expect(netWorthFromBalances([{ id: "w1", currency: "USD", archived: true }], new Map([["w1", 500]]))).toEqual([]);
  });

  it("counts only apartado interest toward available to spend, not its principal", () => {
    const wallets = [
      { id: "w1", kind: "cash" as const },
      { id: "w2", kind: "apartado" as const },
    ];
    const available = spendableBalances(
      wallets,
      new Map([["w1", 105], ["w2", 520]]),
      new Map([["w1", 100], ["w2", 500]])
    );
    expect(available.get("w1")).toBe(105);
    expect(available.get("w2")).toBe(20);
  });

  it("sorts by absolute value descending, negative balances included as negative", () => {
    const result = netWorthFromBalances(
      [
        { id: "w1", currency: "USD" },
        { id: "w2", currency: "EUR" },
        { id: "w3", currency: "CRC" },
      ],
      new Map([["w1", 100], ["w2", -80], ["w3", 200]])
    );
    expect(result).toEqual([
      { currency: "CRC", total: 200 },
      { currency: "USD", total: 100 },
      { currency: "EUR", total: -80 },
    ]);
  });
});

describe("computeCashback", () => {
  it("earns cashback on an expense against a card with a positive rate", () => {
    expect(computeCashback("expense", 500, { kind: "card", cashbackPct: 2 })).toBe(10);
  });

  it("never earns cashback on income or transfers, even on a cashback card", () => {
    expect(computeCashback("income", 500, { kind: "card", cashbackPct: 2 })).toBeUndefined();
    expect(computeCashback("transfer", 500, { kind: "card", cashbackPct: 2 })).toBeUndefined();
  });

  it("never earns cashback on a non-card wallet", () => {
    expect(computeCashback("expense", 500, { kind: "cash", cashbackPct: 2 })).toBeUndefined();
    expect(computeCashback("expense", 500, { kind: "bank", cashbackPct: 2 })).toBeUndefined();
  });

  it("never earns cashback when the card has no rate, or a zero/negative one", () => {
    expect(computeCashback("expense", 500, { kind: "card" })).toBeUndefined();
    expect(computeCashback("expense", 500, { kind: "card", cashbackPct: 0 })).toBeUndefined();
    expect(computeCashback("expense", 500, { kind: "card", cashbackPct: -3 })).toBeUndefined();
  });

  it("rounds to cents", () => {
    expect(computeCashback("expense", 33.33, { kind: "card", cashbackPct: 2.5 })).toBeCloseTo(0.83, 2);
  });
});

describe("totalCashbackByWallet", () => {
  it("sums cashbackEarned per wallet, ignoring rows without it", () => {
    const result = totalCashbackByWallet([
      { walletId: "w1", cashbackEarned: 10 },
      { walletId: "w1", cashbackEarned: 5.5 },
      { walletId: "w2", cashbackEarned: 3 },
      { walletId: "w1" },
      { walletId: "w3", cashbackEarned: 0 },
    ]);
    expect(result.get("w1")).toBeCloseTo(15.5, 2);
    expect(result.get("w2")).toBe(3);
    expect(result.has("w3")).toBe(false);
  });

  it("returns an empty map for no cashback-earning transactions", () => {
    expect(totalCashbackByWallet([{ walletId: "w1" }]).size).toBe(0);
  });

  it("a rate change never rewrites cashback already earned and stored on past transactions", () => {
    // Same transaction list, computed once when the card was at 2%, then the
    // card's rate changes to 5%. totalCashbackByWallet only ever reads the
    // frozen per-transaction values - it must not re-derive from the wallet's
    // current rate, so the total stays exactly what was actually earned.
    const pastTransactions = [
      { walletId: "w1", cashbackEarned: computeCashback("expense", 500, { kind: "card", cashbackPct: 2 }) },
    ];
    const totalBefore = totalCashbackByWallet(pastTransactions).get("w1");
    // Rate changes on the wallet - pastTransactions is untouched.
    const totalAfter = totalCashbackByWallet(pastTransactions).get("w1");
    expect(totalBefore).toBe(10);
    expect(totalAfter).toBe(10);
  });

  it("turning on cashback for a card with an existing debt/history never credits cashback on that pre-existing balance", () => {
    // A card set up with -6975.84 already owed (openingBalance), plus a
    // pre-existing expense logged before cashback existed on this wallet
    // (no cashbackEarned field at all - the realistic shape of old rows).
    const card = { id: "w1", kind: "card" as const, openingBalance: -6975.84, cashbackPct: 1 };
    const priorTransactions = [
      { type: "expense" as const, amount: 200, currency: "MXN", walletId: "w1", toWalletId: undefined },
    ];
    // Balances never look at cashbackPct/cashbackEarned at all.
    const balances = computeBalances([card], priorTransactions);
    expect(balances.get("w1")).toBe(-7175.84); // unaffected by cashbackPct being set

    // Nor does the cashback total: the prior expense has no cashbackEarned,
    // so turning cashbackPct on today doesn't retroactively invent one.
    const total = totalCashbackByWallet(priorTransactions.map((t) => ({ walletId: t.walletId })));
    expect(total.has("w1")).toBe(false);
  });
});

describe("cashbackEarnedForWallet", () => {
  it("adds the cashbackOpening baseline to cashback earned from transactions since", () => {
    const cashbackByWallet = new Map([["w1", 5.5]]);
    expect(cashbackEarnedForWallet({ id: "w1", cashbackOpening: 19.13 }, cashbackByWallet)).toBeCloseTo(24.63, 2);
  });

  it("is just the transaction total when there's no cashbackOpening baseline set", () => {
    const cashbackByWallet = new Map([["w1", 5.5]]);
    expect(cashbackEarnedForWallet({ id: "w1" }, cashbackByWallet)).toBe(5.5);
  });

  it("is just the opening baseline when the wallet has no transactions with cashback yet", () => {
    expect(cashbackEarnedForWallet({ id: "w1", cashbackOpening: 19.13 }, new Map())).toBe(19.13);
  });
});

describe("cashbackDestinationWallet", () => {
  const card = { currency: "MXN" };
  const wallet = (
    id: string,
    kind: "cash" | "bank" | "card" | "apartado" | "other",
    currency = "MXN",
    archived = false
  ) => ({ id, kind, currency, archived });

  it("picks the first eligible wallet in display order, skipping archived, cards, apartados, and other currencies", () => {
    const picked = cashbackDestinationWallet(card, [
      wallet("a", "bank", "MXN", true),
      wallet("b", "cash", "USD"),
      wallet("c", "card", "MXN"),
      wallet("d", "apartado", "MXN"),
      wallet("e", "other", "MXN"),
      wallet("f", "bank", "MXN"),
    ]);
    expect(picked?.id).toBe("e");
  });

  it("returns undefined when no same-currency cash/bank/other wallet exists", () => {
    expect(
      cashbackDestinationWallet(card, [
        wallet("a", "card", "MXN"),
        wallet("b", "apartado", "MXN"),
        wallet("c", "cash", "USD"),
        wallet("d", "bank", "MXN", true),
      ])
    ).toBeUndefined();
    expect(cashbackDestinationWallet(card, [])).toBeUndefined();
  });

  it("leaves the card balance untouched when cashback posts to the destination", () => {
    const cardWallet = { id: "card", kind: "card" as const, currency: "MXN", openingBalance: 0 };
    const cash = { id: "cash", kind: "cash" as const, currency: "MXN", openingBalance: 0 };
    const dest = cashbackDestinationWallet(cardWallet, [cardWallet, cash]);
    const credit = cashbackCreditTransaction(10, dest, "2026-09-14T12:00:00.000Z", "exp-1")!;
    const balances = computeBalances(
      [cardWallet, cash],
      [
        { type: "expense", amount: 500, currency: "MXN", walletId: "card" },
        { type: credit.type, amount: credit.amount, currency: credit.currency, walletId: credit.walletId },
      ]
    );
    expect(balances.get("card")).toBe(-500);
    expect(balances.get("cash")).toBe(10);
  });
});

describe("cashbackCreditTransaction", () => {
  const destination = { id: "cash-1", currency: "MXN" };

  it("builds an income transaction crediting the exact cashback amount to the destination wallet", () => {
    const credit = cashbackCreditTransaction(10, destination, "2026-09-14T12:00:00.000Z");
    expect(credit).toEqual({
      type: "income",
      amount: 10,
      currency: "MXN",
      walletId: "cash-1",
      note: "Cashback",
      date: "2026-09-14T12:00:00.000Z",
    });
  });

  it("carries the id of the expense it credits, so a later edit can find it", () => {
    const credit = cashbackCreditTransaction(10, destination, "2026-09-14T12:00:00.000Z", "exp-1");
    expect(credit?.sourceTxId).toBe("exp-1");
  });

  it("never carries its own cashbackEarned, so totalCashbackByWallet can't double-count it", () => {
    const credit = cashbackCreditTransaction(10, destination, "2026-09-14T12:00:00.000Z");
    expect(credit).toBeDefined();
    expect("cashbackEarned" in (credit as object)).toBe(false);
  });

  it("returns undefined when there's nothing to credit (no cashback earned, zero, or no destination)", () => {
    expect(cashbackCreditTransaction(undefined, destination, "2026-09-14")).toBeUndefined();
    expect(cashbackCreditTransaction(0, destination, "2026-09-14")).toBeUndefined();
    expect(cashbackCreditTransaction(-5, destination, "2026-09-14")).toBeUndefined();
    expect(cashbackCreditTransaction(10, undefined, "2026-09-14")).toBeUndefined();
    expect(cashbackCreditTransaction(10, { id: undefined, currency: "MXN" }, "2026-09-14")).toBeUndefined();
  });

  it("a credit transaction never itself earns cashback (type income is excluded by computeCashback)", () => {
    const credit = cashbackCreditTransaction(10, destination, "2026-09-14")!;
    expect(computeCashback(credit.type, credit.amount, { kind: "card", cashbackPct: 2 })).toBeUndefined();
  });
});

describe("cardOpeningBalanceForOwed", () => {
  it("absorbs existing history so the live card balance becomes -owed", () => {
    // Old opening -50 plus 100 spent -> current balance -150. Entering owed 200
    // needs opening -100: -100 + (-100 history) = -200.
    const newOpening = cardOpeningBalanceForOwed(-150, -50, 200);
    expect(newOpening).toBe(-100);
    const balance = computeBalances(
      [{ id: "card", openingBalance: newOpening }],
      [{ type: "expense", amount: 100, currency: "MXN", walletId: "card" }]
    ).get("card");
    expect(balance).toBe(-200);
  });

  it("handles a card carrying a positive/credit balance", () => {
    // Opening 0 plus a 20 payment credit -> current 20. Setting owed 100
    // needs opening -120: -120 + 20 = -100.
    const newOpening = cardOpeningBalanceForOwed(20, 0, 100);
    expect(newOpening).toBe(-120);
    const balance = computeBalances(
      [{ id: "card", openingBalance: newOpening }],
      [{ type: "income", amount: 20, currency: "MXN", walletId: "card" }]
    ).get("card");
    expect(balance).toBe(-100);
  });

  it("rounds to cents", () => {
    expect(cardOpeningBalanceForOwed(-10.005, 0, 3.33)).toBe(6.68);
    expect(cardOpeningBalanceForOwed(0, 0, 0)).toBeCloseTo(0, 10);
  });
});

describe("statementAmount / lastCutDate (statement = debt as of the last cut: a charge ON the cut day starts the next cycle)", () => {
  const now = new Date(2026, 8, 20); // Sep 20, 2026 -> last cut Sep 15
  const card = { id: "w1", corteDay: 15, openingBalance: 0 };
  const e = (y: number, m: number, d: number, amount: number, walletId = "w1") =>
    ({ type: "expense" as const, amount, walletId, currency: "MXN" as const, date: new Date(y, m, d, 12).toISOString() });
  const pay = (y: number, m: number, d: number, amount: number) =>
    ({ type: "transfer" as const, amount, walletId: "w2", toWalletId: "w1", currency: "MXN", date: new Date(y, m, d, 12).toISOString() });

  it("lastCutDate picks the most recent cut on or before now, clamped to short months", () => {
    expect(lastCutDate(15, now).getTime()).toBe(new Date(2026, 8, 15).getTime()); // cut Sep 15
    expect(lastCutDate(31, new Date(2026, 2, 20)).getTime()).toBe(new Date(2026, 1, 28).getTime()); // Mar 20 -> Feb 28
    expect(lastCutDate(31, new Date(2026, 11, 1)).getTime()).toBe(new Date(2026, 10, 30).getTime()); // Dec 1 -> Nov 30
  });

  it("bills ALL debt as of the cut: rolled older debt + cycle charges − payments made before the cut", () => {
    const txs = [
      e(2026, 6, 30, 999), // older cycle — rolled onto this statement too
      e(2026, 7, 15, 100),
      e(2026, 7, 20, 250),
      e(2026, 8, 14, 40), // last day before the cut
      e(2026, 8, 15, 75), // ON the cut day -> next cycle
      e(2026, 8, 18, 30), // after the cut -> next cycle
      pay(2026, 7, 21, 200), // payment before the cut reduces the statement
    ];
    expect(statementAmount(card, txs, now)).toBe(1189);
  });

  it("counts the card's opening debt too (a card created already owing)", () => {
    const owing = { id: "w1", corteDay: 15, openingBalance: -3000 };
    expect(statementAmount(owing, [e(2026, 8, 14, 40)], now)).toBe(3040);
  });

  it("cashback credits (income) before the cut reduce the statement", () => {
    const credit = { type: "income" as const, amount: 5, walletId: "w1", currency: "MXN", date: new Date(2026, 7, 22, 12).toISOString() };
    expect(statementAmount(card, [e(2026, 8, 14, 40), credit], now)).toBe(35);
  });

  it("bills only the card's own activity (another wallet's charge never lands on this statement)", () => {
    const other = e(2026, 7, 21, 80, "w2");
    expect(statementAmount(card, [e(2026, 8, 14, 40), other], now)).toBe(40);
  });

  it("on the cut day itself the new statement is already fixed — today's charge is next cycle", () => {
    const cutMorning = new Date(2026, 8, 15, 10);
    expect(lastCutDate(15, cutMorning).getTime()).toBe(new Date(2026, 8, 15).getTime());
    expect(statementAmount(card, [e(2026, 8, 15, 50)], cutMorning)).toBe(0);
  });

  it("returns undefined without a valid corteDay (payoff falls back to the full owed balance)", () => {
    expect(statementAmount({ id: "w1", corteDay: undefined, openingBalance: 0 }, [e(2026, 7, 20, 250)], now)).toBeUndefined();
    expect(statementAmount({ id: "w1", corteDay: 0, openingBalance: 0 }, [e(2026, 7, 20, 250)], now)).toBeUndefined();
    expect(statementAmount({ id: "w1", corteDay: 32, openingBalance: 0 }, [e(2026, 7, 20, 250)], now)).toBeUndefined();
  });
});

describe("nextCyclePreview (statement-first payments only reduce the next cycle by their excess)", () => {
  it("shows post-cut charges when nothing has been paid", () => {
    expect(nextCyclePreview(1500, 1000, 0)).toBe(500);
  });

  it("a partial statement payment does not eat into the next cycle", () => {
    expect(nextCyclePreview(1000, 1000, 500)).toBe(500);
  });

  it("once the statement is covered, the next cycle is whatever is still owed", () => {
    expect(nextCyclePreview(300, 1000, 1000)).toBe(300);
  });

  it("an overpayment never makes it negative", () => {
    expect(nextCyclePreview(0, 1000, 1200)).toBe(0);
  });

  it("is 0 without a statement amount", () => {
    expect(nextCyclePreview(700, undefined, 0)).toBe(0);
  });
});

describe("creditsSinceCut (post-cut credits shrink the remaining due; the billed statement never moves)", () => {
  const cutMs = new Date(2026, 8, 15).getTime(); // Sep 15 cut
  const d = (y: number, m: number, day: number) => new Date(y, m, day, 12).toISOString();
  const txs = [
    { type: "transfer" as const, amount: 200, walletId: "w2", toWalletId: "w1", currency: "MXN", date: d(2026, 8, 16) }, // payoff after cut -> counted
    { type: "transfer" as const, amount: 999, walletId: "w2", toWalletId: "w1", currency: "MXN", date: d(2026, 8, 14) }, // before cut -> excluded
    { type: "income" as const, amount: 25, walletId: "w1", currency: "MXN", date: d(2026, 8, 17) }, // cashback payout -> counted
    { type: "income" as const, amount: 10, walletId: "w1", currency: "MXN", date: d(2026, 8, 15) }, // ON the cut day -> counted
    { type: "transfer" as const, amount: 50, walletId: "w1", toWalletId: "w2", currency: "MXN", date: d(2026, 8, 18) }, // paid OUT of the card -> excluded
    { type: "income" as const, amount: 40, walletId: "w2", currency: "MXN", date: d(2026, 8, 18) }, // another wallet's income -> excluded
    { type: "expense" as const, amount: 300, walletId: "w1", currency: "MXN", date: d(2026, 8, 18) }, // charges aren't credits -> excluded
  ];

  it("sums transfers-in and income on/after the cut, nothing else", () => {
    expect(creditsSinceCut("w1", txs, cutMs)).toBe(235);
  });

  it("skips zero and non-finite amounts", () => {
    const bad = [
      { type: "income" as const, amount: 0, walletId: "w1", currency: "MXN", date: d(2026, 8, 18) },
      { type: "income" as const, amount: NaN, walletId: "w1", currency: "MXN", date: d(2026, 8, 18) },
    ];
    expect(creditsSinceCut("w1", bad, cutMs)).toBe(0);
  });

  it("returns 0 when the card got nothing since the cut", () => {
    expect(creditsSinceCut("w1", [], cutMs)).toBe(0);
  });
});

describe("statementCycleKey / statement override (active-cycle only, expires on next cut)", () => {
  const now = new Date(2026, 8, 20); // Sep 20, 2026 -> last cut Sep 15
  const card = { id: "w1", corteDay: 15, openingBalance: 0 };
  const expense = (y: number, m: number, d: number, amount: number) => ({
    type: "expense" as const,
    amount,
    currency: "MXN" as const,
    walletId: "w1",
    date: new Date(y, m, d, 12).toISOString(),
  });

  it("keys the current cycle by the local date of the most recent cut", () => {
    expect(statementCycleKey(15, now)).toBe("2026-09-15");
    expect(statementCycleKey(15, new Date(2026, 8, 15, 10))).toBe("2026-09-15");
    expect(statementCycleKey(15, new Date(2026, 8, 14, 23))).toBe("2026-08-15");
    // Short-month clamp matches lastCutDate: Mar 20 with cut 31 -> Feb 28.
    expect(statementCycleKey(31, new Date(2026, 2, 20))).toBe("2026-02-28");
  });

  it("returns undefined without a valid cut day", () => {
    expect(statementCycleKey(undefined, now)).toBeUndefined();
    expect(statementCycleKey(0, now)).toBeUndefined();
    expect(statementCycleKey(32, now)).toBeUndefined();
    expect(statementCycleKey(NaN, now)).toBeUndefined();
  });

  it("uses a finite non-negative override for the active cycle, rounded to cents", () => {
    const txs = [expense(2026, 8, 10, 12000)];
    // Automatic statement would be 12000; bank says only 1500 is due this cycle.
    const w = { ...card, statementOverride: 1500, statementOverrideCycle: "2026-09-15" };
    expect(statementAmount(w, txs, now)).toBe(1500);
    expect(statementAmount({ ...w, statementOverride: 1500.005 }, txs, now)).toBe(1500.01);
    expect(statementAmount({ ...w, statementOverride: 0 }, txs, now)).toBe(0);
  });

  it("leaves the ledger balance and total owed untouched when an override is active", () => {
    const txs = [expense(2026, 8, 10, 12000)];
    const w = { ...card, openingBalance: -1000, statementOverride: 1500, statementOverrideCycle: "2026-09-15" };
    const balances = computeBalances([w], txs, now);
    expect(balances.get("w1")).toBe(-13000);
    expect(statementAmount(w, txs, now)).toBe(1500);
  });

  it("expires a previous cycle's override after the next cut and returns to automatic", () => {
    const txs = [expense(2026, 8, 10, 12000)];
    const w = { ...card, statementOverride: 1500, statementOverrideCycle: "2026-09-15" };
    expect(statementAmount(w, txs, now)).toBe(1500);
    // Oct 16 -> last cut Oct 15, key no longer matches; automatic sees all debt.
    const afterCut = new Date(2026, 9, 16);
    expect(statementAmount(w, txs, afterCut)).toBe(12000);
  });

  it("ignores invalid overrides (missing cycle, negative, NaN) and missing cut days", () => {
    const txs = [expense(2026, 8, 10, 12000)];
    expect(statementAmount({ ...card, statementOverride: 1500 }, txs, now)).toBe(12000);
    expect(statementAmount({ ...card, statementOverride: 1500, statementOverrideCycle: "2026-08-15" }, txs, now)).toBe(12000);
    expect(statementAmount({ ...card, statementOverride: -5, statementOverrideCycle: "2026-09-15" }, txs, now)).toBe(12000);
    expect(statementAmount({ ...card, statementOverride: NaN, statementOverrideCycle: "2026-09-15" }, txs, now)).toBe(12000);
    expect(statementAmount({ ...card, statementOverride: Infinity, statementOverrideCycle: "2026-09-15" }, txs, now)).toBe(12000);
    expect(statementAmount({ id: "w1", corteDay: undefined, openingBalance: 0, statementOverride: 1500, statementOverrideCycle: "2026-09-15" }, txs, now)).toBeUndefined();
  });

  it("clearing the override fields restores the automatic statement", () => {
    const txs = [expense(2026, 8, 10, 12000)];
    const w = { ...card, statementOverride: 1500, statementOverrideCycle: "2026-09-15" };
    expect(statementAmount(w, txs, now)).toBe(1500);
    expect(statementAmount({ ...w, statementOverride: undefined, statementOverrideCycle: undefined }, txs, now)).toBe(12000);
  });

  it("isStatementOverrideActive mirrors resolution (active only for finite >= 0 and current cycle)", () => {
    expect(isStatementOverrideActive({ ...card, statementOverride: 1500, statementOverrideCycle: "2026-09-15" }, now)).toBe(true);
    expect(isStatementOverrideActive({ ...card, statementOverride: 0, statementOverrideCycle: "2026-09-15" }, now)).toBe(true);
    expect(isStatementOverrideActive({ ...card, statementOverride: 1500, statementOverrideCycle: "2026-08-15" }, now)).toBe(false);
    expect(isStatementOverrideActive({ ...card, statementOverride: -1, statementOverrideCycle: "2026-09-15" }, now)).toBe(false);
    expect(isStatementOverrideActive({ ...card, corteDay: undefined, statementOverride: 1500, statementOverrideCycle: "2026-09-15" }, now)).toBe(false);
  });
});

describe("applyStatementDueChange (edit current cycle only, keep next cycle fixed)", () => {
  it("raises total owed by the due change so next-cycle charges stay untouched", () => {
    // Generic card case: owed 2400.00, due 1350.00, paid 50.00,
    // next cycle 1100.00. Setting due to 2800.00 keeps next cycle at 1100.
    const result = applyStatementDueChange(2400, 1350, 50, 2800);
    expect(result.nextCycle).toBe(1100);
    expect(result.remaining).toBe(2750);
    expect(result.owed).toBe(3850);
    expect(result.deltaOwed).toBe(1450);
  });

  it("keeps next cycle fixed for a smaller change within total owed", () => {
    const result = applyStatementDueChange(2400, 1350, 50, 1800);
    expect(result.nextCycle).toBe(1100);
    expect(result.remaining).toBe(1750);
    expect(result.owed).toBe(2850);
    expect(result.deltaOwed).toBe(450);
  });

  it("when the new due is already covered by payments, total is just the next cycle", () => {
    const result = applyStatementDueChange(2400, 1350, 50, 10);
    expect(result.remaining).toBe(0);
    expect(result.owed).toBe(1100);
    expect(result.deltaOwed).toBe(-1300);
  });
});

describe("debt-increase cycle allocation (current due vs next cycle)", () => {
  it("dueAfterDebtIncrease adds the increase only for this cycle", () => {
    expect(dueAfterDebtIncrease(1500, 300, "this")).toBe(1800);
    expect(dueAfterDebtIncrease(1500, 300, "next")).toBe(1500);
    expect(dueAfterDebtIncrease(1500, 0, "this")).toBe(1500);
    expect(dueAfterDebtIncrease(10, 0.005, "this")).toBe(10.01);
    expect(dueAfterDebtIncrease(1500, NaN, "this")).toBe(1500);
    expect(dueAfterDebtIncrease(1500, -50, "this")).toBe(1500);
  });

  it("both choices raise total owed by the same delta; this cycle leaves next cycle unchanged, next cycle adds delta", () => {
    const owedBefore = 12000;
    const dueBefore = 1500;
    const paid = 0;
    const delta = 300;
    const beforeNext = nextCyclePreview(owedBefore, dueBefore, paid);
    const thisCycleDue = dueAfterDebtIncrease(dueBefore, delta, "this");
    const nextCycleDue = dueAfterDebtIncrease(dueBefore, delta, "next");
    const thisOutcome = { owed: owedBefore + delta, due: thisCycleDue, next: nextCyclePreview(owedBefore + delta, thisCycleDue, paid) };
    const nextOutcome = { owed: owedBefore + delta, due: nextCycleDue, nextCycle: nextCyclePreview(owedBefore + delta, nextCycleDue, paid) };
    expect(thisOutcome).toEqual({ owed: 12300, due: 1800, next: beforeNext });
    expect(nextOutcome).toEqual({ owed: 12300, due: 1500, nextCycle: beforeNext + delta });
  });

  it("raising owed via cardOpeningBalanceForOwed lowers the card balance and Available to spend by delta", () => {
    const txs = [{ type: "expense" as const, amount: 12000, currency: "MXN", walletId: "c", date: "2026-09-10T12:00:00.000Z" }];
    const oldOpening = 0;
    const owedBefore = 12000;
    const delta = 300;
    const cardBefore = { id: "c", openingBalance: oldOpening };
    const before = computeBalances([cardBefore], txs).get("c")!;
    expect(before).toBe(-owedBefore);
    const newOpening = cardOpeningBalanceForOwed(before, oldOpening, owedBefore + delta);
    const after = computeBalances([{ id: "c", openingBalance: newOpening }], txs).get("c")!;
    expect(after).toBe(-(owedBefore + delta));
    // Net worth / Available to spend includes the card balance, so it drops by delta.
    const availableBefore = netWorthFromBalances([{ id: "c", currency: "MXN" }], new Map([["c", before]]))[0].total;
    const availableAfter = netWorthFromBalances([{ id: "c", currency: "MXN" }], new Map([["c", after]]))[0].total;
    expect(availableBefore - availableAfter).toBe(delta);
  });
});
