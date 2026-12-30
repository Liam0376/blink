import { describe, expect, it } from "vitest";
import {
  decodeRemoteRecord, encodePushRecord, outboxKey, shouldApply,
  sortByDependency, stripLocalOnly, TABLE_ORDER, type RemoteRecord,
} from "./engine";

const rec = (over: Partial<RemoteRecord>): RemoteRecord =>
  ({ table: "transactions", id: "t1", payload: null, deleted: false, seq: 1, ...over });

describe("outboxKey", () => {
  it("namespaces by table so ids cannot collide", () => {
    expect(outboxKey("wallets", "abc")).toBe("wallets:abc");
    expect(outboxKey("debts", "abc")).not.toBe(outboxKey("wallets", "abc"));
  });
});

describe("sortByDependency", () => {
  it("puts parents before children regardless of seq", () => {
    const sorted = sortByDependency([
      rec({ table: "transactions", id: "t", seq: 1 }),
      rec({ table: "wallets", id: "w", seq: 9 }),
      rec({ table: "categories", id: "c", seq: 8 }),
    ]);
    expect(sorted.map((r) => r.table)).toEqual(["wallets", "categories", "transactions"]);
  });

  it("keeps seq order within a table", () => {
    const sorted = sortByDependency([rec({ id: "b", seq: 5 }), rec({ id: "a", seq: 2 })]);
    expect(sorted.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("covers every table in TABLE_ORDER", () => {
    expect(TABLE_ORDER).toContain("budgets");
    expect(TABLE_ORDER).toContain("recurring");
    expect(TABLE_ORDER).toContain("installments");
    expect(TABLE_ORDER).toContain("savingsGoals");
    expect(TABLE_ORDER).toContain("goalContributions");
  });
});

describe("shouldApply", () => {
  it("applies when there is no local copy", () => {
    expect(shouldApply(undefined, 3)).toBe(true);
  });
  it("applies when remote is newer", () => {
    expect(shouldApply(2, 3)).toBe(true);
  });
  it("skips when local is newer or equal", () => {
    expect(shouldApply(3, 3)).toBe(false);
    expect(shouldApply(4, 3)).toBe(false);
  });
});

describe("stripLocalOnly", () => {
  it("removes the receipt image and keeps everything else", () => {
    const out = stripLocalOnly({ id: "t", amount: 100, image: "data:image/jpeg;base64,AAAA" });
    expect(out).toEqual({ id: "t", amount: 100 });
  });
  it("leaves a record with no image alone", () => {
    expect(stripLocalOnly({ id: "t", amount: 100 })).toEqual({ id: "t", amount: 100 });
  });
});

describe("encodePushRecord / decodeRemoteRecord", () => {
  it("passes the row through and never carries the image", () => {
    const pushed = encodePushRecord("transactions", "t1",
      { id: "t1", amount: 100, image: "data:image/jpeg;base64,AAAA" }, 4);
    expect(pushed.payload).toEqual({ id: "t1", amount: 100 });
    expect(JSON.stringify(pushed)).not.toContain("data:image");
    expect(decodeRemoteRecord(rec({ id: "t1", payload: pushed.payload, seq: 5 })))
      .toEqual({ id: "t1", amount: 100 });
  });

  it("encodes a tombstone as a null payload", () => {
    const pushed = encodePushRecord("debts", "d1", { id: "d1", deleted: true }, 1);
    expect(pushed.payload).toBeNull();
    expect(pushed.deleted).toBe(true);
  });

  it("decodes a tombstone as null", () => {
    expect(decodeRemoteRecord(rec({ deleted: true, payload: null }))).toBeNull();
  });
});
