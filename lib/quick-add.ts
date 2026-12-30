import { db, type Category, type Transaction, type TxType, type Wallet } from "./db";
import { cashbackCreditTransaction, cashbackDestinationWallet, computeCashback } from "./balances";
import { isDuplicateEntry } from "./stats";
import { cashbackCreditKey, newId, stableId } from "./sync/ids";

export interface QuickAddSaveInput {
  editingTx?: { id: string; image?: string; cashbackEarned?: number };
  type: TxType;
  amount: number;
  walletId: string;
  toWalletId?: string;
  categoryId?: string;
  note?: string;
  date: string;
  image?: string;
  wallets: Wallet[];
}

/**
 * Persist a QuickAdd entry. All non-IndexedDB async work (the deterministic
 * cashback id hash) happens BEFORE the transaction: awaiting it inside made
 * browsers auto-commit the first add, then reject the second add with
 * TransactionInactiveError, leaving the expense saved while the form showed
 * "Couldn't save".
 */
export async function saveQuickAddTransaction(input: QuickAddSaveInput): Promise<void> {
  const { editingTx, type, amount: amountNum, walletId, toWalletId, categoryId, note, date, image, wallets } = input;
  const d = new Date(date);
  if (isNaN(+d)) throw new Error("Invalid date");
  // Defensive: currency always equals the source wallet's currency
  const w = wallets.find((x) => x.id === walletId);
  if (!w) throw new Error("Invalid card");
  if (type === "transfer") {
    const dw = wallets.find((x) => x.id === toWalletId);
    if (!dw || dw.id === walletId || dw.currency !== w.currency) throw new Error("Invalid destination");
  }
  const dateIso = d.toISOString();
  const roundedAmount = Math.round(amountNum * 100) / 100;
  const cashbackEarned = computeCashback(type, roundedAmount, w);
  const cashbackDest = cashbackDestinationWallet(w, wallets);
  const nowIso = new Date().toISOString();
  const fields: Omit<Transaction, "id" | "createdAt"> = {
    type, amount: roundedAmount, currency: w.currency, walletId,
    toWalletId: type === "transfer" ? toWalletId : undefined,
    categoryId: type === "transfer" ? undefined : categoryId,
    note: note?.trim() || undefined, date: dateIso, image, cashbackEarned,
  };

  // Precompute every id and hash outside the write transaction.
  const newTxId = editingTx ? undefined : newId();
  const creditSourceId = editingTx?.id ?? newTxId!;
  const credit = cashbackCreditTransaction(cashbackEarned, cashbackDest, dateIso, creditSourceId);
  const creditId = credit ? await stableId(cashbackCreditKey(creditSourceId)) : undefined;

  await db.transaction("rw", [db.transactions], async () => {
    if (editingTx) {
      // Delete orphaned cashback-credit from the original transaction,
      // across all wallets: the old credit may sit on a card (legacy) or
      // on whichever funds wallet was the destination when it posted.
      if (editingTx.cashbackEarned && editingTx.cashbackEarned > 0) {
        const original = await db.transactions.get(editingTx.id);
        const oldCredits = await db.transactions
          .filter((t) =>
            t.type === "income" &&
            t.note === "Cashback" &&
            // Rows written before sourceTxId existed carry no link, so
            // they can only be matched the old, amount-based way — and
            // only on the original wallet, or a same-amount credit on
            // another card would be deleted too.
            (t.sourceTxId != null
              ? t.sourceTxId === editingTx.id
              : original?.walletId != null &&
                t.walletId === original.walletId &&
                t.amount === editingTx.cashbackEarned)
          )
          .toArray();
        for (const oc of oldCredits) {
          if (oc.id != null) await db.transactions.delete(oc.id);
        }
      }
      await db.transactions.update(editingTx.id, fields);
      // Post new cashback-credit if the edited transaction earns any
      if (credit && creditId) {
        await db.transactions.add({ ...credit, id: creditId, createdAt: nowIso });
      }
    } else {
      // Another tab may have just saved this same entry. The check has to
      // run inside the transaction, which IndexedDB serialises across
      // tabs, or both read "nothing there" and both insert.
      const entry = {
        type, amount: roundedAmount, walletId,
        toWalletId: fields.toWalletId, categoryId: fields.categoryId,
        date: fields.date, note: fields.note,
      };
      const already = await db.transactions
        .where("walletId").equals(walletId)
        .filter((t) => isDuplicateEntry(t, entry, new Date()))
        .first();
      if (!already) {
        await db.transactions.add({ ...fields, id: newTxId!, createdAt: nowIso });
        if (credit && creditId) {
          await db.transactions.add({ ...credit, id: creditId, createdAt: nowIso });
        }
      }
    }
  });
}

/** Active wallets with the last-used account moved first when still active. */
export function orderActiveWallets(wallets: Wallet[], lastWalletId?: string): Wallet[] {
  const active = wallets.filter((w) => !w.archived);
  const index = lastWalletId ? active.findIndex((w) => w.id === lastWalletId) : -1;
  if (index <= 0) return active;
  return [active[index], ...active.slice(0, index), ...active.slice(index + 1)];
}

/** Visible category grid order for the entry type, recent category first. */
export function orderVisibleCategories(
  categories: Category[],
  type: TxType,
  lastCategoryId?: string
): Category[] {
  if (type === "transfer") return [];
  const kind = type === "income" ? "income" : "expense";
  const list = categories.filter((c) => c.kind === kind);
  const tops = list.filter((c) => !c.parentId);
  const subs = list.filter((c) => c.parentId);
  const ordered = [...tops, ...subs];
  const index = lastCategoryId ? ordered.findIndex((c) => c.id === lastCategoryId) : -1;
  if (index <= 0) return ordered;
  return [ordered[index], ...ordered.slice(0, index), ...ordered.slice(index + 1)];
}
