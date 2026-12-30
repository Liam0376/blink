import type { Recurring } from "./db";
import { advanceRecurring } from "./stats";

type RecurringTiming = Pick<Recurring, "nextDate" | "frequency" | "anchorDay" | "endDate" | "active">;

function localDayStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function localDateString(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function endLimitOf(endDate: string | undefined): Date | null {
  if (!endDate || !endDate.trim()) return null;
  const d = new Date(endDate.slice(0, 10) + "T23:59:59.999");
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Occurrences within [start, endExclusive) plus the schedule's endDate cutoff. */
export function recurringOccurrencesBetween(
  schedule: RecurringTiming,
  start: Date,
  endExclusive: Date
): Date[] {
  if (schedule.active === false) return [];
  const first = new Date(schedule.nextDate);
  if (Number.isNaN(first.getTime())) return [];
  const startDay = localDayStart(start);
  const endLimit = endLimitOf(schedule.endDate);
  // A present but unreadable end date must skip the schedule, not open it up.
  if (schedule.endDate && schedule.endDate.trim() && !endLimit) return [];
  let cursor = localDayStart(first);
  let guard = 0;
  while (cursor < startDay && guard++ < 500) {
    cursor = localDayStart(advanceRecurring(cursor, schedule.frequency, schedule.anchorDay));
  }
  const matches: Date[] = [];
  guard = 0;
  while (cursor < endExclusive && guard++ < 500) {
    if (endLimit && cursor > endLimit) break;
    if (cursor >= startDay) matches.push(new Date(cursor));
    cursor = localDayStart(advanceRecurring(cursor, schedule.frequency, schedule.anchorDay));
  }
  return matches;
}

/** All scheduled local dates from nextDate through endDate inclusive, or null if open-ended/invalid. */
export function remainingRecurringDates(
  schedule: RecurringTiming
): { count: number; firstDate: string; lastDate: string; dates: string[] } | null {
  if (schedule.active === false) return null;
  if (!schedule.endDate) return null;
  const first = new Date(schedule.nextDate);
  if (Number.isNaN(first.getTime())) return null;
  const endLimit = endLimitOf(schedule.endDate);
  if (!endLimit) return null;
  let cursor = localDayStart(first);
  const dates: string[] = [];
  let guard = 0;
  while (cursor <= endLimit && guard++ < 500) {
    dates.push(localDateString(cursor));
    cursor = localDayStart(advanceRecurring(cursor, schedule.frequency, schedule.anchorDay));
  }
  if (dates.length === 0) return null;
  return { count: dates.length, firstDate: dates[0], lastDate: dates[dates.length - 1], dates };
}

export function recurringFromInstallment(inst: {
  id?: string;
  label: string;
  walletId: string;
  categoryId?: string;
  amount?: number;
  currency?: string;
  frequency?: Recurring["frequency"];
  nextDate?: string;
  anchorDay?: number;
  endDate?: string;
  active?: boolean;
  tag?: string;
}): Recurring | null {
  if (
    inst.amount == null || !inst.currency || !inst.frequency || !inst.nextDate
  ) return null;
  return {
    id: inst.id,
    label: inst.label,
    type: "expense",
    amount: inst.amount,
    currency: inst.currency,
    walletId: inst.walletId,
    ...(inst.categoryId ? { categoryId: inst.categoryId } : {}),
    nextDate: inst.nextDate,
    frequency: inst.frequency,
    ...(inst.anchorDay != null ? { anchorDay: inst.anchorDay } : {}),
    ...(inst.endDate ? { endDate: inst.endDate } : {}),
    active: inst.active,
    ...(inst.tag ? { tag: inst.tag } : {}),
  };
}
