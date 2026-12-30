"use client";

import type { MonthlyCommitmentRow } from "@/lib/monthly-commitments";
import { fmtMoney } from "@/lib/format";

export function MonthlyCommitments({ rows }: { rows: MonthlyCommitmentRow[] }) {
  return (
    <section
      className="rounded-2xl p-3 lg:p-4 space-y-3 min-w-0"
      style={{ background: "var(--card)", border: "1px solid var(--card-border)" }}
      aria-label="Monthly commitments"
    >
      <h2 className="section-title">Monthly commitments</h2>
      {rows.length === 0 ? (
        <p className="text-xs" style={{ color: "var(--muted)" }}>
          No active monthly commitments
        </p>
      ) : (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))]">
          {rows.map((row) => (
            <div key={row.currency} className="min-w-0 space-y-1.5" style={{ borderBottom: "1px dotted var(--line-strong)", paddingBottom: 8 }}>
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <span className="text-[11px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted)" }}>
                  {row.currency} monthly
                </span>
                <strong className="text-base font-semibold tabular break-words">
                  {fmtMoney(row.total, row.currency)}
                </strong>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span style={{ color: "var(--muted)" }}>Recurring payments</span>
                <span className="tabular whitespace-nowrap">{fmtMoney(row.recurring, row.currency)}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span style={{ color: "var(--muted)" }}>Installments</span>
                <span className="tabular whitespace-nowrap">{fmtMoney(row.installments, row.currency)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
