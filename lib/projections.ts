import type { Currency, Debt, Installment, Recurring, Wallet } from "./db";
import { roundCents } from "./format";
import { recurringFromInstallment, recurringOccurrencesBetween } from "./recurring-schedule";

export interface CurrencyTotal {
  currency: Currency;
  total: number;
}

export interface DebtTotalsRow {
  currency: Currency;
  receivable: number;
  payable: number;
}

/** Unsettled debts grouped by currency; invalid or non-positive amounts ignored. */
export function debtTotals(debts: Debt[]): DebtTotalsRow[] {
  const map = new Map<Currency, { receivableCents: number; payableCents: number }>();
  for (const d of debts) {
    if (d.settled) continue;
    if (!Number.isFinite(d.amount) || d.amount <= 0) continue;
    const row = map.get(d.currency) ?? { receivableCents: 0, payableCents: 0 };
    const cents = Math.round(d.amount * 100);
    if (d.direction === "owed") row.receivableCents += cents;
    else if (d.direction === "owe") row.payableCents += cents;
    map.set(d.currency, row);
  }
  return [...map.entries()]
    .map(([currency, row]) => ({
      currency,
      receivable: roundCents(row.receivableCents / 100),
      payable: roundCents(row.payableCents / 100),
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Wallet net worth plus receivables minus payables, per currency (no FX). */
export function netWorthWithDebts(
  walletNetWorth: CurrencyTotal[],
  debts: DebtTotalsRow[]
): CurrencyTotal[] {
  const map = new Map<Currency, number>();
  for (const row of walletNetWorth) {
    map.set(row.currency, roundCents((map.get(row.currency) ?? 0) + row.total));
  }
  for (const row of debts) {
    map.set(row.currency, roundCents((map.get(row.currency) ?? 0) + row.receivable - row.payable));
  }
  return [...map.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.currency.localeCompare(b.currency));
}

function localDayStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, days: number): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + days);
  return out;
}

/**
 * Current available balances with active recurring occurrences in the next
 * 31 local dates applied. Apartado principal contributes 0 to availability,
 * so transfers into/out of it change available by the amount moved.
 */
export function projectScheduledBalance(input: {
  wallets: Wallet[];
  availableByWallet: Map<string, number>;
  recurring: Recurring[];
  installments?: Installment[];
  now?: Date;
}): CurrencyTotal[] {
  const now = input.now ?? new Date();
  const start = localDayStart(now);
  const endExclusive = addDays(start, 31);
  const walletById = new Map(input.wallets.map((w) => [w.id, w]));
  const deltaByWallet = new Map<string, number>();
  const weight = (id: string) => (walletById.get(id)?.kind === "apartado" ? 0 : 1);

  const schedules: Recurring[] = [
    ...input.recurring,
    ...(input.installments ?? [])
      .filter((i) => i.kind === "recurring")
      .map((i) => recurringFromInstallment(i))
      .filter((r): r is Recurring => r != null),
  ];
  for (const item of schedules) {
    if (!Number.isFinite(item.amount) || item.amount <= 0) continue;
    const source = walletById.get(item.walletId);
    if (!source) continue;
    const dest = item.type === "transfer" && item.toWalletId ? walletById.get(item.toWalletId) : undefined;
    if (item.type === "transfer" && (!dest || dest.id === source.id || dest.currency !== source.currency)) continue;
    const occurrences = recurringOccurrencesBetween(item, start, endExclusive);
    if (occurrences.length === 0) continue;
    const total = roundCents(item.amount * occurrences.length);
    if (item.type === "expense") {
      if (weight(source.id!) > 0) deltaByWallet.set(source.id!, roundCents((deltaByWallet.get(source.id!) ?? 0) - total));
    } else if (item.type === "income") {
      if (weight(source.id!) > 0) deltaByWallet.set(source.id!, roundCents((deltaByWallet.get(source.id!) ?? 0) + total));
    } else if (dest) {
      if (weight(source.id!) > 0) deltaByWallet.set(source.id!, roundCents((deltaByWallet.get(source.id!) ?? 0) - total));
      if (weight(dest.id!) > 0) deltaByWallet.set(dest.id!, roundCents((deltaByWallet.get(dest.id!) ?? 0) + total));
    }
  }

  const byCurrency = new Map<Currency, number>();
  for (const w of input.wallets) {
    if (w.archived || w.id == null) continue;
    const base = input.availableByWallet.get(w.id) ?? 0;
    const projected = roundCents(base + (deltaByWallet.get(w.id) ?? 0));
    byCurrency.set(w.currency, roundCents((byCurrency.get(w.currency) ?? 0) + projected));
  }
  return [...byCurrency.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.currency.localeCompare(b.currency));
}
