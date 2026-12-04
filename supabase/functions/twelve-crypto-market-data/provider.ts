import { TOP_CRYPTO_PAIRS } from "../../../src/constants/tradingPairs.ts";
import { isCurrentTwelveQuote, sourceTime } from "../_shared/twelveDataQuotes.ts";
import type { TwelveQuote } from "../_shared/twelveDataQuotes.ts";

export type Mapping = { symbol: string; provider: string; multiplier: number; directUsdt: boolean };
export type Row = { symbol: string; provider_symbol: string; price: number; price_usd: number;
  change_24h: number; high_price_24h: number; low_price_24h: number; volume_24h: number;
  timestamp: string; updated_at: string };

export const mappings: Mapping[] = [...new Set([
  ...TOP_CRYPTO_PAIRS.filter(item => item.active).map(item => item.symbol),
  "USDCUSDT", "SHIBUSDT", "PEPEUSDT",
])].flatMap<Mapping>(symbol => {
  if (symbol === "KASUSDT") return [];
  if (symbol === "1000PEPEUSDT") return [{ symbol, provider: "PEPE/USD", multiplier: 1000, directUsdt: false }];
  if (symbol === "SHIB1000USDT") return [{ symbol, provider: "SHIB/USD", multiplier: 1000, directUsdt: false }];
  if (symbol === "AUSDT") return [{ symbol, provider: "A/USDT", multiplier: 1, directUsdt: true }];
  return [{ symbol, provider: `${symbol.slice(0, -4)}/USD`, multiplier: 1, directUsdt: false }];
});

export const buildCryptoQuoteRows = (selected: Mapping[], quotes: Record<string, TwelveQuote>, now = Date.now()): Row[] => {
  const stable = quotes["USDT/USD"];
  if (!isCurrentTwelveQuote(stable, "USDT/USD", now)) throw new Error("A current Twelve Data USDT/USD quote is unavailable");
  const usdtUsd = Number(stable.close);
  const updatedAt = new Date(now).toISOString();
  const rows: Row[] = [];
  for (const item of selected) {
    const quote = quotes[item.provider];
    if (!isCurrentTwelveQuote(quote, item.provider, now)) continue;
    const usd = Number(quote.close) * item.multiplier * (item.directUsdt ? usdtUsd : 1);
    const price = usd / usdtUsd;
    if (!Number.isFinite(usd) || !Number.isFinite(price) || price <= 0) continue;
    const factor = item.multiplier / (item.directUsdt ? 1 : usdtUsd);
    rows.push({ symbol: item.symbol, provider_symbol: item.provider, price, price_usd: usd,
      change_24h: Number(quote.percent_change) || 0,
      high_price_24h: Number(quote.high) * factor || 0,
      low_price_24h: Number(quote.low) * factor || 0,
      volume_24h: Number(quote.volume) || 0,
      timestamp: new Date(Math.min(sourceTime(quote), sourceTime(stable))).toISOString(), updated_at: updatedAt });
  }
  return rows;
};
