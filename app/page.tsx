"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, Plus, Search, Moon, Sun, X } from "lucide-react";
import { BrandMark, MoreDots, AccountIcon, CategoryIcon, navIcons } from "@/components/Icons";
import { db, type Currency, type Installment, type Recurring, type Transaction, type Wallet, sortWallets } from "@/lib/db";
import { seedIfEmpty } from "@/lib/seed";
import { migrateLegacyDatabase, migrateLegacyStorage } from "@/lib/legacy";
import { PaymentAgenda } from "@/components/PaymentAgenda";
import { MonthlyCommitments } from "@/components/MonthlyCommitments";
import { buildPaymentAgenda } from "@/lib/agenda";
import { agendaSummary, debtsSummary, installmentsSummary, recurringSummary, savingsGoalsSummary } from "@/lib/section-summaries";
import { CUR_SYM, currencyOptionsFor, fmtMoney, prettyDay, roundCents, startOfPeriod } from "@/lib/format";
import { cashbackCreditTransaction, cashbackDestinationWallet, cashbackEarnedForWallet, computeBalances, computeCashback, computeGrownBalances, creditsSinceCut, lastCutDate, netWorthFromBalances, spendableBalances, statementAmount, totalCashbackByWallet } from "@/lib/balances";
import {
  advanceRecurringPastNow,
  bucketize,
  countsTowardBudget,
  largestExpenses,
  localDayKey,
  loggingStreak,
  monthlyBudgetSpent,
  recurringTransactionFields,
  spendByTopLevel,
  spendByWallet,
  type StatsRange,
  isRecurringDue,
} from "@/lib/stats";
import { normText } from "@/lib/shortcut";
import { cashbackCreditKey, recurringTransactionKey, stableId } from "@/lib/sync/ids";
import { debtTotals, netWorthWithDebts, projectScheduledBalance } from "@/lib/projections";
import { recurringFromInstallment } from "@/lib/recurring-schedule";
import { collectLegacyRecurringPayments, collectRecurringPayments, recurringPaymentHasValidDates, toRecurringShape } from "@/lib/recurring-payments";
import { monthlyCommitments } from "@/lib/monthly-commitments";
import QuickAdd from "@/components/QuickAdd";
import { Bars, Donut, Progress } from "@/components/Charts";
import {
  ApplyCashbackOpeningBanner,
  BudgetManager,
  CardStatementSection,
  InstallmentManager,
  SavingsGoalsManager,
  CashbackPrompt,
  CategoryManager,
  CollapsibleSection,
  CortePrompt,
  DebtManager,
  RecurringManager,
  RoiPrompt,
  SettingsPanel,
  TransactionList,
  WalletManager,
} from "@/components/Managers";

type Tab = "inicio" | "movimientos" | "stats" | "tarjetas" | "presu" | "mas";

const RANGE: Record<StatsRange, { tab: string; sub: string }> = {
  week: { tab: "7 days", sub: "Last 7 days" },
  month: { tab: "14 days", sub: "Last 14 days" },
  year: { tab: "12 months", sub: "Last 12 months" },
};

// Shared identity for a query that has not resolved. `?? []` would allocate a
// fresh array on every render until then, so each value below would change
// identity on every render and re-run every memo and effect depending on it
// (react-hooks/exhaustive-deps). `never[]` is assignable to every element type,
// so each `?? EMPTY` still infers its real type.
const EMPTY: never[] = [];

const panelStyle = (i: number) => ({ "--panel-i": i } as React.CSSProperties);

function groupByLocalDay(txs: Transaction[]): [string, Transaction[]][] {
  const groups = new Map<string, Transaction[]>();
  for (const t of txs) {
    const k = localDayKey(t.date);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }
  return [...groups.entries()];
}

export default function App() {
  const [historyLimit, setHistoryLimit] = useState(60);
  // Sorted here, once: every wallet list in the app (home rows, the More
  // manager, the QuickAdd picker, the transfer and budget dropdowns) takes
  // this array as a prop.
  const wallets = useLiveQuery(async () => sortWallets(await db.wallets.toArray()), []) ?? EMPTY;
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? EMPTY;
  // Paginated history for the Transactions view: fetch one extra row so
  // `hasMoreHistory` is accurate independent of active filters.
  const historyRows = useLiveQuery(() => db.transactions.orderBy("date").reverse().limit(historyLimit + 1).toArray(), [historyLimit]) ?? EMPTY;
  const hasMoreHistory = historyRows.length > historyLimit;
  const transactions = useMemo(
    () => (hasMoreHistory ? historyRows.slice(0, historyLimit) : historyRows),
    [historyRows, hasMoreHistory, historyLimit]
  );
  // Dashboard digest: always the latest 6, independent of Transactions-view filters.
  const recentTransactions = useLiveQuery(() => db.transactions.orderBy("date").reverse().limit(6).toArray(), []) ?? EMPTY;
  // Full-dataset query for MONEY MATH ONLY (balances, month sums, budget
  // progress, stats). `transactions` above is paginated to `historyLimit`
  // for list performance, so money math must never read from it — with more
  // than `historyLimit` rows it would silently undercount older history.
  // O(T) toArray() over local IndexedDB rows is fine at this app's scale.
  const allTransactions = useLiveQuery(() => db.transactions.toArray(), []) ?? EMPTY;
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? EMPTY;
  const debts = useLiveQuery(() => db.debts.toArray(), []) ?? EMPTY;
  const recurring = useLiveQuery(() => db.recurring.toArray(), []) ?? EMPTY;
  const installments = useLiveQuery(() => db.installments.toArray(), []) ?? EMPTY;
  const savingsGoals = useLiveQuery(() => db.savingsGoals.toArray(), []) ?? EMPTY;
  const goalContributions = useLiveQuery(() => db.goalContributions.toArray(), []) ?? EMPTY;

  const [tab, setTab] = useState<Tab>("inicio");
  const mainRef = useRef<HTMLElement>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editTx, setEditTx] = useState<Transaction | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [filterWallet, setFilterWallet] = useState<string>("");
  const [statsRange, setStatsRange] = useState<StatsRange>("month");
  const [statsCurrency, setStatsCurrency] = useState<Currency>("MXN");
  const [budgetMonth, setBudgetMonth] = useState<Date>(() => startOfPeriod("month"));
  // Progressive disclosure: all sections start collapsed. Cards/Budgets may
  // have multiple sections open; More is a single-open accordion.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleSection = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleMoreSection = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        for (const open of [...next]) {
          if (open.startsWith("more-")) next.delete(open);
        }
        next.add(id);
      }
      return next;
    });
  // Lazy initializer (runs once, synchronously, during the first render —
  // not in a later effect): a separate "read real preference" effect used
  // to run AFTER a second effect that syncs `dark` to the DOM/localStorage,
  // so that second effect always fired first with the stale `false` default,
  // briefly removing the `.dark` class the pre-paint script (layout.tsx)
  // had already correctly added and persisting "0" to localStorage. Computing
  // the real value up front removes the race entirely: the one remaining
  // effect below always syncs from the correct value, from its very first
  // run. This also matches the pre-paint script's own fallback — saved
  // preference if present, else the device preference — so the first render
  // and that script never disagree.
  const [dark, setDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("blink:dark");
      return saved != null ? saved === "1" : !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    } catch {
      return false;
    }
  });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // iOS Safari has a known cold-open race on IndexedDB (especially launching
    // from a home-screen icon): the very first open can fail even though
    // storage is healthy, and a retry a moment later succeeds. Try a few
    // times with backoff before surfacing an error.
    let cancelled = false;
    async function seedWithRetry() {
      // Renamed storage keys and database: carry them over before seeding, so
      // an existing ledger is never mistaken for a fresh install.
      migrateLegacyStorage();
      const delays = [0, 300, 800];
      let lastErr: unknown;
      for (const delay of delays) {
        if (delay) await new Promise((r) => setTimeout(r, delay));
        try {
          await migrateLegacyDatabase();
          await seedIfEmpty();
          return;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr;
    }
    seedWithRetry()
      .then(() => {
        if (navigator.storage?.persist) {
          navigator.storage.persist().then((granted) => {
            if (!granted) console.warn("Persistent storage denied — data may be evicted under pressure (private browsing?)");
          }).catch(() => {});
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("seedIfEmpty failed after retries:", err);
        const detail = err instanceof Error ? ` (${err.name}: ${err.message})` : "";
        setToast(`Couldn't open the local database (private browsing? storage full?). Close and reopen the app.${detail}`);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-log recurring items whose nextDate has already passed, the moment
  // the app is opened — no confirm step (that's the point: it's automatic).
  // recurringAutoLogging guards against a duplicate write for the same row
  // while its async add/update is still in flight (Dexie's live query can
  // re-render this effect before that completes); once nextDate advances
  // past now, the row naturally stops matching and the effect leaves it alone.
  // The sweep additionally runs under a cross-tab lock (navigator.locks)
  // and each row posts inside one IndexedDB transaction, so neither a
  // second tab nor a crash mid-write can duplicate an occurrence.
  const recurringAutoLogging = useRef(new Set<string>());
  useEffect(() => {
    if (!ready) return;
    const now = new Date();
    const due = [
      ...collectRecurringPayments(recurring),
      ...collectLegacyRecurringPayments(installments, wallets),
    ].filter(
      (p) =>
        p.id !== "" &&
        p.active !== false &&
        p.valid &&
        recurringPaymentHasValidDates(p) &&
        isRecurringDue(p, now) &&
        !recurringAutoLogging.current.has(p.id)
    );
    if (due.length === 0) return;
    let cancelled = false;
    const run = async () => {
      for (const item of due) {
        const r = toRecurringShape(item);
        if (cancelled || !r.id) continue;
        const w = wallets.find((x) => x.id === r.walletId);
        if (!w) continue; // orphaned wallet — leave it for the user to fix manually
        if (r.type === "transfer") {
          const dest = wallets.find((x) => x.id === r.toWalletId);
          if (!dest || dest.id === w.id || dest.currency !== w.currency) continue; // broken transfer — leave for audit/manual fix
        }
        const id = r.id;
        if (recurringAutoLogging.current.has(id)) continue;
        // Dead-on-arrival guard: a row born with endDate before nextDate must
        // deactivate without posting a phantom row.
        if (typeof r.endDate === "string" && r.endDate) {
          const end = new Date(r.endDate.slice(0, 10) + "T23:59:59.999");
          if (!isNaN(end.getTime()) && new Date(r.nextDate).getTime() > end.getTime()) {
            recurringAutoLogging.current.add(id);
            try {
              if (item.source === "recurring") await db.recurring.update(id, { active: false });
              else await db.installments.update(id, { active: false });
            } catch (err) {
              console.error("auto-log recurring failed:", err);
            } finally {
              recurringAutoLogging.current.delete(id);
            }
            continue;
          }
        }
        recurringAutoLogging.current.add(id);
        try {
          const nowIso = now.toISOString();
          // Stable per-occurrence ids computed BEFORE the transaction because
          // awaiting a non-IDB promise inside lets IndexedDB auto-commit it.
          const txId = await stableId(recurringTransactionKey(id, r.nextDate));
          const creditId = await stableId(cashbackCreditKey(txId));
          // One IndexedDB transaction: a crash between the add and the
          // update can no longer duplicate the occurrence on next open.
          let posted = false;
          await db.transaction("rw", [db.transactions, db.recurring, db.installments], async () => {
            const fresh = item.source === "recurring"
              ? await db.recurring.get(id)
              : await db.installments.get(id);
            if (!fresh) return;
            const freshRec = item.source === "recurring"
              ? (fresh as Recurring)
              : recurringFromInstallment(fresh as Installment);
            if (!freshRec || !isRecurringDue(freshRec, now) || freshRec.nextDate !== r.nextDate) return;
            if (!recurringPaymentHasValidDates(freshRec)) return;
            if (freshRec.type === "transfer") {
              const dest = wallets.find((x) => x.id === freshRec.toWalletId);
              if (!dest || dest.id === w.id || dest.currency !== w.currency) return;
            }
            const fields = recurringTransactionFields(freshRec, w);
            const cashbackEarned = computeCashback(fields.type, fields.amount, w);
            if (!(await db.transactions.get(txId))) {
              await db.transactions.add({
                id: txId,
                ...fields,
                date: nowIso,
                cashbackEarned,
                createdAt: nowIso,
              });
              posted = true;
            }
            const credit = cashbackCreditTransaction(cashbackEarned, cashbackDestinationWallet(w, wallets), nowIso, txId);
            if (credit) {
              if (!(await db.transactions.get(creditId))) {
                await db.transactions.add({ ...credit, id: creditId, createdAt: nowIso });
              }
            }
            const { nextDate, ended } = advanceRecurringPastNow(
              new Date(freshRec.nextDate), freshRec.frequency, freshRec.anchorDay, now, freshRec.endDate
            );
            if (item.source === "recurring") {
              await db.recurring.update(id, ended ? { nextDate: nextDate.toISOString(), active: false } : { nextDate: nextDate.toISOString() });
            } else {
              await db.installments.update(id, ended ? { nextDate: nextDate.toISOString(), active: false } : { nextDate: nextDate.toISOString() });
            }
          });
          if (posted) setToast(`Logged automatically: ${r.label} · ${fmtMoney(r.amount, w.currency)}`);
        } catch (err) {
          console.error("auto-log recurring failed:", err);
        } finally {
          recurringAutoLogging.current.delete(id);
        }
      }
    };
    (async () => {
      try {
        // Serialize across tabs: two tabs open on the same store would
        // otherwise read the same stale nextDate and both post the row.
        const locks = typeof navigator !== "undefined"
          ? (navigator as unknown as { locks?: { request: (name: string, fn: () => Promise<void>) => Promise<void> } }).locks
          : undefined;
        if (locks) await locks.request("blink:recurring-autolog", run);
        else await run();
      } catch (err) {
        console.error("auto-log recurring failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, recurring, installments, wallets]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("blink:dark", dark ? "1" : "0");
    } catch {
      /* private mode */
    }
  }, [dark]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  const cById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const wById = useMemo(() => new Map(wallets.map((w) => [w.id, w])), [wallets]);

  // Balances: opening balance + ledger over the FULL dataset (transfers
  // move money, same currency by construction). Never use the paginated
  // `transactions` here — see the query comment above.
  const balanceByWallet = useMemo(() => computeBalances(wallets, allTransactions), [allTransactions, wallets]);

  // Display-only ROI projection on top of the real ledger balance (see
  // Wallet.roiAnnualPct / computeGrownBalances) — ledger truth (balanceByWallet)
  // is untouched and stays what everything else (transfers, CSV, backups) uses.
  const grownBalanceByWallet = useMemo(
    () => computeGrownBalances(wallets, balanceByWallet, allTransactions),
    [wallets, balanceByWallet, allTransactions]
  );

  // Cashback earned per wallet: sum of each expense's cashbackEarned,
  // frozen at the time it was logged (see computeCashback) — never
  // recomputed live from the wallet's current cashbackPct.
  const cashbackByWallet = useMemo(() => totalCashbackByWallet(allTransactions), [allTransactions]);

  // Available to spend: spendable wallets keep their full projected balance;
  // an apartado contributes only its interest, never the principal.
  const availableByWallet = useMemo(
    () => spendableBalances(wallets, grownBalanceByWallet, balanceByWallet),
    [wallets, grownBalanceByWallet, balanceByWallet]
  );

  // Net worth grouped by currency (excludes archived wallets, sorted by absolute
  // value descending), built from availableByWallet so apartados contribute
  // only their interest, never their principal.
  const netWorth = useMemo(() => netWorthFromBalances(wallets, availableByWallet), [wallets, availableByWallet]);
  const debtsByCurrency = useMemo(() => debtTotals(debts), [debts]);
  const netWorthInclDebts = useMemo(() => netWorthWithDebts(netWorth, debtsByCurrency), [netWorth, debtsByCurrency]);
  const scheduledBalance = useMemo(
    () => projectScheduledBalance({ wallets, availableByWallet, recurring, installments }),
    [wallets, availableByWallet, recurring, installments]
  );
  const recurringPayments = useMemo(
    () => collectRecurringPayments(recurring),
    [recurring]
  );
  const monthlyCommitmentRows = useMemo(
    () => monthlyCommitments({ recurring, installments, wallets }),
    [recurring, installments, wallets]
  );

  const monthStart = useMemo(() => startOfPeriod("month"), []);
  // Upper-bounded at now: a future-dated row (fat-fingered year, CSV) must
  // not inflate the current month's "spent" or the budget progress. `nowEnd`
  // is built inside the memo so it stops being a dep that changes identity
  // every render; it still refreshes on any change to the ledger below it.
  const monthTx = useMemo(() => {
    const nowEnd = new Date();
    return allTransactions.filter((t) => { const d = new Date(t.date); return d >= monthStart && d <= nowEnd; });
  }, [allTransactions, monthStart]);

  // Single-pass month sums per currency (one source for the whole header)
  const monthSums = useMemo(() => {
    const m = new Map<Currency, { in: number; out: number }>();
    for (const t of monthTx) {
      if (t.type === "transfer") continue;
      const e = m.get(t.currency) ?? { in: 0, out: 0 };
      if (t.type === "income") e.in = roundCents(e.in + t.amount);
      else e.out = roundCents(e.out + t.amount);
      m.set(t.currency, e);
    }
    return m;
  }, [monthTx]);

  const monthName = new Date().toLocaleDateString("en-US", { month: "long" });

  const history = useMemo(() => {
    // Accent-folded so "super" finds "Súper" (toLowerCase alone won't).
    const q = normText(deferredQuery);
    return transactions.filter((t) => {
      if (filterWallet && String(t.walletId) !== filterWallet && String(t.toWalletId) !== filterWallet) return false;
      if (q) {
        const c = t.categoryId != null ? (cById.get(t.categoryId)?.name ?? "") : "";
        const w = wById.get(t.walletId)?.name ?? "";
        if (!normText(`${c} ${w} ${t.note ?? ""}`).includes(q)) return false;
      }
      return true;
    });
  }, [transactions, filterWallet, deferredQuery, cById, wById]);

  // ---- Stats (pure helpers, O(T), over the FULL dataset) ----
  const stats = useMemo(() => {
    const r = bucketize(statsRange, allTransactions, statsCurrency);
    const wStart = r.buckets[0].start;
    const wEnd = r.buckets[r.buckets.length - 1].end;
    const slices = spendByTopLevel(allTransactions, categories, statsCurrency, wStart, wEnd);
    const walletSpend = spendByWallet(allTransactions, statsCurrency, wStart, wEnd);
    const topExpenses = largestExpenses(allTransactions, statsCurrency, wStart, wEnd, 5);
    return { ...r, slices, walletSpend, topExpenses, wStart, wEnd };
  }, [allTransactions, statsRange, statsCurrency, categories]);

  const otherCurNote =
    stats.otherCurrencyOut.length > 0
      ? `Only ${statsCurrency} · also ${stats.otherCurrencyOut.map((o) => fmtMoney(o.amount, o.currency)).join(" + ")} in other currencies`
      : `All in ${statsCurrency} in this period`;
  const donutEmptyNote = `No ${statsCurrency} spending in this period. ${stats.otherCurrencyOut.length > 0 ? `There is ${stats.otherCurrencyOut.map((o) => fmtMoney(o.amount, o.currency)).join(" + ")} in other currencies.` : ""}`;
  const statsNet = roundCents(stats.totalIn - stats.totalOut);
  const statsAvgExpense = stats.expenseCount > 0 ? roundCents(stats.totalOut / stats.expenseCount) : 0;
  const statsTiles = [
    { label: "Income", value: fmtMoney(stats.totalIn, statsCurrency), sub: `${stats.incomeCount} ${stats.incomeCount === 1 ? "entry" : "entries"} in period` },
    { label: "Net", value: fmtMoney(statsNet, statsCurrency), sub: "Income minus expenses" },
    { label: "Avg expense", value: fmtMoney(statsAvgExpense, statsCurrency), sub: stats.expenseCount > 0 ? `Per ${statsCurrency} expense` : "No expenses yet" },
    { label: "Expenses", value: String(stats.expenseCount), sub: `Count in ${statsCurrency}` },
  ];

  const statsOptions = useMemo(() => currencyOptionsFor(wallets, statsCurrency), [wallets, statsCurrency]);

  // ---- Budget progress (subcategory spend rolls up to the parent budget; FULL dataset) ----
  const budgetProgress = useMemo(() => {
    const now = new Date();
    return budgets.map((b) => {
      const start = startOfPeriod(b.period);
      const spent = roundCents(
        allTransactions
          .filter((t) => t.type === "expense" && t.currency === b.currency && new Date(t.date) >= start && new Date(t.date) <= now)
          .filter((t) => countsTowardBudget(t.categoryId, b.categoryId, cById))
          .reduce((a, t) => a + t.amount, 0)
      );
      return { b, spent, pct: b.limit > 0 ? (spent / b.limit) * 100 : 0 };
    });
  }, [budgets, allTransactions, cById]);

  const budgetMonthIsCurrent = useMemo(() => {
    const now = new Date();
    return budgetMonth.getFullYear() === now.getFullYear() && budgetMonth.getMonth() === now.getMonth();
  }, [budgetMonth]);
  const budgetViewProgress = useMemo(() => {
    const now = new Date();
    return budgets.map((b, index) => {
      if (b.period !== "month") return budgetProgress[index];
      const spent = monthlyBudgetSpent(b, allTransactions, categories, budgetMonth, now);
      return { b, spent, pct: b.limit > 0 ? (spent / b.limit) * 100 : 0 };
    });
  }, [budgets, allTransactions, categories, budgetMonth, budgetProgress]);
  const streak = useMemo(() => loggingStreak(allTransactions), [allTransactions]);

  const groupedHistory = useMemo(() => groupByLocalDay(history), [history]);
  const groupedRecent = useMemo(() => groupByLocalDay(recentTransactions), [recentTransactions]);
  const agenda = useMemo(
    () => buildPaymentAgenda({
      wallets,
      balances: balanceByWallet,
      transactions: allTransactions,
      installments,
      debts,
      recurring,
    }),
    [wallets, balanceByWallet, allTransactions, installments, debts, recurring]
  );
  const agendaSummaryText = useMemo(() => agendaSummary(agenda), [agenda]);

  const openManualAdd = () => {
    setShowAdd(true);
  };

  const spendableWallets = wallets.filter((w) => !w.archived && w.kind !== "apartado");
  const apartadoWallets = wallets.filter((w) => !w.archived && w.kind === "apartado");
  const activeWallets = wallets.filter((w) => !w.archived);
  const hasSummary = ready && (netWorth.length > 0 || debtsByCurrency.length > 0);
  const cardsManagersOpen = expanded.has("cards-wallets") || expanded.has("cards-categories");

  function renderWallet(w: Wallet) {
    const bal = grownBalanceByWallet.get(w.id!) ?? 0;
    const ledgerBal = balanceByWallet.get(w.id!) ?? 0;
    const interestEarned = w.roiAnnualPct ? roundCents(bal - ledgerBal) : 0;
    const cashbackEarned = cashbackEarnedForWallet(w, cashbackByWallet);
    const owes = w.kind === "card" && bal < 0;
    const cutMs = w.corteDay != null ? lastCutDate(w.corteDay, new Date()).getTime() : null;
    const paid = cutMs != null && w.id != null ? creditsSinceCut(w.id, allTransactions, cutMs) : 0;
    const canAskRoi = w.kind !== "card" && w.roiAnnualPct == null && !w.roiAsked;
    const canAskCashback = w.kind === "card" && w.cashbackPct == null && !w.cashbackAsked;
    const canAskCorte = w.kind === "card" && w.corteDay == null && !w.corteAsked;
    const cardStatement = statementAmount(w, allTransactions);
    return (
      <li key={w.id} className="animate-slide-up" style={{ borderBottom: "1px dotted var(--line-strong)", padding: "15px 0" }}>
        <div className="flex items-center gap-3">
          <span className="relative icon-bubble" aria-hidden>
            <AccountIcon kind={w.kind} size={18} />
            <span className="absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full" style={{ background: w.color, boxShadow: "0 0 0 2px var(--surface)" }} />
          </span>
          <div className="flex-1 min-w-0 stack-gap">
            <p className="font-medium text-[14.5px] truncate">
              {w.name}{w.last4 ? <span className="font-medium" style={{ color: "var(--muted)" }}> ····{w.last4}</span> : null}
            </p>
            <p className="text-xs capitalize truncate" style={{ color: "var(--muted)" }}>
              {w.kind === "card" ? "Card" : w.kind} · {w.currency}{w.roiAnnualPct ? ` · growing ${w.roiAnnualPct}%/yr` : ""}{w.cashbackPct ? ` · ${w.cashbackPct}% cashback` : ""}
            </p>
          </div>
          <p className="font-semibold text-[15px] tabular whitespace-nowrap">{fmtMoney(bal, w.currency)}</p>
        </div>
        {interestEarned > 0 && (
          <p className="text-xs mt-1.5 pl-[50px]" style={{ color: "var(--muted)" }}>
            +{fmtMoney(interestEarned, w.currency)} earned from interest
          </p>
        )}
        {cashbackEarned > 0 && (
          <p className="text-xs mt-1.5 pl-[50px]" style={{ color: "var(--muted)" }}>
            +{fmtMoney(cashbackEarned, w.currency)} earned from cashback
          </p>
        )}
        {(w.cashbackOpening ?? 0) > 0 && !w.cashbackOpeningApplied && (
          <ApplyCashbackOpeningBanner wallet={w} wallets={wallets} />
        )}
        {owes && (
          <CardStatementSection card={w} owed={-bal} statement={cardStatement} paidSinceCut={paid} wallets={wallets} />
        )}
        {canAskRoi && <RoiPrompt wallet={w} />}
        {canAskCashback && <CashbackPrompt wallet={w} />}
        {canAskCorte && <CortePrompt wallet={w} />}
      </li>
    );
  }

  const navBtnClass = "flex flex-col items-center justify-center gap-1 min-h-[52px] py-1 text-[10.5px] font-medium relative";
  const navColor = (active: boolean) => (active ? "var(--nav-ink)" : "var(--nav-muted)");
  const navTab = (id: Tab, label: string, icon: React.ReactNode) => (
    <button
      key={id}
      onClick={() => setTab(id)}
      aria-current={tab === id ? "page" : undefined}
      className={navBtnClass}
      style={{ color: navColor(tab === id), fontWeight: tab === id ? 600 : 500 }}
    >
      {icon}
      {label}
      {tab === id && <span className="nav-dot absolute bottom-0" aria-hidden />}
    </button>
  );

  const desktopTabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "inicio", label: "Dashboard", icon: <navIcons.home size={18} /> },
    { id: "movimientos", label: "Transactions", icon: <navIcons.transactions size={18} /> },
    { id: "stats", label: "Stats", icon: <navIcons.stats size={18} /> },
    { id: "tarjetas", label: "Cards", icon: <navIcons.cards size={18} /> },
    { id: "presu", label: "Budgets", icon: <navIcons.budgets size={18} /> },
    { id: "mas", label: "More", icon: <MoreDots size={18} /> },
  ];

  return (
    <div className="min-h-dvh" style={{ background: "var(--background)", color: "var(--foreground)" }}>
      <div className="lg:flex">
        <aside
          className="hidden lg:flex lg:w-[232px] lg:shrink-0 lg:flex-col lg:sticky lg:top-0 lg:h-dvh lg:px-4 lg:py-5"
          style={{ background: "var(--nav-grad)", color: "var(--nav-ink)", borderRight: "1px solid var(--nav-border)" }}
        >
          <div className="flex items-center gap-2 px-1">
            <BrandMark size={20} />
            <span className="text-[18px] leading-[22px] font-semibold tracking-[-0.02em]">Blink</span>
          </div>
          <button
            type="button"
            onClick={openManualAdd}
            className="mt-5 w-full min-h-[44px] rounded-[14px] flex items-center justify-center gap-2 text-sm font-semibold press"
            style={{ background: "var(--nav-add-grad)", color: "var(--hero-bg)", boxShadow: "0 8px 20px rgba(0,0,0,0.28)" }}
          >
            <Plus size={18} strokeWidth={2.25} />
            Add transaction
          </button>
          <nav aria-label="Main" className="mt-5 flex flex-col gap-1">
            {desktopTabs.map(({ id, label, icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                aria-current={tab === id ? "page" : undefined}
                className="w-full flex items-center gap-2.5 px-3 min-h-[44px] rounded-xl text-sm text-left press"
                style={{
                  background: tab === id ? "rgba(255,255,255,0.12)" : "transparent",
                  color: tab === id ? "var(--nav-ink)" : "var(--nav-muted)",
                  fontWeight: tab === id ? 600 : 500,
                }}
              >
                {icon}
                {label}
              </button>
            ))}
          </nav>
          <div className="mt-auto flex flex-col gap-2 pt-4">
            <span className="flex items-center gap-2 px-1 text-xs" style={{ color: "var(--nav-muted)" }}>
              <span
                aria-hidden
                className="inline-block w-1.5 h-1.5 shrink-0 rounded-full"
                style={{ background: "var(--positive)", opacity: 1 }}
              />
              <span>Saved on this device</span>
            </span>
            <button
              type="button"
              onClick={() => setDark(!dark)}
              className="w-11 h-11 rounded-[14px] flex items-center justify-center press"
              style={{ background: "rgba(255,255,255,0.08)", border: "1px solid var(--nav-border)", color: "var(--nav-ink)" }}
              aria-label="Switch theme"
            >
              <Sun size={18} className="hidden dark:block" />
              <Moon size={18} className="dark:hidden" />
            </button>
          </div>
        </aside>
        <div className="mx-auto w-full max-w-[640px] min-h-dvh flex flex-col lg:mx-0 lg:max-w-none lg:flex-1 lg:min-w-0">
        <header className="pt-safe px-4 sm:px-6 pb-0 lg:hidden">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <BrandMark size={20} />
              <span className="text-[18px] leading-[22px] font-semibold tracking-[-0.02em]">Blink</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setTab("mas")}
                aria-current={tab === "mas" ? "page" : undefined}
                aria-label="More options"
                className="w-11 h-11 rounded-[14px] flex items-center justify-center press"
                style={{
                  background: tab === "mas" ? "var(--accent-light)" : "var(--card)",
                  color: tab === "mas" ? "var(--accent)" : "var(--foreground)",
                  border: "1px solid var(--card-border)",
                }}
              >
                <MoreDots size={18} />
              </button>
              {/* Both icons, picked by CSS, not by `dark`. The pre-paint script
                  in layout.tsx already set `.dark` on <html>, but the server
                  cannot know the theme, so rendering `dark` here made the first
                  client render disagree with the server HTML and React threw a
                  hydration mismatch on every dark-mode load. The label is static
                  for the same reason: React leaves a suppressed attribute at the
                  server's value, so a dynamic one would be stale anyway. */}
              <button
                onClick={() => setDark(!dark)}
                className="w-11 h-11 rounded-[14px] flex items-center justify-center press"
                style={{ background: "var(--card)", border: "1px solid var(--card-border)", color: "var(--foreground)" }}
                aria-label="Switch theme"
              >
                <Sun size={18} className="hidden dark:block" />
                <Moon size={18} className="dark:hidden" />
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 mt-1">
            <span className="flex items-center gap-1.5 text-xs text-left" style={{ color: "var(--muted)" }}>
              <span
                aria-hidden
                className="inline-block w-1.5 h-1.5 shrink-0 rounded-full"
                style={{ background: "var(--positive)", opacity: 1 }}
              />
              <span>Saved on this device</span>
            </span>
            {netWorth[0] && (
              <div className="text-right leading-tight">
                <span className="block text-[11px]" style={{ color: "var(--muted)" }}>Available</span>
                <strong className="block text-sm font-semibold tabular">{fmtMoney(netWorth[0].total, netWorth[0].currency)}</strong>
              </div>
            )}
          </div>
        </header>

        <main ref={mainRef} className="flex-1 px-4 sm:px-6 py-2.5 pb-28 lg:px-8 lg:py-6 lg:pb-10">
          {tab === "inicio" && (
            <div className="flex flex-col gap-4 animate-tab-in lg:grid lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1.65fr)_minmax(300px,1fr)] 2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-5 lg:items-stretch">
              <div className="contents lg:flex lg:h-full lg:flex-col lg:gap-5 lg:min-w-0">
              <div className="card-hero panel-in min-w-0 order-1 lg:order-none" style={panelStyle(0)}>
                <p className="flex items-center gap-2 text-xs font-medium mb-1.5" style={{ color: "var(--hero-muted)" }}>
                  <span className="w-[3px] h-3 rounded-sm" style={{ background: "var(--hero-accent)" }} aria-hidden />
                  Available to spend
                </p>
                {!ready ? (
                  <div className="space-y-2" aria-hidden>
                    <div className="h-12 w-48 rounded-lg" style={{ background: "rgba(255,255,255,0.12)" }} />
                    <div className="h-4 w-64 rounded" style={{ background: "rgba(255,255,255,0.08)" }} />
                  </div>
                ) : netWorth.length === 0 ? (
                  <p className="text-sm" style={{ color: "var(--hero-muted)" }}>No active accounts yet — add one in Cards</p>
                ) : (
                  <div className="flex flex-col gap-3">
                    {netWorth.map((nw) => (
                      <div key={nw.currency}>
                        <p className="text-[42px] leading-[44px] font-semibold tracking-[-0.04em] tabular" style={{ color: "var(--hero-ink)" }}>{fmtMoney(nw.total, nw.currency)}</p>
                        <p className="text-xs mt-1" style={{ color: "var(--hero-muted)" }}>{nw.currency} available</p>
                      </div>
                    ))}
                    <p className="text-xs pt-3 mt-1" style={{ color: "var(--hero-muted)", borderTop: "1px solid var(--hero-line)" }}>
                      Cash + cards, net of what you owe on each card.
                    </p>
                  </div>
                )}
              </div>

              <section className="desk-panel chart-reveal panel-in desk-only-panel flex flex-col gap-3 min-w-0" style={panelStyle(2)}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-col gap-1 min-w-0">
                    <h2 className="section-title">Income vs expenses</h2>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>{RANGE[statsRange].sub}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab("stats")}
                    className="text-xs font-semibold shrink-0 min-h-[44px] inline-flex items-center"
                    style={{ color: "var(--accent)" }}
                  >
                    View full stats
                  </button>
                </div>
                <div className="flex gap-2 items-center">
                  <div className="seg-track flex-1">
                    {(["week", "month", "year"] as const).map((r) => (
                      <button
                        key={r}
                        onClick={() => setStatsRange(r)}
                        aria-pressed={statsRange === r}
                        className="seg-item"
                      >
                        {RANGE[r].tab}
                      </button>
                    ))}
                  </div>
                  <label htmlFor="dash-cur" className="sr-only">Dashboard chart currency</label>
                  <select
                    id="dash-cur"
                    value={statsCurrency}
                    onChange={(e) => setStatsCurrency(e.target.value as Currency)}
                    className="field-input w-[84px] text-[13px] font-medium appearance-none"
                    style={{ background: "var(--card)" }}
                  >
                    {statsOptions.map((c) => <option key={c} value={c}>{CUR_SYM[c] ? `${CUR_SYM[c]} ${c}` : c}</option>)}
                  </select>
                </div>
                <Bars
                  data={stats.buckets}
                  currency={statsCurrency}
                  totalIn={stats.totalIn}
                  totalOut={stats.totalOut}
                  deltaOut={stats.totalOut - stats.prevOut}
                  subtitle={otherCurNote}
                />
              </section>

              <section className="desk-panel panel-in flex flex-col gap-3 min-w-0 order-5 lg:order-none lg:flex-1" style={panelStyle(4)}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="section-title">Transactions</h2>
                  <button
                    type="button"
                    onClick={() => setTab("movimientos")}
                    className="text-xs font-semibold shrink-0 min-h-[44px] px-1 inline-flex items-center"
                    style={{ color: "var(--accent)" }}
                  >
                    View all ({allTransactions.length})
                  </button>
                </div>
                {!ready ? (
                  <div className="space-y-2" aria-hidden>
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="h-14 rounded-xl" style={{ background: "var(--surface)" }} />
                    ))}
                  </div>
                ) : recentTransactions.length === 0 ? (
                  <div className="text-center py-8 flex flex-col items-center gap-2">
                    <p className="text-sm" style={{ color: "var(--muted)" }}>No transactions yet. Tap + to log your first in 3 seconds.</p>
                  </div>
                ) : (
                  groupedRecent.map(([day, txs]) => (
                    <div key={day}>
                      <p className="text-xs font-medium mt-2 mb-1" style={{ color: "var(--muted)" }}>{prettyDay(day)}</p>
                      <TransactionList txs={txs} wallets={wallets} categories={categories} onEdit={(tx) => {
                        if (tx.id == null) return;
                        setEditTx(tx as Transaction);
                      }} />
                    </div>
                  ))
                )}
              </section>
              </div>

              <div className="contents lg:flex lg:h-full lg:flex-col lg:gap-5 lg:min-w-0">
                <div className="panel-in min-w-0 order-2 lg:order-none" style={panelStyle(1)}>
                  <MonthlyCommitments rows={monthlyCommitmentRows} />
                </div>

                <div className="panel-in flex flex-col gap-4 min-w-0 order-3 lg:order-none" style={panelStyle(2)}>
                  {hasSummary && (
                    <section className="rounded-2xl p-3 lg:p-5 space-y-3" style={{ background: "var(--card)", border: "1px solid var(--card-border)" }}>
                      <h3 className="section-title">Summary</h3>
                      {[...new Set([
                        ...netWorth.map((row) => row.currency),
                        ...netWorthInclDebts.map((row) => row.currency),
                        ...debtsByCurrency.map((row) => row.currency),
                        ...scheduledBalance.map((row) => row.currency),
                      ])].map((cur) => {
                        const available = netWorth.find((row) => row.currency === cur);
                        const net = netWorthInclDebts.find((row) => row.currency === cur);
                        const debtRow = debtsByCurrency.find((row) => row.currency === cur);
                        const scheduled = scheduledBalance.find((row) => row.currency === cur);
                        return (
                          <div key={cur} className="space-y-1" style={{ borderBottom: "1px dotted var(--line-strong)", paddingBottom: 8 }}>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-xs" style={{ color: "var(--muted)" }}>Available · {cur}</span>
                              <strong className="text-sm tabular">{fmtMoney(available?.total ?? 0, cur)}</strong>
                            </div>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-xs" style={{ color: "var(--muted)" }}>Net worth (incl. debts)</span>
                              <strong className="text-sm tabular">{fmtMoney(net?.total ?? 0, cur)}</strong>
                            </div>
                            {(debtRow?.receivable ?? 0) > 0 && (
                              <div className="flex items-baseline justify-between gap-2 pl-3">
                                <span className="text-[11px]" style={{ color: "var(--muted)" }}>Owed to me</span>
                                <span className="text-xs tabular">{fmtMoney(debtRow!.receivable, cur)}</span>
                              </div>
                            )}
                            {(debtRow?.payable ?? 0) > 0 && (
                              <div className="flex items-baseline justify-between gap-2 pl-3">
                                <span className="text-[11px]" style={{ color: "var(--muted)" }}>I owe</span>
                                <span className="text-xs tabular">{fmtMoney(debtRow!.payable, cur)}</span>
                              </div>
                            )}
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-xs" style={{ color: "var(--muted)" }}>With scheduled</span>
                              <strong className="text-sm tabular">{fmtMoney(scheduled?.total ?? available?.total ?? 0, cur)}</strong>
                            </div>
                          </div>
                        );
                      })}
                    </section>
                  )}

                  <section className="desk-panel min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <h3 className="section-title">Spent in {monthName}</h3>
                      {streak > 0 && (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ background: "var(--surface)", color: "var(--muted)" }}>
                          {streak} {streak === 1 ? "day" : "days"} streak
                        </span>
                      )}
                    </div>
                    {!ready ? (
                      <div className="space-y-2" aria-hidden>
                        <div className="h-7 w-32 rounded-lg" style={{ background: "var(--surface)" }} />
                        <div className="h-4 w-48 rounded" style={{ background: "var(--surface)" }} />
                      </div>
                    ) : monthSums.size === 0 ? (
                      <p className="text-xs" style={{ color: "var(--muted)" }}>No transactions this month — tap + below</p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {[...monthSums.entries()].map(([cur, v]) => (
                          <div key={cur}>
                            <p className="text-2xl leading-7 font-semibold tracking-[-0.03em] tabular">{fmtMoney(v.out, cur)}</p>
                            <p className="text-xs mt-1" style={{ color: "var(--muted)" }}>
                              +{fmtMoney(v.in, cur)} income · Net {fmtMoney(v.in - v.out, cur)} · {monthTx.filter((t) => t.currency === cur && t.type !== "transfer").length} transactions
                            </p>
                          </div>
                        ))}
                        {budgetProgress[0] && (
                          <div className="flex items-center gap-3 pt-2" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                            <div className="h-1 flex-1 rounded-full overflow-hidden" style={{ background: "var(--surface)" }}>
                              <div className="progress-fill h-full rounded-full" style={{ width: `${Math.min(100, budgetProgress[0].pct)}%`, background: budgetProgress[0].pct > 100 ? "var(--danger)" : "var(--accent)" }} />
                            </div>
                            <span className="text-xs whitespace-nowrap" style={{ color: "var(--muted)" }}>
                              {fmtMoney(Math.max(0, budgetProgress[0].b.limit - budgetProgress[0].spent), budgetProgress[0].b.currency)} left · {budgetProgress[0].b.label}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                </div>

                {budgetProgress.length > 0 ? (
                  <section className="desk-panel panel-in flex flex-col gap-1 min-w-0 order-4 lg:order-none" style={panelStyle(5)}>
                    <div className="flex items-center justify-between">
                      <h2 className="section-title">Budgets</h2>
                      <button onClick={() => setTab("presu")} className="text-xs font-semibold min-w-[44px] min-h-[44px] inline-flex items-center justify-center" style={{ color: "var(--accent)" }}>View all</button>
                    </div>
                    {budgetProgress.slice(0, 2).map(({ b, spent, pct }) => (
                      <div key={b.id} style={{ borderBottom: "1px dotted var(--line-strong)", padding: "12px 0" }}>
                        <div className="flex items-center gap-2 mb-2">
                          <span className="flex-1 text-sm font-medium">{b.label}</span>
                          <span className="text-xs tabular" style={{ color: "var(--muted)" }}>{fmtMoney(Math.max(0, b.limit - spent), b.currency)} left</span>
                          <span className={`pill-pct ${pct > 100 ? "over" : ""}`}>{Math.round(pct)}%</span>
                        </div>
                        <div className="progress-track">
                          <div className={`progress-fill ${pct > 100 ? "over" : ""}`} style={{ width: `${Math.min(100, pct)}%` }} />
                        </div>
                      </div>
                    ))}
                  </section>
                ) : (
                  <section className="desk-panel panel-in desk-only-panel flex flex-col items-start gap-2 min-w-0" style={panelStyle(4)}>
                    <h2 className="section-title">Budgets</h2>
                    <p className="text-sm" style={{ color: "var(--muted)" }}>No budgets yet</p>
                    <button
                      type="button"
                      onClick={() => setTab("presu")}
                      className="chip-btn"
                      style={{ color: "var(--accent)" }}
                    >
                      Create budget
                    </button>
                  </section>
                )}

                {activeWallets.length > 0 && (
                  <section className="desk-panel panel-in desk-only-panel flex flex-col gap-1 min-w-0" style={panelStyle(6)}>
                    <div className="flex items-center justify-between">
                      <h2 className="section-title">Cards &amp; accounts</h2>
                      <button type="button" onClick={() => setTab("tarjetas")} className="text-xs font-semibold min-w-[44px] min-h-[44px] inline-flex items-center justify-center" style={{ color: "var(--accent)" }}>View all</button>
                    </div>
                    <ul className="list-none">
                      {activeWallets.slice(0, 4).map((w) => {
                        const bal = grownBalanceByWallet.get(w.id!) ?? 0;
                        return (
                          <li key={w.id} className="flex items-center gap-3" style={{ borderBottom: "1px dotted var(--line-strong)", padding: "10px 0" }}>
                            <span className="relative icon-bubble" aria-hidden>
                              <AccountIcon kind={w.kind} size={16} />
                              <span className="absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full" style={{ background: w.color, boxShadow: "0 0 0 2px var(--surface)" }} />
                            </span>
                            <div className="flex-1 min-w-0 stack-gap">
                              <p className="font-medium text-[13.5px] truncate">
                                {w.name}
                                {w.last4 ? <span className="font-medium" style={{ color: "var(--muted)" }}> ····{w.last4}</span> : null}
                              </p>
                              <p className="text-[11px] capitalize truncate" style={{ color: "var(--muted)" }}>
                                {w.kind === "card" ? "Card" : w.kind} · {w.currency}
                              </p>
                            </div>
                            <p className="font-semibold text-[13px] tabular whitespace-nowrap">{fmtMoney(bal, w.currency)}</p>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}

                <section className="desk-panel panel-in desk-only-panel flex flex-col gap-3 min-w-0 lg:flex-1" style={panelStyle(7)}>
                  <h2 className="section-title">Upcoming payments</h2>
                  <PaymentAgenda wallets={wallets} balances={balanceByWallet} transactions={allTransactions} installments={installments} debts={debts} recurring={recurring} />
                </section>
              </div>
            </div>
          )}

          {tab === "movimientos" && (
            <div className="flex flex-col gap-4 animate-tab-in lg:gap-5">
              <div className="flex items-center gap-3 min-w-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => setTab("inicio")}
                  className="lg:hidden inline-flex items-center gap-1.5 min-h-[44px] text-sm font-semibold shrink-0"
                  style={{ color: "var(--accent)" }}
                >
                  <ArrowLeft size={16} /> Back to Dashboard
                </button>
                <h1 className="text-lg font-semibold">Transactions</h1>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                <div className="relative flex-1 min-w-0">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "var(--muted)" }} aria-hidden />
                  <label htmlFor="hist-search" className="sr-only">Search transactions</label>
                  <input
                    id="hist-search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search"
                    className="field-input w-full"
                    style={{ background: "var(--card)", paddingLeft: 38, paddingRight: query ? 50 : 12 }}
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Clear search"
                      className="absolute right-0 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center"
                      style={{ color: "var(--muted)", background: "var(--surface)" }}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <label htmlFor="hist-wallet" className="sr-only">Filter by account</label>
                <select
                  id="hist-wallet"
                  value={filterWallet}
                  onChange={(e) => setFilterWallet(e.target.value)}
                  className="field-input w-full sm:w-[200px] shrink-0 appearance-none"
                  style={{ background: "var(--card)", paddingRight: 28 }}
                >
                  <option value="">All accounts</option>
                  {wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </div>
              <section className="desk-panel panel-in flex flex-col gap-3 min-w-0">
                {!ready ? (
                  <div className="space-y-2" aria-hidden>
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="h-14 rounded-xl" style={{ background: "var(--surface)" }} />
                    ))}
                  </div>
                ) : allTransactions.length === 0 ? (
                  <div className="text-center py-8 flex flex-col items-center gap-2">
                    <p className="text-sm" style={{ color: "var(--muted)" }}>No transactions yet. Tap + to log your first in 3 seconds.</p>
                  </div>
                ) : history.length === 0 ? (
                  <div className="text-center py-8 flex flex-col items-center gap-2">
                    <p className="text-sm" style={{ color: "var(--muted)" }}>
                      {query || filterWallet ? "No transactions match that filter." : "No transactions yet."}
                    </p>
                    {(query || filterWallet) && (
                      <button
                        type="button"
                        onClick={() => { setQuery(""); setFilterWallet(""); }}
                        className="text-xs font-semibold min-h-[44px] px-2"
                        style={{ color: "var(--accent)" }}
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                ) : (
                  groupedHistory.map(([day, txs]) => (
                    <div key={day}>
                      <p className="text-xs font-medium mt-2 mb-1" style={{ color: "var(--muted)" }}>{prettyDay(day)}</p>
                      <TransactionList txs={txs} wallets={wallets} categories={categories} onEdit={(tx) => {
                        if (tx.id == null) return;
                        setEditTx(tx as Transaction);
                      }} />
                    </div>
                  ))
                )}
                {ready && hasMoreHistory && (
                  <button
                    type="button"
                    onClick={() => setHistoryLimit((l) => l + 60)}
                    className="w-full py-3 text-xs font-semibold min-h-[44px]"
                    style={{ color: "var(--accent)" }}
                  >
                    Show more transactions
                  </button>
                )}
              </section>
            </div>
          )}

          {tab === "stats" && (
            <div className="flex flex-col gap-4 animate-tab-in lg:gap-5">
              <div className="flex gap-2 items-center">
                <div className="seg-track flex-1">
                  {(["week", "month", "year"] as const).map((r) => (
                    <button
                      key={r}
                      onClick={() => setStatsRange(r)}
                      aria-pressed={statsRange === r}
                      className="seg-item"
                    >
                      {RANGE[r].tab}
                    </button>
                  ))}
                </div>
                <label htmlFor="stats-cur" className="sr-only">Stats currency</label>
                <select
                  id="stats-cur"
                  value={statsCurrency}
                  onChange={(e) => setStatsCurrency(e.target.value as Currency)}
                  className="field-input w-[84px] text-[13px] font-medium appearance-none"
                  style={{ background: "var(--card)" }}
                >
                  {statsOptions.map((c) => <option key={c} value={c}>{CUR_SYM[c] ? `${CUR_SYM[c]} ${c}` : c}</option>)}
                </select>
              </div>

              <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 lg:gap-4">
                {statsTiles.map((tile, i) => (
                  <section
                    key={tile.label}
                    className="desk-panel panel-in flex flex-col gap-0.5 min-w-0"
                    style={panelStyle(i)}
                  >
                    <p className="label">{tile.label}</p>
                    <p className="text-base xl:text-xl font-semibold tabular whitespace-nowrap">{tile.value}</p>
                    <p className="text-[11px] leading-snug" style={{ color: "var(--muted)" }}>{tile.sub}</p>
                  </section>
                ))}
              </div>

              <div className="flex flex-col gap-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:items-stretch">
                <section className="desk-panel chart-reveal panel-in flex flex-col gap-3 min-w-0" style={panelStyle(4)}>
                  <div className="flex flex-col gap-2">
                    <h2 className="section-title">Income vs expenses</h2>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>{RANGE[statsRange].sub}</p>
                  </div>
                  <Bars
                    data={stats.buckets}
                    currency={statsCurrency}
                    totalIn={stats.totalIn}
                    totalOut={stats.totalOut}
                    deltaOut={stats.totalOut - stats.prevOut}
                    subtitle={otherCurNote}
                  />
                </section>
                <section className="desk-panel chart-reveal panel-in max-lg:border-t max-lg:border-dotted max-lg:[border-top-color:var(--line-strong)] max-lg:pt-5 flex flex-col gap-3 min-w-0" style={panelStyle(5)}>
                  <div className="flex flex-col gap-2">
                    <h2 className="section-title">Spending by category</h2>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>{RANGE[statsRange].sub}</p>
                  </div>
                  <Donut
                    slices={stats.slices}
                    currency={statsCurrency}
                    emptyNote={donutEmptyNote}
                  />
                </section>
              </div>

              <div className="flex flex-col gap-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:items-stretch">
                <section className="desk-panel panel-in max-lg:border-t max-lg:border-dotted max-lg:[border-top-color:var(--line-strong)] max-lg:pt-5 flex flex-col gap-3 min-w-0" style={panelStyle(6)}>
                  <div className="flex flex-col gap-1">
                    <h2 className="section-title">Spending by account</h2>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>{RANGE[statsRange].sub} · {statsCurrency}</p>
                  </div>
                  {stats.walletSpend.length === 0 ? (
                    <p className="text-sm py-4" style={{ color: "var(--muted)" }}>No {statsCurrency} spending in this period.</p>
                  ) : (
                    <ul className="flex flex-col gap-3">
                      {stats.walletSpend.map((s) => {
                        const w = wById.get(s.walletId);
                        const name = w ? `${w.name}${w.last4 ? ` ····${w.last4}` : ""}` : "Deleted account";
                        const kindLabel = w ? (w.kind === "card" ? "Card" : w.kind.charAt(0).toUpperCase() + w.kind.slice(1)) : "Account unavailable";
                        const topValue = stats.walletSpend[0]?.value ?? 0;
                        const pct = topValue > 0 ? (s.value / topValue) * 100 : 0;
                        return (
                          <li key={s.walletId} className="min-w-0">
                            <div className="flex items-center gap-3">
                              <span className="relative icon-bubble" aria-hidden>
                                <AccountIcon kind={w?.kind} size={16} />
                                <span className="absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full" style={{ background: w?.color ?? "var(--accent)", boxShadow: "0 0 0 2px var(--surface)" }} />
                              </span>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-baseline justify-between gap-3">
                                  <p className="text-sm font-medium truncate">{name}</p>
                                  <p className="text-sm font-semibold tabular whitespace-nowrap">{fmtMoney(s.value, statsCurrency)}</p>
                                </div>
                                <p className="text-[11px] truncate" style={{ color: "var(--muted)" }}>
                                  {kindLabel}{w ? ` · ${w.currency}` : ""} · {s.count} {s.count === 1 ? "expense" : "expenses"}
                                </p>
                              </div>
                            </div>
                            <div
                              className="progress-track mt-2"
                              role="progressbar"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={Math.round(pct)}
                              aria-valuetext={fmtMoney(s.value, statsCurrency)}
                              aria-label={`${name} spending`}
                            >
                              <div
                                className="progress-fill"
                                style={{ width: `${Math.min(100, pct)}%`, background: w?.color ?? "var(--accent)" }}
                              />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="desk-panel panel-in max-lg:border-t max-lg:border-dotted max-lg:[border-top-color:var(--line-strong)] max-lg:pt-5 flex flex-col gap-3 min-w-0" style={panelStyle(7)}>
                  <div className="flex flex-col gap-1">
                    <h2 className="section-title">Largest expenses</h2>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>Top 5 · {statsCurrency}</p>
                  </div>
                  {stats.topExpenses.length === 0 ? (
                    <p className="text-sm py-4" style={{ color: "var(--muted)" }}>No expenses in this period.</p>
                  ) : (
                    <ul className="list-none">
                      {stats.topExpenses.map((t, i) => {
                        const c = t.categoryId != null ? cById.get(t.categoryId) : undefined;
                        const w = wById.get(t.walletId);
                        const primary = t.note || c?.name || "Expense";
                        const secondary = [
                          t.note && c?.name ? c.name : null,
                          w?.name ?? "Deleted account",
                          new Date(t.date).toLocaleDateString("en-US", { day: "numeric", month: "short" }),
                        ].filter(Boolean).join(" · ");
                        return (
                          <li key={t.id ?? `${t.date}-${i}`} className="tx-row min-w-0">
                            <span className="relative icon-bubble" aria-hidden>
                              <CategoryIcon icon={c?.icon} name={c?.name ?? primary} size={16} />
                              {c && (
                                <span className="absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full" style={{ background: c.color, boxShadow: "0 0 0 2px var(--surface)" }} />
                              )}
                            </span>
                            <div className="flex-1 min-w-0 stack-gap">
                              <p className="text-sm font-medium truncate">{primary}</p>
                              <p className="text-xs truncate" style={{ color: "var(--muted)" }}>{secondary}</p>
                            </div>
                            <p className="text-sm font-semibold tabular whitespace-nowrap">-{fmtMoney(t.amount, statsCurrency)}</p>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          )}

          {tab === "tarjetas" && (
            <div className={`flex flex-col gap-4 animate-tab-in${cardsManagersOpen ? " xl:grid xl:grid-cols-2 xl:gap-6 xl:items-start" : ""}`}>
              <div className="flex flex-col gap-4 min-w-0">
                {netWorth.length > 0 && (
                  <section className="min-w-0">
                    <h2 className="section-title mb-2">Available to spend</h2>
                    <ul className="list-none">
                      {netWorth.map((nw) => (
                        <li key={nw.currency} className="flex justify-between items-baseline py-2.5" style={{ borderBottom: "1px dotted var(--line-strong)" }}>
                          <span className="text-sm" style={{ color: "var(--muted)" }}>{nw.currency}</span>
                          <span className="text-2xl font-semibold tabular">{fmtMoney(nw.total, nw.currency)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="section-note mt-2">Spendable accounts, net of card debt, plus apartado interest.</p>
                  </section>
                )}
                <section className="min-w-0">
                  <h2 className="section-title mb-1">Accounts</h2>
                  <ul>{spendableWallets.map(renderWallet)}</ul>
                </section>
                {apartadoWallets.length > 0 && (
                  <section className="min-w-0">
                    <h2 className="section-title">Apartados</h2>
                    <p className="section-note mb-1">Set aside. Only the interest they earn counts toward available to spend.</p>
                    <ul>{apartadoWallets.map(renderWallet)}</ul>
                  </section>
                )}
                <p className="section-note min-w-0">
                  Balances = opening balance + income − expenses ± transfers, calculated on this phone.
                  {wallets.some((w) => w.roiAnnualPct) ? " Interest-bearing accounts show a live projected value; it's a display estimate, not a posted transaction." : ""}
                </p>
              </div>
              <div className="flex flex-col gap-4 min-w-0">
                <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                  <CollapsibleSection id="cards-wallets" title="Cards and accounts" expanded={expanded.has("cards-wallets")} onToggle={() => toggleSection("cards-wallets")}>
                    <WalletManager wallets={wallets} balances={grownBalanceByWallet} transactions={allTransactions} />
                  </CollapsibleSection>
                </div>
                <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                  <CollapsibleSection id="cards-categories" title="Categories and subcategories" expanded={expanded.has("cards-categories")} onToggle={() => toggleSection("cards-categories")}>
                    <CategoryManager categories={categories} />
                  </CollapsibleSection>
                </div>
              </div>
            </div>
          )}

          {tab === "presu" && (
            <div className="flex flex-col gap-4 animate-tab-in">
              <div className="flex items-center justify-between gap-2 w-full">
                <button
                  type="button"
                  aria-label="Previous month"
                  onClick={() => setBudgetMonth(new Date(budgetMonth.getFullYear(), budgetMonth.getMonth() - 1, 1))}
                  className="w-10 h-10 rounded-xl border border-[var(--card-border)] flex items-center justify-center min-h-[44px] min-w-[44px]"
                >‹</button>
                <div className="text-center">
                  <p className="text-sm font-semibold">{budgetMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</p>
                  <p className="text-[10px]" style={{ color: "var(--muted)" }}>Monthly budgets follow selected month</p>
                </div>
                <div className="flex items-center gap-1">
                  {!budgetMonthIsCurrent && (
                    <button
                      type="button"
                      onClick={() => setBudgetMonth(startOfPeriod("month"))}
                      className="px-2.5 h-10 rounded-xl border border-[var(--card-border)] text-xs font-semibold min-h-[44px]"
                    >Today</button>
                  )}
                  <button
                    type="button"
                    aria-label="Next month"
                    disabled={budgetMonthIsCurrent}
                    onClick={() => setBudgetMonth(new Date(budgetMonth.getFullYear(), budgetMonth.getMonth() + 1, 1))}
                    className="w-10 h-10 rounded-xl border border-[var(--card-border)] flex items-center justify-center min-h-[44px] min-w-[44px] disabled:opacity-40"
                  >›</button>
                </div>
              </div>
              <div className="min-w-0 grid gap-0 lg:gap-4 lg:[grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))]">
                {budgetViewProgress.map(({ b, spent, pct }) => (
                  <div
                    key={b.id}
                    className="min-w-0 pb-[18px] mb-[18px] border-b border-dotted border-[var(--line-strong)] lg:pb-4 lg:mb-0 lg:p-4 lg:rounded-2xl lg:border lg:border-solid lg:border-[var(--card-border)]"
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <span className="flex-1 text-sm font-medium">{b.label}</span>
                      <span className={`pill-pct ${pct > 100 ? "over" : ""}`}>{Math.round(pct)}%</span>
                    </div>
                    <Progress pct={pct} spent={spent} limit={b.limit} currency={b.currency} />
                  </div>
                ))}
                {budgets.length === 0 && <p className="text-sm" style={{ color: "var(--muted)" }}>Create your first budget below</p>}
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="presu-budgets" title="Manage budgets" expanded={expanded.has("presu-budgets")} onToggle={() => toggleSection("presu-budgets")}>
                  <BudgetManager budgets={budgets} categories={categories} wallets={wallets} />
                </CollapsibleSection>
              </div>
            </div>
          )}

          {tab === "mas" && (
            <div className="flex flex-col gap-4 animate-tab-in">
              <div className="min-w-0">
                <MonthlyCommitments rows={monthlyCommitmentRows} />
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="more-agenda" title="Upcoming payments" summary={agendaSummaryText} expanded={expanded.has("more-agenda")} onToggle={() => toggleMoreSection("more-agenda")}>
                  <PaymentAgenda wide wallets={wallets} balances={balanceByWallet} transactions={allTransactions} installments={installments} debts={debts} recurring={recurring} />
                </CollapsibleSection>
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="more-installments" title="Installment purchases" summary={installmentsSummary(installments, wallets)} expanded={expanded.has("more-installments")} onToggle={() => toggleMoreSection("more-installments")}>
                  <InstallmentManager installments={installments} wallets={wallets} categories={categories} transactions={allTransactions} />
                </CollapsibleSection>
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="more-goals" title="Savings goals" summary={savingsGoalsSummary(savingsGoals, goalContributions)} expanded={expanded.has("more-goals")} onToggle={() => toggleMoreSection("more-goals")}>
                  <SavingsGoalsManager goals={savingsGoals} contributions={goalContributions} wallets={wallets} />
                </CollapsibleSection>
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="more-debts" title="Debts" summary={debtsSummary(debts)} expanded={expanded.has("more-debts")} onToggle={() => toggleMoreSection("more-debts")}>
                  <DebtManager debts={debts} wallets={wallets} />
                </CollapsibleSection>
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="more-recurring" title="Recurring payments" summary={recurringSummary(recurringPayments)} expanded={expanded.has("more-recurring")} onToggle={() => toggleMoreSection("more-recurring")}>
                  <RecurringManager payments={recurringPayments} wallets={wallets} categories={categories} />
                </CollapsibleSection>
              </div>
              <div className="min-w-0" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                <CollapsibleSection id="more-settings" title="Settings and backup" summary="Saved on this device" expanded={expanded.has("more-settings")} onToggle={() => toggleMoreSection("more-settings")}>
                  <SettingsPanel wallets={wallets} categories={categories} txCount={allTransactions.length} dark={dark} setDark={setDark} />
                </CollapsibleSection>
              </div>
              <p className="text-center text-xs pt-2" style={{ color: "var(--muted)" }}>Blink · saved on this device</p>
            </div>
          )}
        </main>

        <nav aria-label="Main" className="glass-nav fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[640px] z-20 lg:hidden" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 6px)" }}>
          <div className="grid grid-cols-5 items-end px-2 pt-2">
            {navTab("inicio", "Home", <navIcons.home size={18} />)}
            {navTab("stats", "Stats", <navIcons.stats size={18} />)}
            <button
              onClick={openManualAdd}
              className="w-[56px] h-[56px] -mt-5 mx-auto rounded-full flex items-center justify-center press"
              style={{ background: "var(--nav-add-grad)", color: "var(--hero-bg)", boxShadow: "0 8px 20px rgba(0,0,0,0.32)" }}
              aria-label="Log expense"
            >
              <Plus size={22} strokeWidth={2.25} />
            </button>
            {navTab("tarjetas", "Cards", <navIcons.cards size={18} />)}
            {navTab("presu", "Budgets", <navIcons.budgets size={18} />)}
          </div>
        </nav>

        {toast && (
          <div
            role="status"
            className="fixed bottom-24 lg:bottom-8 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2.5rem)] max-w-sm px-4 py-3 rounded-2xl text-sm font-medium text-center animate-toast-in"
            style={{ background: "var(--foreground)", color: "var(--background)", boxShadow: "var(--float-shadow)" }}
          >
            {toast}
          </div>
        )}

        {(showAdd || editTx) && (
          <QuickAdd
            wallets={wallets}
            categories={categories}
            defaultCurrency="MXN"
            initialType={editTx?.type as import("@/lib/db").TxType | undefined}
            initialAmount={editTx ? String(editTx.amount) : undefined}
            initialWalletId={editTx?.walletId}
            initialToWalletId={editTx?.toWalletId}
            initialCategoryId={editTx?.categoryId}
            initialNote={editTx?.note}
            initialDate={editTx?.date}
            editingTx={editTx?.id != null ? { id: editTx.id, image: editTx.image, cashbackEarned: editTx.cashbackEarned } : undefined}
            onClose={() => { setShowAdd(false); setEditTx(null); }}
            onSaved={() => {
              if (!(editTx != null && tab === "movimientos")) setTab("inicio");
              setEditTx(null);
            }}
          />
        )}

        </div>
      </div>
    </div>
  );
}
