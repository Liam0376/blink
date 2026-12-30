import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, setHooksSuppressed, type SavingsGoal } from "./db";
import {
  addGoalContribution, createSavingsGoal, deleteGoalContribution, deleteSavingsGoal,
  goalProgress, updateSavingsGoal, validateContributionInput, validateSavingsGoalInput,
} from "./goals";
import { newId } from "./sync/ids";

const now = new Date(2026, 11, 16, 12);
const goal = (over: Partial<SavingsGoal> = {}): SavingsGoal => ({
  id: "g1", name: "Viaje a Oaxaca", targetAmount: 15000, currency: "MXN",
  targetDate: "2027-04-01", createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

beforeEach(async () => {
  setHooksSuppressed(true);
  await db.delete();
  await db.open();
  await db.outbox.clear();
  await db.syncMeta.clear();
  setHooksSuppressed(false);
});

describe("goalProgress", () => {
  it("computes saved, remaining, progress, days left, and suggested monthly", () => {
    const contributions = [
      { goalId: "g1", amount: 5000 },
      { goalId: "g1", amount: 4200 },
      { goalId: "g2", amount: 9999 },
    ];
    const p = goalProgress(goal(), contributions, now);
    expect(p).toEqual({
      savedTotal: 9200,
      remaining: 5800,
      progressPct: 61.33,
      daysLeft: 106,
      suggestedMonthly: 1663.4,
    });
  });

  it("caps overfunded progress at 100 and hides suggestion", () => {
    const p = goalProgress(goal(), [{ goalId: "g1", amount: 16000 }], now);
    expect(p.savedTotal).toBe(16000);
    expect(p.remaining).toBe(0);
    expect(p.progressPct).toBe(100);
    expect(p.suggestedMonthly).toBeNull();
  });

  it("handles missing, past, and today target dates", () => {
    expect(goalProgress(goal({ targetDate: undefined }), [], now)).toMatchObject({ daysLeft: null, suggestedMonthly: null });
    expect(goalProgress(goal({ targetDate: "2026-12-16" }), [], now)).toMatchObject({ daysLeft: 0, suggestedMonthly: null });
    expect(goalProgress(goal({ targetDate: "2026-12-01" }), [], now)).toMatchObject({ daysLeft: 0, suggestedMonthly: null });
  });

  it("validates goal and contribution input", () => {
    expect(validateSavingsGoalInput({ name: "", targetAmount: 100, currency: "MXN" })).toMatch(/name/i);
    expect(validateSavingsGoalInput({ name: "x", targetAmount: 0, currency: "MXN" })).toMatch(/target/i);
    expect(validateSavingsGoalInput({ name: "x", targetAmount: 100, currency: "mx" })).toMatch(/currency/i);
    expect(validateSavingsGoalInput({ name: "x", targetAmount: 100, currency: "MXN", targetDate: "2027-02-30" })).toMatch(/date/i);
    expect(validateContributionInput({ goalId: "", amount: 10, date: "2027-01-01" })).toMatch(/goal/i);
    expect(validateContributionInput({ goalId: "g1", amount: 0, date: "2027-01-01" })).toMatch(/contribution/i);
    expect(validateContributionInput({ goalId: "g1", amount: 10, date: "bad" })).toMatch(/date/i);
  });
});

describe("savings goal persistence", () => {
  it("creates, edits, adds contributions, removes one contribution, and deletes goal with its contributions", async () => {
    const created = await createSavingsGoal({ name: "Viaje a Oaxaca", targetAmount: 15000, currency: "MXN", targetDate: "2027-04-01" });
    expect(created.id).toBeTruthy();
    const edited = await updateSavingsGoal(created.id!, { name: "Trip", targetAmount: 16000, currency: "MXN" });
    expect(edited).toMatchObject({ name: "Trip", targetAmount: 16000 });
    expect(edited.targetDate).toBeUndefined();

    const c1 = await addGoalContribution({ goalId: created.id!, amount: 1000, date: "2027-01-01", note: "Jan" });
    const c2 = await addGoalContribution({ goalId: created.id!, amount: 500, date: "2027-01-02" });
    expect(await db.goalContributions.count()).toBe(2);
    expect(goalProgress((await db.savingsGoals.get(created.id!))!, await db.goalContributions.toArray(), now).savedTotal).toBe(1500);
    await deleteGoalContribution(c1.id!);
    expect(await db.goalContributions.count()).toBe(1);
    expect((await db.goalContributions.get(c2.id!))?.amount).toBe(500);

    await deleteSavingsGoal(created.id!);
    expect(await db.savingsGoals.count()).toBe(0);
    expect(await db.goalContributions.count()).toBe(0);
  });

  it("rejects orphan contributions and invalid updates", async () => {
    await expect(addGoalContribution({ goalId: "missing", amount: 10, date: "2027-01-01" })).rejects.toThrow(/goal/i);
    await expect(createSavingsGoal({ name: "", targetAmount: 100, currency: "MXN" })).rejects.toThrow(/name/i);
    await expect(createSavingsGoal({ name: "Trip", targetAmount: 100, currency: "USD" })).resolves.toMatchObject({ currency: "USD" });
    const id = newId();
    await expect(updateSavingsGoal(id, { name: "Nope", targetAmount: 100, currency: "MXN" })).rejects.toThrow(/not found/i);
  });
});
