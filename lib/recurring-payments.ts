import { db, type Currency, type Installment, type Recurring, type TxType, type Wallet } from "./db";
import {
  cashbackCreditTransaction,
  cashbackDestinationWallet,
  computeCashback,
} from "./balances";
import { roundCents } from "./format";
import { recurringFromInstallment } from "./recurring-schedule";
import {
  advanceRecurring,
  advanceRecurringPastNow,
  dateInputFromIso,
  parseDateInput,
  recurringTransactionFields,
} from "./stats";
import { cashbackCreditKey, newId, recurringTransactionKey, stableId } from "./sync/ids";

export const RECURRING_TAG_PRESETS = [
  "Subscription",
  "Membership",
  "Service",
  "Utility",
  "Loan",
  "Other",
] as const;

export const MAX_RECURRING_TAG_LENGTH = 40;

/** Trim + cap a classification tag; empty becomes absent. */
export function normalizeRecurringTag(value: string | undefined | null): string | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_RECURRING_TAG_LENGTH);
}

export type RecurringPaymentSource = "recurring" | "legacy";

/** View model for recurring rows; UI/actions use source "recurring" only. */
export interface RecurringPayment {
  id: string;
  source: RecurringPaymentSource;
  label: string;
  type: TxType;
  amount: number;
  currency: Currency;
  walletId: string;
  toWalletId?: string;
  categoryId?: string;
  frequency: Recurring["frequency"];
  nextDate: string;
  anchorDay?: number;
  endDate?: string;
  active?: boolean;
  tag?: string;
  /** False when a legacy row is missing required recurring schedule fields or currency. */
  valid: boolean;
  raw: Recurring | Installment;
}

const CURRENCY_RE = /^[A-Z]{3}$/;
const FREQUENCIES: ReadonlySet<string> = new Set(["weekly", "monthly", "yearly"]);

function isCurrency(value: unknown): value is string {
  return typeof value === "string" && CURRENCY_RE.test(value);
}

export function recurringPaymentHasValidDates(item: { nextDate?: string; endDate?: string }): boolean {
  if (!item.nextDate || !Number.isFinite(new Date(item.nextDate).getTime())) return false;
  if (item.endDate && item.endDate.trim()) {
    const end = new Date(item.endDate.slice(0, 10) + "T23:59:59.999");
    if (!Number.isFinite(end.getTime())) return false;
  }
  return true;
}

function recurringView(r: Recurring): RecurringPayment {
  const valid =
    typeof r.label === "string" &&
    Number.isFinite(r.amount) &&
    r.amount > 0 &&
    isCurrency(r.currency) &&
    FREQUENCIES.has(r.frequency) &&
    typeof r.nextDate === "string" &&
    r.nextDate.length > 0;
  return {
    id: r.id ?? "",
    source: "recurring",
    label: r.label,
    type: r.type,
    amount: r.amount,
    currency: r.currency,
    walletId: r.walletId,
    ...(r.toWalletId ? { toWalletId: r.toWalletId } : {}),
    ...(r.categoryId ? { categoryId: r.categoryId } : {}),
    frequency: r.frequency,
    nextDate: r.nextDate,
    ...(r.anchorDay != null ? { anchorDay: r.anchorDay } : {}),
    ...(r.endDate ? { endDate: r.endDate } : {}),
    ...(r.active !== undefined ? { active: r.active } : {}),
    ...(r.tag ? { tag: r.tag } : {}),
    valid,
    raw: r,
  };
}

function legacyView(inst: Installment, wallets?: readonly Wallet[]): RecurringPayment {
  const wallet = wallets?.find((w) => w.id === inst.walletId);
  const storedCurrency = isCurrency(inst.currency) ? inst.currency : undefined;
  const currency = storedCurrency ?? (wallet && isCurrency(wallet.currency) ? wallet.currency : "");
  const recurrence = recurringFromInstallment(inst);
  const amount = typeof inst.amount === "number" ? inst.amount : 0;
  const frequency = inst.frequency ?? "monthly";
  const nextDate = typeof inst.nextDate === "string" ? inst.nextDate : "";
  const valid =
    recurrence != null &&
    isCurrency(currency) &&
    Number.isFinite(amount) &&
    amount > 0 &&
    FREQUENCIES.has(frequency) &&
    nextDate.length > 0;
  return {
    id: inst.id ?? "",
    source: "legacy",
    label: inst.label,
    type: "expense",
    amount,
    currency,
    walletId: inst.walletId,
    ...(inst.categoryId ? { categoryId: inst.categoryId } : {}),
    frequency,
    nextDate,
    ...(inst.anchorDay != null ? { anchorDay: inst.anchorDay } : {}),
    ...(inst.endDate ? { endDate: inst.endDate } : {}),
    ...(inst.active !== undefined ? { active: inst.active } : {}),
    ...(inst.tag ? { tag: inst.tag } : {}),
    valid,
    raw: inst,
  };
}

/**
 * Recurring payments view rows from db.recurring only. Legacy recurring-kind
 * installments belong to Installment purchases and are never unioned here.
 * The optional extra arguments are ignored for backward call-site compatibility.
 */
export function collectRecurringPayments(
  recurring: Recurring[],
  _installments?: Installment[],
  _wallets?: readonly Wallet[]
): RecurringPayment[] {
  void _installments;
  void _wallets;
  const seen = new Set<string>();
  const out: RecurringPayment[] = [];
  for (const r of recurring) {
    if (r.id != null && seen.has(r.id)) continue;
    if (r.id != null) seen.add(r.id);
    out.push(recurringView(r));
  }
  return out;
}

/**
 * Legacy recurring-kind installment views for auto-log only. Must never feed
 * Recurring payments UI, summaries, agenda or projections.
 */
export function collectLegacyRecurringPayments(
  installments: Installment[],
  wallets?: readonly Wallet[]
): RecurringPayment[] {
  const seen = new Set<string>();
  const out: RecurringPayment[] = [];
  for (const inst of installments) {
    if (inst.kind !== "recurring") continue;
    if (inst.id != null && seen.has(inst.id)) continue;
    if (inst.id != null) seen.add(inst.id);
    out.push(legacyView(inst, wallets));
  }
  return out;
}

/** Recurring-shaped projection for schedule math, agenda and projections. */
export function toRecurringShape(payment: RecurringPayment): Recurring {
  return {
    id: payment.id,
    type: payment.type,
    label: payment.label,
    amount: payment.amount,
    currency: payment.currency,
    walletId: payment.walletId,
    ...(payment.toWalletId ? { toWalletId: payment.toWalletId } : {}),
    ...(payment.categoryId ? { categoryId: payment.categoryId } : {}),
    nextDate: payment.nextDate,
    frequency: payment.frequency,
    ...(payment.anchorDay != null ? { anchorDay: payment.anchorDay } : {}),
    ...(payment.endDate ? { endDate: payment.endDate } : {}),
    ...(payment.active !== undefined ? { active: payment.active } : {}),
    ...(payment.tag ? { tag: payment.tag } : {}),
  };
}

export function canLogRecurringPayment(payment: RecurringPayment): boolean {
  return (
    payment.id !== "" &&
    payment.valid &&
    payment.active !== false &&
    recurringPaymentHasValidDates(payment) &&
    Number.isFinite(payment.amount) &&
    payment.amount > 0
  );
}

export interface SaveRecurringPaymentInput {
  label: string;
  type: TxType;
  amount: number;
  currency: Currency;
  walletId: string;
  toWalletId?: string;
  categoryId?: string;
  frequency: Recurring["frequency"];
  /** ISO datetime or YYYY-MM-DD local date input. */
  nextDate: string;
  endDate?: string;
  tag?: string;
}

function normalizeNextDate(value: string): { iso: string; anchorDay: number } | null {
  if (!value) return null;
  const dateOnly = parseDateInput(value);
  if (dateOnly) return { iso: dateOnly.toISOString(), anchorDay: dateOnly.getDate() };
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return null;
  return { iso: value, anchorDay: d.getDate() };
}

function normalizeEndDate(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return undefined;
  if (!parseDateInput(trimmed)) throw new Error("Pick a valid end date.");
  return trimmed;
}

function validateCommon(input: SaveRecurringPaymentInput): {
  label: string;
  amount: number;
  tag?: string;
  endDate?: string;
  nextDate: { iso: string; anchorDay: number };
  categoryId?: string;
  toWalletId?: string;
} {
  const label = input.label.trim().slice(0, 40);
  if (!label) throw new Error("Name and amount are missing.");
  if (!Number.isFinite(input.amount) || input.amount <= 0 || roundCents(input.amount) <= 0) {
    throw new Error("Name and amount are missing.");
  }
  if (input.type !== "expense" && input.type !== "income" && input.type !== "transfer") {
    throw new Error("Pick a valid type.");
  }
  if (!FREQUENCIES.has(input.frequency)) throw new Error("Pick a valid frequency.");
  if (!isCurrency(input.currency)) throw new Error("Pick the card or account.");
  if (!input.walletId) throw new Error("Pick the card or account.");
  const nextDate = normalizeNextDate(input.nextDate);
  if (!nextDate) throw new Error("Pick a valid start date.");
  const endDate = normalizeEndDate(input.endDate);
  if (endDate && input.endDate && endDate < dateInputFromIso(nextDate.iso)) {
    throw new Error("The end date can't be before the start date.");
  }
  const transfer = input.type === "transfer";
  return {
    label,
    amount: roundCents(input.amount),
    tag: normalizeRecurringTag(input.tag),
    endDate,
    nextDate,
    categoryId: transfer ? undefined : (input.categoryId?.trim() || undefined),
    toWalletId: transfer ? input.toWalletId : undefined,
  };
}

/** Create a new recurring payment in db.recurring only. */
export async function saveRecurringPayment(input: SaveRecurringPaymentInput): Promise<Recurring> {
  const common = validateCommon(input);
  const saved: Recurring = {
    id: newId(),
    label: common.label,
    type: input.type,
    amount: common.amount,
    currency: input.currency,
    walletId: input.walletId,
    ...(common.toWalletId ? { toWalletId: common.toWalletId } : {}),
    ...(common.categoryId ? { categoryId: common.categoryId } : {}),
    nextDate: common.nextDate.iso,
    frequency: input.frequency,
    active: true,
    anchorDay: common.nextDate.anchorDay,
    ...(common.endDate ? { endDate: common.endDate } : {}),
    ...(common.tag ? { tag: common.tag } : {}),
  };
  await db.recurring.add(saved);
  return saved;
}

/** Edit a recurring payment in place in db.recurring only. */
export async function updateRecurringPayment(
  payment: RecurringPayment,
  input: SaveRecurringPaymentInput
): Promise<Recurring> {
  if (payment.source !== "recurring") {
    throw new Error("Legacy recurring installments are managed from Installment purchases.");
  }
  const common = validateCommon(input);
  let saved!: Recurring;
  await db.transaction("rw", [db.recurring], async () => {
    const existing = await db.recurring.get(payment.id);
    if (!existing) throw new Error("Recurring payment not found.");
    const dateChanged =
      !existing.nextDate ||
      !Number.isFinite(new Date(existing.nextDate).getTime()) ||
      dateInputFromIso(existing.nextDate) !== dateInputFromIso(common.nextDate.iso);
    const patch: Partial<Recurring> = {
      label: common.label,
      type: input.type,
      amount: common.amount,
      currency: input.currency,
      walletId: input.walletId,
      toWalletId: common.toWalletId,
      categoryId: common.categoryId,
      frequency: input.frequency,
      endDate: common.endDate,
      tag: common.tag,
      ...(dateChanged
        ? { nextDate: common.nextDate.iso, anchorDay: common.nextDate.anchorDay }
        : {}),
    };
    await db.recurring.update(payment.id, patch);
    saved = { ...existing, ...patch };
    if (saved.toWalletId === undefined) delete saved.toWalletId;
    if (saved.categoryId === undefined) delete saved.categoryId;
    if (saved.endDate === undefined) delete saved.endDate;
    if (saved.tag === undefined) delete saved.tag;
  });
  return saved;
}

/** Delete only the recurring record; ledger and installments untouched. */
export async function deleteRecurringPayment(
  payment: Pick<RecurringPayment, "id" | "source">
): Promise<void> {
  if (!payment.id) return;
  if (payment.source !== "recurring") {
    throw new Error("Legacy recurring installments are deleted from Installment purchases.");
  }
  await db.recurring.delete(payment.id);
}

export interface LogRecurringResult {
  posted: boolean;
  amount: number;
  transactionId: string | null;
  nextDate: string | null;
  addedToCurrentCycle: boolean;
  ended?: boolean;
}

/** Log the next occurrence now for a recurring collection row only. */
export async function logRecurringPayment(
  payment: RecurringPayment,
  options?: { now?: Date; wallets?: Wallet[] }
): Promise<LogRecurringResult> {
  if (payment.source !== "recurring") {
    throw new Error("Legacy recurring installments are paid from Installment purchases.");
  }
  if (payment.active === false) throw new Error("This recurring payment is not active.");
  if (!payment.valid) throw new Error("This payment's schedule is invalid. Edit it first.");
  if (!recurringPaymentHasValidDates(payment)) {
    throw new Error("This item's next date can't be read. Edit it and set a new date.");
  }

  const now = options?.now ?? new Date();
  const wallets = options?.wallets ?? (await db.wallets.toArray());
  const r = toRecurringShape(payment);
  const w = wallets.find((x) => x.id === r.walletId);
  if (!w) {
    throw new Error("This recurring item's account no longer exists. Delete it and create it again.");
  }
  const dest = r.type === "transfer" ? wallets.find((x) => x.id === r.toWalletId) : undefined;
  if (r.type === "transfer" && (!dest || dest.id === w.id || dest.currency !== w.currency)) {
    throw new Error("This recurring transfer's destination account is missing or doesn't match. Edit it and pick another account.");
  }
  if (!Number.isFinite(r.amount) || r.amount <= 0) throw new Error("This recurring item's amount is invalid.");

  // Dead-on-arrival guard: due occurrence already past endDate deactivates
  // without posting a phantom transaction.
  if (typeof r.endDate === "string" && r.endDate) {
    const end = new Date(r.endDate.slice(0, 10) + "T23:59:59.999");
    if (!Number.isNaN(end.getTime()) && new Date(r.nextDate).getTime() > end.getTime()) {
      await db.recurring.update(payment.id, { active: false });
      return {
        posted: false,
        amount: r.amount,
        transactionId: null,
        nextDate: null,
        addedToCurrentCycle: false,
        ended: true,
      };
    }
  }

  const nowIso = now.toISOString();
  const fields = recurringTransactionFields(r, w);
  const cashbackEarned = computeCashback(fields.type, fields.amount, w);
  // Compute every deterministic id before opening the transaction;
  // awaiting a non-IndexedDB promise inside lets it auto-commit.
  const txId = await stableId(recurringTransactionKey(payment.id, r.nextDate));
  const credit = cashbackCreditTransaction(
    cashbackEarned,
    cashbackDestinationWallet(w, wallets),
    nowIso,
    txId
  );
  const creditId = credit ? await stableId(cashbackCreditKey(txId)) : undefined;
  let posted = false;
  let nextDateIso: string | null = null;
  let ended = false;
  await db.transaction("rw", [db.transactions, db.recurring], async () => {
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
    if (credit && creditId) {
      if (!(await db.transactions.get(creditId))) {
        await db.transactions.add({ ...credit, id: creditId, createdAt: nowIso });
      }
    }
    // Logging an occurrence by hand always advances at least one period —
    // even when the stored next date is still in the future — then catches up
    // any missed periods so nextDate never stays in the past.
    const advanced = advanceRecurring(new Date(r.nextDate), r.frequency, r.anchorDay);
    const next = advanceRecurringPastNow(advanced, r.frequency, r.anchorDay, now, r.endDate);
    nextDateIso = next.ended ? null : next.nextDate.toISOString();
    ended = next.ended;
    await db.recurring.update(
      payment.id,
      next.ended ? { nextDate: next.nextDate.toISOString(), active: false } : { nextDate: next.nextDate.toISOString() }
    );
  });
  return {
    posted,
    amount: roundCents(r.amount),
    transactionId: txId,
    nextDate: nextDateIso,
    addedToCurrentCycle: false,
    ended,
  };
}
