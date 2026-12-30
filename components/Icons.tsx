"use client";

import {
  ArrowLeftRight,
  Banknote,
  Briefcase,
  Bus,
  Coffee,
  CreditCard,
  Gamepad2,
  Heart,
  House,
  PiggyBank,
  Plus,
  Receipt,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Tag,
  Utensils,
  Wallet,
  ChartColumn,
} from "lucide-react";

export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" style={{ flex: "none" }}>
      <rect x="3" y="12" width="4" height="8" rx="2" fill="var(--accent)" />
      <rect x="10" y="4" width="4" height="16" rx="2" fill="var(--positive)" />
      <rect x="17" y="9" width="4" height="11" rx="2" fill="var(--secondary)" />
    </svg>
  );
}

export function MoreDots({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="16" cy="8" r="1.4" />
      <circle cx="8" cy="16" r="1.4" />
      <circle cx="16" cy="16" r="1.4" />
    </svg>
  );
}

export const navIcons = {
  home: House,
  transactions: Receipt,
  stats: ChartColumn,
  cards: CreditCard,
  budgets: Wallet,
  add: Plus,
} as const;

const EMOJI_MAP: Record<string, typeof Tag> = {
  "🍽️": Utensils, "🍔": Utensils, "🍕": Utensils, "🌮": Utensils, "🍜": Utensils, "🍣": Utensils, "🍱": Utensils, "🥗": Utensils,
  "🧺": ShoppingCart, "🛒": ShoppingCart,
  "🚌": Bus, "🚗": Bus, "🚕": Bus, "⛽": Bus, "🚇": Bus, "🚲": Bus,
  "🛍️": ShoppingBag, "👕": ShoppingBag, "👜": ShoppingBag,
  "🧾": Receipt, "💡": Receipt, "💳": Receipt,
  "❤️": Heart, "💊": Heart, "🏥": Heart, "🩺": Heart,
  "☕": Coffee, "🥤": Coffee,
  "🎮": Gamepad2, "🎬": Gamepad2, "🎵": Gamepad2, "🎉": Gamepad2,
  "💼": Briefcase, "💰": Banknote, "💵": Banknote, "✨": Sparkles, "⇄": ArrowLeftRight,
};

const NAME_RULES: [RegExp, typeof Tag][] = [
  [/food|comida|restaurant|restaurante|dining|lunch|dinner|cafe|taquer|pizza|burger|sushi/i, Utensils],
  [/grocer|súper|super|market|mercado|compras? de despensa/i, ShoppingCart],
  [/transport|uber|taxi|gas|gasolina|bus|metro|carro|auto/i, Bus],
  [/shop|compras?|clothes|ropa|amazon|store|tienda/i, ShoppingBag],
  [/bill|recibo|servicio|rent|renta|internet|phone|tel[eé]fono|luz|agua/i, Receipt],
  [/health|salud|medic|farmacia|doctor|dentist|gym|gimnasio/i, Heart],
  [/coffee|caf[eé]|starbucks/i, Coffee],
  [/fun|ocio|juego|game|movie|cine|netflix|music|m[uú]sica/i, Gamepad2],
  [/salary|salario|sueldo|quincena|n[oó]mina|ingreso|income/i, Briefcase],
  [/extra|bonus|regalo|gift|freelance/i, Sparkles],
  [/transfer|transferencia/i, ArrowLeftRight],
];

export function CategoryIcon({ icon, name, size = 18 }: { icon?: string; name?: string; size?: number }) {
  let Icon = icon ? EMOJI_MAP[icon.trim()] : undefined;
  if (!Icon && name) {
    for (const [re, candidate] of NAME_RULES) {
      if (re.test(name)) { Icon = candidate; break; }
    }
  }
  const Chosen = Icon ?? Tag;
  return <Chosen size={size} strokeWidth={1.75} aria-hidden="true" />;
}

export function AccountIcon({ kind, size = 18 }: { kind?: string; size?: number }) {
  const Icon = kind === "card" ? CreditCard : kind === "apartado" ? PiggyBank : Wallet;
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" />;
}
