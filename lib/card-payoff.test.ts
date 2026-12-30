import { describe, expect, it } from "vitest";
import { cardStatementPayment, statementDueDate } from "./card-payoff";

const now = new Date(2026, 11, 17, 12);

describe("statementDueDate", () => {
  it("uses the same month when due day is on or after cut day", () => {
    expect(statementDueDate(10, 30, now)).toBe("2026-12-30");
    expect(statementDueDate(3, 23, now)).toBe("2026-12-23");
  });

  it("rolls to next month when due day is before cut day", () => {
    expect(statementDueDate(13, 3, now)).toBe("2027-01-03");
    expect(statementDueDate(22, 2, now)).toBe("2026-12-02");
  });

  it("clamps short months", () => {
    expect(statementDueDate(31, 31, new Date(2027, 1, 28, 12))).toBe("2027-02-28");
    expect(statementDueDate(31, 30, new Date(2027, 0, 31, 12))).toBe("2027-02-28");
  });

  it("returns null without valid cut or due day", () => {
    expect(statementDueDate(undefined, 30, now)).toBeNull();
    expect(statementDueDate(10, undefined, now)).toBeNull();
    expect(statementDueDate(0, 30, now)).toBeNull();
    expect(statementDueDate(10, 32, now)).toBeNull();
  });
});

describe("cardStatementPayment", () => {
  it("subtracts payments since cut from the statement", () => {
    expect(cardStatementPayment({
      owed: 5000, statement: 4000, paidSinceCut: 500, corteDay: 10, dueDay: 30, now,
    })).toEqual({
      amountDue: 3500, statementTotal: 4000, paidSinceCut: 500,
      hasStatement: true, settled: false, dueDate: "2026-12-30", overdue: false,
    });
  });

  it("settles when statement is covered", () => {
    const due = cardStatementPayment({
      owed: 5000, statement: 4000, paidSinceCut: 4000, corteDay: 10, dueDay: 30, now,
    });
    expect(due).toMatchObject({ amountDue: 0, statementTotal: 4000, paidSinceCut: 4000, settled: true });
  });

  it("supports active override amount supplied as statement", () => {
    expect(cardStatementPayment({
      owed: 5000, statement: 3200, paidSinceCut: 200, corteDay: 10, dueDay: 30, now,
    }).amountDue).toBe(3000);
  });

  it("never exceeds the owed amount", () => {
    expect(cardStatementPayment({
      owed: 500, statement: 4000, paidSinceCut: 0, corteDay: 10, dueDay: 30, now,
    }).amountDue).toBe(500);
  });

  it("falls back to owed without a statement", () => {
    const due = cardStatementPayment({ owed: 1600, corteDay: 10, dueDay: 30, now });
    expect(due).toMatchObject({
      amountDue: 1600, statementTotal: 1600, hasStatement: false, dueDate: null, overdue: false,
    });
  });

  it("marks past due dates overdue only while positive due", () => {
    expect(cardStatementPayment({
      owed: 5000, statement: 1000, paidSinceCut: 0, corteDay: 22, dueDay: 2, now,
    })).toMatchObject({ dueDate: "2026-12-02", overdue: true, amountDue: 1000 });
    expect(cardStatementPayment({
      owed: 5000, statement: 1000, paidSinceCut: 1000, corteDay: 22, dueDay: 2, now,
    })).toMatchObject({ dueDate: "2026-12-02", overdue: false, settled: true });
  });

  it("returns zero for an overpaid card", () => {
    expect(cardStatementPayment({
      owed: 0, statement: 0, paidSinceCut: 0, corteDay: 10, dueDay: 30, now,
    })).toMatchObject({ amountDue: 0, settled: true });
  });
});
