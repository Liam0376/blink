import type { Debt, Installment, Recurring, Transaction, Wallet } from "./db";
import { creditsSinceCut, lastCutDate, statementAmount } from "./balances";
import { cardStatementPayment } from "./card-payoff";
import { roundCents } from "./format";
import { formatDateOnly, installmentSchedule, parseDateOnly } from "./installments";
import { recurringFromInstallment, recurringOccurrencesBetween } from "./recurring-schedule";

export type AgendaSource = "card" | "installment" | "debt" | "recurring";

export interface AgendaItem {
  source: AgendaSource;
  sourceId: string;
  label: string;
  dueDate: string;
  amount: number;
  currency: string;
  daysUntil: number;
  attention: boolean;
}

export interface AgendaCurrencyTotal {
  currency: string;
  total: number;
}

export interface AgendaResult {
  items: AgendaItem[];
  totals: AgendaCurrencyTotal[];
  nextPayment: AgendaItem | null;
  attention: AgendaItem[];
}

export interface BuildAgendaInput {
  now?: Date;
  wallets: Wallet[];
  /** Statement payment due amount and computed statement due date per card id. */
  cardPayments?: Map<string, { amount: number; dueDate?: string | null }>;
  installments: Installment[];
  debts: Debt[];
  recurring: Recurring[];
}

const DAY_MS = 86_400_000;

function localDayStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function dayNumber(d: Date): number {
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

function daysBetween(from: Date, to: Date): number {
  return dayNumber(to) - dayNumber(from);
}

function addDays(d: Date, days: number): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + days);
  return out;
}

function validDueDay(dueDay: number | undefined): dueDay is number {
  return typeof dueDay === "number" && Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31;
}

/** Next local date on/after today whose day-of-month clamps to dueDay. */
export function nextDueDate(today: Date, dueDay: number): Date {
  const start = localDayStart(today);
  let year = start.getFullYear();
  let month = start.getMonth();
  for (let guard = 0; guard < 14; guard++) {
    const last = new Date(year, month + 1, 0).getDate();
    const candidate = new Date(year, month, Math.min(dueDay, last));
    if (candidate >= start) return candidate;
    month++;
    if (month > 11) { month = 0; year++; }
  }
  return start;
}

function addItem(
  items: AgendaItem[],
  base: Omit<AgendaItem, "daysUntil" | "attention">,
  today: Date,
  start: Date,
  endExclusive: Date
): void {
  const due = parseDateOnly(base.dueDate);
  if (!due || due < start || due >= endExclusive) return;
  const daysUntil = daysBetween(today, due);
  items.push({ ...base, daysUntil, attention: daysUntil <= 3 });
}

/** Collect unique obligations in the 31-day local-date window. */
export function buildAgenda(input: BuildAgendaInput): AgendaResult {
  const now = input.now ?? new Date();
  const today = localDayStart(now);
  const endExclusive = addDays(today, 31);
  const items: AgendaItem[] = [];
  const cardsWithDueDay = new Set<string>();
  for (const w of input.wallets) {
    if (w.kind === "card" && w.id != null && validDueDay(w.dueDay)) cardsWithDueDay.add(w.id);
  }

  for (const card of input.wallets) {
    if (card.kind !== "card" || card.id == null || !validDueDay(card.dueDay)) continue;
    const statement = input.cardPayments?.get(card.id);
    if (!statement || !Number.isFinite(statement.amount) || statement.amount <= 0) continue;
    const dueDate = statement.dueDate ?? formatDateOnly(nextDueDate(today, card.dueDay));
    addItem(items, {
      source: "card",
      sourceId: card.id,
      label: card.name,
      dueDate,
      amount: roundCents(statement.amount),
      currency: card.currency,
    }, today, today, endExclusive);
  }

  const walletById = new Map(input.wallets.map((w) => [w.id, w]));
  for (const inst of input.installments) {
    if (inst.id == null || inst.kind === "recurring") continue;
    if (cardsWithDueDay.has(inst.walletId)) continue;
    const schedule = installmentSchedule(inst, now);
    if (schedule.remainingCount <= 0 || !schedule.nextPaymentDate) continue;
    const card = walletById.get(inst.walletId);
    addItem(items, {
      source: "installment",
      sourceId: inst.id,
      label: inst.label,
      dueDate: schedule.nextPaymentDate,
      amount: roundCents(schedule.nextPaymentAmount ?? schedule.monthlyAmount),
      currency: card?.currency ?? "MXN",
    }, today, today, endExclusive);
  }

  for (const inst of input.installments) {
    if (inst.id == null || inst.kind !== "recurring") continue;
    const rec = recurringFromInstallment(inst);
    if (!rec) continue;
    const card = walletById.get(inst.walletId);
    for (const date of recurringOccurrencesBetween(rec, today, endExclusive)) {
      addItem(items, {
        source: "installment",
        sourceId: inst.id,
        label: inst.label,
        dueDate: formatDateOnly(date),
        amount: roundCents(inst.amount ?? rec.amount),
        currency: card?.currency ?? inst.currency ?? rec.currency,
      }, today, today, endExclusive);
    }
  }

  for (const debt of input.debts) {
    if (debt.id == null || debt.settled) continue;
    if (!validDueDay(debt.dueDay) || typeof debt.monthlyPayment !== "number" || !Number.isFinite(debt.monthlyPayment) || debt.monthlyPayment <= 0) continue;
    const due = nextDueDate(today, debt.dueDay);
    addItem(items, {
      source: "debt",
      sourceId: debt.id,
      label: debt.person,
      dueDate: formatDateOnly(due),
      amount: roundCents(debt.monthlyPayment),
      currency: debt.currency,
    }, today, today, endExclusive);
  }

  for (const rec of input.recurring) {
    if (rec.id == null || rec.type !== "expense") continue;
    const wallet = walletById.get(rec.walletId);
    if (!Number.isFinite(rec.amount) || rec.amount <= 0) continue;
    for (const date of recurringOccurrencesBetween(rec, today, endExclusive)) {
      addItem(items, {
        source: "recurring",
        sourceId: rec.id,
        label: rec.label,
        dueDate: formatDateOnly(date),
        amount: roundCents(rec.amount),
        currency: wallet?.currency ?? rec.currency,
      }, today, today, endExclusive);
    }
  }

  items.sort((a, b) =>
    a.dueDate.localeCompare(b.dueDate) ||
    a.source.localeCompare(b.source) ||
    a.label.localeCompare(b.label) ||
    a.sourceId.localeCompare(b.sourceId)
  );
  const byCurrency = new Map<string, number>();
  for (const item of items) {
    byCurrency.set(item.currency, roundCents((byCurrency.get(item.currency) ?? 0) + item.amount));
  }
  const totals = [...byCurrency.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
  return {
    items,
    totals,
    nextPayment: items[0] ?? null,
    attention: items.filter((i) => i.attention),
  };
}

export interface BuildPaymentAgendaInput {
  now?: Date;
  wallets: Wallet[];
  balances: Map<string, number>;
  transactions: Transaction[];
  installments: Installment[];
  debts: Debt[];
  recurring: Recurring[];
}

/** Compute card statement payments from live balances/ledger, then build the agenda. */
export function buildPaymentAgenda(input: BuildPaymentAgendaInput): AgendaResult {
  const now = input.now ?? new Date();
  const cardPayments = new Map<string, { amount: number; dueDate: string | null }>();
  for (const w of input.wallets) {
    if (w.kind !== "card" || w.id == null) continue;
    const bal = input.balances.get(w.id) ?? 0;
    const owed = bal < 0 ? roundCents(-bal) : 0;
    const statement = statementAmount(w, input.transactions, now);
    const cutMs = w.corteDay != null ? lastCutDate(w.corteDay, now).getTime() : null;
    const paid = cutMs != null ? creditsSinceCut(w.id, input.transactions, cutMs) : 0;
    const payment = cardStatementPayment({
      owed, statement, paidSinceCut: paid, corteDay: w.corteDay, dueDay: w.dueDay, now,
    });
    if (payment.amountDue > 0 && payment.dueDate) {
      cardPayments.set(w.id, { amount: payment.amountDue, dueDate: payment.dueDate });
    }
  }
  return buildAgenda({
    now,
    wallets: input.wallets,
    cardPayments,
    installments: input.installments,
    debts: input.debts,
    recurring: input.recurring,
  });
}

export function escapeICS(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function foldICSLine(line: string): string {
  if (line.length <= 75) return line;
  const parts: string[] = [];
  let rest = line;
  while (rest.length > 75) {
    parts.push(rest.slice(0, 75));
    rest = " " + rest.slice(75);
    if (rest.length > 75) rest = rest.slice(0);
  }
  parts.push(rest);
  return parts.join("\r\n");
}

function icsDate(date: string): string {
  return date.replace(/-/g, "");
}

function nextIcsDate(date: string): string {
  const d = parseDateOnly(date);
  if (!d) return icsDate(date);
  return formatDateOnly(addDays(d, 1)).replace(/-/g, "");
}

function icsStamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

const SOURCE_LABEL: Record<AgendaSource, string> = {
  card: "Card payment",
  installment: "Installment",
  debt: "Debt payment",
  recurring: "Recurring",
};

/** Build an RFC 5545-compatible all-day calendar for agenda items. */
export function buildAgendaICS(items: AgendaItem[], stamp: Date = new Date()): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Blink//Payment Agenda//EN",
    "CALSCALE:GREGORIAN",
  ];
  const dtstamp = icsStamp(stamp);
  for (const item of items) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeICS(`${item.source}:${item.sourceId}:${item.dueDate}@blink`)}`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${icsDate(item.dueDate)}`,
      `DTEND;VALUE=DATE:${nextIcsDate(item.dueDate)}`,
      `SUMMARY:${escapeICS(item.label)}`,
      `DESCRIPTION:${escapeICS(`${SOURCE_LABEL[item.source]} · ${item.amount.toFixed(2)} ${item.currency}`)}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldICSLine).join("\r\n") + "\r\n";
}
