import { db, type Category, type Wallet } from "./db";
import { CATEGORY_COLORS } from "./palette";
import { newId } from "./sync/ids";

/**
 * Whether this device should create the starter ledger.
 *
 * A device that already has an account must not: it would push its starter
 * wallets into the shared ledger as strays, on top of the real ones it is
 * about to pull down.
 */
export function shouldSeed(linked: boolean, walletCount: number, categoryCount: number): boolean {
  if (linked) return false;
  return walletCount === 0 || categoryCount === 0;
}

const STARTER_WALLETS = [
  { name: "Cash", kind: "cash" as const, color: CATEGORY_COLORS[2], currency: "MXN", openingBalance: 0 },
  { name: "Main card", kind: "card" as const, last4: "4821", color: CATEGORY_COLORS[0], currency: "MXN", openingBalance: 0 },
];

const STARTER_CATEGORIES: Array<{ name: string; icon: string; color: string; kind: "expense" | "income"; parent?: string }> = [
  { name: "Food", icon: "🍽️", color: CATEGORY_COLORS[6], kind: "expense" },
  { name: "Transport", icon: "🚌", color: CATEGORY_COLORS[5], kind: "expense" },
  { name: "Shopping", icon: "🛍️", color: CATEGORY_COLORS[3], kind: "expense" },
  { name: "Bills", icon: "🧾", color: CATEGORY_COLORS[9], kind: "expense" },
  { name: "Health", icon: "❤️", color: CATEGORY_COLORS[1], kind: "expense" },
  { name: "Fun", icon: "🎮", color: CATEGORY_COLORS[8], kind: "expense" },
  { name: "Coffee", icon: "☕", color: CATEGORY_COLORS[4], kind: "expense" },
  { name: "Other", icon: "•••", color: CATEGORY_COLORS[7], kind: "expense" },
  { name: "Salary", icon: "💼", color: CATEGORY_COLORS[2], kind: "income" },
  { name: "Extra", icon: "✨", color: CATEGORY_COLORS[0], kind: "income" },
  { name: "Groceries", icon: "🧺", color: CATEGORY_COLORS[6], kind: "expense", parent: "Food" },
  { name: "Restaurant", icon: "🍔", color: CATEGORY_COLORS[6], kind: "expense", parent: "Food" },
];

export async function seedIfEmpty(linked = false): Promise<void> {
  const [wCount, cCount] = await Promise.all([db.wallets.count(), db.categories.count()]);
  if (!shouldSeed(linked, wCount, cCount)) return;

  const now = new Date().toISOString();

  if (wCount === 0) {
    await db.wallets.bulkAdd(
      STARTER_WALLETS.map((w) => ({ ...w, id: newId(), createdAt: now }))
    );
  }

  if (cCount === 0) {
    const idByName = new Map<string, string>();
    const rows = STARTER_CATEGORIES.map((c) => {
      const id = newId();
      idByName.set(c.name, id);
      return { id, name: c.name, icon: c.icon, color: c.color, kind: c.kind };
    });
    const withParents = rows.map((row, i) => {
      const parent = STARTER_CATEGORIES[i].parent;
      return parent ? { ...row, parentId: idByName.get(parent) } : row;
    });
    await db.categories.bulkAdd(withParents);
  }
}

export interface StarterLedgerSnapshot {
  walletIds: string[];
  categoryIds: string[];
  outboxKeys: string[];
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Return ids when local data is exactly the untouched seed ledger and nothing
 * else. Used on the first sync of a newly linked device: if the account
 * already has a ledger, these defaults must be dropped instead of pushed as
 * duplicate categories and wallets. Any edit, extra row or pending outbox row
 * for anything else makes it non-pristine.
 */
export async function getPristineStarterLedger(): Promise<StarterLedgerSnapshot | null> {
  const [wallets, categories, txCount, budgetCount, debtCount, recCount, outbox] = await Promise.all([
    db.wallets.toArray(),
    db.categories.toArray(),
    db.transactions.count(),
    db.budgets.count(),
    db.debts.count(),
    db.recurring.count(),
    db.outbox.toArray(),
  ]);
  if (txCount || budgetCount || debtCount || recCount) return null;
  if (wallets.length !== STARTER_WALLETS.length) return null;
  // Older builds threw before adding the two Food subcategories, leaving a
  // 10-category starter ledger. Treat both the old partial seed and the full
  // 12-row seed as pristine.
  const baseExpected = STARTER_CATEGORIES.filter((c) => !c.parent);
  const expectedSet = categories.length === STARTER_CATEGORIES.length
    ? STARTER_CATEGORIES
    : categories.length === baseExpected.length
      ? baseExpected
      : null;
  if (!expectedSet) return null;

  const walletShape = (w: Wallet) => {
    const rest: Record<string, unknown> = { ...w };
    delete rest.id;
    delete rest.createdAt;
    return canonical(rest);
  };
  const expectedWallets = STARTER_WALLETS.map((w) => {
    const { openingBalance, ...rest } = w;
    return canonical({ ...rest, openingBalance });
  }).sort();
  const actualWallets = wallets.map(walletShape).sort();
  if (canonical(actualWallets) !== canonical(expectedWallets)) return null;

  const nameById = new Map(categories.map((c) => [c.id!, c.name]));
  const categoryShape = (c: Category) => {
    const rest: Record<string, unknown> = { ...c };
    delete rest.id;
    const parentId = rest.parentId;
    delete rest.parentId;
    rest.parentName = typeof parentId === "string" ? nameById.get(parentId) ?? null : null;
    return canonical(rest);
  };
  const actualCategories = categories.map(categoryShape).sort();
  const expectedCategories = expectedSet.map((c) =>
    canonical({
      name: c.name,
      icon: c.icon,
      color: c.color,
      kind: c.kind,
      parentName: c.parent ?? null,
    })
  ).sort();
  if (canonical(actualCategories) !== canonical(expectedCategories)) return null;

  const walletIds = wallets.map((w) => w.id!);
  const categoryIds = categories.map((c) => c.id!);
  const starterKeys = new Set<string>([
    ...walletIds.map((id) => `wallets:${id}`),
    ...categoryIds.map((id) => `categories:${id}`),
  ]);
  // A delete tombstone or queued edit for anything else means real user work.
  if (outbox.some((row) => row.deleted || !starterKeys.has(row.key))) return null;

  return {
    walletIds,
    categoryIds,
    outboxKeys: outbox.map((row) => row.key),
  };
}

function walletShapeValue(w: Wallet): string {
  const rest: Record<string, unknown> = { ...w };
  delete rest.id;
  delete rest.createdAt;
  return canonical(rest);
}

function categoryShapeValue(c: Category, parentNameById: Map<string, string>): string {
  const rest: Record<string, unknown> = { ...c };
  delete rest.id;
  const parentId = rest.parentId;
  delete rest.parentId;
  rest.parentName = typeof parentId === "string" ? parentNameById.get(parentId) ?? null : null;
  return canonical(rest);
}

const byId = (a: { id?: string }, b: { id?: string }) => (a.id! < b.id! ? -1 : a.id! > b.id! ? 1 : 0);
const byCreatedThenId = (a: { id?: string; createdAt?: string }, b: { id?: string; createdAt?: string }) =>
  (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || byId(a, b);

/**
 * One-time repair for ledgers polluted before the starter-ledger sync guard:
 * new devices used to upload pristine starter categories and wallets, creating
 * duplicate Food/Transport/... and Cash/Main card rows on every device.
 *
 * Removes only untouched starter-shaped clones when another row with the same
 * starter identity exists, remapping every foreign key to the survivor first.
 * The survivor is chosen deterministically (id, or createdAt then id) from the
 * whole group regardless of edits, so two devices running this before they see
 * each other's edits still pick the same row instead of deleting each other's.
 *
 * Reads and writes happen in one Dexie transaction so a concurrent user edit
 * cannot slip in a reference to a row that is about to be deleted. Deletions
 * and remaps go through normal hooks, so the repair propagates through sync
 * like any user edit. Returns the number of local rows changed/deleted.
 */
export async function dedupeStarterDuplicates(): Promise<number> {
  let changed = 0;
  await db.transaction(
    "rw",
    [db.wallets, db.categories, db.transactions, db.budgets, db.recurring, db.installments],
    async () => {
      const [wallets, categories, transactions, budgets, recurring, installments] = await Promise.all([
        db.wallets.toArray(),
        db.categories.toArray(),
        db.transactions.toArray(),
        db.budgets.toArray(),
        db.recurring.toArray(),
        db.installments.toArray(),
      ]);

      const walletMap = new Map<string, string>();
      const categoryMap = new Map<string, string>();
      const walletDeletes: string[] = [];
      const categoryDeletes: string[] = [];

      const parentNameById = new Map(categories.map((c) => [c.id!, c.name]));
      const expectedCategoryShape = (def: (typeof STARTER_CATEGORIES)[number]) =>
        canonical({
          name: def.name,
          icon: def.icon,
          color: def.color,
          kind: def.kind,
          parentName: def.parent ?? null,
        });

      for (const def of STARTER_CATEGORIES) {
        const group = categories.filter((c) => {
          if (c.kind !== def.kind || c.name !== def.name) return false;
          const parentName = c.parentId ? parentNameById.get(c.parentId) ?? null : null;
          return parentName === (def.parent ?? null);
        });
        if (group.length < 2) continue;
        const expected = expectedCategoryShape(def);
        const exact = group.filter((c) => categoryShapeValue(c, parentNameById) === expected);
        if (exact.length === 0) continue;
        const keeper = [...group].sort(byId)[0];
        for (const clone of exact) {
          if (clone.id === keeper.id) continue;
          categoryMap.set(clone.id!, keeper.id!);
          categoryDeletes.push(clone.id!);
        }
      }

      for (const def of STARTER_WALLETS) {
        const group = wallets.filter((w) =>
          w.name === def.name &&
          w.kind === def.kind &&
          w.currency === def.currency &&
          (def.last4 == null ? w.last4 == null : w.last4 === def.last4)
        );
        if (group.length < 2) continue;
        const expected = canonical(def);
        const exact = group.filter((w) => walletShapeValue(w) === expected);
        if (exact.length === 0) continue;
        const keeper = [...group].sort(byCreatedThenId)[0];
        for (const clone of exact) {
          if (clone.id === keeper.id) continue;
          walletMap.set(clone.id!, keeper.id!);
          walletDeletes.push(clone.id!);
        }
      }

      if (walletMap.size === 0 && categoryMap.size === 0) return;

      for (const t of transactions) {
        if (t.id == null) continue;
        const patch: Partial<typeof t> = {};
        if (t.walletId && walletMap.has(t.walletId)) patch.walletId = walletMap.get(t.walletId)!;
        if (t.toWalletId && walletMap.has(t.toWalletId)) patch.toWalletId = walletMap.get(t.toWalletId)!;
        if (t.categoryId && categoryMap.has(t.categoryId)) patch.categoryId = categoryMap.get(t.categoryId)!;
        if (Object.keys(patch).length > 0) {
          await db.transactions.update(t.id, patch);
          changed++;
        }
      }
      for (const b of budgets) {
        if (b.id == null) continue;
        if (b.categoryId && categoryMap.has(b.categoryId)) {
          await db.budgets.update(b.id, { categoryId: categoryMap.get(b.categoryId)! });
          changed++;
        }
      }
      for (const r of recurring) {
        if (r.id == null) continue;
        const patch: Partial<typeof r> = {};
        if (r.walletId && walletMap.has(r.walletId)) patch.walletId = walletMap.get(r.walletId)!;
        if (r.toWalletId && walletMap.has(r.toWalletId)) patch.toWalletId = walletMap.get(r.toWalletId)!;
        if (r.categoryId && categoryMap.has(r.categoryId)) patch.categoryId = categoryMap.get(r.categoryId)!;
        if (Object.keys(patch).length > 0) {
          await db.recurring.update(r.id, patch);
          changed++;
        }
      }
      for (const c of categories) {
        if (c.id == null || categoryMap.has(c.id)) continue;
        if (c.parentId && categoryMap.has(c.parentId)) {
          await db.categories.update(c.id, { parentId: categoryMap.get(c.parentId)! });
          changed++;
        }
      }
      for (const inst of installments) {
        if (inst.id == null) continue;
        const patch: Partial<typeof inst> = {};
        if (inst.walletId && walletMap.has(inst.walletId)) patch.walletId = walletMap.get(inst.walletId)!;
        if (inst.categoryId && categoryMap.has(inst.categoryId)) patch.categoryId = categoryMap.get(inst.categoryId)!;
        if (Object.keys(patch).length > 0) {
          await db.installments.update(inst.id, patch);
          changed++;
        }
      }
      for (const id of categoryDeletes) {
        await db.categories.delete(id);
        changed++;
      }
      for (const id of walletDeletes) {
        await db.wallets.delete(id);
        changed++;
      }
    }
  );
  return changed;
}
