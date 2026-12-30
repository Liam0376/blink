import { db, type Installment } from "./db";
import {
  cashbackCreditTransaction,
  cashbackDestinationWallet,
  computeCashback,
  creditsSinceCut,
  lastCutDate,
  statementAmount,
  statementCycleKey,
} from "./balances";
import { roundCents } from "./format";
import { advanceRecurring, recurringTransactionFields } from "./stats";
import { cashbackCreditKey, recurringTransactionKey, stableId } from "./sync/ids";

export interface EarlyInstallmentPayment {
  amount: number;
  transactionId: string;
  addedToCurrentCycle: boolean;
  nextDate: string | null;
}

function nextOccurrence(inst: Installment): { nextDate: Date; ended: boolean } {
  if (!inst.nextDate || !inst.frequency) throw new Error("This installment has no schedule date.");
  const nextDate = advanceRecurring(new Date(inst.nextDate), inst.frequency, inst.anchorDay);
  let ended = false;
  if (inst.endDate) {
    const end = new Date(inst.endDate.slice(0, 10) + "T23:59:59.999");
    if (!Number.isNaN(end.getTime()) && nextDate.getTime() > end.getTime()) ended = true;
  }
  return { nextDate, ended };
}

/** Post the next occurrence now; add it to the current due only while that statement is still open. */
export async function payInstallmentEarly(
  id: string,
  options?: { now?: Date }
): Promise<EarlyInstallmentPayment> {
  const now = options?.now ?? new Date();
  const initial = await db.installments.get(id);
  if (!initial || initial.kind !== "recurring") {
    throw new Error("Only recurring installment schedules can be paid early.");
  }
  if (initial.active === false) throw new Error("This installment is already completed.");
  if (!initial.nextDate) throw new Error("This installment has no next payment date.");

  // Deterministic ids must be computed before any IndexedDB transaction opens.
  const transactionId = await stableId(recurringTransactionKey(id, initial.nextDate));
  const creditId = await stableId(cashbackCreditKey(transactionId));
  let result: EarlyInstallmentPayment | undefined;

  await db.transaction("rw", [db.transactions, db.installments, db.wallets], async () => {
    const fresh = await db.installments.get(id);
    if (!fresh || fresh.kind !== "recurring") {
      throw new Error("Only recurring installment schedules can be paid early.");
    }
    if (fresh.active === false) throw new Error("This installment is already completed.");
    if (!fresh.nextDate || fresh.nextDate !== initial.nextDate) {
      throw new Error("This installment changed. Try again.");
    }
    const wallet = await db.wallets.get(fresh.walletId);
    if (!wallet || wallet.id == null) throw new Error("This installment's card no longer exists.");

    const amount = roundCents(
      fresh.amount ?? fresh.totalAmount / Math.max(1, fresh.months)
    );
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("This installment amount is invalid.");
    }
    if (await db.transactions.get(transactionId)) {
      throw new Error("This installment occurrence is already logged.");
    }

    const fields = recurringTransactionFields({
      type: "expense",
      amount,
      label: fresh.label,
      categoryId: fresh.categoryId,
    }, wallet);
    const cashbackEarned = computeCashback("expense", amount, wallet);
    const wallets = await db.wallets.toArray();
    const credit = cashbackCreditTransaction(
      cashbackEarned,
      cashbackDestinationWallet(wallet, wallets),
      now.toISOString(),
      transactionId
    );

    // Only an open, unpaid current statement absorbs the early charge. Once
    // the statement is settled, the new expense stays in the next cycle.
    const beforeTransactions = await db.transactions.toArray();
    const currentStatement = statementAmount(wallet, beforeTransactions, now);
    const cycleKey = statementCycleKey(wallet.corteDay, now);
    const cutMs = wallet.corteDay != null ? lastCutDate(wallet.corteDay, now).getTime() : null;
    const paidSinceCut = cutMs != null ? creditsSinceCut(wallet.id, beforeTransactions, cutMs) : 0;
    const currentDue = currentStatement != null ? roundCents(Math.max(0, currentStatement - paidSinceCut)) : 0;

    await db.transactions.add({
      id: transactionId,
      ...fields,
      date: now.toISOString(),
      cashbackEarned,
      createdAt: now.toISOString(),
    });
    if (credit) {
      await db.transactions.add({ ...credit, id: creditId, createdAt: now.toISOString() });
    }

    const { nextDate, ended } = nextOccurrence(fresh);
    await db.installments.update(
      id,
      ended ? { nextDate: nextDate.toISOString(), active: false } : { nextDate: nextDate.toISOString() }
    );

    let addedToCurrentCycle = false;
    if (currentStatement != null && cycleKey != null && currentDue > 0) {
      await db.wallets.update(wallet.id, {
        statementOverride: roundCents(currentStatement + amount),
        statementOverrideCycle: cycleKey,
      });
      addedToCurrentCycle = true;
    }

    result = {
      amount,
      transactionId,
      addedToCurrentCycle,
      nextDate: ended ? null : nextDate.toISOString(),
    };
  });

  return result!;
}
