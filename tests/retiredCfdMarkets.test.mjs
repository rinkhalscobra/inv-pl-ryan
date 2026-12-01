import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { CFD_INSTRUMENTS, getCfdInstrument } from '../src/constants/tradingPairs.ts';
import { getCfdQuoteInstruments } from '../supabase/functions/cfd-market-data/catalog.ts';
import { derivativeDatabase, client, migration } from './helpers/derivativeTestDatabase.mjs';

const retired = ['BITO', 'GLD', 'SLV', 'SOXX', 'VOO'];
let db;
before(async () => { db = await derivativeDatabase(); });
beforeEach(async () => {
  await db.exec('BEGIN');
  await db.query("SELECT set_config('request.jwt.claim.role','service_role',true),set_config('request.jwt.claim.sub',$1,true)", [client]);
  for (const symbol of retired) {
    await db.query('INSERT INTO public.cfd_market_quotes VALUES($1,100,now())', [symbol]);
    await db.query("INSERT INTO public.instrument_spreads(symbol,instrument_type) VALUES($1,'index')", [symbol]);
  }
});
afterEach(async () => { await db.exec('ROLLBACK'); });
after(async () => { await db?.close(); });

const retire = async () => db.exec(await migration('20261201120000_retire_overlapping_cfd_markets'));
const inUse = async () => (await db.query('SELECT symbol FROM public.retired_cfd_quote_symbols() ORDER BY symbol')).rows.map(row => row.symbol);
const open = async (symbol, type = 'market', limit = null) => (
  await db.query("SELECT public.place_derivative_order($1,$2,'long',1,10,'isolated',$3,100,$4,NULL,NULL) AS result", [client, symbol, type, limit])
).rows[0].result;
async function rejects(action, pattern) {
  await db.exec('SAVEPOINT expected_failure');
  try { await assert.rejects(action, pattern); }
  finally { await db.exec('ROLLBACK TO SAVEPOINT expected_failure; RELEASE SAVEPOINT expected_failure'); }
}
async function financialState() {
  const state = {};
  for (const table of ['futures_positions', 'futures_orders', 'futures_position_history', 'balances']) {
    state[table] = (await db.query(`SELECT * FROM public.${table} ORDER BY 1`)).rows;
  }
  return state;
}

test('only the five agreed ETFs retire; metadata and replacement markets remain available', () => {
  assert.deepEqual(CFD_INSTRUMENTS.filter(item => item.retired).map(item => item.symbol).sort(), retired);
  const quotes = new Set(getCfdQuoteInstruments().map(item => item.symbol));
  for (const symbol of retired) {
    assert.equal(getCfdInstrument(symbol).active, false);
    assert.equal(getCfdInstrument(symbol).tradable, false);
    assert.equal(quotes.has(symbol), false);
    assert.ok(getCfdInstrument(symbol).name);
  }
  for (const symbol of ['SPY', 'SMH', 'XAU/USD', 'XAG/USD']) assert.equal(quotes.has(symbol), true);
});

test('new market and limit orders are blocked in the shared engine and CRM catalog', async () => {
  await retire();
  assert.deepEqual(await inUse(), []);
  for (const symbol of retired) {
    for (const type of ['market', 'limit']) {
      await rejects(() => open(symbol, type, type === 'limit' ? 90 : null), /no longer available for new orders/);
    }
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM crm_private.client_trade_markets WHERE symbol=ANY($1)", [retired])).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.futures_positions')).rows[0].n, 0);
  assert.ok((await open('AAPL')).id);
});

test('existing exposure keeps quotes until the last position closes and order is cancelled', async () => {
  const first = await open('VOO');
  const second = await open('VOO');
  const pending = await open('GLD', 'limit', 90);
  const before = await financialState();
  await retire();
  assert.deepEqual(await financialState(), before, 'retirement must not rewrite financial records');
  assert.deepEqual(await inUse(), ['GLD', 'VOO']);
  const quotes = getCfdQuoteInstruments(await inUse()).filter(item => item.retired).map(item => item.symbol).sort();
  assert.deepEqual(quotes, ['GLD', 'VOO']);
  await db.query('SELECT public.close_futures_position($1,100)', [first.id]);
  assert.deepEqual(await inUse(), ['GLD', 'VOO']);
  await db.query('SELECT public.close_futures_position($1,100)', [second.id]);
  assert.deepEqual(await inUse(), ['GLD']);
  await db.query('SELECT public.cancel_futures_order($1)', [pending.id]);
  assert.deepEqual(await inUse(), []);
  assert.equal(getCfdQuoteInstruments(await inUse()).some(item => item.retired), false);
});

test('a pending order placed before retirement can fill and the resulting position can close', async () => {
  const pending = await open('SLV', 'limit', 110);
  await retire();
  assert.deepEqual(await inUse(), ['SLV']);
  const result = (await db.query('SELECT public.process_futures_engine() AS result')).rows[0].result;
  assert.equal(result.filled, 1);
  const order = (await db.query('SELECT status,position_id FROM public.futures_orders WHERE id=$1', [pending.id])).rows[0];
  assert.equal(order.status, 'filled');
  assert.deepEqual(await inUse(), ['SLV']);
  await db.query('SELECT public.close_futures_position($1,100)', [order.position_id]);
  assert.deepEqual(await inUse(), []);
});

test('quote eligibility is server-owned and retirement migration is safe to repeat', async () => {
  await retire();
  await retire();
  assert.deepEqual(await inUse(), []);
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await db.query('SELECT has_function_privilege($1,\'public.retired_cfd_quote_symbols()\',\'EXECUTE\') AS allowed', [role])).rows[0].allowed, false);
  }
  await db.exec("SELECT set_config('request.jwt.claim.role','authenticated',true)");
  await rejects(() => inUse(), /Service role required/);
});
