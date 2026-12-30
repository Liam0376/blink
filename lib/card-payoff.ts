import { lastCutDate } from "./balances";
import { roundCents } from "./format";
import { formatDateOnly, parseDateOnly } from "./installments";

export interface CardStatementPaymentInput {
  owed: number;
  statement?: number | null;
  paidSinceCut?: number;
  corteDay?: number;
  dueDay?: number;
  now?: Date;
}

export interface CardStatementPayment {
  amountDue: number;
  statementTotal: number;
  paidSinceCut: number;
  hasStatement: boolean;
  settled: boolean;
  dueDate: string | null;
  overdue: boolean;
}

function validDay(day: number | undefined): day is number {
  return typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 31;
}

function localDayStart(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Due date for the statement cut by the most recent cut day. */
export function statementDueDate(
  corteDay: number | undefined,
  dueDay: number | undefined,
  now: Date = new Date()
): string | null {
  if (!validDay(corteDay) || !validDay(dueDay)) return null;
  const cut = lastCutDate(corteDay, now);
  const year = cut.getFullYear();
  const month = cut.getMonth();
  const sameMonth = new Date(year, month, Math.min(dueDay, new Date(year, month + 1, 0).getDate()));
  if (sameMonth >= cut) return formatDateOnly(sameMonth);
  const nextMonthLast = new Date(year, month + 2, 0).getDate();
  return formatDateOnly(new Date(year, month + 1, Math.min(dueDay, nextMonthLast)));
}

/** Amount to pay before the statement due date, plus due-date context. */
export function cardStatementPayment(input: CardStatementPaymentInput): CardStatementPayment {
  const now = input.now ?? new Date();
  const owed = Number.isFinite(input.owed) && input.owed > 0 ? Math.round(input.owed * 100) : 0;
  const hasStatement = input.statement != null && Number.isFinite(input.statement) && input.statement >= 0;
  const statementCents = hasStatement ? Math.round(input.statement! * 100) : owed;
  const paidCents = input.paidSinceCut != null && Number.isFinite(input.paidSinceCut) && input.paidSinceCut > 0
    ? Math.round(input.paidSinceCut * 100)
    : 0;
  const remainingCents = hasStatement ? Math.max(0, statementCents - paidCents) : owed;
  const amountDueCents = Math.min(owed, remainingCents);
  const dueDate = hasStatement ? statementDueDate(input.corteDay, input.dueDay, now) : null;
  const dueParsed = dueDate ? parseDateOnly(dueDate) : null;
  const overdue = Boolean(dueParsed && amountDueCents > 0 && dueParsed.getTime() < localDayStart(now));
  return {
    amountDue: roundCents(amountDueCents / 100),
    statementTotal: roundCents((hasStatement ? statementCents : owed) / 100),
    paidSinceCut: roundCents(paidCents / 100),
    hasStatement,
    settled: amountDueCents <= 0,
    dueDate,
    overdue,
  };
}
