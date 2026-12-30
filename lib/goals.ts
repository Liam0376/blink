import { db, type GoalContribution, type SavingsGoal } from "./db";
import { roundCents } from "./format";
import { parseDateOnly } from "./installments";
import { newId } from "./sync/ids";

const DAY_MS = 86_400_000;

function localDayNumber(d: Date): number {
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

export interface GoalProgress {
  savedTotal: number;
  remaining: number;
  progressPct: number;
  daysLeft: number | null;
  suggestedMonthly: number | null;
}

/** Pure savings-goal math using local calendar dates. */
export function goalProgress(
  goal: Pick<SavingsGoal, "id" | "targetAmount" | "targetDate">,
  contributions: Pick<GoalContribution, "goalId" | "amount">[],
  now: Date = new Date()
): GoalProgress {
  let savedCents = 0;
  for (const c of contributions) {
    if (goal.id != null && c.goalId !== goal.id) continue;
    if (Number.isFinite(c.amount) && c.amount > 0) savedCents += Math.round(c.amount * 100);
  }
  const savedTotal = roundCents(savedCents / 100);
  const targetCents = Number.isFinite(goal.targetAmount) && goal.targetAmount > 0
    ? Math.round(goal.targetAmount * 100)
    : 0;
  const remainingCents = Math.max(0, targetCents - savedCents);
  const remaining = roundCents(remainingCents / 100);
  const progressPct = targetCents > 0
    ? Math.min(100, roundCents((savedCents / targetCents) * 100))
    : 0;

  let daysLeft: number | null = null;
  let suggestedMonthly: number | null = null;
  if (goal.targetDate) {
    const target = parseDateOnly(goal.targetDate);
    if (target) {
      daysLeft = Math.max(0, localDayNumber(target) - localDayNumber(now));
      if (daysLeft > 0 && remainingCents > 0) {
        suggestedMonthly = roundCents(((remainingCents / 100) * 30.4) / daysLeft);
      }
    }
  }
  return { savedTotal, remaining, progressPct, daysLeft, suggestedMonthly };
}

export interface SavingsGoalInput {
  name: string;
  targetAmount: number;
  currency: string;
  targetDate?: string;
}

export function validateSavingsGoalInput(input: SavingsGoalInput): string | null {
  if (!input.name.trim()) return "Enter a goal name.";
  if (!Number.isFinite(input.targetAmount) || input.targetAmount <= 0) return "Enter a target amount greater than 0.";
  if (roundCents(input.targetAmount) <= 0) return "Amounts under a cent can't be saved.";
  if (!/^[A-Z]{3}$/.test(input.currency)) return "Pick a valid 3-letter currency.";
  if (input.targetDate && !parseDateOnly(input.targetDate)) return "Pick a valid target date.";
  return null;
}

export async function createSavingsGoal(input: SavingsGoalInput): Promise<SavingsGoal> {
  const error = validateSavingsGoalInput(input);
  if (error) throw new Error(error);
  const goal: SavingsGoal = {
    id: newId(),
    name: input.name.trim().slice(0, 60),
    targetAmount: roundCents(input.targetAmount),
    currency: input.currency,
    ...(input.targetDate ? { targetDate: input.targetDate } : {}),
    createdAt: new Date().toISOString(),
  };
  await db.savingsGoals.add(goal);
  return goal;
}

export async function updateSavingsGoal(id: string, input: SavingsGoalInput): Promise<SavingsGoal> {
  const error = validateSavingsGoalInput(input);
  if (error) throw new Error(error);
  let saved!: SavingsGoal;
  await db.transaction("rw", [db.savingsGoals], async () => {
    const existing = await db.savingsGoals.get(id);
    if (!existing) throw new Error("Goal not found.");
    const patch = {
      name: input.name.trim().slice(0, 60),
      targetAmount: roundCents(input.targetAmount),
      currency: input.currency,
      targetDate: input.targetDate || undefined,
    };
    await db.savingsGoals.update(id, patch);
    saved = { ...existing, ...patch };
    if (!patch.targetDate) delete saved.targetDate;
  });
  return saved;
}

export async function deleteSavingsGoal(id: string): Promise<void> {
  await db.transaction("rw", [db.savingsGoals, db.goalContributions], async () => {
    const rows = await db.goalContributions.where("goalId").equals(id).primaryKeys();
    if (rows.length > 0) await db.goalContributions.bulkDelete(rows);
    await db.savingsGoals.delete(id);
  });
}

export interface ContributionInput {
  goalId: string;
  amount: number;
  date: string;
  note?: string;
}

export function validateContributionInput(input: ContributionInput): string | null {
  if (!input.goalId) return "Pick a savings goal.";
  if (!Number.isFinite(input.amount) || input.amount <= 0) return "Enter a contribution greater than 0.";
  if (roundCents(input.amount) <= 0) return "Contributions under a cent can't be saved.";
  if (!parseDateOnly(input.date)) return "Pick a valid contribution date.";
  return null;
}

export async function addGoalContribution(input: ContributionInput): Promise<GoalContribution> {
  const error = validateContributionInput(input);
  if (error) throw new Error(error);
  let saved!: GoalContribution;
  await db.transaction("rw", [db.savingsGoals, db.goalContributions], async () => {
    if (!(await db.savingsGoals.get(input.goalId))) throw new Error("Savings goal not found.");
    saved = {
      id: newId(),
      goalId: input.goalId,
      amount: roundCents(input.amount),
      date: input.date,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 80) } : {}),
      createdAt: new Date().toISOString(),
    };
    await db.goalContributions.add(saved);
  });
  return saved;
}

export async function deleteGoalContribution(id: string): Promise<void> {
  await db.goalContributions.delete(id);
}
