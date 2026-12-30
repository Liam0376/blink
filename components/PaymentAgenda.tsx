"use client";

import { CalendarPlus } from "lucide-react";
import type { Debt, Installment, Recurring, Transaction, Wallet } from "@/lib/db";
import { buildAgendaICS, buildPaymentAgenda, type AgendaItem } from "@/lib/agenda";
import { fmtMoney } from "@/lib/format";
import { parseDateOnly } from "@/lib/installments";

const SOURCE_SHORT: Record<AgendaItem["source"], string> = {
  card: "Card",
  installment: "Installment",
  debt: "Debt",
  recurring: "Recurring",
};

function fmtDueDate(date: string): string {
  const d = parseDateOnly(date);
  return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : date;
}

function dueLabel(daysUntil: number): string {
  if (daysUntil <= 0) return "Due today";
  return `Due in ${daysUntil}d`;
}

export function PaymentAgenda({
  wallets,
  balances,
  transactions,
  installments,
  debts,
  recurring,
  wide = false,
}: {
  wallets: Wallet[];
  balances: Map<string, number>;
  transactions: Transaction[];
  installments: Installment[];
  debts: Debt[];
  recurring: Recurring[];
  wide?: boolean;
}) {
  const now = new Date();
  const agenda = buildPaymentAgenda({
    now, wallets, balances, transactions, installments, debts, recurring,
  });

  function exportCalendar() {
    if (agenda.items.length === 0) return;
    const ics = buildAgendaICS(agenda.items, now);
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "blink-payments.ics";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return (
    <div className="space-y-3">
      {agenda.items.length === 0 ? (
        <p className="text-xs" style={{ color: "var(--muted)" }}>
          No payments due in the next 31 days.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {agenda.totals.map((t) => (
              <div key={t.currency} className="flex-1 min-w-[130px] p-3 rounded-2xl border border-[var(--card-border)]">
                <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>Due in 31 days</p>
                <p className="text-base font-bold tabular">{fmtMoney(t.total, t.currency)}</p>
              </div>
            ))}
          </div>
          {agenda.nextPayment && (
            <p className="text-xs" style={{ color: "var(--muted)" }}>
              Next: {agenda.nextPayment.label} · {fmtDueDate(agenda.nextPayment.dueDate)} · {fmtMoney(agenda.nextPayment.amount, agenda.nextPayment.currency)}
            </p>
          )}
          {agenda.attention.length > 0 && (
            <div className="rounded-xl p-2.5 text-xs" style={{ background: "var(--surface)", border: "1px solid var(--line-strong)" }}>
              <p className="font-semibold mb-1">Payments needing attention</p>
              <ul className="space-y-0.5">
                {agenda.attention.map((item) => (
                  <li key={`${item.source}:${item.sourceId}:${item.dueDate}`}>
                    {item.label}: {fmtMoney(item.amount, item.currency)} · {dueLabel(item.daysUntil)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ul className={wide ? "grid gap-2 xl:grid-cols-2" : "space-y-2"}>
            {agenda.items.map((item) => (
              <li key={`${item.source}:${item.sourceId}:${item.dueDate}`} className="flex items-center gap-2 p-2.5 rounded-xl border border-[var(--card-border)] min-w-0">
                <div className="w-[64px] shrink-0">
                  <p className="text-xs font-bold leading-tight">{fmtDueDate(item.dueDate)}</p>
                  <p className="text-[10px] font-medium leading-tight whitespace-nowrap" style={{ color: item.attention ? "var(--danger)" : "var(--muted)" }}>{dueLabel(item.daysUntil)}</p>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] uppercase font-semibold truncate" style={{ color: "var(--muted)" }}>{SOURCE_SHORT[item.source]}</p>
                  <p className="text-sm font-semibold truncate">{item.label}</p>
                </div>
                <p className="text-sm font-bold tabular whitespace-nowrap shrink-0">{fmtMoney(item.amount, item.currency)}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      <button
        type="button"
        onClick={exportCalendar}
        disabled={agenda.items.length === 0}
        className="w-full py-2.5 rounded-xl border border-[var(--card-border)] text-sm font-bold flex items-center justify-center gap-1.5 min-h-[44px] disabled:opacity-50"
      >
        <CalendarPlus size={15} /> Add dates to calendar
      </button>
    </div>
  );
}
