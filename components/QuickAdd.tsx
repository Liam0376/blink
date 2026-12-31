"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import NextImage from "next/image";
import { X, Camera, ArrowLeftRight, Wallet as WalletIcon } from "lucide-react";
import { CategoryIcon } from "@/components/Icons";
import type { Category, Currency, TxType, Wallet } from "@/lib/db";
import { fmtMoney, roundCents, sanitizeAmountInput, toInputDate } from "@/lib/format";
import { browserKV } from "@/lib/shortcut";
import { orderActiveWallets, orderVisibleCategories, saveQuickAddTransaction } from "@/lib/quick-add";
import { MAX_PHOTO_DATA_URL_LENGTH, PHOTO_ERRORS, PHOTO_JPEG_QUALITY, scaledPhotoSize, validatePhotoFile } from "@/lib/photo";

// Custom (user-added) currencies reuse the generic USD-scale chips.
const QUICK_AMOUNTS: Record<string, number[]> = {
  USD: [1, 5, 10, 20],
  EUR: [1, 5, 10, 20],
  MXN: [20, 50, 100, 200],
};

function lastUsed(key: string): string {
  try {
    return browserKV()?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function lastCatIfVisible(visible: Category[]): string | undefined {
  const last = lastUsed("blink:lastCategory") || undefined;
  return visible.some((c) => c.id === last) ? last : undefined;
}

class PhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhotoError";
  }
}

function decodePhotoWithImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new PhotoError(PHOTO_ERRORS.unreadable));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new PhotoError(PHOTO_ERRORS.notImage));
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export default function QuickAdd({
  wallets,
  categories,
  defaultCurrency = "MXN",
  initialType = "expense",
  initialAmount,
  initialWalletId,
  initialToWalletId,
  initialCategoryId,
  initialNote,
  editingTx,
  initialDate,
  onClose,
  onSaved,
}: {
  wallets: Wallet[];
  categories: Category[];
  defaultCurrency?: Currency;
  initialType?: TxType;
  initialAmount?: string;
  initialWalletId?: string;
  initialToWalletId?: string;
  initialCategoryId?: string;
  initialNote?: string;
  editingTx?: { id: string; image?: string; cashbackEarned?: number };
  initialDate?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const activeWallets = useMemo(() => wallets.filter((w) => !w.archived), [wallets]);
  const [type, setType] = useState<TxType>(initialType);
  const [amount, setAmount] = useState(initialAmount ?? "");
  // Explicit user picks (undefined = no override). Effective ids derive below,
  // so async-loaded wallets/categories need no sync effects.
  const [walletPick, setWalletPick] = useState<string | undefined>(initialWalletId);
  const [toPick, setToPick] = useState<string | undefined>(initialToWalletId);
  const [catPick, setCatPick] = useState<string | undefined>(initialCategoryId);

  const lastWalletId = useMemo(() => {
    const last = lastUsed("blink:lastWallet") || undefined;
    return wallets.some((w) => !w.archived && w.id === last) ? last : undefined;
  }, [wallets]);
  const orderedWallets = useMemo(
    () => orderActiveWallets(wallets, lastWalletId),
    [wallets, lastWalletId]
  );
  const walletId = walletPick ?? lastWalletId ?? orderedWallets[0]?.id;
  const wallet = activeWallets.find((w) => w.id === walletId) ?? wallets.find((w) => w.id === walletId);
  // Currency is locked to the source wallet: one amount can never post 1:1 across currencies.
  const currency: Currency = wallet?.currency ?? defaultCurrency;
  const [note, setNote] = useState(initialNote ?? "");
  const [date, setDate] = useState(() => toInputDate(initialDate ?? new Date().toISOString()));
  const [image, setImage] = useState<string | undefined>(editingTx?.image);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  // Sync guard alongside `saving` state: React commits state on re-render,
  // so a same-tick double-tap would read stale `saving === false` twice.
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Sheet behavior: lock background scroll, focus without scrolling, Escape
  // closes, Tab cycles inside the sheet, and the background landmarks are
  // inert so AT can't roam behind the dialog.
  useEffect(() => {
    const prev = document.body.style.overflow;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backgroundEls = Array.from(document.querySelectorAll<HTMLElement>("aside, header, main, nav"));
    const backgroundState = backgroundEls.map((el) => ({
      el,
      inert: el.inert,
      ariaHidden: el.getAttribute("aria-hidden"),
    }));
    for (const { el } of backgroundState) {
      el.inert = true;
      el.setAttribute("aria-hidden", "true");
    }
    document.body.style.overflow = "hidden";
    amountRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const root = panelRef.current;
      if (!root) return;
      const items = Array.from(
        root.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")
      ).filter(
        (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true" && el.getClientRects().length > 0
      );
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
      for (const { el, inert, ariaHidden } of backgroundState) {
        el.inert = inert;
        if (ariaHidden === null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", ariaHidden);
      }
      if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
    };
    // Mount-only: sheet opens fresh each time (parent remounts via key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Transfer destination stays valid purely by derivation: same currency, distinct wallet.
  const destOptions = useMemo(
    () => activeWallets.filter((w) => w.id !== walletId && w.currency === currency),
    [activeWallets, walletId, currency]
  );
  const toWalletId =
    toPick != null && toPick !== walletId && destOptions.some((w) => w.id === toPick)
      ? toPick
      : destOptions[0]?.id;

  const visibleCats = useMemo(
    () => orderVisibleCategories(categories, type, lastUsed("blink:lastCategory") || undefined),
    [categories, type]
  );

  const categoryId =
    catPick ?? lastCatIfVisible(visibleCats) ?? (type === "transfer" ? undefined : visibleCats[0]?.id);

  const destWallet = wallets.find((w) => w.id === toWalletId);
  const amountNum = Number(amount);
  let disabledReason: string | null = null;
  // Finite check: a 300+-digit string parses to Infinity and would corrupt
  // balances (Infinity - x stays Infinity).
  if (!(Number.isFinite(amountNum) && amountNum > 0)) disabledReason = "Enter an amount greater than 0";
  // Rounding happens at intake, so 0.001 would store a 0 and post a row that
  // no balance ever reflects.
  else if (roundCents(amountNum) <= 0) disabledReason = "Amounts under a cent can't be logged";
  else if (walletId == null) disabledReason = "Pick a card or account";
  else if (type === "transfer" && (toWalletId == null || toWalletId === walletId))
    disabledReason = "Pick a different destination account";
  else if (type === "transfer" && destOptions.length === 0)
    disabledReason = `No other account uses ${currency} — transfers stay in the same currency`;
  const canSave = disabledReason == null && !photoBusy;

  async function save() {
    if (!canSave || saving || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await saveQuickAddTransaction({
        editingTx,
        type,
        amount: amountNum,
        walletId: walletId!,
        toWalletId: type === "transfer" ? toWalletId : undefined,
        categoryId: type === "transfer" ? undefined : categoryId,
        note,
        date,
        image,
        wallets,
      });
      try {
        const kv = browserKV();
        kv?.setItem("blink:lastWallet", String(walletId));
        if (categoryId) kv?.setItem("blink:lastCategory", String(categoryId));
      } catch {
        /* non-fatal */
      }
      onSaved();
      onClose();
    } catch {
      setSaveError("Couldn't save (storage full or invalid date?). Check the amount and try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    const fileError = validatePhotoFile(file);
    if (fileError) {
      setSaveError(fileError);
      return;
    }
    setPhotoBusy(true);
    let bitmap: ImageBitmap | null = null;
    try {
      let source: ImageBitmap | HTMLImageElement | null = null;
      if (typeof createImageBitmap === "function") {
        try {
          // Prefer createImageBitmap with EXIF orientation applied (iOS photos).
          bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
          source = bitmap;
        } catch {
          // Corrupt files and formats this browser can't bitmap-decode fall
          // through to the <img> path, which reports a real error if it fails too.
        }
      }
      if (!source) source = await decodePhotoWithImage(file);
      const size = scaledPhotoSize(source.width, source.height);
      if (!size) throw new PhotoError(PHOTO_ERRORS.processFailed);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new PhotoError(PHOTO_ERRORS.processFailed);
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      // NOTE: canvas re-encode intentionally drops EXIF (GPS, device, orientation).
      // Never switch to storing the raw file/dataURL — it would leak photo metadata.
      let url: string;
      try {
        url = canvas.toDataURL("image/jpeg", PHOTO_JPEG_QUALITY);
      } catch {
        throw new PhotoError(PHOTO_ERRORS.processFailed);
      }
      if (url.length > MAX_PHOTO_DATA_URL_LENGTH) {
        setSaveError(PHOTO_ERRORS.tooLargeAfterCompression);
        return;
      }
      setSaveError(null);
      setImage(url);
    } catch (err) {
      setSaveError(err instanceof PhotoError ? err.message : PHOTO_ERRORS.unreadable);
    } finally {
      bitmap?.close?.();
      setPhotoBusy(false);
    }
  }

  const sign = type === "expense" ? "−" : type === "income" ? "+" : "⇄";

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Log transaction">
      <div className="absolute inset-0 animate-fade-in" style={{ background: "var(--scrim)" }} onClick={onClose} />
      <div
        ref={panelRef}
        className="relative w-full sm:max-w-lg rounded-t-[24px] sm:rounded-[24px] max-h-[92dvh] overflow-y-auto no-scrollbar overscroll-contain pb-safe animate-sheet-in"
        style={{ background: "var(--sheen)", boxShadow: "var(--float-shadow)" }}
      >
        <div className="px-5 pt-4 pb-3">
          <div className="mx-auto w-9 h-1 rounded-full mb-3" style={{ background: "var(--line-strong)" }} aria-hidden />
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold text-lg">{editingTx ? "Edit transaction" : "New transaction"}</h2>
            <button onClick={onClose} className="w-11 h-11 -m-1 rounded-xl flex items-center justify-center" style={{ color: "var(--muted)" }} aria-label="Close">
              <X size={20} />
            </button>
          </div>
          <div className="seg-track mt-3" role="group" aria-label="Transaction type">
            {(["expense", "income", "transfer"] as TxType[]).map((t) => (
              <button
                key={t}
                onClick={() => setType(t)}
                aria-pressed={type === t}
                className="seg-item py-2.5 rounded-[9px] text-sm font-medium min-h-[44px]"
              >
                {t === "expense" ? "Expense" : t === "income" ? "Income" : "Transfer"}
              </button>
            ))}
          </div>
        </div>

        <div className="px-5 py-4 space-y-5">
          <div>
            <label htmlFor="qa-amount" className="sr-only">Amount</label>
            <div className="qa-amount-field flex items-center gap-2 px-3 py-2.5 rounded-[14px]" style={{ background: "var(--surface)", border: "1px solid var(--card-border)" }}>
              <span className="text-[11.5px] font-semibold px-2 py-1 rounded-lg" style={{ background: "var(--accent-light)", color: "var(--accent)" }} aria-hidden>
                {currency}
              </span>
              <input
                ref={amountRef}
                id="qa-amount"
                value={amount}
                onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))}
                onKeyDown={(e) => e.key === "Enter" && save()}
                inputMode="decimal"
                enterKeyHint="done"
                type="text"
                placeholder="0.00"
                aria-label="Amount"
                className="qa-amount flex-1 min-w-0 bg-transparent outline-none text-[32px] leading-[38px] font-semibold tracking-[-0.03em] tabular"
                style={{ caretColor: "var(--accent)", color: "var(--foreground)" }}
              />
            </div>
            <p className="text-xs mt-1.5 h-4 font-medium" style={{ color: "var(--muted)" }} aria-live="polite">
              {amountNum > 0 ? `${sign} ${fmtMoney(amountNum, currency)}${wallet ? ` · ${wallet.name}` : ""}` : " "}
            </p>
          </div>

          <div className="flex gap-2 flex-wrap">
            {(QUICK_AMOUNTS[currency] ?? QUICK_AMOUNTS.USD).map((q) => (
              <button
                key={q}
                onClick={() => setAmount((prev) => String((Number(prev) || 0) + q))}
                className="chip-btn min-h-[44px] px-3.5 rounded-[10px] press"
                style={{ background: "var(--surface)" }}
              >
                +{q.toLocaleString()}
              </button>
            ))}
          </div>

          <div>
            <p className="text-xs font-medium mb-2 flex items-center gap-1.5" style={{ color: "var(--muted)" }}>
              <WalletIcon size={14} /> {type === "transfer" ? "From account" : "Account"}
            </p>
            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
              {orderedWallets.map((w) => (
                <button
                  key={w.id}
                  onClick={() => setWalletPick(w.id)}
                  aria-pressed={walletId === w.id}
                  className="chip-btn shrink-0 px-3 py-2 rounded-[12px] text-left min-h-[44px]"
                  style={walletId === w.id
                    ? { background: "var(--chip-grad)", color: "var(--accent)" }
                    : { border: "1px solid var(--card-border)", background: "var(--card)" }
                  }
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: w.color }} />
                    {w.name}
                    {w.last4 ? <span style={{ color: "var(--muted)" }}>····{w.last4}</span> : null}
                  </span>
                  <span className="text-[11px] block mt-0.5" style={{ color: "var(--muted)" }}>{w.currency}</span>
                </button>
              ))}
            </div>
            {type === "transfer" && (
              <div className="mt-3">
                <p className="text-xs font-medium mb-2 flex items-center gap-1.5" style={{ color: "var(--muted)" }}>
                  <ArrowLeftRight size={14} /> To (same currency: {currency})
                </p>
                {destOptions.length === 0 ? (
                  <p className="text-xs" style={{ color: "var(--warning)" }}>No other account uses {currency}. Add one under Cards to transfer.</p>
                ) : (
                  <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                    {destOptions.map((w) => (
                    <button
                      key={w.id}
                      onClick={() => setToPick(w.id)}
                      aria-pressed={toWalletId === w.id}
                      className="chip-btn shrink-0 px-3 py-2 rounded-[12px] text-sm font-medium min-h-[44px]"
                      style={toWalletId === w.id
                        ? { background: "var(--chip-grad)", color: "var(--accent)" }
                        : { border: "1px solid var(--card-border)", background: "var(--card)" }
                      }
                      >
                        {w.name}
                      </button>
                    ))}
                  </div>
                )}
                {destWallet && <p className="sr-only">Destination: {destWallet.name}</p>}
              </div>
            )}
          </div>

          {type !== "transfer" && (
            <div>
              <p className="text-xs font-medium mb-2" style={{ color: "var(--muted)" }}>Category</p>
              <div className="grid grid-cols-4 gap-2">
                {visibleCats.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setCatPick(c.id)}
                    aria-pressed={categoryId === c.id}
                    className="chip-btn flex-col gap-1 p-2.5 rounded-[12px] text-xs font-medium min-h-[64px]"
                    style={categoryId === c.id
                      ? { background: "var(--chip-grad)", color: "var(--accent)" }
                      : { border: "1px solid var(--card-border)", background: "var(--card)", color: "var(--secondary)" }
                    }
                  >
                    <span className="h-5 flex items-center" aria-hidden><CategoryIcon icon={c.icon} name={c.name} size={18} /></span>
                    <span className={`truncate w-full text-center ${c.parentId ? "pl-2 text-left" : ""}`}>
                      {c.parentId ? `↳ ${c.name}` : c.name}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2">
            <label className="sr-only" htmlFor="qa-note">Note</label>
            <input
              id="qa-note"
              value={note}
              maxLength={140}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note (optional): e.g. lunch, taxi"
              className="field-input w-full text-sm"
              style={{ background: "var(--surface)" }}
            />
            <div className="flex gap-2">
              <label className="sr-only" htmlFor="qa-date">Date</label>
              <input
                id="qa-date"
                type="datetime-local"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="field-input flex-1 text-sm min-w-0"
                style={{ background: "var(--surface)" }}
              />
              <label
                className="chip-btn px-3 min-h-[44px] cursor-pointer text-sm focus-within:ring-2 focus-within:ring-[var(--accent)]"
                style={{ border: "1px solid var(--card-border)", background: "var(--card)", opacity: photoBusy ? 0.65 : 1, cursor: photoBusy ? "wait" : "pointer" }}
              >
                <Camera size={16} aria-hidden />
                {photoBusy ? "Processing…" : image ? "Photo added" : "Photo"}
                <input
                  type="file"
                  accept="image/*"
                  aria-label="Add receipt photo"
                  className="sr-only"
                  disabled={photoBusy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.currentTarget.value = "";
                    void onPhoto(file);
                  }}
                />
              </label>
            </div>
          </div>

          {image && (
            <div className="flex items-center gap-3 px-3 py-2 rounded-[12px]" style={{ background: "var(--surface)" }}>
              <NextImage src={image} alt="Receipt preview" width={40} height={40} unoptimized className="w-10 h-10 rounded-lg object-cover" />
              <span className="flex-1 text-xs" style={{ color: "var(--muted)" }}>Receipt attached</span>
              <button type="button" onClick={() => { setImage(undefined); setSaveError(null); }} className="text-xs font-medium min-h-[44px] px-2 inline-flex items-center" style={{ color: "var(--danger)" }}>Remove</button>
            </div>
          )}
        </div>

        <div className="sticky bottom-0 px-5 pt-3 pb-5" style={{ background: "var(--sheen)", borderTop: "1px solid var(--line-strong)" }}>
          <button
            onClick={save}
            disabled={!canSave || saving}
            className="btn-primary w-full py-4 text-base"
          >
            {saving ? "Saving…" : editingTx ? "Update transaction" : `Save ${type === "expense" ? "expense" : type === "income" ? "income" : "transfer"}`}
          </button>
          {disabledReason && !saving && <p className="text-center text-xs mt-2" style={{ color: "var(--muted)" }}>{disabledReason}</p>}
          {saveError && <p role="alert" className="text-center text-xs mt-2 font-semibold" style={{ color: "var(--danger)" }}>{saveError}</p>}
        </div>
      </div>
    </div>
  );
}
