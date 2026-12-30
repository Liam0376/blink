import type { Currency, Installment, Recurring, Wallet } from "./db";
import { roundCents } from "./format";
import { installmentSchedule } from "./installments";
import { collectRecurringPayments, type RecurringPayment } from "./recurring-payments";

export type RecurringFrequency = "weekly" | "monthly" | "yearly";

export interface CurrencyMonthlyTotal {
  currency: Currency;
  total: number;
  count: number;
}

export interface MonthlyCommitmentRow {
  currency: Currency;
  recurring: number;
  installments: number;
  total: number;
  recurringCount: number;
  installmentsCount: number;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

function validAmount(amount: number): boolean {
  return Number.isFinite(amount) && amount > 0;
}

/**
 * Normalize one recurring amount to a monthly equivalent in integer cents.
 * Monthly = amount, yearly = /12, weekly = *52/12; each row rounded to cents.
 */
export function monthlyEquivalentCents(
  amount: number,
  frequency: RecurringFrequency
): number {
  if (!validAmount(amount)) return 0;
  const cents = Math.round(amount * 100);
  if (frequency === "monthly") return cents;
  if (frequency === "yearly") return Math.round(cents / 12);
  if (frequency === "weekly") return Math.round((cents * 52) / 12);
  return 0;
}

export function monthlyEquivalent(amount: number, frequency: RecurringFrequency): number {
  return monthlyEquivalentCents(amount, frequency) / 100;
}

/** Active recurring expense monthly equivalents per stored currency (no FX). */
export function recurringMonthlyTotals(payments: RecurringPayment[]): CurrencyMonthlyTotal[] {
  const byCurrency = new Map<Currency, { cents: number; count: number }>();
  for (const payment of payments) {
    if (payment.source !== "recurring") continue;
    if (!payment.valid) continue;
    if (payment.active === false) continue;
    if (payment.type !== "expense") continue;
    if (!validAmount(payment.amount)) continue;
    if (!CURRENCY_RE.test(payment.currency)) continue;
    const cents = monthlyEquivalentCents(payment.amount, payment.frequency);
    const row = byCurrency.get(payment.currency) ?? { cents: 0, count: 0 };
    row.cents += cents;
    row.count += 1;
    byCurrency.set(payment.currency, row);
  }
  return [...byCurrency.entries()]
    .map(([currency, row]) => ({
      currency,
      total: roundCents(row.cents / 100),
      count: row.count,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Active installment monthly payments per linked-card currency (no FX). */
export function installmentMonthlyTotals(
  installments: Installment[],
  wallets: Wallet[],
  now: Date = new Date()
): CurrencyMonthlyTotal[] {
  const byCurrency = new Map<Currency, { cents: number; count: number }>();
  const walletById = new Map(wallets.map((w) => [w.id, w]));
  for (const inst of installments) {
    const schedule = installmentSchedule(inst, now);
    if (schedule.remainingCount <= 0) continue;
    if (!Number.isFinite(schedule.monthlyAmount) || schedule.monthlyAmount <= 0) continue;
    const currency = walletById.get(inst.walletId)?.currency ?? "MXN";
    if (!CURRENCY_RE.test(currency)) continue;
    const row = byCurrency.get(currency) ?? { cents: 0, count: 0 };
    row.cents += Math.round(schedule.monthlyAmount * 100);
    row.count += 1;
    byCurrency.set(currency, row);
  }
  return [...byCurrency.entries()]
    .map(([currency, row]) => ({
      currency,
      total: roundCents(row.cents / 100),
      count: row.count,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

export function monthlyCommitments(input: {
  recurring: Recurring[];
  installments: Installment[];
  wallets: Wallet[];
  now?: Date;
}): MonthlyCommitmentRow[] {
  const now = input.now ?? new Date();
  const payments = collectRecurringPayments(input.recurring);
  const recurringTotals = recurringMonthlyTotals(payments);
  const installmentTotals = installmentMonthlyTotals(input.installments, input.wallets, now);
  const byCurrency = new Map<Currency, {
    recurringCents: number;
    installmentsCents: number;
    recurringCount: number;
    installmentsCount: number;
  }>();
  for (const row of recurringTotals) {
    const entry = byCurrency.get(row.currency) ?? {
      recurringCents: 0, installmentsCents: 0, recurringCount: 0, installmentsCount: 0,
    };
    entry.recurringCents += Math.round(row.total * 100);
    entry.recurringCount += row.count;
    byCurrency.set(row.currency, entry);
  }
  for (const row of installmentTotals) {
    const entry = byCurrency.get(row.currency) ?? {
      recurringCents: 0, installmentsCents: 0, recurringCount: 0, installmentsCount: 0,
    };
    entry.installmentsCents += Math.round(row.total * 100);
    entry.installmentsCount += row.count;
    byCurrency.set(row.currency, entry);
  }
  return [...byCurrency.entries()]
    .filter(([, row]) => row.recurringCount > 0 || row.installmentsCount > 0)
    .map(([currency, row]) => ({
      currency,
      recurring: roundCents(row.recurringCents / 100),
      installments: roundCents(row.installmentsCents / 100),
      total: roundCents((row.recurringCents + row.installmentsCents) / 100),
      recurringCount: row.recurringCount,
      installmentsCount: row.installmentsCount,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}
