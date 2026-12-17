import { positive } from "../shared.js";

export type PriceQuote = "divine" | "exalted";
export type PriceCurrency = PriceQuote | "chaos";

// Each rate is units of the target currency per unit of the sample's primary currency.
export function toQuote(
  amount: number | null, primary: string | null, quote: PriceCurrency, rate: number | undefined,
): number | null {
  if (!primary || amount === null || !Number.isFinite(amount) || amount < 0) return null;
  if (primary === quote) return amount;
  if (!positive(rate)) return null;
  const result = amount * rate;
  return Number.isFinite(result) && (amount === 0 || result > 0) ? result : null;
}
