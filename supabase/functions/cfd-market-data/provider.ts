import { getCfdInstrument } from "../../../src/constants/tradingPairs.ts";
import { isCurrentTwelveQuote, matchesTwelveSymbol, sourceTime } from "../_shared/twelveDataQuotes.ts";
import type { TwelveQuote } from "../_shared/twelveDataQuotes.ts";

export type RequestedInstrument = {
  symbol: string;
  type: "forex" | "commodity" | "stock" | "index";
};
export type MarketRow = {
  symbol: string;
  price: number;
  change_24h: number;
  high_price_24h: number;
  low_price_24h: number;
  volume_24h: number;
  timestamp: string;
  updated_at: string;
  provider_symbol: string;
  is_market_open: boolean | null;
};

const twelveCommoditySymbols: Record<string, string> = {
  "XAG/USD": "XAG/USD",
  "BCO/USD": "XBR/USD",
  "WTICO/USD": "WTI/USD",
  "XPT/USD": "XPT/USD",
  "XAU/USD": "XAU/USD",
  "XPD/USD": "XPD/USD",
};
// Some app symbols resolve to a different security on Twelve Data; keep them
// blocked until the intended index or existing proxy is verified.
const twelveIndexExclusions = new Set(["CAC", "ASX", "STOXX50"]);

export const toTwelveSymbol = (instrument: RequestedInstrument): string | null => {
  const configured = getCfdInstrument(instrument.symbol)?.quoteProviderSymbol;
  if (configured) return configured;
  if (instrument.type === "commodity") return twelveCommoditySymbols[instrument.symbol] || null;
  if (instrument.type === "forex") return /^[A-Z]{3}\/[A-Z]{3}$/.test(instrument.symbol) ? instrument.symbol : null;
  if (instrument.type === "index" && twelveIndexExclusions.has(instrument.symbol)) return null;
  return /^[A-Z][A-Z0-9.]{0,11}$/.test(instrument.symbol) ? instrument.symbol : null;
};

export const getCfdConversionSymbol = (instrument: RequestedInstrument): string | null =>
  getCfdInstrument(instrument.symbol)?.quoteCurrency === 'KRW' ? 'USD/KRW' : null;

export const twelveQuoteToRow = (
  instrument: RequestedInstrument,
  providerSymbol: string,
  quote: TwelveQuote | undefined,
  now: string,
  conversionQuote?: TwelveQuote,
): MarketRow | null => {
  if (!quote || quote.status === "error" || !matchesTwelveSymbol(quote, providerSymbol)) return null;
  const conversionSymbol = getCfdConversionSymbol(instrument);
  let factor = 1;
  if (conversionSymbol) {
    if (quote.currency !== 'KRW' || !isCurrentTwelveQuote(conversionQuote, conversionSymbol, Date.parse(now))) return null;
    factor = 1 / Number(conversionQuote.close);
  } else if (instrument.type !== 'forex' && quote.currency && quote.currency !== 'USD') return null;
  const price = Number(quote.close);
  const quoteTime = sourceTime(quote);
  const age = Date.parse(now) - quoteTime;
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quoteTime)
    || age < -60_000 || age > 7 * 24 * 60 * 60_000
    || (quote.is_market_open === true && age > 15 * 60_000)) return null;
  if (!Number.isFinite(price * factor) || price * factor <= 0) return null;
  return {
    symbol: instrument.symbol,
    provider_symbol: providerSymbol,
    is_market_open: typeof quote.is_market_open === "boolean" ? quote.is_market_open : null,
    price: price * factor,
    change_24h: Number(quote.percent_change) || 0,
    high_price_24h: (Number(quote.high) || 0) * factor,
    low_price_24h: (Number(quote.low) || 0) * factor,
    volume_24h: Number(quote.volume) || 0,
    timestamp: new Date(conversionSymbol ? Math.min(quoteTime, sourceTime(conversionQuote)) : quoteTime).toISOString(),
    updated_at: now,
  };
};

export type TwelveCandle = { datetime: string; open: string; high: string; low: string; close: string; volume?: string };

export const normalizeCfdCandles = (
  instrument: RequestedInstrument,
  values: TwelveCandle[],
  now: string,
  conversionValues: TwelveCandle[] = [],
) => {
  const utcTime = (datetime: string) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(datetime)
    ? Date.parse(datetime.replace(' ', 'T') + 'Z') : NaN;
  const rates = new Map(conversionValues.map(value => [utcTime(value.datetime), Number(value.close)]));
  const needsConversion = getCfdConversionSymbol(instrument) !== null;
  return values.flatMap(value => {
    const time = utcTime(value.datetime);
    const rate = needsConversion ? rates.get(time) : 1;
    if (!rate || !Number.isFinite(rate) || rate <= 0) return [];
    // Historical bars use their own matching minute's FX close. A current FX
    // rate must never rewrite every historical stock candle at the same rate.
    const open = Number(value.open) / rate, high = Number(value.high) / rate;
    const low = Number(value.low) / rate, close = Number(value.close) / rate;
    if (![time, open, high, low, close].every(Number.isFinite)
      || Math.min(open, high, low, close) <= 0 || time > Date.parse(now) + 60_000) return [];
    return [{ symbol: instrument.symbol, candle_time: new Date(time).toISOString(),
      open, high, low, close, volume: Number(value.volume) || 0, updated_at: now }];
  });
};

