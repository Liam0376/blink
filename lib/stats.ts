import type { Budget, Category, Currency, Recurring, Transaction, Wallet } from "./db";
import { roundCents } from "./format";

/**
 * Pure stats helpers — extracted so the money logic is unit-testable
 * and the UI stays a thin view over it.
 */

export interface BucketTx {
  date: string;
  type: "expense" | "income" | "transfer";
  amount: number;
  currency: Currency;
  categoryId?: string;
}

export type StatsRange = "week" | "month" | "year";

export interface Bucket {
  label: string;
  expense: number;
  income: number;
  start: Date;
  end: Date;
}

function startOfDay(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c;
}

/** Last millisecond of `start`'s calendar day. NOT start + 86_400_000 − 1: a
 *  calendar day is 23h/25h across a DST transition, so fixed-ms math spills
 *  the end into the next day (double-covering ~1h of transactions). */
function endOfDay(start: Date): Date {
  const e = new Date(start);
  e.setDate(e.getDate() + 1);
  e.setMilliseconds(-1);
  return e;
}

/** Local-time day key (NOT UTC slice — Costa Rica is UTC-6). */
export function localDayKey(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Stored recurring date -> YYYY-MM-DD for <input type="date"> (legacy date-only kept as-is). */
export function dateInputFromIso(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return localDayKey(iso);
}

/** YYYY-MM-DD -> local midnight Date; null for malformed or impossible dates. */
export function parseDateInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

function shortDay(d: Date): string {
  // "Tu 9" style: 2-letter weekday + day number
  const wd = d.toLocaleDateString("en-US", { weekday: "short" }).replace(".", "").slice(0, 2);
  return `${wd} ${d.getDate()}`;
}

function shortMonth(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short" }).replace(".", "");
}

export function buildBuckets(range: StatsRange, ref = new Date()): Bucket[] {
  const buckets: Bucket[] = [];
  // Day steps use calendar arithmetic (setDate), NOT ref.getTime() - i * 86_400_000:
  // a "day" is 23h/25h across a DST transition, so fixed-ms steps can land twice
  // on the same calendar day (duplicate bucket, missing day). es-CR has no DST,
  // but the buckets must stay calendar-correct in any locale.
  if (range === "week") {
    for (let i = 6; i >= 0; i--) {
      const day = new Date(ref);
      day.setDate(day.getDate() - i);
      const start = startOfDay(day);
      buckets.push({ label: shortDay(start), expense: 0, income: 0, start, end: endOfDay(start) });
    }
  } else if (range === "month") {
    for (let i = 13; i >= 0; i--) {
      const day = new Date(ref);
      day.setDate(day.getDate() - i);
      const start = startOfDay(day);
      const label = start.getDate() === 1 || i === 13 ? `${start.getDate()} ${shortMonth(start)}` : String(start.getDate());
      buckets.push({ label, expense: 0, income: 0, start, end: endOfDay(start) });
    }
  } else {
    for (let i = 11; i >= 0; i--) {
      const start = new Date(ref.getFullYear(), ref.getMonth() - i, 1);
      const end = new Date(ref.getFullYear(), ref.getMonth() - i + 1, 0, 23, 59, 59, 999);
      buckets.push({ label: shortMonth(start), expense: 0, income: 0, start, end });
    }
  }
  return buckets;
}

export interface BucketResult {
  buckets: Bucket[];
  totalIn: number;
  totalOut: number;
  /** Valid period expense/income row counts (same guards as totals). */
  expenseCount: number;
  incomeCount: number;
  /** Same-length window immediately before, for delta. */
  prevOut: number;
  /** Expense in other currencies within the window (so filtering never lies). */
  otherCurrencyOut: { currency: Currency; amount: number }[];
}

/**
 * Single-pass O(T) bucketing. `ref` = now.
 * Window: [buckets[0].start, buckets[last].end]; prev window = same length before.
 */
export function bucketize(range: StatsRange, txs: BucketTx[], currency: Currency, ref = new Date()): BucketResult {
  const buckets = buildBuckets(range, ref);
  const wStart = buckets[0].start.getTime();
  const wEnd = buckets[buckets.length - 1].end.getTime();
  const wLen = wEnd - wStart;
  const pStart = wStart - wLen;
  let totalIn = 0;
  let totalOut = 0;
  let expenseCount = 0;
  let incomeCount = 0;
  let prevOut = 0;
  const other = new Map<Currency, number>();

  // Day-index for O(1) placement on day-granular ranges
  const dayIndex = range === "year" ? null : new Map<string, number>();
  if (dayIndex) {
    buckets.forEach((b, i) => dayIndex.set(localDayKey(b.start.toISOString()), i));
  }

  for (const t of txs) {
    if (t.type === "transfer") continue;
    // Same ledger invariants as computeBalances: magnitudes only, and no
    // reading at all for a type the app never writes. Without this the two
    // money paths disagree about what they will accept.
    if (!Number.isFinite(t.amount) || t.amount <= 0) continue;
    if (t.type !== "expense" && t.type !== "income") continue;
    const ts = new Date(t.date).getTime();
    if (isNaN(ts)) continue;
    if (t.currency !== currency) {
      if (t.type === "expense" && ts >= wStart && ts <= wEnd) {
        other.set(t.currency, roundCents((other.get(t.currency) ?? 0) + t.amount));
      }
      continue;
    }
    if (ts >= wStart && ts <= wEnd) {
      let b: Bucket | undefined;
      if (dayIndex) {
        const idx = dayIndex.get(localDayKey(t.date));
        b = idx == null ? undefined : buckets[idx];
      } else {
        // month buckets: index by year*12+month offset from window start
        const d = new Date(t.date);
        const mIdx = (d.getFullYear() * 12 + d.getMonth()) - (buckets[0].start.getFullYear() * 12 + buckets[0].start.getMonth());
        b = mIdx >= 0 && mIdx < buckets.length ? buckets[mIdx] : undefined;
      }
      if (!b) continue;
      if (t.type === "expense") {
        b.expense = roundCents(b.expense + t.amount);
        totalOut = roundCents(totalOut + t.amount);
        expenseCount++;
      } else {
        b.income = roundCents(b.income + t.amount);
        totalIn = roundCents(totalIn + t.amount);
        incomeCount++;
      }
    } else if (t.type === "expense" && ts >= pStart && ts < wStart) {
      prevOut = roundCents(prevOut + t.amount);
    }
  }

  return {
    buckets,
    totalIn,
    totalOut,
    expenseCount,
    incomeCount,
    prevOut,
    otherCurrencyOut: [...other.entries()].map(([currency, amount]) => ({ currency, amount })),
  };
}

export interface WalletSpend {
  walletId: string;
  value: number;
  count: number;
}

export interface StatTx {
  date: string;
  type: string;
  amount: number;
  currency: Currency;
  walletId: string;
}

/** Valid in-window expenses in `currency`, same guards as bucketize/spendByTopLevel. */
function isPeriodExpense(
  t: { date: string; type: string; amount: number; currency: Currency },
  currency: Currency,
  startMs: number,
  endMs: number
): boolean {
  if (t.type !== "expense" || t.currency !== currency) return false;
  if (!Number.isFinite(t.amount) || t.amount <= 0) return false;
  const ts = new Date(t.date).getTime();
  return !isNaN(ts) && ts >= startMs && ts <= endMs;
}

/** Period expenses grouped by wallet, highest spend first (walletId tie-break). */
export function spendByWallet(
  txs: readonly StatTx[],
  currency: Currency,
  start: Date,
  end: Date
): WalletSpend[] {
  const startMs = start.getTime();
  const endMs = end.getTime();
  const byWallet = new Map<string, { value: number; count: number }>();
  for (const t of txs) {
    if (!isPeriodExpense(t, currency, startMs, endMs)) continue;
    const cur = byWallet.get(t.walletId) ?? { value: 0, count: 0 };
    cur.value = roundCents(cur.value + t.amount);
    cur.count++;
    byWallet.set(t.walletId, cur);
  }
  return [...byWallet.entries()]
    .map(([walletId, v]) => ({ walletId, value: v.value, count: v.count }))
    .sort((a, b) => b.value - a.value || a.walletId.localeCompare(b.walletId));
}

/** Up to `limit` period expenses sorted by amount descending; rows are preserved. */
export function largestExpenses<
  T extends { date: string; type: string; amount: number; currency: string },
>(txs: readonly T[], currency: Currency, start: Date, end: Date, limit = 5): T[] {
  if (limit <= 0) return [];
  const startMs = start.getTime();
  const endMs = end.getTime();
  return txs
    .filter((t) => isPeriodExpense(t, currency, startMs, endMs))
    .slice()
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit);
}

export interface Slice {
  label: string;
  value: number;
  color: string;
  icon: string;
}

/** Walk to the top-level ancestor (for roll-up of subcategory spend). */
export function topAncestor(id: string | undefined, byId: Map<string | undefined, Category>): Category | undefined {
  let cur = id == null ? undefined : byId.get(id);
  const seen = new Set<string | undefined>();
  while (cur?.parentId != null && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parentId);
  }
  return cur;
}

/** Spend grouped by top-level category; top 6 + aggregated "Otros". */
export function spendByTopLevel(
  txs: BucketTx[],
  categories: Category[],
  currency: Currency,
  start: Date,
  end: Date,
  maxSlices = 6
): Slice[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const sums = new Map<string | undefined, number>();
  for (const t of txs) {
    if (t.type !== "expense" || t.currency !== currency) continue;
    const ts = new Date(t.date).getTime();
    if (isNaN(ts) || ts < start.getTime() || ts > end.getTime()) continue;
    const top = topAncestor(t.categoryId, byId);
    const key = top?.id;
    sums.set(key, roundCents((sums.get(key) ?? 0) + t.amount));
  }
  const all: Slice[] = [...sums.entries()]
    .map(([id, value]) => {
      const c = id == null ? undefined : byId.get(id);
      return { label: c?.name ?? "Other", value, color: c?.color ?? "#64748b", icon: c?.icon ?? "•" };
    })
    .sort((a, b) => b.value - a.value);
  if (all.length <= maxSlices) return all;
  const head = all.slice(0, maxSlices - 1);
  const rest = all.slice(maxSlices - 1).reduce((a, s) => a + s.value, 0);
  return [...head, { label: `Other (${all.length - maxSlices + 1})`, value: rest, color: "#a1a1aa", icon: "•••" }];
}

/** Does a tx in `txCat` count toward a budget scoped to `budgetCat`? Rolls up the parent chain. */
export function countsTowardBudget(
  txCat: string | undefined,
  budgetCat: string | null | undefined,
  byId: Map<string | undefined, Category>
): boolean {
  if (budgetCat == null) return true;
  if (txCat == null) return false;
  if (txCat === budgetCat) return true;
  let cur = byId.get(txCat);
  const seen = new Set<string>();
  while (cur?.parentId != null && !seen.has(cur.parentId)) {
    if (cur.parentId === budgetCat) return true;
    seen.add(cur.parentId);
    cur = byId.get(cur.parentId);
  }
  return false;
}

/** Ledger fields one occurrence of a recurring item posts. Transfers never carry a category. */
export function recurringTransactionFields(
  item: Pick<Recurring, "type" | "amount" | "label" | "categoryId" | "toWalletId">,
  wallet: Pick<Wallet, "id" | "currency">
): Pick<Transaction, "type" | "amount" | "currency" | "walletId" | "toWalletId" | "categoryId" | "note"> {
  const transfer = item.type === "transfer";
  return {
    type: item.type,
    amount: roundCents(item.amount),
    currency: wallet.currency,
    walletId: wallet.id!,
    toWalletId: transfer ? item.toWalletId : undefined,
    categoryId: transfer ? undefined : item.categoryId,
    note: item.label,
  };
}

/**
 * Advance a recurring item's date by one period.
 * anchorDay pins the target day-of-month so a short-month clamp (Jan 31 ->
 * Feb 28) doesn't permanently drift the series down to the 28th — the next
 * step targets anchorDay again (-> Mar 31), not the already-clamped day.
 * Falls back to `d`'s own day for rows created before anchorDay existed.
 */
export function advanceRecurring(
  d: Date,
  frequency: "weekly" | "monthly" | "yearly",
  anchorDay?: number
): Date {
  const n = new Date(d);
  if (frequency === "weekly") {
    n.setDate(n.getDate() + 7);
  } else if (frequency === "monthly") {
    const day = anchorDay ?? n.getDate();
    n.setDate(1);
    n.setMonth(n.getMonth() + 1);
    n.setDate(Math.min(day, new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate()));
  } else {
    n.setFullYear(n.getFullYear() + 1);
  }
  return n;
}

/**
 * Catch up a recurring item's nextDate to the first occurrence still in the
 * future relative to `now` (capped at 120 steps — see advanceRecurring),
 * and report whether that catch-up pushed it past `endDate` (so the caller
 * should deactivate it). Pure — callers (manual "log now" and the
 * auto-log-on-open effect) do the actual transaction/DB writes.
 */
/** A same-content save inside this window is treated as one tap landing twice. */
export const DUPLICATE_SAVE_WINDOW_MS = 5_000;

export interface EntryFields {
  type: string;
  amount: number;
  walletId: string;
  toWalletId?: string;
  categoryId?: string;
  date: string;
  note?: string;
}

/**
 * Whether `existing` is the same entry as `candidate`, saved moments ago.
 *
 * Two tabs can both submit the sheet they each had open, and the per-component
 * `savingRef` cannot see the other tab. IndexedDB serialises readwrite
 * transactions on the same store across connections, so checking this inside
 * the save transaction is what turns it into a guard instead of a race.
 *
 * The window is deliberately short and every field has to match, so a second
 * identical charge the user meant to record just moments later still lands.
 */
export function isDuplicateEntry(
  existing: EntryFields & { createdAt: string },
  candidate: EntryFields,
  now: Date,
  windowMs: number = DUPLICATE_SAVE_WINDOW_MS
): boolean {
  const created = Date.parse(existing.createdAt);
  if (!Number.isFinite(created)) return false;
  const age = now.getTime() - created;
  if (age < 0 || age > windowMs) return false;
  return (
    existing.type === candidate.type &&
    existing.amount === candidate.amount &&
    existing.walletId === candidate.walletId &&
    existing.toWalletId === candidate.toWalletId &&
    existing.categoryId === candidate.categoryId &&
    existing.date === candidate.date &&
    (existing.note ?? "") === (candidate.note ?? "")
  );
}

/** A recurring item is due when it is still active and its date has passed. */
export function isRecurringDue(
  item: { active?: boolean; nextDate: string },
  now: Date
): boolean {
  if (item.active === false) return false;
  // An unreadable date is not "overdue now". Firing on it posts a row with a
  // nonsense date and then throws in the caller that formats it, on every
  // launch, for an item the user cannot see is broken. Skipping is recoverable
  // (editing the item rewrites nextDate); throwing every time is not.
  const at = new Date(item.nextDate).getTime();
  if (!Number.isFinite(at)) return false;
  return at <= now.getTime();
}

export function advanceRecurringPastNow(
  nextDate: Date,
  frequency: "weekly" | "monthly" | "yearly",
  anchorDay: number | undefined,
  now: Date,
  endDate?: string
): { nextDate: Date; ended: boolean } {
  let next = nextDate;
  let guard = 0;
  while (next <= now && guard++ < 120) next = advanceRecurring(next, frequency, anchorDay);
  let ended = false;
  if (endDate) {
    const end = new Date(endDate.slice(0, 10) + "T23:59:59.999");
    if (!isNaN(end.getTime()) && next.getTime() > end.getTime()) ended = true;
  }
  return { nextDate: next, ended };
}

function localDayNumber(d: Date): number {
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

/** Consecutive local days with at least one valid non-transfer transaction. */
export function loggingStreak(
  transactions: Pick<Transaction, "date" | "type">[],
  now: Date = new Date()
): number {
  const today = localDayNumber(now);
  const days = new Set<number>();
  for (const t of transactions) {
    if (t.type !== "expense" && t.type !== "income") continue;
    const d = new Date(t.date);
    if (Number.isNaN(d.getTime())) continue;
    const day = localDayNumber(d);
    if (day > today) continue;
    days.add(day);
  }
  let cursor = days.has(today) ? today : today - 1;
  if (!days.has(cursor)) return 0;
  let count = 0;
  while (days.has(cursor)) {
    count++;
    cursor--;
  }
  return count;
}

/** Start of the local calendar month containing `ref`. */
export function startOfMonth(ref: Date): Date {
  return new Date(ref.getFullYear(), ref.getMonth(), 1);
}

/** Expense total for one monthly budget in a selected local month. */
export function monthlyBudgetSpent(
  budget: Pick<Budget, "currency" | "categoryId">,
  transactions: Pick<Transaction, "type" | "amount" | "currency" | "categoryId" | "date">[],
  categories: Category[],
  month: Date,
  now: Date = new Date()
): number {
  const start = startOfMonth(month);
  const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const byId = new Map(categories.map((c) => [c.id, c]));
  return roundCents(
    transactions
      .filter((t) => {
        if (t.type !== "expense" || t.currency !== budget.currency) return false;
        const d = new Date(t.date);
        if (Number.isNaN(d.getTime())) return false;
        if (d < start || d >= end || d > now) return false;
        return countsTowardBudget(t.categoryId, budget.categoryId, byId);
      })
      .reduce((sum, t) => sum + t.amount, 0)
  );
}
