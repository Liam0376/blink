"use client";

import { fmtMoney } from "@/lib/format";
import { donutCenterFontSize } from "@/lib/charts";
import type { Currency } from "@/lib/db";


function smoothPath(points: [number, number][]): string {
  if (!points.length) return "";
  let d = `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

export function Bars({
  data,
  currency = "MXN",
  totalIn = 0,
  totalOut = 0,
  deltaOut = 0,
  subtitle = "",
}: {
  data: { label: string; expense: number; income: number }[];
  currency?: Currency;
  totalIn?: number;
  totalOut?: number;
  /** vs previous equal-length window, signed */
  deltaOut?: number;
  subtitle?: string;
}) {
  const max = Math.max(0, ...data.flatMap((d) => [d.expense, d.income]), 1);
  const n = data.length;
  const x = (i: number) => 10 + (i * 300) / Math.max(1, n - 1);
  const y = (v: number) => 108 - (v / max) * 94;
  const inPts: [number, number][] = data.map((d, i) => [x(i), y(d.income)]);
  const outPts: [number, number][] = data.map((d, i) => [x(i), y(d.expense)]);
  const areaD = inPts.length
    ? `${smoothPath(inPts)} L ${inPts[inPts.length - 1][0].toFixed(1)} 108 L ${inPts[0][0].toFixed(1)} 108 Z`
    : "";
  const aria = `Income ${fmtMoney(totalIn, currency)}, expenses ${fmtMoney(totalOut, currency)}${subtitle ? `, ${subtitle}` : ""}`;
  const dots = (pts: [number, number][], cls: string) =>
    pts.map(([px, py], i) => (
      <circle key={i} className={cls} cx={px.toFixed(1)} cy={py.toFixed(1)} r="2.6" stroke="var(--background)" strokeWidth="1.2" />
    ));

  return (
    <div>
      <div className="line-chart-wrap" role="img" aria-label={aria}>
        <svg className="line-svg" viewBox="0 0 320 124" aria-hidden="true" focusable="false">
          <line className="grid-line" x1="0" y1="14" x2="320" y2="14" />
          <line className="grid-line" x1="0" y1="55" x2="320" y2="55" />
          <line className="grid-line" x1="0" y1="96" x2="320" y2="96" />
          {areaD && <path className="area-in" d={areaD} />}
          {inPts.length > 1 && <path className="line-in" d={smoothPath(inPts)} />}
          {outPts.length > 1 && <path className="line-out" d={smoothPath(outPts)} />}
          {dots(inPts, "dot-in")}
          {dots(outPts, "dot-out")}
        </svg>
        <span className="chart-pill">{fmtMoney(totalOut, currency)}</span>
      </div>
      <div className="line-labels">
        {data.map((d, i) => <span key={i}>{d.label}</span>)}
      </div>
      <div className="flex items-center justify-between mt-3 gap-2 flex-wrap">
        <div className="flex gap-3 text-xs" style={{ color: "var(--muted)" }}>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: "var(--chart-income)" }} /> Income
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: "var(--chart-expense)" }} /> Expenses
          </span>
        </div>
        <p className="text-xs font-medium tabular">
          <span style={{ color: deltaOut > 0 ? "var(--danger)" : deltaOut < 0 ? "var(--positive)" : "var(--muted)" }}>
            {deltaOut === 0 ? "Same as before" : `${deltaOut > 0 ? "▲ +" : "▼ "}${fmtMoney(Math.abs(deltaOut), currency)} vs before`}
          </span>
        </p>
      </div>
      {subtitle ? <p className="text-xs mt-1.5" style={{ color: "var(--muted)" }}>{subtitle}</p> : null}
    </div>
  );
}

export function Donut({
  slices,
  currency = "MXN",
  emptyNote = "No spending in this currency and period.",
  size = 136,
}: {
  slices: { label: string; value: number; color: string; icon?: string }[];
  currency?: Currency;
  emptyNote?: string;
  size?: number;
}) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  if (total <= 0) {
    return (
      <div className="flex items-center justify-center text-sm py-8 text-center px-4" style={{ color: "var(--muted)" }}>
        {emptyNote}
      </div>
    );
  }
  const cum = slices.reduce<number[]>((a, s) => [...a, a[a.length - 1] + s.value], [0]);
  const stops = slices.map(
    (s, i) => `${s.color} ${(cum[i] / total) * 100}% ${(cum[i + 1] / total) * 100}%`
  );
  const aria = slices.map((s) => `${s.label}: ${fmtMoney(s.value, currency)}`).join(", ");
  const totalText = fmtMoney(total, currency);
  const innerDiameter = size - 28;
  const centerFontSize = donutCenterFontSize(totalText, innerDiameter);
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div
        className="donut rounded-full shrink-0"
        role="img"
        aria-label={`Spending by category, total ${totalText}. ${aria}`}
        style={{ width: size, height: size, background: `conic-gradient(${stops.join(",")})` }}
      >
        <div className="w-full h-full flex items-center justify-center">
          <div className="rounded-full flex flex-col items-center justify-center donut-center" style={{ width: innerDiameter, height: innerDiameter, background: "var(--background)" }}>
            <span className="text-[11px]" style={{ color: "var(--muted)" }}>Total</span>
            <span className="font-semibold tabular whitespace-nowrap" style={{ color: "var(--foreground)", fontSize: centerFontSize }}>{totalText}</span>
          </div>
        </div>
      </div>
      <ul className="flex-1 min-w-[190px] space-y-2">
        {slices.map((s, i) => {
          const pct = (s.value / total) * 100;
          return (
            <li key={i} className="flex items-center gap-2 text-xs min-w-0">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: s.color }} aria-hidden />
              <span className="truncate flex-1">{s.label}</span>
              <span className="whitespace-nowrap tabular" style={{ color: "var(--muted)" }}>{fmtMoney(s.value, currency)}</span>
              <span className="font-medium whitespace-nowrap w-10 text-right tabular">
                {pct < 5 ? pct.toFixed(1) : Math.round(pct)}%
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Progress({
  pct,
  spent,
  limit,
  currency = "MXN",
}: {
  pct: number;
  spent?: number;
  limit?: number;
  currency?: Currency;
}) {
  const v = Math.max(0, Math.min(100, pct));
  const over = pct > 100;
  const label =
    spent != null && limit != null
      ? over
        ? `▲ +${Math.round(pct - 100)}% over the limit (${fmtMoney(spent, currency)} of ${fmtMoney(limit, currency)})`
        : `${fmtMoney(spent, currency)} of ${fmtMoney(limit, currency)}`
      : undefined;
  return (
    <div>
      <div
        className="progress-track"
        role="progressbar"
        aria-valuenow={Math.round(Math.min(pct, 999))}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label ?? `Progress ${Math.round(pct)}%`}
      >
        <div className={`progress-fill ${over ? "over" : ""}`} style={{ width: `${v}%` }} />
      </div>
      {label && (
        <p className="text-xs mt-1.5 font-medium tabular" style={{ color: over ? "var(--danger)" : "var(--muted)" }}>{label}</p>
      )}
    </div>
  );
}
