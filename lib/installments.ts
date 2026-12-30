import { db, type Installment, type Transaction, type Wallet } from "./db";
import { roundCents } from "./format";
import { remainingRecurringDates } from "./recurring-schedule";
import { newId } from "./sync/ids";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse a YYYY-MM-DD date as local midnight, rejecting impossible dates. */
export function parseDateOnly(value: string): Date | null {
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(year, month, day);
  if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) return null;
  return d;
}

export function formatDateOnly(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function localDayStart(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function scheduledDate(first: Date, offset: number): Date {
  const monthIndex = first.getMonth() + offset;
  const year = first.getFullYear() + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const last = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(first.getDate(), last));
}

export interface InstallmentSchedule {
  monthlyAmount: number;
  finalPaymentAmount: number;
  paidCount: number;
  remainingCount: number;
  remainingTotal: number;
  nextPaymentDate: string | null;
  nextPaymentAmount: number | null;
  payoffDate: string;
}

/** Derive every displayed installment value from stored inputs and local today. */
export function installmentSchedule(
  installment: Installment,
  now: Date = new Date()
): InstallmentSchedule {
  const first = parseDateOnly(installment.firstPaymentDate) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (installment.kind === "recurring") {
    const months = Math.max(1, Math.min(360, Math.trunc(installment.months) || 1));
    const rawAmount = installment.amount ?? installment.totalAmount / months;
    const amountCents = Number.isFinite(rawAmount) ? Math.max(0, Math.round(rawAmount * 100)) : 0;
    const remaining = installment.nextDate && installment.frequency && installment.endDate
      ? remainingRecurringDates({
          nextDate: installment.nextDate,
          frequency: installment.frequency,
          anchorDay: installment.anchorDay,
          endDate: installment.endDate,
          active: installment.active,
        })
      : null;
    const dates = remaining?.dates ?? [];
    const remainingCount = dates.length;
    const paidCount = Math.min(months, Math.max(0, months - remainingCount));
    const payoff = scheduledDate(first, Math.max(0, months - 1));
    return {
      monthlyAmount: amountCents / 100,
      finalPaymentAmount: amountCents / 100,
      paidCount,
      remainingCount,
      remainingTotal: roundCents((amountCents * remainingCount) / 100),
      nextPaymentDate: dates[0] ?? null,
      nextPaymentAmount: remainingCount > 0 ? amountCents / 100 : null,
      payoffDate: formatDateOnly(payoff),
    };
  }
  const months = Math.max(1, Math.min(360, Math.trunc(installment.months) || 1));
  const totalCents = Math.max(0, Math.round((Number.isFinite(installment.totalAmount) ? installment.totalAmount : 0) * 100));
  let monthlyCents = Math.round(totalCents / months);
  let finalCents = totalCents - monthlyCents * (months - 1);
  if (months > 1 && finalCents <= 0) {
    monthlyCents = Math.max(0, Math.floor(totalCents / months));
    finalCents = totalCents - monthlyCents * (months - 1);
  }
  const amounts = Array.from({ length: months }, (_, i) => (i === months - 1 ? finalCents : monthlyCents));

  const today = localDayStart(now);
  let paidCount = 0;
  while (paidCount < months && localDayStart(scheduledDate(first, paidCount)) < today) paidCount++;
  const remainingCount = months - paidCount;
  const remainingCents = amounts.slice(paidCount).reduce((a, b) => a + b, 0);
  const payoff = scheduledDate(first, months - 1);
  return {
    monthlyAmount: monthlyCents / 100,
    finalPaymentAmount: finalCents / 100,
    paidCount,
    remainingCount,
    remainingTotal: remainingCents / 100,
    nextPaymentDate: paidCount < months ? formatDateOnly(scheduledDate(first, paidCount)) : null,
    nextPaymentAmount: paidCount < months ? amounts[paidCount] / 100 : null,
    payoffDate: formatDateOnly(payoff),
  };
}

export interface InstallmentSummary {
  activeCount: number;
  monthlyTotal: number;
  remainingTotal: number;
  payoffDate: string | null;
}

export function summarizeInstallments(
  installments: Installment[],
  now: Date = new Date()
): InstallmentSummary {
  let activeCount = 0;
  let monthlyCents = 0;
  let remainingCents = 0;
  let payoffDate: string | null = null;
  for (const inst of installments) {
    const s = installmentSchedule(inst, now);
    if (s.remainingCount <= 0) continue;
    activeCount++;
    monthlyCents += Math.round(s.monthlyAmount * 100);
    remainingCents += Math.round(s.remainingTotal * 100);
    if (payoffDate == null || s.payoffDate > payoffDate) payoffDate = s.payoffDate;
  }
  return {
    activeCount,
    monthlyTotal: roundCents(monthlyCents / 100),
    remainingTotal: roundCents(remainingCents / 100),
    payoffDate,
  };
}

export interface InstallmentInput {
  label: string;
  walletId: string;
  totalAmount: number;
  months: number;
  firstPaymentDate: string;
  categoryId?: string;
}

export function validateInstallmentInput(input: InstallmentInput): string | null {
  if (!input.label.trim()) return "Enter a name for the purchase.";
  if (!input.walletId) return "Pick a credit card.";
  if (!Number.isFinite(input.totalAmount) || input.totalAmount <= 0) return "Enter a total amount greater than 0.";
  if (roundCents(input.totalAmount) <= 0) return "Amounts under a cent can't be tracked.";
  if (!Number.isInteger(input.months) || input.months < 1 || input.months > 360) return "Months must be a whole number from 1 to 360.";
  if (!parseDateOnly(input.firstPaymentDate)) return "Pick a valid first payment date.";
  return null;
}

function categoryOrUndefined(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

/** Create an installment and, when requested, its one linked purchase expense. */
export async function createInstallment(
  input: InstallmentInput & { postPurchase?: boolean }
): Promise<Installment> {
  const error = validateInstallmentInput(input);
  if (error) throw new Error(error);
  const label = input.label.trim().slice(0, 60);
  const categoryId = categoryOrUndefined(input.categoryId);
  const totalAmount = roundCents(input.totalAmount);
  const nowIso = new Date().toISOString();
  let saved!: Installment;

  await db.transaction("rw", [db.wallets, db.categories, db.transactions, db.installments], async () => {
    const wallet = await db.wallets.get(input.walletId);
    if (!wallet || wallet.kind !== "card") throw new Error("Pick an existing credit card.");
    if (categoryId && !(await db.categories.get(categoryId))) throw new Error("Pick an existing category.");

    let purchaseTransactionId: string | undefined;
    if (input.postPurchase !== false) {
      const tx: Transaction = {
        id: newId(),
        type: "expense",
        amount: totalAmount,
        currency: wallet.currency,
        walletId: wallet.id!,
        ...(categoryId ? { categoryId } : {}),
        note: `Installment: ${label}`,
        date: nowIso,
        createdAt: nowIso,
      };
      await db.transactions.add(tx);
      purchaseTransactionId = tx.id;
    }

    saved = {
      id: newId(),
      label,
      walletId: wallet.id!,
      totalAmount,
      months: input.months,
      firstPaymentDate: input.firstPaymentDate,
      ...(categoryId ? { categoryId } : {}),
      ...(purchaseTransactionId ? { purchaseTransactionId } : {}),
      createdAt: nowIso,
    };
    await db.installments.add(saved);
  });
  return saved;
}

/** Edit schedule metadata without creating or deleting ledger transactions. */
export async function updateInstallment(id: string, input: InstallmentInput): Promise<Installment> {
  const error = validateInstallmentInput(input);
  if (error) throw new Error(error);
  const label = input.label.trim().slice(0, 60);
  const categoryId = categoryOrUndefined(input.categoryId);
  const totalAmount = roundCents(input.totalAmount);
  let saved!: Installment;
  await db.transaction("rw", [db.wallets, db.categories, db.installments], async () => {
    const existing = await db.installments.get(id);
    if (!existing) throw new Error("Installment not found.");
    if (existing.kind === "recurring") throw new Error("Migrated recurring schedules cannot be edited here.");
    const wallet = await db.wallets.get(input.walletId);
    if (!wallet || wallet.kind !== "card") throw new Error("Pick an existing credit card.");
    if (categoryId && !(await db.categories.get(categoryId))) throw new Error("Pick an existing category.");
    const patch = {
      label,
      walletId: wallet.id!,
      totalAmount,
      months: input.months,
      firstPaymentDate: input.firstPaymentDate,
      categoryId,
    };
    await db.installments.update(id, patch);
    saved = { ...existing, ...patch };
    if (!categoryId) delete saved.categoryId;
  });
  return saved;
}

export function cardInstallmentTotals(
  installments: Installment[],
  walletId: string,
  now: Date = new Date()
): { remainingTotal: number; currentMonthly: number } {
  let remainingCents = 0;
  let monthlyCents = 0;
  for (const inst of installments) {
    if (inst.walletId !== walletId) continue;
    const schedule = installmentSchedule(inst, now);
    if (schedule.remainingCount <= 0) continue;
    remainingCents += Math.round(schedule.remainingTotal * 100);
    monthlyCents += Math.round(schedule.monthlyAmount * 100);
  }
  return {
    remainingTotal: roundCents(remainingCents / 100),
    currentMonthly: roundCents(monthlyCents / 100),
  };
}

export function installmentCard(wallets: Wallet[], walletId: string): Wallet | undefined {
  return wallets.find((w) => w.id === walletId);
}
