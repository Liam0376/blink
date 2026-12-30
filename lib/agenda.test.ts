import { describe, expect, it } from "vitest";
import type { Debt, Installment, Recurring, Wallet } from "./db";
import { buildAgenda, buildAgendaICS, buildPaymentAgenda, escapeICS, nextDueDate, type AgendaItem } from "./agenda";

const wallet = (over: Partial<Wallet> = {}): Wallet => ({
  id: "c1", name: "Card", kind: "card", color: "b", currency: "MXN", createdAt: "2026-01-01", ...over,
});
const cash = (over: Partial<Wallet> = {}): Wallet => ({
  id: "w1", name: "Cash", kind: "cash", color: "g", currency: "MXN", createdAt: "2026-01-01", ...over,
});
const inst = (over: Partial<Installment> = {}): Installment => ({
  id: "i1", label: "Flights", walletId: "c1", totalAmount: 3600, months: 6,
  firstPaymentDate: "2026-12-18", createdAt: "2026-12-01T00:00:00.000Z", ...over,
});
const debt = (over: Partial<Debt> = {}): Debt => ({
  id: "d1", person: "Ana", amount: 10000, currency: "MXN", direction: "owe",
  dueDay: 18, monthlyPayment: 3000, createdAt: "2026-01-01", ...over,
});
const rec = (over: Partial<Recurring> = {}): Recurring => ({
  id: "r1", label: "Rent", type: "expense", amount: 1500, currency: "MXN", walletId: "w1",
  nextDate: new Date(2026, 11, 20, 12).toISOString(), frequency: "monthly", active: true, ...over,
});
const now = new Date(2026, 11, 16, 12);

describe("payment agenda", () => {
  it("shows one card statement payment plus total once", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ dueDay: 23 })],
      cardPayments: new Map([["c1", { amount: 4000, dueDate: "2026-12-23" }]]),
      installments: [
        inst({ id: "i1", totalAmount: 3600, months: 6 }),
        inst({ id: "i2", label: "Screen", totalAmount: 12000, months: 12 }),
        inst({ id: "i3", label: "Phone", totalAmount: 9600, months: 12 }),
      ],
      debts: [],
      recurring: [],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({ source: "card", sourceId: "c1", dueDate: "2026-12-23", amount: 4000, currency: "MXN" });
    expect(agenda.totals).toEqual([{ currency: "MXN", total: 4000 }]);
  });

  it("adds a standalone installment only when its card has no valid due day", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ id: "c2", name: "No due card", dueDay: undefined })],
      installments: [inst({ walletId: "c2", totalAmount: 1200, months: 6 })],
      debts: [],
      recurring: [],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({ source: "installment", dueDate: "2026-12-18", amount: 200 });
  });

  it("tolerates an installment linked to a missing card", () => {
    const agenda = buildAgenda({
      now, wallets: [], installments: [inst({ walletId: "missing" })], debts: [], recurring: [],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({ source: "installment", label: "Flights", currency: "MXN" });
  });

  it("includes scheduled debts, excludes settled debts, and flags due-soon items", () => {
    const agenda = buildAgenda({
      now,
      wallets: [],
      installments: [],
      debts: [debt(), debt({ id: "d2", person: "Settled", settled: true }), debt({ id: "d3", person: "No schedule", dueDay: undefined, monthlyPayment: undefined })],
      recurring: [],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({ source: "debt", dueDate: "2026-12-18", amount: 3000, daysUntil: 2, attention: true });
    expect(agenda.attention).toHaveLength(1);
  });

  it("uses the 31-day inclusive window and excludes day 31 ahead", () => {
    const inside = new Date(2027, 0, 15, 12).toISOString();
    const outside = new Date(2027, 0, 16, 12).toISOString();
    const agenda = buildAgenda({
      now,
      wallets: [cash()],
      installments: [],
      debts: [],
      recurring: [
        rec({ id: "r1", label: "Inside", nextDate: inside }),
        rec({ id: "r2", label: "Outside", nextDate: outside }),
      ],
    });
    expect(agenda.items.map((i) => i.label)).toEqual(["Inside"]);
  });

  it("keeps currency totals separate and picks earliest next payment", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ dueDay: 20 })],
      cardPayments: new Map([["c1", { amount: 100, dueDate: "2026-12-20" }]]),
      installments: [],
      debts: [debt({ id: "d2", currency: "USD", dueDay: 18, monthlyPayment: 20 })],
      recurring: [],
    });
    expect(agenda.totals).toEqual([
      { currency: "MXN", total: 100 },
      { currency: "USD", total: 20 },
    ]);
    expect(agenda.nextPayment).toMatchObject({ source: "debt", dueDate: "2026-12-18" });
  });

  it("clamps month-end due dates and handles empty agendas", () => {
    expect(nextDueDate(new Date(2027, 1, 1, 12), 31).getDate()).toBe(28);
    expect(nextDueDate(new Date(2028, 1, 1, 12), 31).getDate()).toBe(29);
    const agenda = buildAgenda({ now, wallets: [], installments: [], debts: [], recurring: [] });
    expect(agenda).toEqual({ items: [], totals: [], nextPayment: null, attention: [] });
  });

  it("uses statement payment due amount and due date", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ dueDay: 23 })],
      cardPayments: new Map([["c1", { amount: 500, dueDate: "2026-12-23" }]]),
      installments: [],
      debts: [],
      recurring: [],
    });
    expect(agenda.items[0]).toMatchObject({ source: "card", amount: 500, dueDate: "2026-12-23" });
  });

  it("excludes recurring transfers and recurring income", () => {
    const agenda = buildAgenda({
      now,
      wallets: [cash()],
      installments: [],
      debts: [],
      recurring: [
        rec({ id: "r1", label: "Expense" }),
        rec({ id: "r2", label: "Transfer", type: "transfer", toWalletId: "w2" }),
        rec({ id: "r3", label: "Salary", type: "income" }),
      ],
    });
    expect(agenda.items.map((i) => i.label)).toEqual(["Expense"]);
  });

  it("includes migrated recurring installment occurrences even when card has due day", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ id: "c1", dueDay: 23 })],
      installments: [{
        id: "mig-1", label: "Trail shoes", walletId: "c1", totalAmount: 800, months: 2,
        firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
        frequency: "monthly", nextDate: new Date(2026, 11, 18, 12).toISOString(),
        anchorDay: 18, endDate: "2027-01-18", active: true,
      }],
      debts: [],
      recurring: [],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({ source: "installment", sourceId: "mig-1", dueDate: "2026-12-18", amount: 400, label: "Trail shoes" });
  });

  it("includes a finite recurring membership occurrence", () => {
    const agenda = buildAgenda({
      now,
      wallets: [cash()],
      installments: [],
      debts: [],
      recurring: [rec({
        id: "gym", label: "Gym", amount: 800, endDate: "2027-01-20",
        nextDate: new Date(2026, 11, 20, 12).toISOString(),
      })],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({ source: "recurring", label: "Gym", amount: 800, dueDate: "2026-12-20" });
  });

  it("emits each physical record once even when ids match across tables", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ id: "c1", dueDay: 23 })],
      installments: [{
        id: "dup", label: "Legacy", walletId: "c1", totalAmount: 800, months: 2,
        firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
        frequency: "monthly", nextDate: new Date(2026, 11, 18, 12).toISOString(),
        anchorDay: 18, endDate: "2027-01-18", active: true,
      }],
      debts: [],
      recurring: [rec({ id: "dup", label: "Recurring version", amount: 400, walletId: "c1", nextDate: new Date(2026, 11, 18, 12).toISOString() })],
    });
    expect(agenda.items).toHaveLength(2);
    expect(agenda.items.find((i) => i.source === "installment")).toMatchObject({
      label: "Legacy", sourceId: "dup", dueDate: "2026-12-18", amount: 400,
    });
    expect(agenda.items.find((i) => i.source === "recurring")).toMatchObject({
      label: "Recurring version", sourceId: "dup", dueDate: "2026-12-18", amount: 400,
    });
  });

  it("omits card item when statement is settled and keeps migrated occurrence", () => {
    const agenda = buildAgenda({
      now,
      wallets: [wallet({ id: "c1", dueDay: 20 })],
      cardPayments: new Map([["c1", { amount: 0, dueDate: "2026-12-20" }]]),
      installments: [{
        id: "mig-1", label: "Trail shoes", walletId: "c1", totalAmount: 800, months: 2,
        firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
        frequency: "monthly", nextDate: new Date(2026, 11, 20, 12).toISOString(),
        anchorDay: 20, endDate: "2027-01-18", active: true,
      }],
      debts: [],
      recurring: [],
    });
    expect(agenda.items.find((i) => i.source === "card")).toBeUndefined();
    expect(agenda.items.filter((i) => i.source === "recurring")).toHaveLength(0);
    expect(agenda.items.filter((i) => i.source === "installment")).toHaveLength(1);
  });

  it("includes every recurring occurrence inside the window", () => {
    const agenda = buildAgenda({
      now,
      wallets: [cash()],
      installments: [],
      debts: [],
      recurring: [rec({ frequency: "weekly", amount: 100, nextDate: new Date(2026, 11, 18, 12).toISOString() })],
    });
    const labels = agenda.items.filter((i) => i.source === "recurring").map((i) => i.dueDate);
    expect(labels).toEqual(["2026-12-18", "2026-12-25", "2027-01-01", "2027-01-08", "2027-01-15"]);
    expect(agenda.totals).toEqual([{ currency: "MXN", total: 500 }]);
  });
});

describe("buildPaymentAgenda", () => {
  it("derives the card statement payment from balances and ledger", () => {
    const agenda = buildPaymentAgenda({
      now,
      wallets: [wallet({ id: "c1", dueDay: 23, corteDay: 15, openingBalance: -4000 })],
      balances: new Map([["c1", -4000]]),
      transactions: [],
      installments: [],
      debts: [],
      recurring: [],
    });
    expect(agenda.items).toHaveLength(1);
    expect(agenda.items[0]).toMatchObject({
      source: "card",
      sourceId: "c1",
      amount: 4000,
      dueDate: "2026-12-23",
      currency: "MXN",
    });
    expect(agenda.totals).toEqual([{ currency: "MXN", total: 4000 }]);
  });

  it("dedupes a card installment behind the statement but keeps recurring schedules", () => {
    const agenda = buildPaymentAgenda({
      now,
      wallets: [wallet({ id: "c1", dueDay: 23, corteDay: 15, openingBalance: -4000 })],
      balances: new Map([["c1", -4000]]),
      transactions: [],
      installments: [
        inst({ id: "i1", label: "Flights", walletId: "c1", totalAmount: 3600, months: 6 }),
        {
          id: "mig-1", label: "Trail shoes", walletId: "c1", totalAmount: 800, months: 2,
          firstPaymentDate: "2026-12-18", kind: "recurring", amount: 400, currency: "MXN",
          frequency: "monthly", nextDate: new Date(2026, 11, 18, 12).toISOString(),
          anchorDay: 18, endDate: "2027-01-18", active: true,
        },
      ],
      debts: [],
      recurring: [],
    });
    expect(agenda.items.map((i) => `${i.source}:${i.label}`)).toEqual(["installment:Trail shoes", "card:Card"]);
    expect(agenda.totals).toEqual([{ currency: "MXN", total: 4400 }]);
  });

  it("matches buildAgenda when no card payment is due", () => {
    const agenda = buildPaymentAgenda({
      now,
      wallets: [cash()],
      balances: new Map([["w1", 500]]),
      transactions: [],
      installments: [],
      debts: [debt()],
      recurring: [],
    });
    expect(agenda.items.map((i) => i.source)).toEqual(["debt"]);
  });
});

describe("agenda calendar export", () => {
  const item = (over: Partial<AgendaItem>): AgendaItem => ({
    source: "debt", sourceId: "d1", label: "Rent", dueDate: "2026-12-18",
    amount: 3000, currency: "MXN", daysUntil: 2, attention: true, ...over,
  });

  it("builds a VCALENDAR with two all-day events and CRLF line endings", () => {
    const ics = buildAgendaICS([item({}), item({ source: "card", sourceId: "c1", label: "Card", dueDate: "2026-12-23" })], now);
    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("VERSION:2.0\r\n");
    expect(ics).toContain("PRODID:-//Blink//Payment Agenda//EN\r\n");
    expect(ics.match(/BEGIN:VEVENT\r\n/g)).toHaveLength(2);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261218\r\n");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261223\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20261219\r\n");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toContain("\n");
    expect(ics.match(/UID:/g)).toHaveLength(2);
  });

  it("escapes commas, semicolons, backslashes, and newlines in text fields", () => {
    expect(escapeICS("A, B; C\\D\nE")).toBe("A\\, B\\; C\\\\D\\nE");
    const ics = buildAgendaICS([item({ label: "A, B; C\\D\nE" })], now);
    expect(ics).toContain("SUMMARY:A\\, B\\; C\\\\D\\nE");
  });
});
