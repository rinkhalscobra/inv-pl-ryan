import { MARKET_QUOTE_MAX_AGE_MS } from "../../../src/constants/quoteFreshness.ts";

export type TwelveQuote = {
  symbol?: string;
  exchange?: string;
  currency?: string;
  status?: string;
  close?: string | number;
  percent_change?: string | number;
  high?: string | number;
  low?: string | number;
  volume?: string | number;
  timestamp?: number;
  last_quote_at?: number;
  is_market_open?: boolean;
};

export const sourceTime = (quote: TwelveQuote | undefined): number => Number(quote?.last_quote_at || quote?.timestamp) * 1000;

// Qualified requests return the base symbol in the payload. Check the exchange
// separately so the same ticker on a different market cannot be accepted.
export const matchesTwelveSymbol = (quote: { symbol?: string; exchange?: string } | undefined, requested: string): boolean => {
  const [symbol, exchange] = requested.toUpperCase().split(':');
  return quote?.symbol?.toUpperCase() === symbol
    && (!exchange || quote.exchange?.toUpperCase() === exchange);
};

export const isCurrentTwelveQuote = (quote: TwelveQuote | undefined, symbol: string, now = Date.now()): quote is TwelveQuote => {
  if (!quote || quote.status === "error" || !matchesTwelveSymbol(quote, symbol)) return false;
  const price = Number(quote.close), time = sourceTime(quote), age = now - time;
  return Number.isFinite(price) && price > 0 && Number.isFinite(time)
    && age >= -60_000 && age < MARKET_QUOTE_MAX_AGE_MS;
};

type TwelveTimeSeries = {
  status?: string;
  meta?: { symbol?: string; exchange?: string; interval?: string };
  values?: Array<{ datetime?: string; close?: string | number }>;
};

// Keep daily statistics from /quote. When last_quote_at is absent or stale,
// obtain both the execution price and its source time from the same minute bar.
// Changing /quote to interval=1min would turn change_24h into a minute change.
export const fetchTwelveBatch = async (
  symbols: string[],
  apiKey: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<Record<string, TwelveQuote>> => {
  const headers = { Accept: "application/json", Authorization: `apikey ${apiKey}` };
  const response = await fetcher(`https://api.twelvedata.com/quote?symbol=${encodeURIComponent(symbols.join(","))}`, {
    headers, signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Twelve Data returned ${response.status}`);
  const data = await response.json() as TwelveQuote | Record<string, TwelveQuote>;
  if (!data || typeof data !== "object") throw new Error("Twelve Data returned no batch quotes");
  const quotes: Record<string, TwelveQuote> = symbols.length === 1
    ? { [symbols[0]]: data as TwelveQuote }
    : data as Record<string, TwelveQuote>;
  const missing = symbols.filter(symbol => {
    const quote = quotes[symbol];
    // Do not convert a permission/plan error into a second billable request.
    if (!quote || quote.status === "error" || !matchesTwelveSymbol(quote, symbol)
      || quote.is_market_open === false) return false;
    const age = now - sourceTime(quote);
    return !Number.isFinite(age) || age >= MARKET_QUOTE_MAX_AGE_MS;
  });
  if (!missing.length) return quotes;

  try {
    const candlesResponse = await fetcher(
      `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(missing.join(","))}&interval=1min&outputsize=1&timezone=UTC`,
      { headers, signal: AbortSignal.timeout(12_000) },
    );
    if (!candlesResponse.ok) return quotes;
    const candlesData = await candlesResponse.json() as TwelveTimeSeries | Record<string, TwelveTimeSeries>;
    if (!candlesData || typeof candlesData !== "object") return quotes;
    const seriesBySymbol = missing.length === 1
      ? { [missing[0]]: candlesData as TwelveTimeSeries }
      : candlesData as Record<string, TwelveTimeSeries>;
    for (const symbol of missing) {
      const series = seriesBySymbol[symbol];
      if (series?.status === "error" || !matchesTwelveSymbol(series?.meta, symbol)
        || series?.meta?.interval !== "1min" || !Array.isArray(series.values)) continue;
      // timezone=UTC makes these provider datetimes unambiguous. Never use
      // request time (or a database write time) to freshen a stale price.
      const latest = series.values[0];
      if (!latest || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(latest.datetime || "")) continue;
      const timestamp = Date.parse(latest.datetime!.replace(" ", "T") + "Z");
      const price = Number(latest.close);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp)
        || timestamp > now + 60_000 || now - timestamp >= MARKET_QUOTE_MAX_AGE_MS
        || timestamp < sourceTime(quotes[symbol])) continue;
      quotes[symbol] = { ...quotes[symbol], close: price, last_quote_at: timestamp / 1000 };
    }
  } catch {
    // Preserve the last provider quote for reference if intraday retrieval fails.
  }
  return quotes;
};

export const fetchTwelveQuotes = async (symbols: string[], apiKey: string, fetcher: typeof fetch = fetch, now = Date.now()): Promise<Record<string, TwelveQuote>> => {
  const batches: string[][] = [];
  const unique = [...new Set(symbols)];
  for (let i = 0; i < unique.length; i += 20) batches.push(unique.slice(i, i + 20));
  const quotes: Record<string, TwelveQuote> = {};
  for (let i = 0; i < batches.length; i += 3) {
    const results = await Promise.allSettled(batches.slice(i, i + 3).map(batch => fetchTwelveBatch(batch, apiKey, fetcher, now)));
    for (const result of results) {
      if (result.status === "fulfilled") Object.assign(quotes, result.value);
      else console.warn("Twelve Data quote batch failed", result.reason);
    }
  }
  return quotes;
};
