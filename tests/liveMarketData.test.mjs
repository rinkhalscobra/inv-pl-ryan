import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { CFD_INSTRUMENTS, TOP_CRYPTO_PAIRS } from '../src/constants/tradingPairs.ts';
import { getCfdQuoteInstruments } from '../supabase/functions/cfd-market-data/catalog.ts';
import { getCfdConversionSymbol, normalizeCfdCandles, toTwelveSymbol, twelveQuoteToRow } from '../supabase/functions/cfd-market-data/provider.ts';
import { fetchTwelveQuotes, isCurrentTwelveQuote, matchesTwelveSymbol, sourceTime } from '../supabase/functions/_shared/twelveDataQuotes.ts';
import { mappings, buildCryptoQuoteRows } from '../supabase/functions/twelve-crypto-market-data/provider.ts';

const now = Date.now();
const minute = Math.floor(now / 60_000) * 60_000;
const quote = (symbol, price = 100) => ({ symbol: symbol.split(':')[0], exchange: symbol.split(':')[1],
  currency: symbol === '005930:KRX' ? 'KRW' : 'USD', close: String(price), percent_change: '-2', high: '110', low: '90', volume: '12',
  timestamp: Math.floor((now - 12 * 60 * 60_000) / 1000), is_market_open: true });
async function transpile(path) {
  const source = (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/^import .*;\r?$/gm, '');
  return ts.transpileModule(source, { fileName: path, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
}

async function edge(market, { unavailable = [], lease = true } = {}) {
  const calls = [], writes = new Map(), rpcs = [], authCalls = [];
  let handler;
  const provider = async input => {
    const url = new URL(String(input));
    const symbols = url.searchParams.get('symbol').split(',');
    calls.push({ endpoint: url.pathname, symbols });
    assert.ok(symbols.length <= 20, 'provider batch exceeds twenty symbols');
    const results = Object.fromEntries(symbols.map(symbol => [symbol,
      unavailable.includes(symbol) ? { status: 'error', code: 403 } : url.pathname === '/quote' ? quote(symbol, symbol === 'USDT/USD' ? 1 : 100)
        : { meta: { symbol: symbol.split(':')[0], exchange: symbol.split(':')[1], interval: '1min' }, values: [{ datetime: new Date(minute).toISOString().slice(0, 19).replace('T', ' '), open: '101', high: '101', low: '101', close: symbol === 'USDT/USD' ? '1' : '101' }] },
    ]));
    return Response.json(symbols.length === 1 ? results[symbols[0]] : results);
  };
  const admin = {
    auth: { getUser: async token => {
      authCalls.push(token);
      return token === 'client-token' ? { data: { user: { id: 'client' } }, error: null } : { data: {}, error: new Error('denied') };
    } },
    rpc: async (name, args) => {
      rpcs.push({ name, args });
      return { data: name === 'retired_cfd_quote_symbols' ? [] : name.startsWith('claim_') ? lease : null, error: null };
    },
    from: table => ({
      select: () => ({ in: async () => ({ data: [], error: null }) }),
      upsert: async rows => { writes.set(table, [...(writes.get(table) || []), ...rows]); return { error: null }; },
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: 1 }, error: null }) }) }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  };
  const context = {
    exports: {}, Request, Response, URL, URLSearchParams, AbortSignal, Date, console, fetch: provider,
    createClient: () => admin,
    getCfdQuoteInstruments, getCfdConversionSymbol, normalizeCfdCandles, toTwelveSymbol, twelveQuoteToRow, mappings, buildCryptoQuoteRows,
    fetchTwelveQuotes: (symbols, key) => fetchTwelveQuotes(symbols, key, provider, now),
    isCurrentTwelveQuote, usable: isCurrentTwelveQuote, matchesTwelveSymbol, sourceTime,
    Deno: { env: { get: key => ({ SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service', TWELVE_DATA_API_KEY: 'test-provider' })[key] },
      serve: callback => { handler = callback; } },
  };
  const path = market === 'cfd' ? '../supabase/functions/cfd-market-data/index.ts' : '../supabase/functions/twelve-crypto-market-data/index.ts';
  vm.runInNewContext(await transpile(path), context);
  return {
    calls, writes, rpcs, authCalls,
    request: async (body, authorization = 'Bearer client-token') => {
      const response = await handler(new Request('https://test.invalid', { method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
      return { status: response.status, body: await response.json() };
    },
  };
}

test('authenticated CFD catalog refresh fetches, verifies and stores every supported active market', async () => {
  const server = await edge('cfd');
  const instruments = getCfdQuoteInstruments();
  const result = await server.request({ instruments });
  assert.equal(result.status, 200);
  assert.equal(result.body.current, instruments.length);
  assert.deepEqual(result.body.unavailable, []);
  assert.equal(server.writes.get('cfd_market_quotes').length, instruments.length);
  assert.equal(server.writes.get('market_data').length, instruments.length);
  assert.equal(server.rpcs.some(call => call.name === 'process_futures_engine'), true);
  const written = new Map(server.writes.get('cfd_market_quotes').map(row => [row.symbol, row]));
  for (const instrument of instruments) {
    const row = written.get(instrument.symbol);
    assert.equal(row.price, instrument.quoteCurrency === 'KRW' ? 1 : 101);
    assert.equal(row.timestamp, new Date(minute).toISOString());
    assert.equal(row.change_24h, -2);
    assert.equal(row.provider_symbol, toTwelveSymbol(instrument));
  }
});

test('selected Samsung refresh converts both the KRX quote and historical candles through the edge handler', async () => {
  const server = await edge('cfd');
  const result = await server.request({ instruments: [{ symbol: 'SAMSUNG', type: 'stock' }], force: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.current, 1);
  const row = server.writes.get('cfd_market_quotes')[0];
  assert.equal(row.price, 1);
  assert.equal(row.provider_symbol, '005930:KRX');
  const candles = server.writes.get('cfd_market_candles');
  assert.equal(candles.length, 1);
  assert.equal(candles[0].close, 1);
  assert.equal(candles[0].candle_time, new Date(minute).toISOString());
  assert.ok(server.calls.some(call => call.endpoint === '/time_series' && call.symbols.length === 1 && call.symbols[0] === 'USD/KRW'));
});

test('authenticated crypto catalog refresh covers every active coin plus wallet conversions', async () => {
  const server = await edge('crypto');
  const result = await server.request({ action: 'sync_all', force: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.missing, 0);
  assert.deepEqual(result.body.unavailable, []);
  const written = new Map(server.writes.get('crypto_market_quotes').map(row => [row.symbol, row]));
  for (const pair of TOP_CRYPTO_PAIRS.filter(pair => pair.active)) assert.ok(written.has(pair.symbol), pair.symbol);
  for (const symbol of ['USDTUSD', 'USDCUSDT', 'SHIBUSDT', 'PEPEUSDT']) assert.ok(written.has(symbol));
  assert.equal(written.get('1000PEPEUSDT').price, 101000);
  assert.equal(written.get('SHIB1000USDT').price, 101000);
  assert.equal(written.get('AUSDT').price, 101);
  assert.equal(written.get('BTCUSDT').timestamp, new Date(minute).toISOString());
  const claim = server.rpcs.find(call => call.name === 'claim_crypto_quote_refresh');
  assert.equal(claim.args.p_cache_key, 'catalog');
  assert.equal(claim.args.p_force, false, 'a catalog request cannot bypass the shared lease');
});

test('a provider coverage failure is reported per symbol while other CFD and crypto quotes continue updating', async () => {
  for (const market of ['cfd', 'crypto']) {
    const providerSymbol = market === 'cfd' ? 'EUR/USD' : 'BTC/USD';
    const symbol = market === 'cfd' ? 'EUR/USD' : 'BTCUSDT';
    const server = await edge(market, { unavailable: [providerSymbol] });
    const result = await server.request(market === 'cfd' ? { instruments: getCfdQuoteInstruments() } : { action: 'sync_all' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.unavailable, [symbol]);
    assert.ok(server.writes.get('market_data').length > 20);
    assert.equal(server.writes.get('market_data').some(row => row.symbol === symbol), false);
  }
});

test('catalog refresh cannot bypass authentication or an active server refresh lease', async () => {
  for (const market of ['cfd', 'crypto']) {
    const body = market === 'cfd' ? { instruments: getCfdQuoteInstruments() } : { action: 'sync_all' };
    const server = await edge(market, { lease: false });
    assert.equal((await server.request(body, '')).status, 401);
    assert.equal((await server.request(body, 'Bearer invalid')).status, 401);
    const result = await server.request(body);
    assert.equal(result.body.cached, true);
    assert.equal(server.calls.length, 0);
    assert.equal(server.writes.size, 0);
  }
  const crypto = await edge('crypto');
  assert.equal((await crypto.request({ action: 'warm_history' })).status, 403);
  assert.equal((await crypto.request({ action: 'sync_selected' })).status, 400);
});

test('every configured active CFD has an exact provider mapping or an explicit feed-coverage block', () => {
  for (const item of CFD_INSTRUMENTS.filter(item => item.active)) {
    if (item.tradable) assert.ok(toTwelveSymbol(item), item.symbol);
    else assert.equal(toTwelveSymbol(item), null, item.symbol);
  }
});

test('crypto conversion retains the older source time and rejects stale rates or non-finite prices', () => {
  const btc = mappings.find(item => item.symbol === 'BTCUSDT');
  const fresh = (symbol, close) => ({ ...quote(symbol, close), last_quote_at: Math.floor(now / 1000) });
  const quotes = { 'USDT/USD': { ...fresh('USDT/USD', 0.99), last_quote_at: Math.floor((now - 90_000) / 1000) }, 'BTC/USD': fresh('BTC/USD', 90000) };
  const rows = buildCryptoQuoteRows([btc], quotes, now);
  assert.equal(rows[0].price, 90000 / 0.99);
  assert.equal(rows[0].timestamp, new Date(sourceTime(quotes['USDT/USD'])).toISOString());
  assert.throws(() => buildCryptoQuoteRows([btc], { ...quotes, 'USDT/USD': { ...quotes['USDT/USD'], last_quote_at: (now - 360_000) / 1000 } }, now), /current.*USDT/);
  assert.equal(buildCryptoQuoteRows([btc], { ...quotes, 'BTC/USD': fresh('BTC/USD', Infinity) }, now).length, 0);
});

test('catalog polling refreshes both markets immediately and every minute, pauses offline/hidden, and cleans up', async () => {
  const calls = [], listeners = new Map(), timers = new Map();
  let cleanup;
  const context = {
    exports: {}, Promise, navigator: { onLine: true }, document: { hidden: false },
    useEffect: effect => { cleanup = effect(); },
    window: {
      setInterval: (callback, delay) => { assert.equal(delay, 60000); timers.set(1, callback); return 1; },
      clearInterval: id => timers.delete(id),
      addEventListener: (event, callback) => listeners.set(event, callback),
      removeEventListener: event => listeners.delete(event),
    },
  };
  vm.runInNewContext(await transpile('../src/hooks/useMarketCatalogRefresh.ts'), context);
  const cfd = async () => { calls.push('cfd'); }, crypto = async () => { calls.push('crypto'); };
  context.exports.useMarketCatalogRefresh(false, cfd, crypto);
  assert.equal(calls.length, 0);
  context.exports.useMarketCatalogRefresh(true, cfd, crypto);
  assert.deepEqual(calls, ['cfd', 'crypto']);
  timers.get(1)();
  assert.deepEqual(calls, ['cfd', 'crypto', 'cfd', 'crypto']);
  context.document.hidden = true;
  timers.get(1)();
  assert.equal(calls.length, 4);
  context.document.hidden = false;
  context.navigator.onLine = false;
  timers.get(1)();
  assert.equal(calls.length, 4);
  context.navigator.onLine = true;
  listeners.get('online')();
  assert.equal(calls.length, 6);
  assert.equal(listeners.has('visibilitychange'), false);
  cleanup();
  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
});

test('the crypto browser provider requests the full catalog, coalesces retries and keeps selected history refresh separate', async () => {
  const invocations = [], reads = [], events = [];
  let time = now, session = { access_token: 'client-token' };
  const context = {
    exports: {}, Map, Set, console,
    React: { createElement: (component, props) => ({ component, props }) },
    Date: { now: () => time, parse: Date.parse },
    createContext: () => ({ Provider: 'provider' }),
    useState: initial => { let value = initial; return [value, update => { value = typeof update === 'function' ? update(value) : update; }]; },
    useRef: current => ({ current }), useCallback: callback => callback, useEffect: () => {},
    navigator: { onLine: true }, document: { hidden: false },
    window: { dispatchEvent: event => events.push(event) },
    CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
    supabase: {
      auth: { getSession: async () => ({ data: { session } }) },
      functions: { invoke: async (name, options) => { invocations.push({ name, ...options }); return { data: { success: true }, error: null }; } },
      from: table => ({ select: () => ({
        limit: async () => { reads.push({ table }); return { data: [], error: null }; },
        eq: async (column, symbol) => { reads.push({ table, symbol }); return { data: [], error: null }; },
      }) }),
    },
  };
  vm.runInNewContext(await transpile('../src/contexts/BybitDataContext.tsx'), context);
  const provider = context.exports.BybitDataProvider({ children: null }).props.value;
  await Promise.all([provider.refreshCatalog(), provider.refreshCatalog()]);
  assert.equal(invocations.length, 1);
  assert.equal(invocations[0].body.action, 'sync_all');
  assert.equal(reads[0].symbol, undefined);
  assert.equal(events.length, 0);
  await provider.refreshQuote('BTCUSDT');
  assert.equal(invocations[1].body.action, 'sync_selected');
  assert.equal(invocations[1].body.symbol, 'BTCUSDT');
  assert.equal(reads[1].symbol, 'BTCUSDT');
  assert.equal(events[0].type, 'twelve-crypto-history-updated');
  time += 60_000;
  await provider.refreshCatalog();
  assert.equal(invocations.length, 3);
  context.document.hidden = true;
  time += 60_000;
  await provider.refreshCatalog();
  assert.equal(invocations.length, 3);
  context.document.hidden = false;
  session = null;
  await provider.refreshCatalog();
  assert.equal(invocations.length, 3);
});
