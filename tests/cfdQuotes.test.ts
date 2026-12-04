import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CFD_QUOTE_MAX_AGE_MS } from '../src/constants/quoteFreshness.ts';
import { getCfdInstrument } from '../src/constants/tradingPairs.ts';
import { getCfdConversionSymbol, normalizeCfdCandles, toTwelveSymbol, twelveQuoteToRow } from '../supabase/functions/cfd-market-data/provider.ts';

import { fetchTwelveBatch } from '../supabase/functions/_shared/twelveDataQuotes.ts';

const now = Date.parse('2026-12-04T10:45:30Z');
const dailyTime = Date.parse('2026-12-04T00:00:00Z') / 1000;
const instrument = { symbol: 'BCO/USD', type: 'commodity' as const };
const daily = (symbol = 'XBR/USD') => ({
  symbol, close: '92.00', percent_change: '-1.91', high: '94.50', low: '91.75',
  volume: '123', timestamp: dailyTime, is_market_open: true,
});
const series = (symbol = 'XBR/USD', datetime = '2026-12-04 10:45:00', close = '92.75') => ({
  meta: { symbol, interval: '1min' }, values: [{ datetime, close }], status: 'ok',
});
function provider(responses: Array<unknown | Error | Response>) {
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new URL(String(input)));
    assert.equal(new Headers(init?.headers).get('Authorization'), 'apikey test-key');
    assert.equal(calls.at(-1)?.searchParams.has('apikey'), false);
    assert.ok(responses.length, 'unexpected extra provider request');
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response instanceof Response ? response : Response.json(response);
  };
  return { calls, fetcher };
}

test('Brent daily timestamp falls back to a real minute price without changing daily statistics', async () => {
  const { calls, fetcher } = provider([daily(), series()]);
  const quotes = await fetchTwelveBatch(['XBR/USD'], 'test-key', fetcher, now);
  assert.equal(calls[0].pathname, '/quote');
  assert.equal(calls[0].searchParams.has('interval'), false, 'retain daily quote metrics');
  assert.equal(calls[1].pathname, '/time_series');
  assert.equal(calls[1].searchParams.get('interval'), '1min');
  assert.equal(calls[1].searchParams.get('timezone'), 'UTC');
  assert.equal(calls[1].searchParams.get('outputsize'), '1');
  const row = twelveQuoteToRow(instrument, 'XBR/USD', quotes['XBR/USD'], new Date(now).toISOString());
  assert.ok(row);
  assert.equal(row.price, 92.75);
  assert.equal(row.timestamp, '2026-12-04T10:45:00.000Z');
  assert.equal(row.change_24h, -1.91);
  assert.equal(row.high_price_24h, 94.5);
  assert.equal(row.low_price_24h, 91.75);
  assert.equal(row.volume_24h, 123);
  assert.equal(row.provider_symbol, 'XBR/USD');
  assert.equal(row.symbol, 'BCO/USD');
});

test('fresh last_quote_at needs no additional provider credits', async () => {
  const quote = { ...daily(), last_quote_at: (now - 30_000) / 1000 };
  const { calls, fetcher } = provider([quote]);
  assert.deepEqual((await fetchTwelveBatch(['XBR/USD'], 'test-key', fetcher, now))['XBR/USD'], quote);
  assert.equal(calls.length, 1);
});

test('batch refresh retrieves only stale symbols and preserves per-symbol prices and statistics', async () => {
  const silver = { ...daily('XAG/USD'), last_quote_at: (now - 30_000) / 1000 };
  const { calls, fetcher } = provider([
    { 'XBR/USD': daily(), 'WTI/USD': daily('WTI/USD'), 'XAG/USD': silver },
    { 'XBR/USD': series(), 'WTI/USD': series('WTI/USD', '2026-12-04 10:44:00', '84.25') },
  ]);
  const quotes = await fetchTwelveBatch(['XBR/USD', 'WTI/USD', 'XAG/USD'], 'test-key', fetcher, now);
  assert.equal(calls[1].searchParams.get('symbol'), 'XBR/USD,WTI/USD');
  assert.equal(quotes['XBR/USD'].close, 92.75);
  assert.equal(quotes['WTI/USD'].close, 84.25);
  assert.deepEqual(quotes['XAG/USD'], silver);
});

test('single-symbol fallback decodes a plain response when only one batch member is stale', async () => {
  const silver = { ...daily('XAG/USD'), last_quote_at: now / 1000 };
  const { fetcher } = provider([{ 'XBR/USD': daily(), 'XAG/USD': silver }, series()]);
  const quotes = await fetchTwelveBatch(['XBR/USD', 'XAG/USD'], 'test-key', fetcher, now);
  assert.equal(quotes['XBR/USD'].close, 92.75);
});

test('unusable candles and failed requests never freshen the daily quote', async () => {
  for (const response of [
    series('WTI/USD'),
    series('XBR/USD', '2026-12-04 10:39:30'), // exactly six minutes old
    series('XBR/USD', '2026-12-04 10:47:00'),
    series('XBR/USD', 'invalid'),
    series('XBR/USD', '2026-12-04 10:45:00', '0'),
    series('XBR/USD', '2026-12-04 10:45:00', 'NaN'),
    { ...series(), meta: { symbol: 'XBR/USD', interval: '1day' } },
    { status: 'error', message: 'not available' },
    { meta: { symbol: 'XBR/USD', interval: '1min' }, values: [] },
    new Response(null, { status: 429 }),
    new Error('timeout'),
  ]) {
    const quote = daily();
    const { fetcher } = provider([quote, response]);
    const quotes = await fetchTwelveBatch(['XBR/USD'], 'test-key', fetcher, now);
    assert.deepEqual(quotes['XBR/USD'], quote);
    assert.equal(twelveQuoteToRow(instrument, 'XBR/USD', quotes['XBR/USD'], new Date(now).toISOString()), null);
  }
});

test('minute fallback does not move backwards from a newer stored provider time', async () => {
  const quote = { ...daily(), last_quote_at: (now - CFD_QUOTE_MAX_AGE_MS) / 1000 };
  const { fetcher } = provider([quote, series('XBR/USD', '2026-12-04 10:38:00')]);
  assert.deepEqual((await fetchTwelveBatch(['XBR/USD'], 'test-key', fetcher, now))['XBR/USD'], quote);
});

test('closed markets and provider permission errors do not trigger extra requests', async () => {
  for (const quote of [{ ...daily(), is_market_open: false }, { status: 'error', code: 403 }]) {
    const { calls, fetcher } = provider([quote]);
    const quotes = await fetchTwelveBatch(['XBR/USD'], 'test-key', fetcher, now);
    assert.deepEqual(quotes['XBR/USD'], quote);
    assert.equal(calls.length, 1);
  }
});

test('unknown market state and missing daily source time can recover from a verified minute bar', async () => {
  const { fetcher } = provider([{ ...daily(), timestamp: undefined, is_market_open: undefined }, series()]);
  const quote = (await fetchTwelveBatch(['XBR/USD'], 'test-key', fetcher, now))['XBR/USD'];
  assert.equal(twelveQuoteToRow(instrument, 'XBR/USD', quote, new Date(now).toISOString())?.price, 92.75);
});

test('oil mappings use exact commodity symbols; natural gas stays blocked without a supported feed', () => {
  assert.equal(toTwelveSymbol(instrument), 'XBR/USD');
  assert.equal(toTwelveSymbol({ symbol: 'WTICO/USD', type: 'commodity' }), 'WTI/USD');
  assert.equal(toTwelveSymbol({ symbol: 'NATGAS/USD', type: 'commodity' }), null);
  assert.equal(getCfdInstrument('NATGAS/USD')?.tradable, false);
});

test('normalization rejects a mismatched symbol, zero price and invalid or future source time', () => {
  const quote = { ...daily(), last_quote_at: now / 1000 };
  for (const invalid of [
    { ...quote, symbol: 'NGAS' }, { ...quote, close: 0 },
    { ...quote, last_quote_at: Infinity }, { ...quote, last_quote_at: now / 1000 + 61 },
  ]) assert.equal(twelveQuoteToRow(instrument, 'XBR/USD', invalid, new Date(now).toISOString()), null);
});

const samsung = { symbol: 'SAMSUNG', type: 'stock' as const };
const samsungQuote = { ...daily('005930'), exchange: 'KRX', currency: 'KRW', close: '188800', high: '190000', low: '185000', last_quote_at: (now - 60_000) / 1000 };
const wonRate = { ...daily('USD/KRW'), close: '1320', last_quote_at: (now - 30_000) / 1000 };

test('Samsung uses its actual KRX share and converts won to canonical USD with a current FX quote', () => {
  assert.equal(toTwelveSymbol(samsung), '005930:KRX');
  assert.equal(getCfdConversionSymbol(samsung), 'USD/KRW');
  const row = twelveQuoteToRow(samsung, '005930:KRX', samsungQuote, new Date(now).toISOString(), wonRate);
  assert.ok(row);
  assert.equal(row.price, 188800 / 1320);
  assert.equal(row.high_price_24h, 190000 / 1320);
  assert.equal(row.low_price_24h, 185000 / 1320);
  assert.equal(row.timestamp, new Date(now - 60_000).toISOString());
  assert.equal(row.provider_symbol, '005930:KRX');
});

test('KRW conversion rejects missing/stale/mismatched FX, wrong exchange or a wrong stock currency', () => {
  for (const fx of [undefined, { ...wonRate, symbol: 'USD/JPY' }, { ...wonRate, last_quote_at: (now - 360_000) / 1000 }, { ...wonRate, close: 0 }]) {
    assert.equal(twelveQuoteToRow(samsung, '005930:KRX', samsungQuote, new Date(now).toISOString(), fx), null);
  }
  for (const quote of [{ ...samsungQuote, exchange: 'NYSE' }, { ...samsungQuote, currency: 'USD' }]) {
    assert.equal(twelveQuoteToRow(samsung, '005930:KRX', quote, new Date(now).toISOString(), wonRate), null);
  }
});

test('exchange-qualified minute fallback matches the returned base symbol and the intended exchange', async () => {
  const quote = { ...samsungQuote, last_quote_at: dailyTime };
  const candle = { ...series('005930', '2026-12-04 10:45:00', '188900'), meta: { symbol: '005930', exchange: 'KRX', interval: '1min' } };
  const { fetcher } = provider([quote, candle]);
  const quotes = await fetchTwelveBatch(['005930:KRX'], 'test-key', fetcher, now);
  assert.equal(quotes['005930:KRX'].close, 188900);
  const wrong = provider([quote, { ...candle, meta: { ...candle.meta, exchange: 'NYSE' } }]);
  assert.deepEqual((await fetchTwelveBatch(['005930:KRX'], 'test-key', wrong.fetcher, now))['005930:KRX'], quote);
});

test('the existing Japan and Korea ETF proxies use their verified US listings', () => {
  for (const [symbol, providerSymbol] of [['NI225', 'EWJ:NYSE'], ['KOSPI', 'EWY:NYSE']]) {
    assert.equal(getCfdInstrument(symbol)?.tradable, true);
    assert.equal(toTwelveSymbol({ symbol, type: 'index' }), providerSymbol);
    assert.match(getCfdInstrument(symbol)?.name || '', /proxy/);
  }
});

test('historical Samsung bars use the matching historical FX minute and skip missing or invalid rates', () => {
  const bar = (datetime: string, close: string) => ({ datetime, open: close, high: close, low: close, close });
  const stock = [bar('2026-12-04 10:44:00', '132000'), bar('2026-12-04 10:43:00', '132000'), bar('2026-12-04 10:42:00', '132000')];
  const fx = [bar('2026-12-04 10:44:00', '1320'), bar('2026-12-04 10:43:00', '1100')];
  const candles = normalizeCfdCandles(samsung, stock, new Date(now).toISOString(), fx);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].close, 100);
  assert.equal(candles[1].close, 120);
  assert.equal(normalizeCfdCandles(samsung, stock, new Date(now).toISOString()).length, 0);
  assert.equal(normalizeCfdCandles(samsung, stock, new Date(now).toISOString(), [bar('2026-12-04 10:44:00', '0')]).length, 0);
});
