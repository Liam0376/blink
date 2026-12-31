"use client";

import { memo, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import NextImage from "next/image";
import { Plus, Trash2, Archive, Pencil, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { db, moveWalletOrder, type Budget, type Category, type Currency, type Debt, type GoalContribution, type Installment, type Recurring, type SavingsGoal, type Transaction, type Wallet } from "@/lib/db";
import { CURRENCIES, MAX_CASHBACK_PCT, MAX_ROI_PCT, currencyOptionsFor, daysSince, exportJSON, fmtMoney, importJSON, parseBackup, parsePercentInput, parseTransactionsCSV, prettyDay, roundCents, sanitizeAmountInput, transactionsToCSV } from "@/lib/format";
import { auditBooks, type AuditIssue } from "@/lib/audit";
import { applyStatementDueChange, cardOpeningBalanceForOwed, cashbackDestinationWallet, computeBalances, creditsSinceCut, dueAfterDebtIncrease, isStatementOverrideActive, lastCutDate, nextCyclePreview, statementAmount, statementCycleKey } from "@/lib/balances";
import { browserKV } from "@/lib/shortcut";
import { assignColor } from "@/lib/palette";
import { dateInputFromIso, parseDateInput } from "@/lib/stats";
import { newId, stableId } from "@/lib/sync/ids";
import { CategoryIcon } from "@/components/Icons";
import ReceiptViewer from "@/components/ReceiptViewer";
import { cardStatementPayment } from "@/lib/card-payoff";
import { addGoalContribution, createSavingsGoal, deleteGoalContribution, deleteSavingsGoal, goalProgress, updateSavingsGoal, validateContributionInput, validateSavingsGoalInput } from "@/lib/goals";
import { createInstallment, formatDateOnly, installmentCard, installmentSchedule, parseDateOnly, summarizeInstallments, updateInstallment, validateInstallmentInput } from "@/lib/installments";
import { payInstallmentEarly } from "@/lib/installment-early-pay";
import { monthlyEquivalent, recurringMonthlyTotals } from "@/lib/monthly-commitments";
import { MAX_ENCRYPTED_BACKUP_FILE_BYTES, MIN_ENCRYPTED_BACKUP_PASSPHRASE, decryptBackup, encryptBackup, isEncryptedBackupFile } from "@/lib/encrypted-backup";
import {
  canLogRecurringPayment,
  deleteRecurringPayment,
  logRecurringPayment,
  normalizeRecurringTag,
  RECURRING_TAG_PRESETS,
  saveRecurringPayment,
  updateRecurringPayment,
  type RecurringPayment,
} from "@/lib/recurring-payments";

/** Reusable disclosure wrapper: tappable header row + collapsible body
 *  (button with aria-expanded/aria-controls, body with matching id). */
export function CollapsibleSection({
  id,
  title,
  summary,
  expanded,
  onToggle,
  children,
}: {
  id: string;
  title: ReactNode;
  summary?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div>
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        className="w-full flex items-center justify-between gap-3 py-4 min-h-[52px] text-left press"
      >
        <span className="min-w-0 flex-1 flex flex-col">
          <span className="font-medium text-[15px]">{title}</span>
          {!expanded && summary != null && (
            <span className="hidden lg:block truncate text-xs font-normal" style={{ color: "var(--muted)" }}>
              {summary}
            </span>
          )}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className={`shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
          style={{ color: "var(--muted)" }}
        />
      </button>
      {expanded && <div id={id} className="animate-slide-up pb-4">{children}</div>}
    </div>
  );
}

export const TransactionList = memo(function TransactionList({
  txs,
  wallets,
  categories,
  onEdit,
}: {
  txs: { id?: string; type: string; amount: number; currency: Currency; walletId: string; toWalletId?: string; categoryId?: string; note?: string; date: string; image?: string; cashbackEarned?: number; createdAt: string }[];
  wallets: Wallet[];
  categories: Category[];
  onEdit?: (tx: { id?: string; type: string; amount: number; currency: Currency; walletId: string; toWalletId?: string; categoryId?: string; note?: string; date: string; image?: string; cashbackEarned?: number; createdAt: string }) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ src: string; label: string } | null>(null);
  // One clock read for the whole list. Calling Date.now() per row is impure
  // during render, and rows disagreeing about "now" would be worse.
  const [nowMs] = useState(() => Date.now());
  const wById = new Map(wallets.map((w) => [w.id, w]));
  const cById = new Map(categories.map((c) => [c.id, c]));
  if (txs.length === 0)
    return <p className="text-sm text-center py-8" style={{ color: "var(--muted)" }}>No transactions yet. Tap + to log your first in 3 seconds.</p>;
  return (
    <>
    {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold px-4 py-2">{error}</p>}
    <ul className="animate-slide-up">
      {txs.map((t) => {
        const w = wById.get(t.walletId);
        const c = t.categoryId != null ? cById.get(t.categoryId) : undefined;
        const sign = t.type === "expense" ? "-" : t.type === "income" ? "+" : "⇄";
        const isTransfer = t.type === "transfer";
        const primaryLabel = isTransfer
          ? `Transfer ${w?.name ?? "(deleted account)"} → ${wById.get(t.toWalletId ?? "")?.name ?? "(deleted account)"}`
          : (t.note || c?.name || (t.type === "income" ? "Income" : "Expense"));
        const secondaryParts = [
          !isTransfer && t.note && c?.name ? c.name : null,
          `${w?.name ?? "(deleted account)"}${w?.last4 ? ` •${w.last4}` : ""}`,
          new Date(t.date).toLocaleString("en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
        ].filter(Boolean).join(" · ");
        // Dated ahead of today: it is in the ledger but deliberately kept out
        // of the balance, so say so rather than let it look like a bug.
        const isFuture = new Date(t.date).getTime() > nowMs;
        const receiptSrc = t.image;
        return (
          <li key={t.id} className="tx-row relative" onClick={() => onEdit?.(t)} style={onEdit ? { cursor: "pointer" } : undefined}>
            {onEdit && (
              <button
                type="button"
                className="absolute inset-0 z-0 rounded-none bg-transparent p-0"
                aria-label={`Edit ${primaryLabel} ${fmtMoney(t.amount, t.currency)}`}
                onClick={(e) => { e.stopPropagation(); onEdit(t); }}
              />
            )}
            <span className="icon-bubble relative z-10 pointer-events-none" aria-hidden>
              <CategoryIcon icon={isTransfer ? "⇄" : c?.icon} name={isTransfer ? "Transfer" : (c?.name ?? primaryLabel)} size={18} />
            </span>
            <div className="flex-1 min-w-0 stack-gap relative z-10 pointer-events-none">
              <p className="text-sm font-medium truncate">
                {primaryLabel}
                {isFuture && (
                  <span className="ml-1.5 text-[10px] font-semibold" style={{ color: "var(--warning)" }} title="Dated in the future — not counted in the balance yet">
                    Scheduled
                  </span>
                )}
              </p>
              <p className="text-xs truncate" style={{ color: "var(--muted)" }}>
                {secondaryParts}
              </p>
            </div>
            {receiptSrc && (
              <button
                type="button"
                className="relative z-10 shrink-0 rounded-xl overflow-hidden press"
                style={{ width: 44, height: 44, border: "1px solid var(--card-border)", background: "var(--surface)" }}
                aria-label={`View receipt for ${primaryLabel}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setReceipt({ src: receiptSrc, label: `${primaryLabel} · ${fmtMoney(t.amount, t.currency)}` });
                }}
              >
                <NextImage src={receiptSrc} alt="" width={44} height={44} unoptimized className="w-11 h-11 object-cover" />
              </button>
            )}
            <div className="text-right shrink-0 relative z-10">
              <p className="text-[14.5px] font-semibold tabular whitespace-nowrap" style={{ color: t.type === "income" ? "var(--positive)" : "var(--foreground)" }}>
                {sign}{fmtMoney(t.amount, t.currency)}
              </p>
              <button
                className="text-[11px] min-h-[44px] min-w-[44px] px-1 inline-flex items-center justify-center"
                style={{ color: "var(--muted)" }}
                aria-label={`Delete: ${primaryLabel} ${fmtMoney(t.amount, t.currency)}`}
                onClick={async (e) => {
                  e.stopPropagation();
                  if (t.id != null && confirm("Delete this transaction? This can't be undone.")) {
                    try {
                      await db.transactions.delete(t.id);
                      setError(null);
                    } catch {
                      setError("Couldn't delete. Close and reopen the app, then try again.");
                    }
                  }
                }}
              >
                Delete
              </button>
            </div>
          </li>
        );
      })}
    </ul>
    {receipt && <ReceiptViewer src={receipt.src} label={receipt.label} onClose={() => setReceipt(null)} />}
    </>
  );
});

type CardCycleOutcome = { owed: number; due: number; nextCycle: number };
interface CardEditPlan {
  applicable: boolean;
  dueDisabled: boolean;
  dueError: string | null;
  enteredDue: number | undefined;
  needsChoice: boolean;
  debtIncrease: number;
  dueGap: number;
  outcomes: { this: CardCycleOutcome; next: CardCycleOutcome } | null;
  finalOwed: number;
  finalDue: number;
  nextCycle: number;
  blockedReason: string | null;
  overrideMode: "keep" | "clear" | "set";
  overrideValue: number | undefined;
  cycleKey: string | undefined;
  openingUntouched: boolean;
  newOpeningBalance: number;
  oldOwed: number;
}

export function WalletManager({ wallets, balances, transactions }: { wallets: Wallet[]; balances?: Map<string, number>; transactions?: Transaction[] }) {
  const [reordering, setReordering] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Wallet["kind"]>("cash");
  const [last4, setLast4] = useState("");
  const [currencySel, setCurrencySel] = useState<string>("MXN");
  const [customCurrency, setCustomCurrency] = useState("");
  const [opening, setOpening] = useState("");
  const [initialOpening, setInitialOpening] = useState("");
  const [statementDue, setStatementDue] = useState("");
  const [initialDue, setInitialDue] = useState("");
  const [cycleChoice, setCycleChoice] = useState<"this" | "next" | null>(null);
  const [hasRoi, setHasRoi] = useState(false);
  const [roiPct, setRoiPct] = useState("");
  const [hasDueDay, setHasDueDay] = useState(false);
  const [dueDay, setDueDay] = useState("");
  const [hasCorte, setHasCorte] = useState(false);
  const [corteDay, setCorteDay] = useState("");
  const [hasCashback, setHasCashback] = useState(false);
  const [cashbackPctStr, setCashbackPctStr] = useState("");
  const [cashbackOpeningStr, setCashbackOpeningStr] = useState("");
  const [editing, setEditing] = useState<Wallet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  function resetForm() {
    setName(""); setKind("cash"); setLast4(""); setOpening(""); setInitialOpening(""); setStatementDue(""); setInitialDue(""); setCycleChoice(null); setCurrencySel("MXN"); setCustomCurrency("");
    setHasRoi(false); setRoiPct(""); setHasDueDay(false); setDueDay(""); setHasCorte(false); setCorteDay(""); setHasCashback(false); setCashbackPctStr(""); setCashbackOpeningStr("");
  }

  function startEdit(w: Wallet) {
    setError(null);
    setEditing(w);
    setName(w.name);
    setKind(w.kind);
    setLast4(w.last4 ?? "");
    setCurrencySel(w.currency);
    setCustomCurrency("");
    // Editing a card pre-fills the amount currently owed from its live
    // balance, not the original opening debt entered when it was created.
    const currentBalance = balances?.get(w.id!) ?? w.openingBalance ?? 0;
    const openingValue = String(w.kind === "card" ? Math.max(0, -currentBalance) : (w.openingBalance ?? 0));
    setOpening(openingValue);
    setInitialOpening(openingValue);
    const effectiveDue = w.kind === "card" ? statementAmount(w, transactions ?? [], new Date()) : undefined;
    const dueValue = effectiveDue != null ? String(roundCents(effectiveDue)) : "";
    setStatementDue(dueValue);
    setInitialDue(dueValue);
    setCycleChoice(null);
    setHasRoi(!!w.roiAnnualPct);
    setRoiPct(w.roiAnnualPct ? String(w.roiAnnualPct) : "");
    setHasDueDay(!!w.dueDay);
    setDueDay(w.dueDay ? String(w.dueDay) : "");
    setHasCorte(!!w.corteDay);
    setCorteDay(w.corteDay ? String(w.corteDay) : "");
    setHasCashback(!!w.cashbackPct);
    setCashbackPctStr(w.cashbackPct ? String(w.cashbackPct) : "");
    setCashbackOpeningStr(w.cashbackOpening ? String(w.cashbackOpening) : "");
    setShowForm(false);
  }

  function startAdd() {
    resetForm();
    setEditing(null);
    setError(null);
    setShowForm(true);
  }

  function getCardPlan(): CardEditPlan {
    const txs = transactions ?? [];
    const now = new Date();
    const corteNum = kind === "card" && hasCorte && Number(corteDay) >= 1 && Number(corteDay) <= 31 ? Number(corteDay) : undefined;
    const dueDisabled = kind !== "card" || corteNum == null;
    const dueStr = statementDue;
    const dueTrim = dueStr.trim();
    const dueEmpty = dueTrim === "";
    const dueRaw = dueEmpty ? NaN : Number(sanitizeAmountInput(dueStr));
    const initDueTrim = initialDue.trim();
    const initDueRaw = initDueTrim === "" ? NaN : Number(sanitizeAmountInput(initialDue));
    const dueInvalid = !dueDisabled && !dueEmpty && (!Number.isFinite(dueRaw) || dueRaw < 0);
    const dueUntouched =
      dueStr === initialDue ||
      (!dueEmpty &&
        initDueTrim !== "" &&
        Number.isFinite(dueRaw) &&
        Number.isFinite(initDueRaw) &&
        roundCents(dueRaw) === roundCents(initDueRaw));
    const dueMode: "unchanged" | "cleared" | "set" = dueUntouched ? "unchanged" : dueEmpty ? "cleared" : "set";
    const enteredDue = dueMode === "set" && Number.isFinite(dueRaw) && dueRaw >= 0 ? roundCents(dueRaw) : undefined;

    const emptyPlan = (over: Partial<CardEditPlan> = {}): CardEditPlan => ({
      applicable: false,
      dueDisabled,
      dueError: dueDisabled ? null : dueInvalid ? "Enter a valid current payment due (0 or more)." : null,
      enteredDue,
      needsChoice: false,
      debtIncrease: 0,
      dueGap: 0,
      outcomes: null,
      finalOwed: 0,
      finalDue: 0,
      nextCycle: 0,
      blockedReason: null,
      overrideMode: "keep",
      overrideValue: undefined,
      cycleKey: undefined,
      openingUntouched: false,
      newOpeningBalance: 0,
      oldOwed: 0,
      ...over,
    });

    if (!editing?.id || editing.kind !== "card" || kind !== "card" || corteNum == null) {
      if (kind === "card" && corteNum != null && enteredDue != null) {
        const openingNum = Number(opening);
        const newOwed = Math.max(0, roundCents(Number.isFinite(openingNum) ? openingNum : 0));
        if (enteredDue > newOwed) {
          return emptyPlan({ dueError: "Current payment due can't be more than the amount owed." });
        }
      }
      return emptyPlan({ cycleKey: corteNum != null ? statementCycleKey(corteNum, now) : undefined });
    }

    const card = editing;
    const currentBalance = balances?.get(card.id!) ?? card.openingBalance ?? 0;
    const oldOpening = card.openingBalance ?? 0;
    const oldOwed = Math.max(0, roundCents(-currentBalance));
    const openingNum = Number(opening);
    const nextOwedInput = Math.max(0, roundCents(Number.isFinite(openingNum) ? openingNum : 0));
    const initOpeningNum = Number(initialOpening);
    const openingUntouched =
      opening === initialOpening ||
      (Number.isFinite(openingNum) && Number.isFinite(initOpeningNum) && openingNum === initOpeningNum);
    const openingBalanceFor = (owed: number) => cardOpeningBalanceForOwed(currentBalance, oldOpening, owed);
    const autoDueFor = (owed: number, corte: number) =>
      statementAmount(
        { ...card, openingBalance: openingBalanceFor(owed), corteDay: corte, statementOverride: undefined, statementOverrideCycle: undefined },
        txs,
        now
      ) ?? 0;
    const cycleKey = statementCycleKey(corteNum, now)!;
    const cutChanged = corteNum !== card.corteDay;
    const oldEffectiveDue = statementAmount(card, txs, now) ?? 0;
    const overrideActiveOld = isStatementOverrideActive(card, now);
    const paid = creditsSinceCut(card.id!, txs, lastCutDate(corteNum, now).getTime());
    const baseDue = cutChanged ? autoDueFor(oldOwed, corteNum) : oldEffectiveDue;
    const plan: CardEditPlan = {
      applicable: true,
      dueDisabled: false,
      dueError: null,
      enteredDue,
      needsChoice: false,
      debtIncrease: 0,
      dueGap: 0,
      outcomes: null,
      finalOwed: nextOwedInput,
      finalDue: baseDue,
      nextCycle: nextCyclePreview(nextOwedInput, baseDue, paid),
      blockedReason: null,
      overrideMode: "keep",
      overrideValue: undefined,
      cycleKey,
      openingUntouched,
      newOpeningBalance: openingBalanceFor(nextOwedInput),
      oldOwed,
    };
    if (dueInvalid) {
      plan.dueError = "Enter a valid current payment due (0 or more).";
      return plan;
    }
    const outcome = (owed: number, due: number): CardCycleOutcome => {
      const o = roundCents(owed);
      const d = roundCents(due);
      return { owed: o, due: d, nextCycle: nextCyclePreview(o, d, paid) };
    };
    // Editing only the current statement due keeps next-cycle charges fixed:
    // total owed moves with remaining due so the coming cycle doesn't change.
    if (openingUntouched && dueMode === "set") {
      const dueChange = applyStatementDueChange(oldOwed, baseDue, paid, enteredDue!);
      plan.finalOwed = dueChange.owed;
      plan.finalDue = enteredDue!;
      plan.nextCycle = dueChange.nextCycle;
      plan.newOpeningBalance = openingBalanceFor(dueChange.owed);
      plan.overrideMode = "set";
      plan.overrideValue = enteredDue!;
      return plan;
    }
    if (enteredDue != null && enteredDue > nextOwedInput) {
      plan.finalDue = enteredDue;
      plan.overrideMode = "set";
      plan.overrideValue = enteredDue;
      plan.blockedReason = `Current statement due ${fmtMoney(enteredDue, card.currency)} would be above total owed ${fmtMoney(nextOwedInput, card.currency)}. Lower the due or keep total owed higher.`;
      return plan;
    }
    if (nextOwedInput > oldOwed) {
      const delta = roundCents(nextOwedInput - oldOwed);
      plan.debtIncrease = delta;
      // Changing both total owed and current due already states the split:
      // honor the entered due and put the rest in the next cycle.
      if (dueMode === "set") {
        plan.finalOwed = nextOwedInput;
        plan.finalDue = enteredDue!;
        plan.overrideMode = "set";
        plan.overrideValue = enteredDue!;
        plan.nextCycle = nextCyclePreview(nextOwedInput, enteredDue!, paid);
        plan.newOpeningBalance = openingBalanceFor(nextOwedInput);
        return plan;
      }
      plan.needsChoice = delta > 0;
      const base = dueMode === "cleared" ? autoDueFor(oldOwed, corteNum) : baseDue;
      const thisDue = dueAfterDebtIncrease(base, delta, "this");
      const nextDue = dueAfterDebtIncrease(base, delta, "next");
      const thisOutcome = outcome(nextOwedInput, thisDue);
      const nextOutcome = outcome(nextOwedInput, nextDue);
      plan.outcomes = { this: thisOutcome, next: nextOutcome };
      const chosen = cycleChoice ? plan.outcomes[cycleChoice] : null;
      plan.finalOwed = nextOwedInput;
      plan.finalDue = chosen ? chosen.due : base;
      plan.nextCycle = chosen ? chosen.nextCycle : nextOutcome.nextCycle;
      if (cycleChoice) {
        plan.overrideMode = "set";
        plan.overrideValue = chosen!.due;
      }
      if (chosen && chosen.due > chosen.owed) {
        plan.blockedReason = `Due ${fmtMoney(chosen.due, card.currency)} would be above total owed ${fmtMoney(chosen.owed, card.currency)}. Lower the due or keep total owed higher.`;
      }
      return plan;
    }
    // No debt increase: apply the due field / cut-day change, keep total owed as entered.
    if (dueMode === "set") {
      plan.finalDue = enteredDue!;
      plan.overrideMode = "set";
      plan.overrideValue = enteredDue!;
    } else if (dueMode === "cleared") {
      plan.finalDue = autoDueFor(nextOwedInput, corteNum);
      plan.overrideMode = "clear";
    } else if (cutChanged) {
      plan.finalDue = autoDueFor(nextOwedInput, corteNum);
      plan.overrideMode = "clear";
    } else if (overrideActiveOld) {
      plan.finalDue = roundCents(card.statementOverride!);
      plan.overrideMode = "keep";
    } else {
      plan.finalDue = autoDueFor(nextOwedInput, corteNum);
      plan.overrideMode = "keep";
    }
    plan.nextCycle = nextCyclePreview(plan.finalOwed, plan.finalDue, paid);
    if (nextOwedInput < oldOwed && plan.finalDue > plan.finalOwed) {
      plan.blockedReason = `Due ${fmtMoney(plan.finalDue, card.currency)} would be above the new total owed ${fmtMoney(plan.finalOwed, card.currency)}. Lower the due or keep total owed higher.`;
    }
    return plan;
  }

  async function save() {
    setError(null);
    if (!name.trim()) {
      setError("Enter a name, e.g. Visa debit");
      return;
    }
    let finalCurrency = currencySel;
    if (!editing && currencySel === "OTHER") {
      const code = customCurrency.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(code)) {
        setError("Enter a valid 3-letter currency code, e.g. GBP");
        return;
      }
      finalCurrency = code;
    }
    if (editing?.id && kind !== editing.kind) {
      // Switching type drops what the new type can't hold (interest rate
      // on a card, cashback rate off a card) — confirm, don't surprise.
      const dropping: string[] = [];
      if (kind === "card" && editing.roiAnnualPct != null) dropping.push(`interest rate (${editing.roiAnnualPct}%/yr)`);
      if (kind !== "card" && editing.cashbackPct != null) dropping.push(`cashback rate (${editing.cashbackPct}%)`);
      if (dropping.length > 0 && !confirm(`Switching "${editing.name}" to ${kind} will drop its ${dropping.join(" and ")} (already-earned cashback baseline is kept). Continue?`)) return;
    }
    const roi = parsePercentInput(roiPct, MAX_ROI_PCT);
    if (hasRoi && kind !== "card" && roi.tooHigh) {
      setError(`That interest rate looks like a typo — ${MAX_ROI_PCT}%/yr is the most this takes.`);
      return;
    }
    const roiAnnualPct = kind !== "card" && hasRoi ? roi.pct : undefined;
    const dueDayNum = kind === "card" && hasDueDay && Number(dueDay) >= 1 && Number(dueDay) <= 31 ? Number(dueDay) : undefined;
    const corteDayNum = kind === "card" && hasCorte && Number(corteDay) >= 1 && Number(corteDay) <= 31 ? Number(corteDay) : undefined;
    const cashback = parsePercentInput(cashbackPctStr, MAX_CASHBACK_PCT);
    if (hasCashback && kind === "card" && cashback.tooHigh) {
      setError(`Cashback is a percentage — ${MAX_CASHBACK_PCT} is the most it can be.`);
      return;
    }
    const cashbackPct = kind === "card" && hasCashback ? cashback.pct : undefined;
    const cbOpenNum = Number(cashbackOpeningStr);
    const cashbackOpening = kind === "card" && hasCashback && Number.isFinite(cbOpenNum) && cbOpenNum > 0 ? cbOpenNum : undefined;
    // Once posted as a transaction the baseline is frozen; changing it here
    // would make the card's total disagree with the balance.
    if (editing?.cashbackOpeningApplied && cashbackOpening !== editing.cashbackOpening) {
      setError("This card's cashback baseline has already been posted, so it can't change.");
      return;
    }
    const cardPlan = kind === "card" ? getCardPlan() : null;
    if (cardPlan) {
      if (cardPlan.dueError) {
        setError(cardPlan.dueError);
        return;
      }
      if (cardPlan.applicable) {
        if (cardPlan.needsChoice && !cycleChoice) {
          setError("Choose where the added debt goes: This cycle payment or Next cycle.");
          return;
        }
        if (cardPlan.blockedReason) {
          setError(cardPlan.blockedReason);
          return;
        }
      }
    }
    // For a card, "opening balance" is entered as a positive "amount owed" —
    // store it negative so it correctly reduces (not inflates) net worth.
    // Non-card wallets keep the raw signed value (what's actually in them).
    // Editing a card that stays a card: an untouched owed field leaves the
    // stored openingBalance alone (preserves a positive/credit balance); a
    // changed one absorbs history so the live balance becomes -owed.
    const openingNum = Number(opening);
    const staysCard = editing?.id != null && editing.kind === "card" && kind === "card";
    const initialOpeningNum = Number(initialOpening);
    const openingUntouched =
      staysCard &&
      (opening === initialOpening ||
        (Number.isFinite(openingNum) && Number.isFinite(initialOpeningNum) && openingNum === initialOpeningNum));
    let openingBalance: number;
    let shouldUpdateOpening = false;
    if (staysCard && cardPlan?.applicable) {
      openingBalance = cardPlan.newOpeningBalance;
      shouldUpdateOpening =
        !cardPlan.openingUntouched || roundCents(cardPlan.finalOwed) !== roundCents(cardPlan.oldOwed);
    } else if (staysCard) {
      const oldOpening = editing!.openingBalance ?? 0;
      if (openingUntouched) {
        openingBalance = oldOpening;
      } else {
        const currentBalance = balances?.get(editing!.id!) ?? oldOpening;
        const owed = Number.isFinite(openingNum) ? Math.max(0, openingNum) : 0;
        openingBalance = cardOpeningBalanceForOwed(currentBalance, oldOpening, owed);
      }
      shouldUpdateOpening = !openingUntouched;
    } else {
      const openingRaw = kind === "card" ? -Math.abs(Number.isFinite(openingNum) ? openingNum : 0) : Number.isFinite(openingNum) ? openingNum : 0;
      openingBalance = roundCents(openingRaw);
    }
    const now = new Date();
    let overridePatch: Partial<Wallet> = {};
    let newOverride: { statementOverride: number; statementOverrideCycle: string } | undefined;
    if (editing?.id) {
      if (staysCard && cardPlan?.applicable) {
        if (cardPlan.overrideMode === "set" && cardPlan.overrideValue != null && cardPlan.cycleKey != null) {
          overridePatch = { statementOverride: cardPlan.overrideValue, statementOverrideCycle: cardPlan.cycleKey };
        } else if (cardPlan.overrideMode === "clear") {
          overridePatch = { statementOverride: undefined, statementOverrideCycle: undefined };
        }
      } else if (staysCard) {
        if (corteDayNum !== editing.corteDay) {
          overridePatch = { statementOverride: undefined, statementOverrideCycle: undefined };
        }
      } else if (kind !== "card" && editing.kind === "card") {
        overridePatch = { statementOverride: undefined, statementOverrideCycle: undefined };
      } else if (kind === "card" && editing.kind !== "card" && cardPlan && !cardPlan.dueDisabled && cardPlan.enteredDue != null && cardPlan.cycleKey != null) {
        overridePatch = { statementOverride: cardPlan.enteredDue, statementOverrideCycle: cardPlan.cycleKey };
      }
    } else if (kind === "card" && cardPlan && !cardPlan.dueDisabled && cardPlan.enteredDue != null && cardPlan.cycleKey != null) {
      newOverride = { statementOverride: cardPlan.enteredDue, statementOverrideCycle: cardPlan.cycleKey };
    }
    const color = editing?.color ?? assignColor(wallets.map((w) => w.color));
    try {
      if (editing?.id) {
        // Only bump roiRateSince when the rate actually changed — an
        // unrelated edit (name, due day, ...) must not reset the growth
        // anchor. See computeGrownBalances in lib/balances.ts.
        // Re-read the row first: a Roi/Cashback prompt answered after this
        // form was opened would otherwise be clobbered by the stale
        // snapshot — fields untouched in this form keep the live values.
        const fresh = await db.wallets.get(editing.id).catch(() => undefined);
        const roiChanged = roiAnnualPct !== editing.roiAnnualPct;
        const roiRateSince = roiChanged
          ? (roiAnnualPct ? new Date().toISOString() : undefined)
          : (fresh?.roiRateSince ?? editing.roiRateSince);
        await db.wallets.update(editing.id, {
          name: name.trim().slice(0, 40),
          kind,
          last4: kind === "card" ? (last4 || undefined) : undefined,
          // La moneda se fija al crear: cambiarla re-etiquetaría todo el historial.
          ...(shouldUpdateOpening ? { openingBalance } : {}),
          roiAnnualPct: roiChanged ? roiAnnualPct : (fresh?.roiAnnualPct ?? roiAnnualPct),
          roiRateSince,
          dueDay: dueDayNum !== editing.dueDay ? dueDayNum : (fresh?.dueDay ?? dueDayNum),
          corteDay: corteDayNum !== editing.corteDay ? corteDayNum : (fresh?.corteDay ?? corteDayNum),
          cashbackPct: cashbackPct !== editing.cashbackPct ? cashbackPct : (fresh?.cashbackPct ?? cashbackPct),
          // Ending the promo (unchecking the box) must not wipe the
          // already-earned baseline unless the field itself was edited —
          // the displayed total would otherwise drop with no undo.
          cashbackOpening: cashbackOpeningStr !== (editing.cashbackOpening ? String(editing.cashbackOpening) : "")
            ? cashbackOpening
            : (fresh?.cashbackOpening ?? editing.cashbackOpening),
          ...overridePatch,
        });
      } else {
        await db.wallets.add({
          id: newId(),
          name: name.trim().slice(0, 40),
          kind,
          last4: kind === "card" ? (last4 || undefined) : undefined,
          color,
          currency: finalCurrency,
          openingBalance,
          openingDate: now.toISOString(),
          roiAnnualPct,
          roiRateSince: roiAnnualPct ? now.toISOString() : undefined,
          dueDay: dueDayNum,
          corteDay: corteDayNum,
          cashbackPct,
          cashbackOpening,
          ...(newOverride ?? {}),
          createdAt: now.toISOString(),
        });
      }
      resetForm(); setEditing(null); setShowForm(false);
    } catch {
      setError("Couldn't save the account.");
    }
  }

  function cancelEdit() {
    setEditing(null); resetForm(); setError(null); setShowForm(false);
  }

  async function toggleArchive(w: Wallet) {
    if (w.id == null) return;
    if (!w.archived) {
      // Archiving hides the wallet from "Available to spend" — warn when
      // it still holds money so it doesn't read as vanished funds.
      let bal = 0;
      try {
        const [out, inc] = await Promise.all([
          db.transactions.where("walletId").equals(w.id).toArray(),
          db.transactions.filter((t) => t.toWalletId === w.id).toArray(),
        ]);
        bal = computeBalances([{ id: w.id, openingBalance: w.openingBalance }], [...out, ...inc]).get(w.id) ?? 0;
      } catch {
        setError("Couldn't check the balance. Close and reopen the app, then try again.");
        return;
      }
      if (Math.abs(bal) >= 0.01 && !confirm(`"${w.name}" still holds ${fmtMoney(bal, w.currency)}. Archiving hides it from "Available to spend" — nothing is deleted, unarchive anytime to restore. Continue?`)) return;
    }
    db.wallets.update(w.id, { archived: !w.archived }).catch(() => setError("Couldn't archive. Try again."));
  }

  async function remove(w: Wallet) {
    if (w.id == null) return;
    const countRefs = async () => {
      const [txCount, recCount, instCount] = await Promise.all([
        db.transactions.where("walletId").equals(w.id!).count(),
        db.recurring.filter((r) => r.walletId === w.id || r.toWalletId === w.id).count(),
        db.installments.filter((i) => i.walletId === w.id).count(),
      ]);
      return txCount + recCount + instCount + await db.transactions.filter((t) => t.toWalletId === w.id).count();
    };
    let refs = 0;
    try {
      refs = await countRefs();
    } catch {
      setError("Couldn't check the linked transactions. Close and reopen the app, then try again.");
      return;
    }
    if (refs > 0) {
      setError(`"${w.name}" has ${refs} linked record(s). Archive it instead — orphaned records would throw off your balances.`);
      return;
    }
    if (!confirm(`Delete "${w.name}"? It has no linked records.`)) return;
    try {
      await db.transaction("rw", [db.wallets, db.transactions, db.recurring, db.installments], async () => {
        // Re-check inside the write transaction: a save in another tab may
        // have landed between the check and the confirm.
        if ((await countRefs()) > 0) throw new Error("referenced");
        await db.wallets.delete(w.id!);
      });
    } catch (err) {
      setError(err instanceof Error && err.message === "referenced"
        ? `"${w.name}" gained linked records just now — archive it instead.`
        : "Couldn't delete.");
    }
  }

  /** Move one card or account a single slot. The writes go through Dexie
   * normally, so the outbox picks them up and the order syncs like any other
   * field. moveWalletOrder decides what to write. */
  async function moveOrder(w: Wallet, direction: -1 | 1) {
    if (w.id == null) return;
    const writes = moveWalletOrder(wallets, w.id, direction);
    if (writes.length === 0) return;
    try {
      await db.transaction("rw", [db.wallets], async () => {
        for (const row of writes) await db.wallets.update(row.id, { sortOrder: row.sortOrder });
      });
    } catch {
      setError("Couldn't save the new order.");
    }
  }

  function renderWalletForm() {
    const cardPlan = kind === "card" ? getCardPlan() : null;
    const formCurrency = editing?.currency ?? (currencySel === "OTHER" ? (customCurrency.trim().toUpperCase() || "MXN") : currencySel);
    const choiceOutcome = cardPlan?.outcomes && cycleChoice ? cardPlan.outcomes[cycleChoice] : null;
    const saveDisabled =
      !!cardPlan?.dueError ||
      (!!cardPlan?.applicable && (!!cardPlan.blockedReason || (cardPlan.needsChoice && !cycleChoice)));
    return (
      <div id="wallet-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
        <p className="text-xs font-bold text-[var(--muted)]">{editing ? "EDIT ACCOUNT" : "NEW ACCOUNT"}</p>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="E.g. Visa debit (name only, never the full number)" aria-label="Account or card name" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
        <div className="flex gap-2">
          <select value={kind} onChange={(e) => { setKind(e.target.value as Wallet["kind"]); setCycleChoice(null); }} aria-label="Account type" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            <option value="card">Card</option>
            <option value="cash">Cash</option>
            <option value="bank">Bank</option>
            <option value="apartado">Apartado</option>
            <option value="other">Other</option>
          </select>
          {kind !== "apartado" && (
            <input value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="Last 4" inputMode="numeric" aria-label="Last 4 digits" className="w-24 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]" />
          )}
          <select value={editing ? currencySel : (CURRENCIES.includes(currencySel) ? currencySel : "OTHER")} onChange={(e) => setCurrencySel(e.target.value)} disabled={editing != null} title={editing ? "Currency is fixed at creation so history isn't relabeled" : "Currency"} aria-label="Currency" className="w-24 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px] disabled:opacity-50">
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            {editing
              ? (!CURRENCIES.includes(currencySel) && currencySel ? <option value={currencySel}>{currencySel}</option> : null)
              : <option value="OTHER">Other…</option>}
          </select>
        </div>
        {!editing && currencySel === "OTHER" && (
          <input value={customCurrency} onChange={(e) => setCustomCurrency(e.target.value.toUpperCase())} maxLength={3} placeholder="E.g. GBP" aria-label="Currency code (3 letters)" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px] uppercase" />
        )}
        <div className="space-y-1">
          <label htmlFor="wm-opening" className="text-xs text-[var(--muted)]">
            {kind === "card" ? "Amount currently owed (0 if none)" : `Opening balance${editing ? "" : " (what's in it today)"}`}
          </label>
          <input
            id="wm-opening"
            value={opening}
            onChange={(e) => { setOpening(sanitizeAmountInput(e.target.value, { allowNegative: kind !== "card" })); setCycleChoice(null); setError(null); }}
            inputMode="decimal"
            placeholder="0"
            className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]"
          />
        </div>
        {kind === "card" && (
          <p className="text-[11px] text-[var(--muted)] -mt-1">
            {editing?.kind === "card"
              ? "Entered as a positive number — it's automatically counted as debt. Changing it adjusts the card so its current balance matches."
              : "Entered as a positive number — it's automatically counted as debt, reducing your total."}
          </p>
        )}
        {kind === "card" && cardPlan && (
          <div className="space-y-1">
            <label htmlFor="wm-statement-due" className="text-xs text-[var(--muted)]">Current statement due (optional)</label>
            <input
              id="wm-statement-due"
              value={statementDue}
              disabled={cardPlan.dueDisabled}
              onChange={(e) => { setStatementDue(sanitizeAmountInput(e.target.value, { allowNegative: false })); setCycleChoice(null); setError(null); }}
              inputMode="decimal"
              placeholder={cardPlan.dueDisabled ? "Set a statement cut day first" : "Automatic"}
              className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px] disabled:opacity-50"
            />
            {cardPlan.dueDisabled ? (
              <p className="text-[11px] text-[var(--muted)]">Set a statement cut day first.</p>
            ) : (
              <p className="text-[11px] text-[var(--muted)]">Prefilled from this cycle&apos;s statement. Leave untouched to keep the current setup; clear it for automatic. Raising total owed asks which cycle the extra debt belongs to.</p>
            )}
            {cardPlan.dueError && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{cardPlan.dueError}</p>}
          </div>
        )}
        {kind === "card" && cardPlan?.applicable && cardPlan.needsChoice && (
          <div className="p-3 rounded-xl border border-[var(--card-border)] bg-[var(--surface)] space-y-2">
            <p className="text-xs font-bold">
              Add {fmtMoney(cardPlan.debtIncrease, formCurrency)} to total owed?
            </p>
            <p className="text-[11px] text-[var(--muted)]">
              {cardPlan.dueGap > 0 && cardPlan.enteredDue != null
                ? `Current payment due is ${fmtMoney(cardPlan.enteredDue, formCurrency)} — ${fmtMoney(cardPlan.dueGap, formCurrency)} above the amount owed you entered. That difference will be added to total owed.`
                : `Total owed rises by ${fmtMoney(cardPlan.debtIncrease, formCurrency)}. Choose which cycle it belongs to.`}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={cycleChoice === "this"}
                onClick={() => { setCycleChoice("this"); setError(null); }}
                className={`py-2 px-2 rounded-xl text-xs font-bold min-h-[44px] ${cycleChoice === "this" ? "bg-[var(--accent-fill)] text-white" : "border border-[var(--card-border)]"}`}
              >
                This cycle payment
              </button>
              <button
                type="button"
                aria-pressed={cycleChoice === "next"}
                onClick={() => { setCycleChoice("next"); setError(null); }}
                className={`py-2 px-2 rounded-xl text-xs font-bold min-h-[44px] ${cycleChoice === "next" ? "bg-[var(--accent-fill)] text-white" : "border border-[var(--card-border)]"}`}
              >
                Next cycle
              </button>
            </div>
            <p className="text-[11px] text-[var(--muted)]">
              {cycleChoice === "this"
                ? "The added debt joins the current cycle payment due."
                : cycleChoice === "next"
                  ? "The current cycle payment due stays put; the added debt sits in the next cycle."
                  : "Pick one cycle. Until you choose, this card can't be saved."}
            </p>
            <p className="text-[11px] font-semibold text-[var(--danger)]">
              Available to spend drops by {fmtMoney(cardPlan.debtIncrease, formCurrency)} in both cases.
            </p>
            {cardPlan.blockedReason && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{cardPlan.blockedReason}</p>}
          </div>
        )}
        {kind === "card" && cardPlan?.applicable && (
          <div className="rounded-xl bg-[var(--surface)]/80 dark:bg-[var(--surface)]/60 px-3 py-2 space-y-1">
            <p className="text-[10px] font-bold uppercase text-[var(--muted)]">{cardPlan.needsChoice ? "Resulting split" : "After saving"}</p>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px]" style={{ color: "var(--muted)" }}>Total owed</span>
              <span className="text-xs font-bold">{fmtMoney(cycleChoice && cardPlan.outcomes ? cardPlan.outcomes[cycleChoice].owed : cardPlan.finalOwed, formCurrency)}</span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px]" style={{ color: "var(--muted)" }}>Due this cycle</span>
              <span className="text-xs font-bold">
                {cardPlan.needsChoice ? (choiceOutcome ? fmtMoney(choiceOutcome.due, formCurrency) : "Choose a cycle") : fmtMoney(cardPlan.finalDue, formCurrency)}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px]" style={{ color: "var(--muted)" }}>Next cycle</span>
              <span className="text-xs font-bold">
                {cardPlan.needsChoice ? (choiceOutcome ? fmtMoney(choiceOutcome.nextCycle, formCurrency) : "Choose a cycle") : fmtMoney(cardPlan.nextCycle, formCurrency)}
              </span>
            </div>
          </div>
        )}
        {kind === "card" && cardPlan?.applicable && !cardPlan.needsChoice && cardPlan.enteredDue != null && cardPlan.openingUntouched && Math.abs(cardPlan.finalOwed - cardPlan.oldOwed) >= 0.01 && (
          <p className="text-[11px] text-[var(--muted)]">
            Total owed {cardPlan.finalOwed > cardPlan.oldOwed ? "rises" : "drops"} by {fmtMoney(Math.abs(roundCents(cardPlan.finalOwed - cardPlan.oldOwed)), formCurrency)} so next cycle stays {fmtMoney(cardPlan.nextCycle, formCurrency)}. Available to spend {cardPlan.finalOwed > cardPlan.oldOwed ? "drops" : "rises"} by the same amount.
          </p>
        )}
        {kind === "card" && cardPlan?.applicable && !cardPlan.needsChoice && cardPlan.blockedReason && (
          <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{cardPlan.blockedReason}</p>
        )}
        {kind !== "card" && (
          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-xs text-[var(--muted)] min-h-[44px]">
              <input type="checkbox" checked={hasRoi} onChange={(e) => setHasRoi(e.target.checked)} className="w-4 h-4" />
              This account earns interest
            </label>
            {hasRoi && (
              <div className="flex items-center gap-2">
                <label htmlFor="wm-roi" className="text-xs text-[var(--muted)] shrink-0">Annual rate (%)</label>
                <input id="wm-roi" value={roiPct} onChange={(e) => setRoiPct(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="e.g. 13" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
              </div>
            )}
          </div>
        )}
        {kind === "card" && (
          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-xs text-[var(--muted)] min-h-[44px]">
              <input type="checkbox" checked={hasDueDay} onChange={(e) => setHasDueDay(e.target.checked)} className="w-4 h-4" />
              Remind me when the statement is due
            </label>
            {hasDueDay && (
              <div className="flex items-center gap-2">
                <label htmlFor="wm-dueday" className="text-xs text-[var(--muted)] shrink-0">Due day of month</label>
                <input id="wm-dueday" value={dueDay} onChange={(e) => setDueDay(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" placeholder="1-31" className="w-20 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
              </div>
            )}
            <label className="flex items-center gap-2 text-xs text-[var(--muted)] min-h-[44px]">
              <input type="checkbox" checked={hasCorte} onChange={(e) => { setHasCorte(e.target.checked); setCycleChoice(null); setError(null); }} className="w-4 h-4" />
              My statements cut on a fixed day
            </label>
            {hasCorte && (
              <div className="flex items-center gap-2">
                <label htmlFor="wm-corteday" className="text-xs text-[var(--muted)] shrink-0">Cut day of month</label>
                <input id="wm-corteday" value={corteDay} onChange={(e) => { setCorteDay(e.target.value.replace(/\D/g, "").slice(0, 2)); setCycleChoice(null); setError(null); }} inputMode="numeric" placeholder="1-31" className="w-20 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
              </div>
            )}
            {hasCorte && (
              <p className="text-[11px] text-[var(--muted)] -mt-1">Charges from the cut day on go to the next cycle — the payoff pre-fills with the last statement&apos;s charges.</p>
            )}
            <label className="flex items-center gap-2 text-xs text-[var(--muted)] min-h-[44px]">
              <input type="checkbox" checked={hasCashback} onChange={(e) => setHasCashback(e.target.checked)} className="w-4 h-4" />
              This card gives cashback
            </label>
            {hasCashback && (
              <div className="flex items-center gap-2">
                <label htmlFor="wm-cashback" className="text-xs text-[var(--muted)] shrink-0">Cashback rate (%)</label>
                <input id="wm-cashback" value={cashbackPctStr} onChange={(e) => setCashbackPctStr(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="e.g. 2" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
              </div>
            )}
            {hasCashback && (
              <div className="flex items-center gap-2">
                <label htmlFor="wm-cashback-opening" className="text-xs text-[var(--muted)] shrink-0">Already earned (optional)</label>
                <input id="wm-cashback-opening" value={cashbackOpeningStr} disabled={!!editing?.cashbackOpeningApplied} onChange={(e) => setCashbackOpeningStr(sanitizeAmountInput(e.target.value, { allowNegative: false }))} inputMode="decimal" placeholder="0" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px] disabled:opacity-60" />
              </div>
            )}
            {editing?.cashbackOpeningApplied && (
              <p className="text-[11px] text-[var(--muted)] px-1">Posted to your funds, so this number is fixed. Editing it would leave the card&apos;s total disagreeing with the ledger.</p>
            )}
            {hasCashback && Number(cashbackPctStr) > 0 && (
              <p className="text-[11px] text-[var(--muted)]">Rate applies to purchases logged from now on, and is credited to your funds automatically — it won&apos;t rewrite cashback already earned, or change if you edit this rate later. Use &quot;Already earned&quot; to set your starting point (e.g. from a real statement); you&apos;ll get an &quot;Add to funds&quot; option in the Cards tab to credit it once.</p>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
        <button onClick={save} disabled={saveDisabled} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px] disabled:opacity-50">
          <Plus size={15} /> {editing ? "Save changes" : "Add"}
        </button>
        <button onClick={cancelEdit} className="w-full text-xs text-[var(--muted)] min-h-[44px]">cancel</button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {wallets.length > 1 && (
        <button
          onClick={() => { if (!reordering && editing) cancelEdit(); setReordering((v) => !v); }}
          aria-pressed={reordering}
          className="w-full py-2 rounded-xl border border-[var(--card-border)] text-xs font-bold min-h-[44px]"
        >
          {reordering ? "Done reordering" : "Reorder cards and accounts"}
        </button>
      )}
      <ul className="space-y-2">
        {wallets.map((w, i) => (
          <li key={w.id} className="rounded-2xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none">
            <div className="flex items-center gap-3 p-3">
              <span className="w-3 h-10 rounded-full" style={{ background: w.color }} aria-hidden />
              <div className="flex-1 min-w-0">
                <p className="font-bold text-sm">{w.name} {w.archived ? "(archived)" : ""}</p>
                <p className="text-[11px] text-[var(--muted)] capitalize">{w.kind}{w.last4 ? ` •${w.last4}` : ""} · {w.currency}{(() => { const bal = balances?.get(w.id!) ?? w.openingBalance ?? 0; return bal !== 0 ? (w.kind === "card" && bal < 0 ? ` · owes ${fmtMoney(Math.abs(bal), w.currency)}` : ` · ${fmtMoney(bal, w.currency)}`) : ""; })()}{w.roiAnnualPct ? ` · ${w.roiAnnualPct}%/yr` : ""}{w.dueDay ? ` · due day ${w.dueDay}` : ""}{w.corteDay ? ` · cuts day ${w.corteDay}` : ""}{w.cashbackPct ? ` · ${w.cashbackPct}% cashback` : ""}</p>
              </div>
              {reordering ? (
                <>
                  <button className="p-2.5 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-30" aria-label={`Move ${w.name} up`} disabled={i === 0} onClick={() => { void moveOrder(w, -1); }}>
                    <ChevronUp size={15} />
                  </button>
                  <button className="p-2.5 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-30" aria-label={`Move ${w.name} down`} disabled={i === wallets.length - 1} onClick={() => { void moveOrder(w, 1); }}>
                    <ChevronDown size={15} />
                  </button>
                </>
              ) : (
              <>
              <button className="p-2.5 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Edit ${w.name}`} aria-expanded={editing?.id === w.id} aria-controls={editing?.id === w.id ? "wallet-form" : undefined} onClick={() => startEdit(w)}>
                <Pencil size={15} />
              </button>
              <button className="p-2.5 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={w.archived ? `Unarchive ${w.name}` : `Archive ${w.name}`} onClick={() => toggleArchive(w)}>
                <Archive size={15} />
              </button>
              <button className="p-2.5 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Delete ${w.name}`} onClick={() => remove(w)}>
                <Trash2 size={15} />
              </button>
              </>
              )}
            </div>
            {editing?.id === w.id && <div className="px-3 pb-3">{renderWalletForm()}</div>}
          </li>
        ))}
      </ul>
      {!showForm ? (
        <button onClick={startAdd} aria-expanded={false} aria-controls="wallet-form" className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> Add account
        </button>
      ) : (
        renderWalletForm()
      )}
    </div>
  );
}

/** Per-card debt breakdown with payoff, shown for any card carrying a
 * balance owed. Rows: statement due (the bank's fixed amount as of the
 * last cut, see statementAmount in lib/balances.ts — or the full owed
 * balance when no cut day is set), paid toward it (credits logged since
 * the cut, see creditsSinceCut — the billed statement never moves, only
 * the remaining shrinks), next cycle so far (post-cut activity net of
 * outflow): one primary payment due amount and due date, partial-payment
 * context only when relevant, optional next-statement preview, and one pay
 * action. Editing the statement adjusts the billed baseline. Paying is a
 * real Transfer (source wallet -> card), so it nets to zero in Available to
 * spend — the same money just moves between wallets. */
export function CardStatementSection({
  card, owed, statement, paidSinceCut, wallets,
}: {
  card: Wallet; owed: number; statement?: number; paidSinceCut?: number; wallets: Wallet[];
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sources = wallets.filter((w) => !w.archived && w.id !== card.id && w.currency === card.currency);
  const [sourceId, setSourceId] = useState<string>(() => String(sources[0]?.id ?? ""));
  // Statement pre-fill: the bank fixed this amount at the cut, so it's the
  // natural default — clamped to owed (older payments may have brought the
  // balance below the billed amount) so it never fails the cap in pay().
  const [amount, setAmount] = useState<string>(() => String(Math.min(statement ?? owed, owed)));
  const [mode, setMode] = useState<"statement" | "custom">("statement");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `busy` only commits on the next render, so a double-tap in one tick gets
  // past it and posts the transfer twice. Same guard QuickAdd uses.
  const payingRef = useRef(false);
  const [editingDue, setEditingDue] = useState(false);
  const [dueDraft, setDueDraft] = useState("");
  const [dueConfirm, setDueConfirm] = useState<number | null>(null);
  const [dueError, setDueError] = useState<string | null>(null);
  const [dueBusy, setDueBusy] = useState(false);

  async function pay() {
    if (payingRef.current) return;
    const source = sources.find((w) => String(w.id) === sourceId);
    if (!source || card.id == null || source.id == null) {
      setError("Pick an account to pay from.");
      return;
    }
    const amt = roundCents(Number(sanitizeAmountInput(amount)));
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("Enter how much to pay.");
      return;
    }
    if (amt > owed) {
      setError(`That's more than ${card.name} owes (${fmtMoney(owed, card.currency)}).`);
      return;
    }
    payingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const now = new Date().toISOString();
      await db.transactions.add({
        id: newId(),
        type: "transfer",
        amount: amt,
        currency: card.currency,
        walletId: source.id,
        toWalletId: card.id,
        note: mode === "custom" ? `${card.name} card payment` : `${card.name} statement payoff`,
        date: now,
        createdAt: now,
      });
      setOpen(false);
    } catch {
      setError("Couldn't log the payoff. Try again.");
    } finally {
      payingRef.current = false;
      setBusy(false);
    }
  }

  function startDueEdit() {
    setDueDraft(statement != null ? String(roundCents(statement)) : "");
    setDueError(null);
    setDueConfirm(null);
    setEditingDue(true);
  }

  function openDueEditor() {
    setExpanded(true);
    startDueEdit();
  }

  async function clearStatementOverride() {
    if (card.id == null) return;
    setDueBusy(true);
    setDueError(null);
    try {
      await db.wallets.update(card.id, { statementOverride: undefined, statementOverrideCycle: undefined });
      setEditingDue(false);
      setDueConfirm(null);
    } catch {
      setDueError("Couldn't save. Try again.");
    } finally {
      setDueBusy(false);
    }
  }

  async function saveDue() {
    if (card.id == null) return;
    const key = statementCycleKey(card.corteDay, new Date());
    if (key == null) return;
    const raw = dueDraft.trim();
    if (raw === "") {
      await clearStatementOverride();
      return;
    }
    const n = Number(sanitizeAmountInput(raw));
    if (!Number.isFinite(n) || n < 0) {
      setDueError("Enter a valid due amount (0 or more).");
      return;
    }
    const rounded = roundCents(n);
    if (statement != null && rounded === roundCents(statement)) {
      setEditingDue(false);
      return;
    }
    const plan = applyStatementDueChange(owed, statement ?? owed, paidSinceCut ?? 0, rounded);
    if (plan.deltaOwed !== 0) {
      setDueError(null);
      setDueConfirm(rounded);
      return;
    }
    setDueBusy(true);
    setDueError(null);
    try {
      await db.wallets.update(card.id, { statementOverride: rounded, statementOverrideCycle: key });
      setEditingDue(false);
      setDueConfirm(null);
    } catch {
      setDueError("Couldn't save. Try again.");
    } finally {
      setDueBusy(false);
    }
  }

  async function confirmDueChange() {
    if (card.id == null || dueConfirm == null) return;
    const key = statementCycleKey(card.corteDay, new Date());
    if (key == null) return;
    const plan = applyStatementDueChange(owed, statement ?? owed, paidSinceCut ?? 0, dueConfirm);
    const newOpening = cardOpeningBalanceForOwed(-owed, card.openingBalance ?? 0, plan.owed);
    setDueBusy(true);
    setDueError(null);
    try {
      await db.wallets.update(card.id, {
        ...(plan.deltaOwed !== 0 ? { openingBalance: newOpening } : {}),
        statementOverride: dueConfirm,
        statementOverrideCycle: key,
      });
      setEditingDue(false);
      setDueConfirm(null);
    } catch {
      setDueError("Couldn't save. Try again.");
    } finally {
      setDueBusy(false);
    }
  }

  // Next cycle so far: post-cut charges net of post-cut payments. A
  // preview of the coming statement, not bank truth (interest, MSI
  // capital, and late-posting charges only exist on the real statement).
  // Paid since cut shrinks only the remaining — the billed statement is
  // what the bank fixed, it never moves.
  const billed = statement ?? owed;
  const paid = paidSinceCut ?? 0;
  const remaining = statement != null ? Math.max(0, roundCents(billed - paid)) : owed;
  const nextCycle = nextCyclePreview(owed, statement, paid);
  const prefill = String(remaining > 0 ? Math.min(remaining, owed) : owed);
  const cycleKey = statementCycleKey(card.corteDay, new Date());
  const overrideActive = isStatementOverrideActive(card, new Date());
  const canEditDue = cycleKey != null && card.id != null && statement != null;
  const duePlan = dueConfirm != null && statement != null
    ? applyStatementDueChange(owed, statement, paid, dueConfirm)
    : null;
  const payment = cardStatementPayment({
    owed, statement, paidSinceCut: paid, corteDay: card.corteDay, dueDay: card.dueDay, now: new Date(),
  });
  const dueLabel = payment.dueDate
    ? (() => {
        const d = parseDateOnly(payment.dueDate);
        return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : payment.dueDate;
      })()
    : null;

  if (!open) {
    if (!expanded) {
      const collapsed = payment.hasStatement && payment.settled
        ? "Paid this statement"
        : payment.dueDate
          ? `${fmtMoney(payment.amountDue, card.currency)} due ${dueLabel}`
          : `${fmtMoney(payment.amountDue, card.currency)} due`;
      const settled = payment.hasStatement && payment.settled;
      const box = settled ? "bg-[var(--surface)]" : "bg-[var(--danger-soft)]";
      const accent = settled ? "text-[var(--secondary)] dark:text-[var(--secondary)]" : "text-[var(--danger)]";
      return (
        <div className={`w-full mt-3 rounded-xl flex items-stretch ${box} ${accent}`}>
          <button
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            className="flex-1 min-w-0 px-3 py-2 text-left text-xs font-bold min-h-[44px] flex items-center justify-between gap-2"
          >
            <span>{collapsed}</span>
            <ChevronDown size={14} className="shrink-0" />
          </button>
          {canEditDue && (
            <button
              type="button"
              onClick={openDueEditor}
              aria-label={`Edit statement due for ${card.name}`}
              className="px-3 min-w-[44px] min-h-[44px] flex items-center justify-center border-l border-black/10 dark:border-white/10"
            >
              <Pencil size={14} />
            </button>
          )}
        </div>
      );
    }

    const box = payment.settled && payment.hasStatement ? "bg-[var(--surface)]" : "bg-[var(--danger-soft)]";
    const accent = payment.settled && payment.hasStatement ? "text-[var(--secondary)] dark:text-[var(--secondary)]" : "text-[var(--danger)]";
    return (
      <div className={`w-full mt-3 rounded-xl px-3 py-2 space-y-1.5 ${box} ${accent}`}>
        <button onClick={() => setExpanded(false)} aria-expanded={true} aria-label="Collapse statement details" className="w-full flex items-center justify-between gap-2 min-h-[44px]">
          <span className={`text-[11px] font-semibold ${accent}`}>Statement</span>
          <ChevronDown size={14} className={`shrink-0 rotate-180 ${accent}`} />
        </button>

        <div className="flex items-start justify-between gap-2">
          <div>
            {payment.settled && payment.hasStatement ? (
              <p className={`text-base font-extrabold ${accent}`}>Paid this statement</p>
            ) : (
              <>
                <p className={`text-2xl leading-7 font-extrabold tabular ${accent}`}>{fmtMoney(payment.amountDue, card.currency)}</p>
                <p className={`text-[11px] font-semibold ${accent}`}>
                  {payment.dueDate
                    ? payment.overdue
                      ? `Overdue since ${dueLabel}`
                      : `Pay before ${dueLabel}`
                    : "Current card balance"}
                </p>
              </>
            )}
          </div>
          {canEditDue && !editingDue && (
            <button
              type="button"
              onClick={startDueEdit}
              aria-label={`Edit statement due for ${card.name}`}
              className={`p-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center ${accent}`}
            >
              <Pencil size={13} />
            </button>
          )}
        </div>

        {editingDue && (
          <div className="pt-1 space-y-1.5">
            {dueConfirm == null || duePlan == null ? (
              <>
                <div className="flex items-center gap-2">
                  <label htmlFor={`due-inline-${card.id}`} className="sr-only">Statement amount for {card.name}</label>
                  <input
                    id={`due-inline-${card.id}`}
                    value={dueDraft}
                    onChange={(e) => { setDueDraft(sanitizeAmountInput(e.target.value, { allowNegative: false })); setDueError(null); }}
                    inputMode="decimal"
                    placeholder="Automatic"
                    className="flex-1 rounded-lg border border-[var(--card-border)] bg-transparent px-2.5 py-2 text-sm min-h-[44px]"
                  />
                  <button
                    type="button"
                    onClick={saveDue}
                    disabled={dueBusy}
                    className="px-3 py-2 rounded-lg text-xs font-bold bg-[var(--danger)] dark:bg-[var(--danger)] text-white dark:text-black min-h-[44px] disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => { setEditingDue(false); setDueError(null); setDueConfirm(null); }}
                    className="px-2 text-xs min-h-[44px]"
                    style={{ color: "var(--muted)" }}
                  >
                    Cancel
                  </button>
                </div>
                <p className="text-[10px]" style={{ color: "var(--muted)" }}>
                  Leave empty to use the automatic statement.
                </p>
              </>
            ) : (
              <div role="group" aria-label="Confirm statement due change" className="rounded-lg p-2 bg-[var(--danger-soft)] space-y-1">
                <p className="text-[11px] font-semibold text-[var(--danger)] dark:text-[var(--danger)]">
                  Change statement due to {fmtMoney(dueConfirm, card.currency)}?
                </p>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px]" style={{ color: "var(--muted)" }}>Total owed</span>
                  <span className="text-[11px] font-bold">
                    {duePlan.deltaOwed === 0
                      ? fmtMoney(owed, card.currency)
                      : `${fmtMoney(owed, card.currency)} → ${fmtMoney(duePlan.owed, card.currency)}`}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px]" style={{ color: "var(--muted)" }}>Due this cycle</span>
                  <span className="text-[11px] font-bold">{fmtMoney(dueConfirm, card.currency)}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px]" style={{ color: "var(--muted)" }}>Next cycle (unchanged)</span>
                  <span className="text-[11px] font-bold">{fmtMoney(duePlan.nextCycle, card.currency)}</span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={confirmDueChange}
                    disabled={dueBusy}
                    className="flex-1 py-1.5 rounded-lg text-xs font-bold bg-[var(--danger)] dark:bg-[var(--danger)] text-white dark:text-black min-h-[44px] disabled:opacity-50"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setDueConfirm(null)}
                    className="px-3 text-xs min-h-[44px]"
                    style={{ color: "var(--muted)" }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {dueError && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{dueError}</p>}
          </div>
        )}

        {overrideActive && card.id != null && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={clearStatementOverride}
              disabled={dueBusy}
              className="text-[11px] font-semibold underline underline-offset-2 min-h-[44px] disabled:opacity-50"
              style={{ color: "var(--muted)" }}
            >
              Use automatic
            </button>
          </div>
        )}

        {!payment.hasStatement && (
          <p className="text-[11px]" style={{ color: "var(--muted)" }}>Set a cut day to track statement due dates.</p>
        )}

        {!payment.settled && payment.hasStatement && payment.paidSinceCut > 0 && (
          <p className="text-[11px]" style={{ color: "var(--muted)" }}>
            Statement total {fmtMoney(payment.statementTotal, card.currency)} · Already paid {fmtMoney(payment.paidSinceCut, card.currency)}
          </p>
        )}

        {statement != null && nextCycle > 0 && (
          <p className="text-[11px]" style={{ color: "var(--muted)" }}>
            Next statement so far {fmtMoney(nextCycle, card.currency)}
          </p>
        )}

        {!payment.settled && (
          <div className="flex gap-2 mt-1">
            <button
              onClick={() => { setMode("statement"); setAmount(prefill); setError(null); setOpen(true); }}
              className="flex-1 py-2 rounded-lg text-xs font-bold bg-[var(--danger)] dark:bg-[var(--danger)] text-white dark:text-black min-h-[44px]"
            >
              Pay {fmtMoney(Number(prefill), card.currency)}
            </button>
            <button
              onClick={() => { setMode("custom"); setAmount(""); setError(null); setOpen(true); }}
              className="px-3 py-2 rounded-lg text-xs font-bold border border-[var(--danger)] dark:border-[var(--danger)] text-[var(--danger)] min-h-[44px]"
            >
              Other amount
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="mt-3 p-3 rounded-xl bg-[var(--surface)] space-y-2">
      <p className="text-xs font-semibold">Pay {card.name} from:</p>
      <div className="flex items-center gap-2">
        <label htmlFor={`cpb-amount-${card.id}`} className="text-xs text-[var(--muted)] shrink-0">Amount</label>
        <input id={`cpb-amount-${card.id}`} value={amount} onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="e.g. 500" className="flex-1 rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
      </div>
      <p className="text-[11px] text-[var(--muted)] -mt-1">
        {statement != null
          ? mode === "custom"
            ? `Any amount up to ${fmtMoney(owed, card.currency)}. ${remaining > 0 ? `The statement amount is ${fmtMoney(remaining, card.currency)}; more than that goes to the next cycle.` : ""}`
            : `Statement amount due: ${fmtMoney(remaining, card.currency)}. Edit it to pay something else.`
          : "Pre-filled with the full balance owed. Edit to pay part of it, or set a cut day for statement amounts."}
      </p>
      {sources.length === 0 ? (
        <p className="text-xs text-[var(--danger)]">No other {card.currency} account to pay from. Add one first.</p>
      ) : (
        <select value={sourceId} onChange={(e) => setSourceId(e.target.value)} aria-label="Pay from account" className="w-full rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]">
          {sources.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.currency}</option>)}
        </select>
      )}
      {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      <div className="flex gap-2">
        <button onClick={pay} disabled={busy || sources.length === 0} className="flex-1 py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px] disabled:opacity-50">
          {busy ? "Paying…" : mode === "custom" ? "Confirm payment" : "Confirm payoff"}
        </button>
        <button onClick={() => { setOpen(false); setError(null); }} className="px-4 text-xs text-[var(--muted)] min-h-[44px]">cancel</button>
      </div>
    </div>
  );
}

/** Actively asks — once — whether a non-card wallet earns interest, instead
 * of leaving ROI buried behind Edit. Answering "no" still records roiAsked
 * so it doesn't nag again; answering "yes" asks for the rate right there. */
export function RoiPrompt({ wallet }: { wallet: Wallet }) {
  const [asking, setAsking] = useState(false);
  const [pct, setPct] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answerNo() {
    if (wallet.id == null) return;
    try {
      await db.wallets.update(wallet.id, { roiAsked: true });
    } catch {
      /* non-fatal — will just ask again next visit */
    }
  }

  async function confirmYes() {
    const n = Number(pct);
    if (!Number.isFinite(n) || n <= 0) {
      setError("Enter a rate above 0, e.g. 13");
      return;
    }
    if (n > 1000) {
      setError("That rate looks like a typo — 1000%/yr is the most this takes.");
      return;
    }
    if (wallet.id == null) return;
    setBusy(true);
    setError(null);
    try {
      await db.wallets.update(wallet.id, {
        roiAnnualPct: n,
        // Re-anchoring without a rate change would forget the interest already
        // accrued since the old anchor and drop the displayed balance.
        roiRateSince: n === wallet.roiAnnualPct ? wallet.roiRateSince : new Date().toISOString(),
        roiAsked: true,
      });
    } catch {
      setError("Couldn't save. Try again.");
      setBusy(false);
    }
  }

  if (!asking) {
    return (
      <div className="mt-3 flex items-center gap-2">
        <p className="flex-1 text-xs" style={{ color: "var(--muted)" }}>Does {wallet.name} earn interest?</p>
        <button onClick={() => setAsking(true)} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px]" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>Yes</button>
        <button onClick={answerNo} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px]" style={{ background: "var(--surface)", color: "var(--muted)" }}>No</button>
      </div>
    );
  }
  return (
    <div className="mt-3 flex items-center gap-2">
      <label htmlFor={`roi-ask-${wallet.id}`} className="sr-only">Annual interest rate for {wallet.name}</label>
      <input id={`roi-ask-${wallet.id}`} value={pct} onChange={(e) => setPct(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="% per year, e.g. 13" className="flex-1 rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2 text-sm min-h-[44px]" />
      <button onClick={confirmYes} disabled={busy} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px] disabled:opacity-50" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>{busy ? "…" : "Save"}</button>
      {error && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold w-full">{error}</p>}
    </div>
  );
}

/** Actively asks — once — whether a card gives cashback, mirroring
 * RoiPrompt. Answering "no" records cashbackAsked so it doesn't nag again;
 * answering "yes" asks for the rate right there. The rate only applies to
 * purchases logged from now on (see computeCashback in lib/balances.ts) —
 * it never rewrites cashback already earned on past purchases. */
export function CashbackPrompt({ wallet }: { wallet: Wallet }) {
  const [asking, setAsking] = useState(false);
  const [pct, setPct] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answerNo() {
    if (wallet.id == null) return;
    try {
      await db.wallets.update(wallet.id, { cashbackAsked: true });
    } catch {
      /* non-fatal — will just ask again next visit */
    }
  }

  async function confirmYes() {
    const n = Number(pct);
    if (!Number.isFinite(n) || n <= 0) {
      setError("Enter a rate above 0, e.g. 2");
      return;
    }
    if (n > 100) {
      setError("Cashback is a percentage — 100 is the most it can be.");
      return;
    }
    if (wallet.id == null) return;
    setBusy(true);
    setError(null);
    try {
      await db.wallets.update(wallet.id, { cashbackPct: n, cashbackAsked: true });
    } catch {
      setError("Couldn't save. Try again.");
      setBusy(false);
    }
  }

  if (!asking) {
    return (
      <div className="mt-3 flex items-center gap-2">
        <p className="flex-1 text-xs" style={{ color: "var(--muted)" }}>Does {wallet.name} give cashback?</p>
        <button onClick={() => setAsking(true)} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px]" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>Yes</button>
        <button onClick={answerNo} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px]" style={{ background: "var(--surface)", color: "var(--muted)" }}>No</button>
      </div>
    );
  }
  return (
    <div className="mt-3 flex items-center gap-2">
      <label htmlFor={`cashback-ask-${wallet.id}`} className="sr-only">Cashback rate for {wallet.name}</label>
      <input id={`cashback-ask-${wallet.id}`} value={pct} onChange={(e) => setPct(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="% per purchase, e.g. 2" className="flex-1 rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2 text-sm min-h-[44px]" />
      <button onClick={confirmYes} disabled={busy} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px] disabled:opacity-50" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>{busy ? "…" : "Save"}</button>
      {error && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold w-full">{error}</p>}
    </div>
  );
}

/** Actively asks — once — when a card's statements cut, mirroring
 * CashbackPrompt. The cut day drives per-cycle statement amounts (see
 * statementAmount in lib/balances.ts) and a charge logged ON it starts
 * the next cycle; the due day is informational. Declining records
 * corteAsked so it doesn't nag again. */
export function CortePrompt({ wallet }: { wallet: Wallet }) {
  const [asking, setAsking] = useState(false);
  const [corte, setCorte] = useState("");
  const [due, setDue] = useState(() => (wallet.dueDay ? String(wallet.dueDay) : ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answerNo() {
    if (wallet.id == null) return;
    try {
      await db.wallets.update(wallet.id, { corteAsked: true });
    } catch {
      /* non-fatal — will just ask again next visit */
    }
  }

  async function save() {
    const c = Number(corte);
    if (!Number.isFinite(c) || c < 1 || c > 31) {
      setError("Enter a cut day of 1-31");
      return;
    }
    const d = due.trim() === "" ? undefined : Number(due);
    if (d != null && (!Number.isFinite(d) || d < 1 || d > 31)) {
      setError("Due day must be 1-31, or leave it empty");
      return;
    }
    if (wallet.id == null) return;
    // Only write dueDay when the user typed one — an empty field must not
    // wipe a due day set earlier in the edit form.
    const patch: Partial<Wallet> = { corteDay: c, corteAsked: true };
    if (d != null) patch.dueDay = d;
    setBusy(true);
    setError(null);
    try {
      await db.wallets.update(wallet.id, patch);
    } catch {
      setError("Couldn't save. Try again.");
      setBusy(false);
    }
  }

  if (!asking) {
    return (
      <div className="mt-3 flex items-center gap-2">
        <p className="flex-1 text-xs" style={{ color: "var(--muted)" }}>Set {wallet.name}&apos;s statement cycle?</p>
        <button onClick={() => setAsking(true)} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px]" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>Yes</button>
        <button onClick={answerNo} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px]" style={{ background: "var(--surface)", color: "var(--muted)" }}>No</button>
      </div>
    );
  }
  return (
    <div className="mt-3 space-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor={`corte-ask-${wallet.id}`} className="sr-only">Cut day for {wallet.name}</label>
        <input id={`corte-ask-${wallet.id}`} value={corte} onChange={(e) => setCorte(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" placeholder="Cut day of month, 1-31" className="flex-1 rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2 text-sm min-h-[44px]" />
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor={`corte-due-${wallet.id}`} className="sr-only">Due day for {wallet.name}</label>
        <input id={`corte-due-${wallet.id}`} value={due} onChange={(e) => setDue(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" placeholder="Due day (optional), 1-31" className="flex-1 rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2 text-sm min-h-[44px]" />
        <button onClick={save} disabled={busy} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px] disabled:opacity-50" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>{busy ? "…" : "Save"}</button>
      </div>
      {error && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{error}</p>}
    </div>
  );
}

/** One-time action: post a card's cashbackOpening baseline (cashback earned
 * before Blink started tracking it) as a real income transaction, crediting
 * it to the same funds wallet that receives this card's cashback instead of
 * leaving it as a display-only number forever. Gated by
 * cashbackOpeningApplied so it can only fire once — re-running it would
 * credit the same starting amount to the funds twice. */
export function ApplyCashbackOpeningBanner({ wallet, wallets }: { wallet: Wallet; wallets: Wallet[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const destination = cashbackDestinationWallet(wallet, wallets);

  async function apply() {
    const amount = wallet.cashbackOpening;
    const dest = cashbackDestinationWallet(wallet, wallets);
    if (!amount || amount <= 0 || wallet.id == null || dest?.id == null) return;
    setBusy(true);
    setError(null);
    try {
      const now = new Date().toISOString();
      // Compute the deterministic id before the transaction; awaiting a
      // non-IndexedDB promise inside lets the transaction auto-commit.
      const creditId = await stableId(`cashback-opening:${wallet.id}`);
      // Atomic: the credit transaction and the applied flag post together,
      // so a crash between the two can never re-offer (and double-post) it.
      await db.transaction("rw", [db.transactions, db.wallets], async () => {
        await db.transactions.add({
          id: creditId,
          type: "income",
          amount: roundCents(amount),
          currency: dest.currency,
          walletId: dest.id!,
          note: "Cashback starting balance applied",
          date: now,
          createdAt: now,
        });
        await db.wallets.update(wallet.id!, { cashbackOpeningApplied: true });
      });
    } catch {
      setError("Couldn't apply it. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center gap-2">
        <p className="flex-1 text-[11px]" style={{ color: "var(--muted)" }}>
          {destination
            ? "Still just a running total — hasn't been added to your funds yet."
            : `No ${wallet.currency} cash, bank, or other wallet to add this cashback to.`}
        </p>
        <button onClick={apply} disabled={busy || !destination} className="px-3 py-2 rounded-lg text-xs font-bold min-h-[44px] disabled:opacity-50 shrink-0" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>
          {busy ? "…" : "Add to funds"}
        </button>
      </div>
      {error && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{error}</p>}
    </div>
  );
}

export function CategoryManager({ categories }: { categories: Category[] }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [parentId, setParentId] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  async function save() {
    setError(null);
    if (!name.trim()) return;
    try {
      await db.categories.add({
        id: newId(),
        name: name.trim().slice(0, 30),
        icon: "•",
        color: assignColor(categories.map((c) => c.color)),
        kind,
        parentId: parentId || undefined,
      });
      setName(""); setShowForm(false);
    } catch {
      setError("Couldn't save the category.");
    }
  }

  async function remove(c: Category) {
    if (c.id == null) return;
    const countRefs = async () => {
      const [txCount, childCount] = await Promise.all([
        db.transactions.where("categoryId").equals(c.id!).count(),
        db.categories.where("parentId").equals(c.id!).count(),
      ]);
      const budCount = await db.budgets.filter((b) => b.categoryId === c.id).count();
      const recCount = await db.recurring.filter((r) => r.categoryId === c.id).count();
      const instCount = await db.installments.filter((i) => i.categoryId === c.id).count();
      return { txCount, childCount, budCount, recCount, instCount };
    };
    const describeRefs = (r: { txCount: number; childCount: number; budCount: number }) =>
      `${r.txCount} transactions, ${r.childCount} subcategories, ${r.budCount} budgets`;
    try {
      const refs = await countRefs();
      if (refs.txCount + refs.childCount + refs.budCount + refs.recCount + refs.instCount > 0) {
        setError(`"${c.name}" is in use (${describeRefs(refs)}). Rename it or stop using it instead.`);
        return;
      }
    } catch {
      setError("Couldn't delete the category. Close and reopen the app, then try again.");
      return;
    }
    if (!confirm(`Delete "${c.name}"?`)) return;
    try {
      await db.transaction("rw", [db.categories, db.transactions, db.budgets, db.recurring, db.installments], async () => {
        // Re-check inside the write transaction: a save in another tab may
        // have landed between the check and the confirm.
        const refs = await countRefs();
        if (refs.txCount + refs.childCount + refs.budCount + refs.recCount + refs.instCount > 0) throw new Error("referenced");
        await db.categories.delete(c.id!);
      });
    } catch (err) {
      setError(err instanceof Error && err.message === "referenced"
        ? `"${c.name}" gained linked items just now — rename it or stop using it instead.`
        : "Couldn't delete the category. Close and reopen the app, then try again.");
    }
  }

  const parents = categories.filter((c) => !c.parentId && c.kind === kind);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {categories.map((c) => (
          <span key={c.id} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[var(--surface)] text-xs font-semibold">
            <CategoryIcon icon={c.icon} name={c.name} size={14} /> {c.parentId ? "↳ " : ""}{c.name}
            <button className="text-[var(--muted)] dark:text-[var(--muted)] ml-1 min-w-[44px] min-h-[44px] inline-flex items-center justify-center" aria-label={`Delete category ${c.name}`} onClick={() => remove(c)}>×</button>
          </span>
        ))}
      </div>
      {!showForm ? (
        <button onClick={() => { setError(null); setShowForm(true); }} aria-expanded={false} aria-controls="category-form" className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> Add category
        </button>
      ) : (
      <div id="category-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
        <p className="text-xs font-bold text-[var(--muted)]">NEW CATEGORY / SUBCATEGORY</p>
        <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Category name" className="w-full rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
        <div className="flex gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value as "expense" | "income")} aria-label="Type" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            <option value="expense">Expense</option>
            <option value="income">Income</option>
          </select>
          <select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="Parent category" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            <option value="">No parent (top level)</option>
            {parents.map((p) => <option key={p.id} value={p.id}>↳ {p.name}</option>)}
          </select>
        </div>
        <button onClick={save} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">Add category</button>
        <button onClick={() => { setError(null); setShowForm(false); }} className="w-full text-xs text-[var(--muted)] min-h-[44px]">cancel</button>
        {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      </div>
      )}
    </div>
  );
}

export function BudgetManager({ budgets, categories, wallets }: { budgets: Budget[]; categories: Category[]; wallets: Wallet[] }) {
  const [label, setLabel] = useState("");
  const [limit, setLimit] = useState("");
  const [period, setPeriod] = useState<Budget["period"]>("month");
  const [currency, setCurrency] = useState<Currency>("MXN");
  const [categoryId, setCategoryId] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const currencyOptions = currencyOptionsFor(wallets, currency);

  async function save() {
    setError(null);
    if (!label.trim() || !(Number(limit) > 0)) return;
    const limitNum = Number(limit);
    if (!Number.isFinite(limitNum) || limitNum <= 0) return;
    try {
      await db.budgets.add({ id: newId(), label: label.trim().slice(0, 40), limit: roundCents(limitNum), period, currency, categoryId: categoryId || null });
      setLabel(""); setLimit(""); setShowForm(false);
    } catch {
      setError("Couldn't save the budget.");
    }
  }

  function cancelCreate() {
    setError(null); setLabel(""); setLimit(""); setPeriod("month"); setCurrency("MXN"); setCategoryId(""); setShowForm(false);
  }

  return (
    <div className="space-y-3">
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))]">
        {budgets.map((b) => (
          <li key={b.id} className="min-w-0 flex items-center gap-2 p-3 rounded-2xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none">
            <div className="flex-1">
              <p className="text-sm font-bold">{b.label}</p>
              <p className="text-[11px] text-[var(--muted)]">{b.period === "month" ? "Monthly" : b.period === "week" ? "Weekly" : "Yearly"} · {fmtMoney(b.limit, b.currency)}{b.categoryId ? ` · ${categories.find((c) => c.id === b.categoryId)?.name ?? "(deleted category)"} + subcategories` : " · all spending"}</p>
            </div>
            <button className="p-2.5 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Delete budget ${b.label}`} onClick={() => { if (b.id != null && confirm("Delete budget?")) db.budgets.delete(b.id).catch(() => setError("Couldn't delete the budget.")); }}><Trash2 size={15} /></button>
          </li>
        ))}
        {budgets.length === 0 && <p className="text-xs text-[var(--muted)]">No budgets. Create a monthly one to avoid overdrawing your card.</p>}
      </ul>
      {!showForm ? (
        <button onClick={() => { setError(null); setShowForm(true); }} aria-expanded={false} aria-controls="budget-form" className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> Add budget
        </button>
      ) : (
      <div id="budget-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
        <input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder="E.g. Food for the month" aria-label="Budget name" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
        <div className="flex flex-wrap gap-2">
          <input value={limit} onChange={(e) => setLimit(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Limit" aria-label="Limit" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          <select value={period} onChange={(e) => setPeriod(e.target.value as Budget["period"])} aria-label="Period" className="rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            <option value="week">Weekly</option>
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </select>
          <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)} aria-label="Currency" className="rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            {currencyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Budget category" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
          <option value="">All spending (total)</option>
          {categories.filter((c) => c.kind === "expense" && !c.parentId).map((c) => <option key={c.id} value={c.id}>{c.name} (+ subs)</option>)}
        </select>
        <button onClick={save} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">Add budget</button>
        <button onClick={cancelCreate} className="w-full text-xs text-[var(--muted)] min-h-[44px]">cancel</button>
        {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      </div>
      )}
    </div>
  );
}

export function SavingsGoalsManager({
  goals,
  contributions,
  wallets,
}: {
  goals: SavingsGoal[];
  contributions: GoalContribution[];
  wallets: Wallet[];
}) {
  const today = formatDateOnly(new Date());
  const [showGoalForm, setShowGoalForm] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [targetAmount, setTargetAmount] = useState("");
  const [currency, setCurrency] = useState<Currency>("MXN");
  const [targetDate, setTargetDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [contribGoalId, setContribGoalId] = useState<string | null>(null);
  const [contribAmount, setContribAmount] = useState("");
  const [contribDate, setContribDate] = useState(today);
  const [contribNote, setContribNote] = useState("");
  const [contribError, setContribError] = useState<string | null>(null);
  const currencyOptions = currencyOptionsFor(wallets, currency);

  function resetGoalForm() {
    setEditingGoalId(null); setName(""); setTargetAmount(""); setCurrency("MXN");
    setTargetDate(""); setError(null); setShowGoalForm(false);
  }

  function openCreate() {
    setEditingGoalId(null); setName(""); setTargetAmount(""); setCurrency("MXN");
    setTargetDate(""); setError(null); setShowGoalForm(true);
  }

  function openEdit(goal: SavingsGoal) {
    setEditingGoalId(goal.id ?? null);
    setName(goal.name); setTargetAmount(String(goal.targetAmount));
    setCurrency(goal.currency); setTargetDate(goal.targetDate ?? "");
    setError(null); setShowGoalForm(true);
  }

  async function saveGoal() {
    setError(null);
    const input = {
      name,
      targetAmount: Number(targetAmount.replace(",", ".")),
      currency,
      targetDate: targetDate || undefined,
    };
    const invalid = validateSavingsGoalInput(input);
    if (invalid) { setError(invalid); return; }
    try {
      if (editingGoalId) await updateSavingsGoal(editingGoalId, input);
      else await createSavingsGoal(input);
      resetGoalForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the goal.");
    }
  }

  async function removeGoal(goal: SavingsGoal) {
    if (goal.id == null) return;
    if (!confirm(`Delete "${goal.name}" and all its contributions?`)) return;
    try {
      await deleteSavingsGoal(goal.id);
    } catch {
      setError("Couldn't delete the goal.");
    }
  }

  function openContribution(goalId: string) {
    setContribGoalId(goalId); setContribAmount(""); setContribDate(today);
    setContribNote(""); setContribError(null);
  }

  async function saveContribution(goalId: string) {
    setContribError(null);
    const input = {
      goalId,
      amount: Number(contribAmount.replace(",", ".")),
      date: contribDate,
      note: contribNote || undefined,
    };
    const invalid = validateContributionInput(input);
    if (invalid) { setContribError(invalid); return; }
    try {
      await addGoalContribution(input);
      setContribGoalId(null); setContribAmount(""); setContribDate(today); setContribNote(""); setContribError(null);
    } catch (err) {
      setContribError(err instanceof Error ? err.message : "Couldn't add the contribution.");
    }
  }

  async function removeContribution(c: GoalContribution) {
    if (c.id == null) return;
    if (!confirm(`Delete this ${fmtMoney(c.amount, goals.find((g) => g.id === c.goalId)?.currency ?? "MXN")} contribution?`)) return;
    try {
      await deleteGoalContribution(c.id);
    } catch {
      setError("Couldn't delete the contribution.");
    }
  }

  const now = new Date();
  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))]">
        {goals.map((goal) => {
          const progress = goalProgress(goal, contributions, now);
          const rows = contributions.filter((c) => c.goalId === goal.id);
          return (
            <li key={goal.id} className="min-w-0 p-3 rounded-2xl border border-[var(--card-border)] space-y-2">
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold">{goal.name}</p>
                  <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                    {fmtMoney(progress.savedTotal, goal.currency)} of {fmtMoney(goal.targetAmount, goal.currency)}
                    {progress.daysLeft != null ? ` · ${progress.daysLeft} days left` : ""}
                    {progress.suggestedMonthly != null ? ` · suggested ${fmtMoney(progress.suggestedMonthly, goal.currency)}/mo` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-0.5">
                  <button onClick={() => openEdit(goal)} className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Edit goal ${goal.name}`} style={{ color: "var(--muted)" }}><Pencil size={14} /></button>
                  <button onClick={() => removeGoal(goal)} className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Delete goal ${goal.name}`} style={{ color: "var(--muted)" }}><Trash2 size={14} /></button>
                </div>
              </div>
              <div className="progress-track"><div className="progress-fill" style={{ width: `${progress.progressPct}%` }} /></div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                  {progress.remaining > 0 ? `${fmtMoney(progress.remaining, goal.currency)} left` : "Goal reached"}
                </p>
                <button onClick={() => openContribution(goal.id!)} className="px-3 py-2 rounded-xl bg-[var(--accent-fill)] text-white text-xs font-bold min-h-[44px]">Add contribution</button>
              </div>
              {contribGoalId === goal.id && (
                <div className="p-2.5 rounded-xl bg-[var(--surface)] space-y-2">
                  <div className="flex gap-2">
                    <input value={contribAmount} onChange={(e) => setContribAmount(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Amount" aria-label="Contribution amount" className="flex-1 rounded-lg border border-[var(--card-border)] bg-transparent px-2.5 py-2 text-sm min-h-[44px]" />
                    <input type="date" value={contribDate} onChange={(e) => setContribDate(e.target.value)} aria-label="Contribution date" className="rounded-lg border border-[var(--card-border)] bg-transparent px-2.5 py-2 text-sm min-h-[44px]" />
                  </div>
                  <input value={contribNote} maxLength={80} onChange={(e) => setContribNote(e.target.value)} placeholder="Note (optional)" aria-label="Contribution note" className="w-full rounded-lg border border-[var(--card-border)] bg-transparent px-2.5 py-2 text-sm min-h-[44px]" />
                  {contribError && <p role="alert" className="text-[11px] text-[var(--danger)] font-semibold">{contribError}</p>}
                  <div className="flex gap-2">
                    <button onClick={() => saveContribution(goal.id!)} className="flex-1 py-2 rounded-lg bg-[var(--accent-fill)] text-white text-xs font-bold min-h-[44px]">Save contribution</button>
                    <button onClick={() => { setContribGoalId(null); setContribError(null); }} className="px-3 text-xs min-h-[44px]" style={{ color: "var(--muted)" }}>cancel</button>
                  </div>
                </div>
              )}
              {rows.length > 0 && (
                <ul className="space-y-1 pt-1" style={{ borderTop: "1px dotted var(--line-strong)" }}>
                  {rows.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 text-[11px]">
                      <span className="flex-1 truncate" style={{ color: "var(--muted)" }}>
                        {parseDateOnly(c.date)?.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) ?? c.date}
                        {c.note ? ` · ${c.note}` : ""}
                      </span>
                      <span className="font-semibold tabular">{fmtMoney(c.amount, goal.currency)}</span>
                      <button onClick={() => removeContribution(c)} aria-label={`Delete contribution of ${fmtMoney(c.amount, goal.currency)}`} className="p-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center" style={{ color: "var(--muted)" }}><Trash2 size={12} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {goals.length === 0 && <li className="text-xs" style={{ color: "var(--muted)" }}>No savings goals yet. Create one to track progress toward a target.</li>}
      </ul>
      {!showGoalForm ? (
        <button onClick={openCreate} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> Add savings goal
        </button>
      ) : (
        <div id="goal-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Goal name (e.g. Trip)" aria-label="Goal name" className="w-full rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          <div className="flex flex-wrap gap-2">
            <input value={targetAmount} onChange={(e) => setTargetAmount(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Target amount" aria-label="Goal target amount" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
            <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)} aria-label="Goal currency" className="w-24 rounded-xl border border-[var(--card-border)] bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
              {currencyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <label className="block text-xs" style={{ color: "var(--muted)" }}>
            Target date (optional)
            <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} aria-label="Goal target date" className="field-input w-full mt-1 text-sm" style={{ background: "var(--card)" }} />
          </label>
          <button onClick={saveGoal} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">{editingGoalId ? "Save goal" : "Add savings goal"}</button>
          <button onClick={resetGoalForm} className="w-full text-xs min-h-[44px]" style={{ color: "var(--muted)" }}>cancel</button>
        </div>
      )}
    </div>
  );
}

function fmtInstallmentMonth(dateStr: string | null): string {
  if (!dateStr) return "—";
  const d = parseDateOnly(dateStr);
  return d ? d.toLocaleDateString("en-US", { month: "short", year: "numeric" }) : dateStr;
}

export function InstallmentManager({
  installments,
  wallets,
  categories,
  transactions,
}: {
  installments: Installment[];
  wallets: Wallet[];
  categories: Category[];
  transactions?: Transaction[];
}) {
  const today = formatDateOnly(new Date());
  const activeCards = wallets.filter((w) => !w.archived && w.kind === "card");
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [walletId, setWalletId] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [months, setMonths] = useState("6");
  const [firstPaymentDate, setFirstPaymentDate] = useState(today);
  const [categoryId, setCategoryId] = useState("");
  const [postPurchase, setPostPurchase] = useState(true);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setEditingId(null); setLabel(""); setWalletId(""); setTotalAmount(""); setMonths("6");
    setFirstPaymentDate(today); setCategoryId(""); setPostPurchase(true); setError(null); setShowForm(false);
  }

  function openCreate() {
    setEditingId(null); setLabel(""); setTotalAmount(""); setMonths("6");
    setWalletId(activeCards[0]?.id ?? "");
    setFirstPaymentDate(today); setCategoryId(""); setPostPurchase(true); setError(null); setShowForm(true);
  }

  function openEdit(inst: Installment) {
    if (inst.kind === "recurring") return;
    setEditingId(inst.id ?? null);
    setLabel(inst.label);
    setWalletId(inst.walletId);
    setTotalAmount(String(inst.totalAmount));
    setMonths(String(inst.months));
    setFirstPaymentDate(inst.firstPaymentDate);
    setCategoryId(inst.categoryId ?? "");
    setPostPurchase(false);
    setError(null);
    setShowForm(true);
  }

  async function save() {
    setError(null);
    const input = {
      label,
      walletId,
      totalAmount: Number(totalAmount.replace(",", ".")),
      months: Number(months),
      firstPaymentDate,
      categoryId: categoryId || undefined,
    };
    const invalid = validateInstallmentInput(input);
    if (invalid) { setError(invalid); return; }
    try {
      if (editingId) await updateInstallment(editingId, input);
      else await createInstallment({ ...input, postPurchase });
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the installment.");
    }
  }

  async function remove(inst: Installment) {
    if (inst.id == null) return;
    if (!confirm(`Delete "${inst.label}"? ${inst.purchaseTransactionId ? "The purchase expense stays in your history." : ""}`)) return;
    try {
      await db.installments.delete(inst.id);
    } catch {
      setError("Couldn't delete the installment.");
    }
  }

  async function payEarly(inst: Installment, amount: number, card: Wallet, currency: Currency) {
    if (inst.id == null || payingId != null) return;
    if (!Number.isFinite(amount) || amount <= 0) return;
    const corteDay = card.corteDay;
    let where = "It will be logged on the card now.";
    if (corteDay != null && card.id != null) {
      const nowCheck = new Date();
      const statement = transactions ? statementAmount(card, transactions, nowCheck) : undefined;
      const paidSinceCut = transactions ? creditsSinceCut(card.id, transactions, lastCutDate(corteDay, nowCheck).getTime()) : 0;
      const hasOpenDue = statement == null || roundCents(statement - paidSinceCut) > 0;
      where = hasOpenDue
        ? "It will be added to the current card cycle."
        : "This statement is already paid, so it will go on the next statement.";
    }
    if (!confirm(`Pay ${fmtMoney(amount, currency)} for "${inst.label}" early? ${where}`)) return;
    setPayingId(inst.id);
    setError(null);
    try {
      await payInstallmentEarly(inst.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't pay the installment early.");
    } finally {
      setPayingId(null);
    }
  }

  const now = new Date();
  const rows = installments.map((inst) => ({
    inst,
    card: installmentCard(wallets, inst.walletId),
    schedule: installmentSchedule(inst, now),
  }));
  const activeCurrencies = [...new Set(rows.filter((r) => r.schedule.remainingCount > 0).map((r) => r.card?.currency ?? "MXN"))];
  const summaries = activeCurrencies.map((currency) => ({
    currency,
    summary: summarizeInstallments(installments.filter((i) => (installmentCard(wallets, i.walletId)?.currency ?? "MXN") === currency), now),
  }));

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      {summaries.map(({ currency, summary }) => (
        <div key={currency} className="grid grid-cols-3 gap-2 p-3 rounded-2xl border border-[var(--card-border)]">
          <div>
            <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>Monthly</p>
            <p className="text-sm font-bold tabular">{fmtMoney(summary.monthlyTotal, currency)}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>Still to pay</p>
            <p className="text-sm font-bold tabular">{fmtMoney(summary.remainingTotal, currency)}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>Payoff</p>
            <p className="text-sm font-bold">{fmtInstallmentMonth(summary.payoffDate)}</p>
          </div>
        </div>
      ))}
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))]">
        {rows.map(({ inst, card, schedule }) => {
          const currency = card?.currency ?? "MXN";
          const cardLabel = card ? `${card.name}${card.archived ? " (archived)" : ""}` : "Unavailable card";
          const done = schedule.remainingCount <= 0;
          const pct = inst.months > 0 ? Math.min(100, (schedule.paidCount / inst.months) * 100) : 100;
          return (
            <li key={inst.id} className="min-w-0 p-3 rounded-2xl border border-[var(--card-border)] space-y-2">
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold">{inst.label}</p>
                  <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                    {inst.kind === "recurring" ? "Recurring · " : ""}{cardLabel} · {schedule.paidCount}/{inst.months} paid · ends {fmtInstallmentMonth(schedule.payoffDate)}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-semibold tabular whitespace-nowrap">{fmtMoney(schedule.monthlyAmount, currency)}<span className="text-[10px] font-normal">/mo</span></p>
                  <p className="text-[10px] tabular whitespace-nowrap" style={{ color: "var(--muted)" }}>Total {fmtMoney(inst.totalAmount, currency)}</p>
                </div>
              </div>
              <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                  {done ? "Completed" : `${fmtMoney(schedule.remainingTotal, currency)} left`}
                </p>
                <div className="flex items-center gap-1">
                  {inst.kind === "recurring" && !done && card && (
                    <button
                      onClick={() => payEarly(inst, schedule.nextPaymentAmount ?? schedule.monthlyAmount, card, currency)}
                      disabled={payingId != null}
                      aria-label={`Pay next installment of ${inst.label} early`}
                      className="px-2.5 py-2 rounded-lg text-xs font-bold bg-[var(--accent-fill)] text-white min-h-[44px] disabled:opacity-50"
                    >
                      {payingId === inst.id ? "Paying…" : "Pay early"}
                    </button>
                  )}
                  {inst.kind !== "recurring" && (
                    <button onClick={() => openEdit(inst)} className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Edit installment ${inst.label}`} style={{ color: "var(--muted)" }}><Pencil size={14} /></button>
                  )}
                  <button onClick={() => remove(inst)} className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Delete installment ${inst.label}`} style={{ color: "var(--muted)" }}><Trash2 size={14} /></button>
                </div>
              </div>
            </li>
          );
        })}
        {installments.length === 0 && <li className="text-xs" style={{ color: "var(--muted)" }}>No installment purchases yet. Add one to track monthly payments and payoff date.</li>}
      </ul>
      {!showForm ? (
        <button onClick={openCreate} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> Add installment purchase
        </button>
      ) : (
        <div id="installment-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
          <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Purchase name (e.g. Flights)" aria-label="Installment name" className="w-full rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          <div className="flex flex-wrap gap-2">
            <select value={walletId} onChange={(e) => setWalletId(e.target.value)} aria-label="Installment card" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
              <option value="">Pick a card</option>
              {wallets.filter((w) => w.kind === "card" && (!w.archived || w.id === walletId)).map((w) => <option key={w.id} value={w.id}>{w.name}{w.archived ? " (archived)" : ""}</option>)}
            </select>
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Installment category" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
              <option value="">No category</option>
              {categories.filter((c) => c.kind === "expense").map((c) => <option key={c.id} value={c.id}>{c.parentId ? "↳ " : ""}{c.name}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap gap-2">
            <input value={totalAmount} onChange={(e) => setTotalAmount(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Total amount" aria-label="Installment total" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
            <input value={months} onChange={(e) => setMonths(e.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" placeholder="Months" aria-label="Installment months" className="w-24 rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          </div>
          <label className="block text-xs" style={{ color: "var(--muted)" }}>
            First payment date
            <input type="date" value={firstPaymentDate} onChange={(e) => setFirstPaymentDate(e.target.value)} aria-label="First payment date" className="field-input w-full mt-1 text-sm" style={{ background: "var(--card)" }} />
          </label>
          {!editingId && (
            <label className="flex items-center gap-2 text-xs min-h-[44px]" style={{ color: "var(--muted)" }}>
              <input type="checkbox" checked={postPurchase} onChange={(e) => setPostPurchase(e.target.checked)} />
              Add purchase to card balance
            </label>
          )}
          <button onClick={save} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">{editingId ? "Save changes" : "Add installment purchase"}</button>
          <button onClick={reset} className="w-full text-xs min-h-[44px]" style={{ color: "var(--muted)" }}>cancel</button>
        </div>
      )}
    </div>
  );
}

export function DebtManager({ debts, wallets }: { debts: Debt[]; wallets: Wallet[] }) {
  const [person, setPerson] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<Currency>("MXN");
  const [direction, setDirection] = useState<Debt["direction"]>("owed");
  const [dueDay, setDueDay] = useState("");
  const [monthlyPayment, setMonthlyPayment] = useState("");
  const [settling, setSettling] = useState<string | null>(null);
  const [settleWallet, setSettleWallet] = useState<string>("");
  const [settleBusy, setSettleBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currencyOptions = currencyOptionsFor(wallets, currency);

  async function save() {
    const amtNum = Number(amount);
    if (!person.trim() || !Number.isFinite(amtNum) || amtNum <= 0) {
      setError("Enter a name and an amount greater than 0.");
      return;
    }
    const dayRaw = dueDay.trim();
    const monthlyRaw = monthlyPayment.trim();
    const dayNum = dayRaw ? Number(dayRaw) : undefined;
    const monthlyNum = monthlyRaw ? Number(monthlyRaw.replace(",", ".")) : undefined;
    if (dayNum !== undefined && (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31)) {
      setError("Due day must be a whole number from 1 to 31.");
      return;
    }
    if (monthlyNum !== undefined && (!Number.isFinite(monthlyNum) || monthlyNum <= 0)) {
      setError("Monthly payment must be greater than 0.");
      return;
    }
    try {
      await db.debts.add({
        id: newId(), person: person.trim().slice(0, 30), amount: roundCents(amtNum), currency, direction,
        ...(dayNum !== undefined ? { dueDay: dayNum } : {}),
        ...(monthlyNum !== undefined ? { monthlyPayment: roundCents(monthlyNum) } : {}),
        createdAt: new Date().toISOString(),
      });
      setPerson(""); setAmount(""); setCurrency("MXN"); setDirection("owed");
      setDueDay(""); setMonthlyPayment(""); setShowForm(false); setError(null);
    } catch {
      setError("Couldn't save the debt. Try again.");
    }
  }

  function cancelCreate() {
    setPerson(""); setAmount(""); setCurrency("MXN"); setDirection("owed");
    setDueDay(""); setMonthlyPayment(""); setShowForm(false); setError(null);
  }

  /** Saldar puede ser solo lista, o lista + movimiento real en una tarjeta. */
  async function settle(d: Debt, withMovement: boolean) {
    if (d.id == null || settleBusy) return;
    try {
      const w = withMovement ? wallets.find((x) => String(x.id) === settleWallet) : undefined;
      if (withMovement) {
        if (!w) {
          setError("Pick the card or account where the money moved.");
          return;
        }
        if (w.currency !== d.currency) {
          setError(`"${w.name}" is ${w.currency} but the debt is ${d.currency}. Use a ${d.currency} account.`);
          return;
        }
        if (!Number.isFinite(d.amount) || d.amount <= 0) return;
      }
      setSettleBusy(true);
      // Atomic: a crash between the add and the update would otherwise
      // re-post the movement on the next settle attempt.
      await db.transaction("rw", [db.transactions, db.debts], async () => {
        if (withMovement) {
          const now = new Date().toISOString();
          const settleType = d.direction === "owed" ? "income" : "expense";
          const amt = roundCents(d.amount);
          await db.transactions.add({
            id: newId(),
            // Me pagaron lo que me debían = ingreso · Pagué lo que debía = gasto.
            // A debt settlement is not a purchase, so it never earns
            // cashback (see computeCashback) — no cashbackEarned field.
            type: settleType,
            amount: amt,
            currency: d.currency,
            walletId: w!.id!,
            note: `Debt: ${d.person}`,
            date: now,
            createdAt: now,
          });
        }
        await db.debts.update(d.id!, { settled: true });
      });
      setSettling(null);
    } catch {
      setError("Couldn't settle.");
    } finally {
      setSettleBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-[var(--muted)]">Checklist: settling just marks it, unless you also log the movement on a card.</p>
      {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))]">
        {debts.filter((d) => !d.settled).map((d) => (
          <li key={d.id} className="min-w-0 p-3 rounded-2xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[160px]">
                <p className="text-sm font-bold">{d.person}</p>
                <p className="text-[11px] text-[var(--muted)]">
                  {d.direction === "owed" ? "Owes me" : "I owe"} · {fmtMoney(d.amount, d.currency)}
                  {d.dueDay != null ? ` · due day ${d.dueDay}` : ""}{d.monthlyPayment != null ? ` · ${fmtMoney(d.monthlyPayment, d.currency)}/mo` : ""}
                </p>
              </div>
              <button className="text-xs font-bold text-[var(--muted)] px-2 py-2 min-h-[44px]" onClick={() => { if (d.id != null && confirm(`Mark as settled (without moving money)?`)) db.debts.update(d.id!, { settled: true }).catch(() => setError("Couldn't mark as settled.")); }}>mark only</button>
              <button className="text-xs font-bold text-[var(--accent)] px-2 py-2 min-h-[44px]" onClick={() => { setSettling(d.id!); setSettleWallet(""); }}>settle…</button>
              <button className="p-2 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label={`Delete debt for ${d.person}`} onClick={() => { if (d.id != null && confirm("Delete this record?")) db.debts.delete(d.id).catch(() => setError("Couldn't delete.")); }}><Trash2 size={14} /></button>
            </div>
            {settling === d.id && (
              <div className="flex flex-wrap gap-2 mt-2">
                <select value={settleWallet} onChange={(e) => setSettleWallet(e.target.value)} aria-label="Account for the movement" className="flex-1 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2 text-xs min-h-[44px]">
                  <option value="">Which account did it move in?</option>
                  {wallets.filter((w) => !w.archived).map((w) => <option key={w.id} value={w.id}>{w.name} · {w.currency}</option>)}
                </select>
                <button onClick={() => settle(d, true)} disabled={settleBusy} className="px-3 rounded-xl bg-[var(--accent-fill)] text-white text-xs font-bold min-h-[44px] disabled:opacity-50">
                  {settleBusy ? "settling…" : `settle & log ${d.direction === "owed" ? "income" : "expense"}`}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {!showForm ? (
        <button onClick={() => { setShowForm(true); }} aria-expanded={false} aria-controls="debt-form" className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> Add debt
        </button>
      ) : (
      <div id="debt-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
        <div className="flex flex-wrap gap-2">
          <input value={person} maxLength={30} onChange={(e) => setPerson(e.target.value)} placeholder="Who? (first name)" aria-label="Person" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          <input value={amount} onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Amount" aria-label="Amount" className="w-28 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
        </div>
        <div className="flex flex-wrap gap-2">
          <select value={direction} onChange={(e) => setDirection(e.target.value as Debt["direction"])} aria-label="Direction" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            <option value="owed">They owe me</option>
            <option value="owe">I owe</option>
          </select>
          <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)} aria-label="Currency" className="w-24 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-sm min-h-[44px]">
            {currencyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={dueDay} onChange={(e) => setDueDay(e.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" placeholder="Due day 1-31 (optional)" aria-label="Debt due day" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          <input value={monthlyPayment} onChange={(e) => setMonthlyPayment(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Monthly payment (optional)" aria-label="Debt monthly payment" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
        </div>
        <button onClick={save} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">Add debt</button>
        <button onClick={cancelCreate} className="w-full text-xs text-[var(--muted)] min-h-[44px]">cancel</button>
      </div>
      )}
    </div>
  );
}


export function RecurringManager({
  payments,
  wallets,
  categories,
}: {
  payments: RecurringPayment[];
  wallets: Wallet[];
  categories: Category[];
}) {
  const todayInput = () => dateInputFromIso(new Date().toISOString());
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [rtype, setRtype] = useState<Recurring["type"]>("expense");
  const [walletId, setWalletId] = useState<string>("");
  const [toWalletId, setToWalletId] = useState<string>("");
  const [categoryId, setCategoryId] = useState<string>("");
  const [frequency, setFrequency] = useState<Recurring["frequency"]>("monthly");
  const [startDate, setStartDate] = useState(todayInput);
  const [hasEnd, setHasEnd] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [tag, setTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [logBusy, setLogBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<RecurringPayment | null>(null);

  const activeWallets = wallets.filter((w) => !w.archived);
  const sourceWallet = wallets.find((x) => String(x.id) === walletId);
  const destOptions = rtype === "transfer" && sourceWallet
    ? activeWallets.filter((x) => x.id !== sourceWallet.id && x.currency === sourceWallet.currency)
    : [];

  const activePayments = payments.filter((p) => p.active !== false);
  const endedPayments = payments.filter((p) => p.active === false);
  const monthlyTotals = recurringMonthlyTotals(payments);
  const summaryCurrencies = [...new Set(activePayments.filter((p) => p.valid).map((p) => p.currency))].sort();
  const summaryTiles = summaryCurrencies.map((currency) => ({
    currency,
    activeCount: activePayments.filter((p) => p.valid && p.currency === currency).length,
    monthly: monthlyTotals.find((row) => row.currency === currency)?.total ?? 0,
  }));

  function startEdit(p: RecurringPayment) {
    setLabel(p.label); setAmount(String(p.amount)); setRtype(p.type);
    setWalletId(String(p.walletId)); setToWalletId(p.toWalletId != null ? String(p.toWalletId) : "");
    setCategoryId(p.categoryId != null ? String(p.categoryId) : "");
    setFrequency(p.frequency); setHasEnd(!!p.endDate); setEndDate(p.endDate ?? "");
    setStartDate(dateInputFromIso(p.nextDate)); setTag(p.tag ?? "");
    setEditing(p); setShowForm(true); setError(null);
  }

  async function save() {
    setError(null);
    const w = activeWallets.find((x) => String(x.id) === walletId);
    const amtNum = Number(amount);
    if (!label.trim() || !Number.isFinite(amtNum) || amtNum <= 0) {
      setError("Name and amount are missing.");
      return;
    }
    if (!w) {
      setError("Pick the card or account.");
      return;
    }
    const dest = rtype === "transfer" ? destOptions.find((x) => String(x.id) === toWalletId) : undefined;
    if (rtype === "transfer" && !dest) {
      setError("Pick a different destination account with the same currency.");
      return;
    }
    const start = parseDateInput(startDate);
    if (!start) {
      setError("Pick a valid start date.");
      return;
    }
    if (hasEnd) {
      if (!endDate) {
        setError("Pick an end date.");
        return;
      }
      const end = new Date(endDate.slice(0, 10) + "T23:59:59.999");
      if (Number.isNaN(end.getTime())) {
        setError("Pick a valid end date.");
        return;
      }
      if (end.getTime() < new Date().getTime()) {
        setError("The end date is in the past — this item would post one transaction it shouldn't, then stop.");
        return;
      }
      if (end.getTime() < start.getTime()) {
        setError("The end date can't be before the start date.");
        return;
      }
    }
    try {
      const input = {
        label,
        type: rtype,
        amount: amtNum,
        currency: w.currency,
        walletId: w.id!,
        toWalletId: rtype === "transfer" ? dest!.id! : undefined,
        categoryId: rtype === "transfer" ? undefined : categoryId || undefined,
        frequency,
        nextDate: start.toISOString(),
        endDate: hasEnd ? endDate : undefined,
        tag: normalizeRecurringTag(tag),
      };
      if (editing) await updateRecurringPayment(editing, input);
      else await saveRecurringPayment(input);
      cancelCreate();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the recurring item.");
    }
  }

  function cancelCreate() {
    setLabel(""); setAmount(""); setRtype("expense"); setWalletId(""); setToWalletId(""); setCategoryId("");
    setFrequency("monthly"); setStartDate(todayInput()); setHasEnd(false); setEndDate(""); setTag("");
    setError(null); setShowForm(false); setEditing(null);
  }

  async function logNow(p: RecurringPayment) {
    if (!p.id || logBusy != null) return;
    if (!canLogRecurringPayment(p)) {
      setError(
        p.valid
          ? "This item's next date can't be read. Edit it and set a new date."
          : "This payment's schedule is invalid. Edit it first."
      );
      return;
    }
    const w = wallets.find((x) => x.id === p.walletId);
    if (!w) {
      setError("This recurring item's account no longer exists. Delete it and create it again.");
      return;
    }
    if (p.type === "transfer") {
      const dest = wallets.find((x) => x.id === p.toWalletId);
      if (!dest || dest.id === w.id || dest.currency !== w.currency) {
        setError("This recurring transfer's destination account is missing or doesn't match. Edit it and pick another account.");
        return;
      }
    }
    setLogBusy(p.id);
    setError(null);
    try {
      await logRecurringPayment(p, { wallets });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't log it.");
    } finally {
      setLogBusy(null);
    }
  }

  async function remove(p: RecurringPayment) {
    if (!p.id) return;
    if (!confirm("Delete this recurring item?")) return;
    try {
      await deleteRecurringPayment(p);
    } catch {
      setError("Couldn't delete.");
    }
  }

  const kindCats = categories.filter((c) => c.kind === rtype);

  function renderActiveRow(p: RecurringPayment) {
    const w = wallets.find((x) => x.id === p.walletId);
    const dest = p.type === "transfer" ? wallets.find((x) => x.id === p.toWalletId) : undefined;
    const typeLabel = p.type === "income" ? "Income" : p.type === "transfer" ? "Transfer" : "Expense";
    const accountLabel = p.type === "transfer"
      ? `${w?.name ?? "(deleted account)"} → ${dest?.name ?? "(deleted account)"}`
      : (w?.name ?? "(deleted account)");
    const nextMs = new Date(p.nextDate).getTime();
    const nextReadable = Number.isFinite(nextMs);
    const endReadable = !p.endDate || Number.isFinite(new Date(p.endDate.slice(0, 10) + "T12:00:00").getTime());
    const canLog = canLogRecurringPayment(p);
    const showMonthlyEquivalent =
      p.valid && p.type === "expense" && (p.frequency === "weekly" || p.frequency === "yearly") &&
      Number.isFinite(p.amount) && p.amount > 0;
    const logDisabled =
      !w ||
      (p.type === "transfer" && (!dest || dest.id === w.id || dest.currency !== w.currency)) ||
      logBusy === p.id;
    return (
      <li key={p.id} className="min-w-0 flex flex-wrap items-center gap-2 p-3 rounded-2xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none">
        <div className="flex-1 min-w-[180px]">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <p className="text-sm font-bold min-w-0 break-words">{p.label}</p>
            {p.tag && (
              <span
                className="text-[10px] font-medium px-1.5 py-0.5 rounded-full max-w-[140px] truncate"
                title={p.tag}
                style={{ background: "var(--surface)", color: "var(--muted)", border: "1px solid var(--card-border)" }}
              >
                {p.tag}
              </span>
            )}
          </div>
          <p className="text-[11px] text-[var(--muted)]">
            {typeLabel} · {fmtMoney(p.amount, p.currency)} · {p.frequency}
            {showMonthlyEquivalent ? <> · ≈ {fmtMoney(monthlyEquivalent(p.amount, p.frequency), p.currency)}/mo</> : null}
            {" · "}
            {!p.valid ? (
              <span className="text-[var(--warning)] font-semibold">Invalid schedule</span>
            ) : !nextReadable ? (
              <span className="text-[var(--warning)] font-semibold">Unreadable date</span>
            ) : nextMs <= new Date().getTime() ? (
              <span className="text-[var(--warning)] font-semibold">Due now</span>
            ) : (
              <>Next {prettyDay(p.nextDate)}</>
            )}
            {" · "}{accountLabel}
            {p.endDate ? (
              <>
                {" · "}
                {endReadable ? (
                  <>Ends {new Date(p.endDate.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })}</>
                ) : (
                  <span className="text-[var(--warning)] font-semibold">Unreadable end date</span>
                )}
              </>
            ) : null}
          </p>
        </div>
        {canLog && (
          <button
            onClick={() => logNow(p)}
            disabled={logDisabled}
            aria-label={`Log ${p.label} now`}
            title="Log now"
            className="p-2 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-40"
          >
            {logBusy === p.id ? "…" : <RefreshCw size={14} />}
          </button>
        )}
        <button
          className="p-2 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center"
          aria-label={`Edit recurring ${p.label}`}
          onClick={() => startEdit(p)}
        >
          <Pencil size={14} />
        </button>
        <button
          className="p-2 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center"
          aria-label={`Delete recurring ${p.label}`}
          onClick={() => remove(p)}
        >
          <Trash2 size={14} />
        </button>
      </li>
    );
  }

  return (
    <div className="space-y-3">
      {summaryTiles.map((tile) => (
        <div key={tile.currency} className="grid grid-cols-2 gap-2 p-3 rounded-2xl border border-[var(--card-border)]">
          <div>
            <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>Active</p>
            <p className="text-sm font-bold tabular">{tile.activeCount}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>Monthly</p>
            <p className="text-sm font-bold tabular">{fmtMoney(tile.monthly, tile.currency)}</p>
          </div>
        </div>
      ))}
      {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
      {activePayments.length === 0 ? (
        <p className="text-xs" style={{ color: "var(--muted)" }}>No active recurring payments</p>
      ) : (
        <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))]">
          {activePayments.map(renderActiveRow)}
        </ul>
      )}
      {endedPayments.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>Ended</h3>
          <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))]">
            {endedPayments.map((p) => (
              <li key={p.id} className="min-w-0 flex flex-wrap items-center gap-2 p-3 rounded-2xl border border-[var(--card-border)]">
                <div className="flex-1 min-w-[180px]">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <p className="text-sm font-semibold break-words">{p.label}</p>
                    {p.tag && (
                      <span
                        className="text-[10px] font-medium px-1.5 py-0.5 rounded-full max-w-[140px] truncate"
                        title={p.tag}
                        style={{ background: "var(--surface)", color: "var(--muted)", border: "1px solid var(--card-border)" }}
                      >
                        {p.tag}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                    Ended · {p.type === "income" ? "Income" : p.type === "transfer" ? "Transfer" : "Expense"} · {fmtMoney(p.amount, p.currency)} · {p.frequency}
                  </p>
                </div>
                <button
                  className="p-2 text-[var(--muted)] dark:text-[var(--muted)] min-w-[44px] min-h-[44px] flex items-center justify-center"
                  aria-label={`Delete recurring ${p.label}`}
                  onClick={() => remove(p)}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!showForm ? (
        <button onClick={() => { setShowForm(true); }} aria-expanded={false} aria-controls="recurring-form" className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold flex items-center justify-center gap-1 min-h-[44px]">
          <Plus size={15} /> {editing ? "Editing recurring" : "Add recurring"}
        </button>
      ) : (
      <div id="recurring-form" className="w-full max-w-[640px] p-3 rounded-2xl bg-[var(--surface)] space-y-2">
        <div className="flex flex-wrap gap-2">
          <input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder="E.g. Rent, Netflix" aria-label="Name" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
          <input value={amount} onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))} inputMode="decimal" placeholder="Amount" aria-label="Amount" className="w-24 rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-sm min-h-[44px]" />
        </div>
        <div className="flex flex-wrap gap-2">
          <select value={rtype} onChange={(e) => { const t = e.target.value as Recurring["type"]; setRtype(t); setCategoryId(""); if (t !== "transfer") setToWalletId(""); }} aria-label="Type" className="flex-1 min-w-[100px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]">
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="transfer">Transfer</option>
          </select>
          <select value={walletId} onChange={(e) => { setWalletId(e.target.value); setToWalletId(""); }} aria-label="Account" className="flex-1 min-w-[140px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]">
            <option value="">Account…</option>
            {activeWallets.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.currency}</option>)}
          </select>
          <select value={frequency} onChange={(e) => setFrequency(e.target.value as Recurring["frequency"])} aria-label="Frequency" className="flex-1 min-w-[100px] rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]">
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </select>
        </div>
        <label className="block text-xs font-semibold px-1">
          {editing ? "Next date" : "Start date"}
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} aria-label={editing ? "Next date" : "Start date"} className="mt-1 w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]" />
        </label>
        {rtype === "transfer" ? (
          <>
            <select value={toWalletId} onChange={(e) => setToWalletId(e.target.value)} aria-label="Destination account" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]">
              <option value="">To account…</option>
              {destOptions.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.currency}</option>)}
            </select>
            {sourceWallet && destOptions.length === 0 && (
              <p className="text-[11px] text-[var(--warning)] px-1">No other active account uses {sourceWallet.currency} — transfers stay in the same currency.</p>
            )}
          </>
        ) : (
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]">
            <option value="">No category</option>
            {kindCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <input
          value={tag}
          maxLength={40}
          onChange={(e) => setTag(e.target.value)}
          list="recurring-tag-options"
          placeholder="Tag (e.g. Subscription, Membership)"
          aria-label="Tag"
          className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-3 py-2.5 text-xs min-h-[44px]"
        />
        <datalist id="recurring-tag-options">
          {RECURRING_TAG_PRESETS.map((preset) => <option key={preset} value={preset} />)}
        </datalist>
        <label className="flex items-center gap-2 text-xs font-semibold px-1 min-h-[44px]">
          <input type="checkbox" checked={hasEnd} onChange={(e) => setHasEnd(e.target.checked)} className="w-4 h-4 accent-[var(--accent)]" />
          Ends on a date
        </label>
        {hasEnd && (
          <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} aria-label="End date" className="w-full rounded-xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none bg-transparent px-2 py-2.5 text-xs min-h-[44px]" />
        )}
        {error && <p role="alert" className="text-xs text-[var(--danger)] font-semibold">{error}</p>}
        <button onClick={save} className="w-full py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">{editing ? "Update" : "Add recurring"}</button>
        <button onClick={cancelCreate} className="w-full text-xs text-[var(--muted)] min-h-[44px]">cancel</button>
      </div>
      )}
    </div>
  );
}

function WipeButton() {
  const [armed, setArmed] = useState(false);
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasArmed = useRef(false);

  useEffect(() => {
    if (armed) cancelRef.current?.focus();
    else if (wasArmed.current) triggerRef.current?.focus();
    wasArmed.current = armed;
  }, [armed]);

  function arm() {
    setArmed(true);
    const t = setTimeout(() => setArmed(false), 10_000);
    setTimer(t);
  }

  async function wipe() {
    if (timer) clearTimeout(timer);
    setArmed(false);
    await Promise.all([
      db.transactions.clear(), db.wallets.clear(), db.categories.clear(), db.budgets.clear(),
      db.debts.clear(), db.recurring.clear(), db.installments.clear(), db.savingsGoals.clear(), db.goalContributions.clear(),
      db.outbox.clear(), db.syncMeta.clear(),
    ]);
    try {
      const keys = ["blink:lastWallet", "blink:lastCategory", "blink:dark", "blink:lastBackupAt"];
      keys.forEach((k) => localStorage.removeItem(k));
    } catch { /* non-fatal */ }
    location.reload();
  }

  if (!armed) {
    return (
      <button ref={triggerRef} onClick={arm} className="w-full py-2 text-xs text-[var(--danger)] min-h-[44px]">
        Delete everything and start over
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-labelledby="wipe-title" aria-describedby="wipe-desc" className="p-3 rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger)] space-y-2">
      <p id="wipe-title" className="text-xs font-bold text-[var(--danger)] dark:text-[var(--danger)]">This deletes ALL data permanently. No undo.</p>
      <p id="wipe-desc" className="text-[11px] text-[var(--danger)]">Download a backup first if you haven&apos;t.</p>
      <div className="flex gap-2">
        <button onClick={wipe} className="flex-1 py-2.5 rounded-xl bg-[var(--danger)] text-white text-sm font-bold min-h-[44px]">Yes, delete everything</button>
        <button ref={cancelRef} onClick={() => { if (timer) clearTimeout(timer); setArmed(false); }} className="flex-1 py-2.5 rounded-xl border border-[var(--danger)] text-sm font-bold min-h-[44px] text-[var(--danger)]">Cancel</button>
      </div>
    </div>
  );
}

/** ISO timestamp of the last successful JSON export (backup-reminder nag). */
const LAST_BACKUP_KEY = "blink:lastBackupAt";

export function SettingsPanel({
  wallets, categories, txCount, dark, setDark,
}: {
  wallets: Wallet[];
  categories: Category[];
  txCount: number;
  dark: boolean;
  setDark: (v: boolean) => void;
}) {
  const [includePhotos, setIncludePhotos] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const [restoreErr, setRestoreErr] = useState<string | null>(null);
  const [encExportOpen, setEncExportOpen] = useState(false);
  const [encPass, setEncPass] = useState("");
  const [encPassConfirm, setEncPassConfirm] = useState("");
  const [encExportBusy, setEncExportBusy] = useState(false);
  const [encExportMsg, setEncExportMsg] = useState<string | null>(null);
  const [encExportErr, setEncExportErr] = useState<string | null>(null);
  const [encryptedPending, setEncryptedPending] = useState<string | null>(null);
  const [encRestorePass, setEncRestorePass] = useState("");
  const [encRestoreBusy, setEncRestoreBusy] = useState(false);
  const [encRestoreErr, setEncRestoreErr] = useState<string | null>(null);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  const [backupChecked, setBackupChecked] = useState(false);
  const [audit, setAudit] = useState<AuditIssue[] | null>(null);
  const [auditErr, setAuditErr] = useState<string | null>(null);
  const [csvImportMsg, setCsvImportMsg] = useState<string | null>(null);
  const [csvImportErr, setCsvImportErr] = useState<string | null>(null);
  const [csvImportPending, setCsvImportPending] = useState<{ transactions: Omit<Transaction, "id">[]; errors: string[] } | null>(null);
  const [csvImporting, setCsvImporting] = useState(false);
  const wById = new Map(wallets.map((w) => [w.id, w]));
  const cById = new Map(categories.map((c) => [c.id, c]));

  // Effect (not a render-time read) so the first paint never mismatches
  // hydration when localStorage already holds a timestamp.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLastBackupAt(browserKV()?.getItem(LAST_BACKUP_KEY) ?? null);
    } catch {
      /* private mode — treated as never backed up */
    }
    setBackupChecked(true);
  }, []);

  // undefined = not checked yet (render nothing); null = never backed up.
  const backupDays: number | null | undefined =
    !backupChecked ? undefined : lastBackupAt == null ? null : daysSince(lastBackupAt);

  function download(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function rememberBackup() {
    const stamp = new Date().toISOString();
    try {
      browserKV()?.setItem(LAST_BACKUP_KEY, stamp);
    } catch {
      /* quota — the download itself already succeeded */
    }
    setLastBackupAt(stamp);
  }

  async function doExportJSON() {
    if (!confirm(`Download a JSON backup with EVERYTHING (accounts, ${txCount} transactions${includePhotos ? " WITH photos" : " WITHOUT photos"}, debts, names in notes)?\n\nIt's a plain-text file outside the app: the wipe button won't delete it, and it may sync via Files/AirDrop/backups.`)) return;
    try {
      const json = await exportJSON({ images: includePhotos });
      download(new Blob([json], { type: "application/json" }), `blink-backup-${new Date().toISOString().slice(0, 10)}.json`);
      rememberBackup();
    } catch {
      setRestoreErr("Couldn't generate the backup. Close and reopen the app, then try again.");
    }
  }

  async function doExportEncryptedJSON() {
    if (encExportBusy) return;
    setEncExportErr(null);
    setEncExportMsg(null);
    if (encPass.length < MIN_ENCRYPTED_BACKUP_PASSPHRASE) {
      setEncExportErr(`Use a passphrase of at least ${MIN_ENCRYPTED_BACKUP_PASSPHRASE} characters.`);
      return;
    }
    if (encPass !== encPassConfirm) {
      setEncExportErr("Passphrases don't match.");
      return;
    }
    if (!confirm("Download an encrypted backup?\n\nIf you lose this passphrase, the file cannot be recovered. There is no reset.")) return;
    setEncExportBusy(true);
    try {
      const json = await exportJSON({ images: includePhotos });
      const encrypted = await encryptBackup(json, encPass);
      download(new Blob([encrypted], { type: "application/json" }), `blink-backup-${new Date().toISOString().slice(0, 10)}.blink`);
      rememberBackup();
      setEncPass("");
      setEncPassConfirm("");
      setEncExportOpen(false);
      setEncExportMsg("Encrypted backup downloaded. Keep the passphrase somewhere safe.");
    } catch (err) {
      setEncExportErr(err instanceof Error ? err.message : "Couldn't generate the encrypted backup.");
    } finally {
      setEncExportBusy(false);
    }
  }

  async function restoreBackupText(text: string): Promise<boolean> {
    setRestoreMsg(null);
    setRestoreErr(null);
    if (!confirm("Are you sure? This replaces all your current data with the backup contents. This can't be undone.")) return false;
    try {
      // A restore wipes everything — including transactions logged after
      // the backup was exported (e.g. from another tab). Warn when the
      // live DB is newer than the backup file.
      try {
        const parsed = parseBackup(text);
        if (parsed.exportedAt) {
          const newest = await db.transactions.orderBy("createdAt").last();
          if (newest && newest.createdAt > parsed.exportedAt) {
            if (!confirm("This backup is older than your newest transactions. Restoring will permanently DELETE anything logged after the backup was exported. Continue?")) return false;
          }
        }
      } catch {
        /* parse errors surface below via importJSON */
      }
      const c = await importJSON(text);
      setRestoreMsg(`Backup restored: ${c.wallets} accounts, ${c.categories} categories, ${c.transactions} transactions, ${c.budgets} budgets, ${c.debts} debts, ${c.recurring} recurring, ${c.installments} installments, ${c.savingsGoals} goals.`);
      return true;
    } catch (err) {
      setRestoreErr(err instanceof Error ? err.message : "Couldn't restore the backup.");
      return false;
    }
  }

  async function doImportJSON(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || encRestoreBusy) return;
    if (file.size > MAX_ENCRYPTED_BACKUP_FILE_BYTES) {
      setRestoreErr("This backup file is too large.");
      return;
    }
    setRestoreMsg(null);
    setRestoreErr(null);
    setEncryptedPending(null);
    setEncRestorePass("");
    setEncRestoreErr(null);
    let text: string;
    try {
      text = await file.text();
    } catch {
      setRestoreErr("Couldn't read the backup file.");
      return;
    }
    if (isEncryptedBackupFile(text)) {
      setEncryptedPending(text);
      return;
    }
    await restoreBackupText(text);
  }

  async function unlockEncryptedBackup() {
    if (!encryptedPending || encRestoreBusy) return;
    setEncRestoreErr(null);
    setEncRestoreBusy(true);
    try {
      const text = await decryptBackup(encryptedPending, encRestorePass);
      const restored = await restoreBackupText(text);
      if (restored) {
        setEncryptedPending(null);
        setEncRestorePass("");
      }
    } catch (err) {
      setEncRestoreErr(err instanceof Error ? err.message : "Wrong passphrase or damaged backup file.");
    } finally {
      setEncRestoreBusy(false);
    }
  }

  async function doImportCSV(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCsvImportMsg(null);
    setCsvImportErr(null);
    setCsvImportPending(null);
    try {
      const text = await file.text();
      const parsed = parseTransactionsCSV(text, wallets, categories);
      if (parsed.errors.length > 0 && parsed.transactions.length === 0) {
        setCsvImportErr(`All rows had errors. First few:\n${parsed.errors.slice(0, 5).join("\n")}`);
        return;
      }
      // Show summary and ask for confirmation before inserting — hold the
      // already-parsed rows in state; the file input is cleared above, so
      // confirming must not try to re-read the file (it's gone by then).
      setCsvImportPending({ transactions: parsed.transactions, errors: parsed.errors });
    } catch (err) {
      setCsvImportErr(err instanceof Error ? err.message : "Couldn't parse the CSV file.");
    }
  }

  async function confirmCSVImport() {
    if (!csvImportPending || csvImporting) return;
    const { transactions, errors } = csvImportPending;
    setCsvImportMsg(null);
    setCsvImportErr(null);
    setCsvImportPending(null);
    if (transactions.length === 0) {
      setCsvImportErr("No valid transactions to import.");
      return;
    }
    setCsvImporting(true);
    try {
      // Revalidate against live data: a wallet/category may have been
      // deleted since the file was parsed — the snapshot would otherwise
      // plant orphan rows. Rows are keyed by id, so re-check existence.
      const [liveWallets, liveCats, existing] = await Promise.all([
        db.wallets.toArray(),
        db.categories.toArray(),
        db.transactions.toArray(),
      ]);
      const liveWById = new Map(liveWallets.map((w) => [w.id, w]));
      const liveCIds = new Set(liveCats.map((c) => c.id));
      const fresh: Omit<Transaction, "id">[] = [];
      let stale = 0;
      for (const t of transactions) {
        const w = liveWById.get(t.walletId);
        if (!w || w.currency !== t.currency) { stale++; continue; }
        if (t.categoryId != null && !liveCIds.has(t.categoryId)) { stale++; continue; }
        if (t.type === "transfer") {
          const d = t.toWalletId != null ? liveWById.get(t.toWalletId) : undefined;
          if (!d || d.currency !== w.currency) { stale++; continue; }
        }
        fresh.push(t);
      }
      // Skip exact duplicates: re-importing an export would otherwise
      // double every balance with no warning.
      const rowKey = (t: Omit<Transaction, "id">) =>
        [t.walletId, t.type, t.amount, t.currency, t.date, t.toWalletId ?? "", t.categoryId ?? "", t.note ?? ""].join("|");
      const seen = new Set(existing.map(rowKey));
      const novel = fresh.filter((t) => {
        const k = rowKey(t);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const dupes = fresh.length - novel.length;
      if (novel.length === 0) {
        setCsvImportErr(
          dupes > 0
            ? `All ${fresh.length} row(s) are already in your books — nothing imported.`
            : "No valid transactions to import."
        );
        return;
      }
      await db.transactions.bulkAdd(novel.map((t) => ({ ...t, id: newId() })));
      const skipped = errors.length + stale + dupes;
      const skipDetail = [
        dupes > 0 ? `${dupes} already imported` : "",
        stale > 0 ? `${stale} reference deleted accounts` : "",
        errors.length > 0 ? `${errors.length} had errors` : "",
      ].filter(Boolean).join(", ");
      setCsvImportMsg(`Imported ${novel.length} transaction${novel.length === 1 ? "" : "s"}.${skipped > 0 ? ` (${skipped} row(s) skipped: ${skipDetail})` : ""}`);
    } catch (err) {
      setCsvImportErr(err instanceof Error ? err.message : "Couldn't import the CSV file.");
    } finally {
      setCsvImporting(false);
    }
  }

  async function doExportCSV() {
    if (!confirm(`Download a CSV of ${txCount} transaction${txCount === 1 ? "" : "s"}?\n\nIt's a plain-text file outside the app: anyone who gets it can read the rows.`)) return;
    try {
      const txs = await db.transactions.orderBy("date").toArray();
      const rows = txs.map((t) => ({
        date: t.date, type: t.type, amount: t.amount, currency: t.currency,
        wallet: wById.get(t.walletId)?.name ?? "", toWallet: t.toWalletId != null ? (wById.get(t.toWalletId)?.name ?? "") : "",
        category: t.categoryId != null ? (cById.get(t.categoryId)?.name ?? "") : "", note: t.note ?? "",
        cashbackEarned: t.cashbackEarned,
      }));
      download(new Blob([transactionsToCSV(rows)], { type: "text/csv" }), `blink-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch {
      setRestoreErr("Couldn't generate the CSV. Close and reopen the app, then try again.");
    }
  }

  async function doAudit() {
    setAuditErr(null);
    try {
      // Same gather pattern as exportJSON in lib/format.ts.
      const [aw, ac, at, ab, ad, ar, ai, ag, agc] = await Promise.all([
        db.wallets.toArray(),
        db.categories.toArray(),
        db.transactions.toArray(),
        db.budgets.toArray(),
        db.debts.toArray(),
        db.recurring.toArray(),
        db.installments.toArray(),
        db.savingsGoals.toArray(),
        db.goalContributions.toArray(),
      ]);
      setAudit(auditBooks({
        wallets: aw, categories: ac, transactions: at, budgets: ab, debts: ad, recurring: ar,
        installments: ai, savingsGoals: ag, goalContributions: agc,
      }));
    } catch {
      setAuditErr("Couldn't verify. Close and reopen the app, then try again.");
    }
  }

  return (
    <div className="space-y-3">
      {(backupDays === null || (typeof backupDays === "number" && Number.isNaN(backupDays))) && (
        <p className="text-xs text-[var(--warning)] px-1">You&apos;ve never made a backup — do it before it&apos;s too late.</p>
      )}
      {typeof backupDays === "number" && !Number.isNaN(backupDays) && backupDays > 30 && (
        <p className="text-xs text-[var(--warning)] px-1">Your last backup was {backupDays} days ago — consider making a new one.</p>
      )}
      <div className="flex items-center justify-between p-3 rounded-2xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none">
        <span className="text-sm font-bold">Dark mode</span>
        <button onClick={() => setDark(!dark)} role="switch" aria-checked={dark} aria-label="Dark mode" className="relative w-12 h-11 flex items-center justify-center">
          <span className={`block w-12 h-7 rounded-full p-1 ${dark ? "bg-[var(--accent-fill)]" : "bg-[var(--surface)]"}`}>
            <span className={`block w-5 h-5 rounded-full bg-white transition-transform ${dark ? "translate-x-5" : ""}`} />
          </span>
        </button>
      </div>
      <div className="p-3 rounded-2xl border border-[var(--card-border)] shadow-sm shadow-zinc-900/[0.03] dark:shadow-none text-xs text-[var(--muted)] space-y-1">
        <p className="font-bold text-[var(--foreground)]">Install on your iPhone</p>
        <p>1. Open this page in Safari → Share → “Add to Home Screen”.</p>
        <p>2. It opens fullscreen; your transactions and photos live on this phone.</p>
        <p>3. Note: the first load and updates do go over the network (the host sees connection metadata). For maximum privacy, serve it yourself over HTTPS or use localhost.</p>
      </div>
      <label className="flex items-center gap-2 text-xs font-semibold px-1 min-h-[44px]">
        <input type="checkbox" checked={includePhotos} onChange={(e) => setIncludePhotos(e.target.checked)} className="w-4 h-4 accent-[var(--accent)]" />
        Include receipt photos in the JSON (heavy, and it exposes merchants/amounts)
      </label>
      <div className="grid grid-cols-2 gap-2">
        <button onClick={doExportJSON} className="py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px]">Download JSON</button>
        <button onClick={doExportCSV} className="py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold min-h-[44px]">Download CSV (no photos)</button>
      </div>
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => { setEncExportOpen((open) => !open); setEncPass(""); setEncPassConfirm(""); setEncExportErr(null); setEncExportMsg(null); }}
          aria-expanded={encExportOpen}
          aria-controls={encExportOpen ? "encrypted-export-form" : undefined}
          className="w-full py-2.5 rounded-xl border border-[var(--accent)] text-[var(--accent)] text-sm font-bold min-h-[44px]"
        >
          Download encrypted backup (.blink)
        </button>
        {encExportOpen && (
          <div id="encrypted-export-form" className="p-3 rounded-2xl bg-[var(--surface)] space-y-2">
            <p className="text-xs font-bold text-[var(--muted)]">ENCRYPTED BACKUP</p>
            <label htmlFor="enc-export-pass" className="block text-xs font-semibold text-[var(--muted)]">Passphrase ({MIN_ENCRYPTED_BACKUP_PASSPHRASE}+ characters)</label>
            <input
              id="enc-export-pass"
              type="password"
              value={encPass}
              onChange={(e) => setEncPass(e.target.value)}
              autoComplete="new-password"
              className="field-input w-full text-sm"
            />
            <label htmlFor="enc-export-confirm" className="block text-xs font-semibold text-[var(--muted)]">Confirm passphrase</label>
            <input
              id="enc-export-confirm"
              type="password"
              value={encPassConfirm}
              onChange={(e) => setEncPassConfirm(e.target.value)}
              autoComplete="new-password"
              className="field-input w-full text-sm"
            />
            <p className="text-[11px] text-[var(--muted)] px-1">
              Encrypted on this device with AES-256-GCM and scrypt. Receipt photos: {includePhotos ? "included" : "not included"}. If you lose this passphrase, the file cannot be recovered.
            </p>
            {encExportErr && <p role="alert" className="text-xs font-semibold text-[var(--danger)] px-1">{encExportErr}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button onClick={doExportEncryptedJSON} disabled={encExportBusy} className="py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px] disabled:opacity-50">{encExportBusy ? "Encrypting…" : "Encrypt & download"}</button>
              <button onClick={() => { setEncExportOpen(false); setEncPass(""); setEncPassConfirm(""); setEncExportErr(null); }} disabled={encExportBusy} className="py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold min-h-[44px] disabled:opacity-50">Cancel</button>
            </div>
          </div>
        )}
        {encExportMsg && <p role="status" className="text-xs font-semibold text-[var(--positive)] px-1">{encExportMsg}</p>}
      </div>
      <div className="space-y-1">
        <label className="block py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold min-h-[44px] text-center cursor-pointer focus-within:ring-2 ring-[var(--accent)]">
          Restore backup
          <input type="file" accept=".json,.blink,application/json" aria-label="Choose a JSON or encrypted backup file to restore" onChange={doImportJSON} disabled={encRestoreBusy} className="sr-only" />
        </label>
        <p className="text-[11px] text-[var(--muted)] px-1">Restore a JSON or encrypted .blink backup. Replaces all current data.</p>
        {encryptedPending && (
          <div className="p-3 rounded-2xl bg-[var(--surface)] space-y-2">
            <p className="text-xs font-bold text-[var(--muted)]">ENCRYPTED BACKUP</p>
            <p className="text-[11px] text-[var(--muted)] px-1">Enter the backup passphrase. Nothing changes until decryption succeeds and you confirm.</p>
            <label htmlFor="enc-restore-pass" className="block text-xs font-semibold text-[var(--muted)]">Backup passphrase</label>
            <input
              id="enc-restore-pass"
              type="password"
              value={encRestorePass}
              onChange={(e) => setEncRestorePass(e.target.value)}
              autoComplete="current-password"
              className="field-input w-full text-sm"
            />
            {encRestoreErr && <p role="alert" className="text-xs font-semibold text-[var(--danger)] px-1">{encRestoreErr}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button onClick={unlockEncryptedBackup} disabled={encRestoreBusy} className="py-2.5 rounded-xl bg-[var(--accent-fill)] text-white text-sm font-bold min-h-[44px] disabled:opacity-50">{encRestoreBusy ? "Decrypting…" : "Unlock & restore"}</button>
              <button onClick={() => { setEncryptedPending(null); setEncRestorePass(""); setEncRestoreErr(null); }} disabled={encRestoreBusy} className="py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold min-h-[44px] disabled:opacity-50">Cancel</button>
            </div>
          </div>
        )}
        {restoreMsg && <p role="status" className="text-xs font-semibold text-[var(--positive)] px-1">{restoreMsg}</p>}
        {restoreErr && <p role="alert" className="text-xs font-semibold text-[var(--danger)] px-1">{restoreErr}</p>}
      </div>
      <div className="space-y-1">
        <label className="block py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold min-h-[44px] text-center cursor-pointer focus-within:ring-2 ring-[var(--accent)]">
          Import transactions from CSV
          <input type="file" accept=".csv,text/csv" aria-label="Choose a CSV file to import" onChange={doImportCSV} className="sr-only" />
        </label>
        <p className="text-[11px] text-[var(--muted)] px-1">Import transactions from a CSV export. Must match the format of the &quot;Download CSV&quot; file.</p>
        {csvImportPending && (
          <div className="bg-[var(--accent-light)] p-2 rounded-xl border border-[var(--accent)] dark:border-[var(--accent)] space-y-2">
            <p className="text-xs font-semibold text-[var(--accent)]">
              Ready to import: {csvImportPending.transactions.length} transaction{csvImportPending.transactions.length === 1 ? "" : "s"}
            </p>
            {csvImportPending.errors.length > 0 && (
              <div>
                <p className="text-[11px] text-[var(--accent)] font-semibold">{csvImportPending.errors.length} row(s) with errors (will be skipped):</p>
                <ul className="text-[11px] text-[var(--accent)] space-y-0.5 px-2">
                  {csvImportPending.errors.slice(0, 3).map((err, i) => (
                    <li key={i}>• {err}</li>
                  ))}
                  {csvImportPending.errors.length > 3 && <li>• ... and {csvImportPending.errors.length - 3} more</li>}
                </ul>
              </div>
            )}
            <div className="flex gap-2">
              <button onClick={confirmCSVImport} disabled={csvImporting} className="flex-1 py-2 rounded-lg bg-[var(--accent-fill)] text-white text-xs font-bold min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed">Import {csvImportPending.transactions.length}</button>
              <button onClick={() => { setCsvImportPending(null); setCsvImportMsg(null); setCsvImportErr(null); }} className="flex-1 py-2 rounded-lg border border-[var(--accent)] dark:border-[var(--accent)] text-xs font-bold min-h-[44px]">cancel</button>
            </div>
          </div>
        )}
        {csvImportMsg && <p role="status" className="text-xs font-semibold text-[var(--positive)] px-1">{csvImportMsg}</p>}
        {csvImportErr && <p role="alert" className="text-xs font-semibold text-[var(--danger)] px-1 whitespace-pre-wrap">{csvImportErr}</p>}
      </div>
      <div className="space-y-1">
        <button onClick={doAudit} className="w-full py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold min-h-[44px]">Check books</button>
        <p className="text-[11px] text-[var(--muted)] px-1">Checks that currencies, accounts, and categories add up. Read-only, changes nothing.</p>
        {auditErr && <p role="alert" className="text-xs font-semibold text-[var(--danger)] px-1">{auditErr}</p>}
        {audit !== null && audit.length === 0 && !auditErr && (
          <p role="status" className="text-xs font-semibold text-[var(--positive)] px-1">✓ All good</p>
        )}
        {audit !== null && audit.length > 0 && (
          <ul className="px-1 space-y-0.5" role="alert">
            {audit.map((i) => (
              <li key={i.message} className={`text-xs font-semibold ${i.severity === "error" ? "text-[var(--danger)]" : "text-[var(--warning)]"}`}>
                {i.severity === "error" ? "✕" : "⚠"} {i.message} ({i.count})
              </li>
            ))}
          </ul>
        )}
      </div>
      <WipeButton />
    </div>
  );
}
