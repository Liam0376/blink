import type { AgendaResult } from "./agenda";
import type { Currency, Debt, GoalContribution, Installment, SavingsGoal, Wallet } from "./db";
import { fmtMoney, roundCents } from "./format";
import { goalProgress } from "./goals";
import { installmentCard, parseDateOnly, summarizeInstallments } from "./installments";
import { recurringMonthlyTotals } from "./monthly-commitments";
import { debtTotals } from "./projections";
import type { RecurringPayment } from "./recurring-payments";

function fmtShortDate(date: string): string {
  const d = parseDateOnly(date);
  return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : date;
}

/** One-line summary of the payment agenda for a collapsed header. */
export function agendaSummary(agenda: AgendaResult): string {
  if (agenda.nextPayment) {
    const p = agenda.nextPayment;
    return `Next ${p.label} · ${fmtShortDate(p.dueDate)} · ${fmtMoney(p.amount, p.currency)}`;
  }
  if (agenda.totals.length > 0) {
    return `Due in 31 days: ${agenda.totals.map((t) => fmtMoney(t.total, t.currency)).join(" · ")}`;
  }
  return "No upcoming payments";
}

/** Active purchase-installment count and monthly total per currency (no FX conversion). */
export function installmentsSummary(installments: Installment[], wallets: Wallet[], now: Date = new Date()): string {
  const currencies = [...new Set(installments.map((i) => installmentCard(wallets, i.walletId)?.currency ?? "MXN"))].sort();
  let activeCount = 0;
  const monthly: string[] = [];
  for (const currency of currencies) {
    const summary = summarizeInstallments(
      installments.filter((i) => (installmentCard(wallets, i.walletId)?.currency ?? "MXN") === currency),
      now
    );
    if (summary.activeCount <= 0) continue;
    activeCount += summary.activeCount;
    monthly.push(`${fmtMoney(summary.monthlyTotal, currency)}/mo`);
  }
  if (activeCount === 0) return "No active installments";
  return [`${activeCount} active`, ...monthly].join(" · ");
}

/** Savings goal count and saved total per currency (no FX conversion). */
export function savingsGoalsSummary(
  goals: SavingsGoal[],
  contributions: GoalContribution[],
  now: Date = new Date()
): string {
  if (goals.length === 0) return "No savings goals";
  const byCurrency = new Map<Currency, number>();
  for (const goal of goals) {
    const saved = goalProgress(goal, contributions, now).savedTotal;
    byCurrency.set(goal.currency, roundCents((byCurrency.get(goal.currency) ?? 0) + saved));
  }
  const totals = [...byCurrency.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, total]) => fmtMoney(total, currency));
  return [`${goals.length} ${goals.length === 1 ? "goal" : "goals"}`, ...totals].join(" · ");
}

/** Unsettled debt net (receivable minus payable) per currency (no FX conversion). */
export function debtsSummary(debts: Debt[]): string {
  const rows = debtTotals(debts);
  if (rows.length === 0) return "No open debts";
  return rows.map((row) => `${fmtMoney(roundCents(row.receivable - row.payable), row.currency)} net`).join(" · ");
}

/** Active recurring-payment count across types plus active-expense monthly totals per currency. */
export function recurringSummary(payments: RecurringPayment[]): string {
  const recurringOnly = payments.filter((p) => p.source === "recurring");
  const count = recurringOnly.filter((p) => p.active !== false && p.valid).length;
  if (count === 0) return "No active recurring payments";
  const totals = recurringMonthlyTotals(recurringOnly).map(
    (row) => `${fmtMoney(row.total, row.currency)}/mo`
  );
  return [`${count} active`, ...totals].join(" · ");
}
