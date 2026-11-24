import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { derivativeDatabase, client, migration } from './helpers/derivativeTestDatabase.mjs';
import { estimateDerivativeLiquidationPrice } from '../src/lib/positionValuation.ts';

let db;
before(async () => { db = await derivativeDatabase(); });
beforeEach(async () => {
  await db.exec('BEGIN');
  await db.query("SELECT set_config('request.jwt.claim.role','service_role',true),set_config('request.jwt.claim.sub',$1,true)", [client]);
});
afterEach(async () => { await db.exec('ROLLBACK'); });
after(async () => { await db?.close(); });
const closeTo = (a,b) => assert.ok(Math.abs(Number(a)-Number(b))<1e-7, `${a} != ${b}`);
const quote = (symbol,price,age='0 seconds') => db.query(
  `UPDATE public.${symbol.endsWith('USDT')?'crypto':'cfd'}_market_quotes SET price=$2,timestamp=now()-$3::interval WHERE symbol=$1`, [symbol,price,age]);
const open = async (symbol='BTCUSDT',side='long',amount=0.1,leverage=100,mode='isolated',type='market',limit=null) => (
  await db.query('SELECT public.place_derivative_order($1,$2,$3,$4,$5,$6,$7,1,$8,NULL,NULL) AS result',
    [client,symbol,side,amount,leverage,mode,type,limit])).rows[0].result;
const run = async () => (await db.query('SELECT public.process_futures_engine() AS result')).rows[0].result;

for (const [symbol,entry,amount,leverage] of [
  ['BTCUSDT',50000,0.1,100], ['EUR/USD',1.1,2000,100], ['USD/JPY',150,2000,100],
  ['EUR/GBP',0.88,2000,100], ['XAU/USD',2300,1,50], ['AAPL',200,10,20],
]) for (const side of ['long','short']) {
  test(`${symbol} ${side}: holds through 50% and 90% gross margin loss, settles once at full net loss`, async () => {
    const p=await open(symbol,side,amount,leverage);
    const original=(await db.query('SELECT * FROM public.futures_positions WHERE id=$1',[p.id])).rows[0];
    const direction=side==='long'?-1:1;
    for(const loss of [0.5,0.9]) {
      await quote(symbol,entry*(1+direction*loss/leverage));
      assert.equal((await run()).closed,0,`${loss*100}% gross loss must not liquidate`);
      assert.equal((await db.query('SELECT is_open FROM public.futures_positions WHERE id=$1',[p.id])).rows[0].is_open,true);
    }
    await quote(symbol,entry*(1+direction*1.1/leverage));
    assert.equal((await run()).closed,1);
    const h=(await db.query('SELECT * FROM public.futures_position_history WHERE id=$1',[p.id])).rows[0];
    closeTo(h.pnl,-Number(original.margin));
    closeTo((await db.query('SELECT usdt_balance FROM public.balances WHERE user_id=$1',[client])).rows[0].usdt_balance,2000-Number(original.margin));
    assert.equal((await run()).closed,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM public.futures_position_history WHERE id=$1',[p.id])).rows[0].n,1);
  });
}

test('both spread legs count toward the exact net-loss boundary and match the displayed server price', async () => {
  const p=await open('BTCUSDT','long',0.01,100);
  await quote('BTCUSDT',49600.000001);
  assert.equal((await run()).closed,0);
  const row=(await db.query('SELECT * FROM public.futures_positions WHERE id=$1',[p.id])).rows[0];
  closeTo(row.liquidation_price,49600);
  await quote('BTCUSDT',49600);
  assert.equal((await run()).closed,1);
  closeTo((await db.query('SELECT pnl FROM public.futures_position_history WHERE id=$1',[p.id])).rows[0].pnl,-5);
});

test('financing counts once toward exhaustion without an early maintenance buffer', async () => {
  const p=await open('EUR/USD','long',2000,100);
  await db.query('UPDATE public.futures_positions SET accumulated_swap_cost=2 WHERE id=$1',[p.id]);
  await quote('EUR/USD',1.091);
  assert.equal((await run()).closed,0);
  await quote('EUR/USD',1.0899);
  assert.equal((await run()).closed,1);
  closeTo((await db.query('SELECT pnl FROM public.futures_position_history WHERE id=$1',[p.id])).rows[0].pnl,-22);
});

test('a reduced wallet uses its smaller remaining collateral and never records an unaffordable debit', async () => {
  const p=await open('EUR/USD','long',2000,100);
  await db.query('UPDATE public.balances SET usdt_balance=10 WHERE user_id=$1',[client]);
  await quote('EUR/USD',1.0949);
  assert.equal((await run()).closed,1);
  closeTo((await db.query('SELECT pnl FROM public.futures_position_history WHERE id=$1',[p.id])).rows[0].pnl,-10);
  closeTo((await db.query('SELECT usdt_balance FROM public.balances WHERE user_id=$1',[client])).rows[0].usdt_balance,0);
});

test('isolated market and pending orders can fund costs without the retired maintenance buffer', async () => {
  const market=await open('BTCUSDT','long',0.0025,100);
  assert.equal(market.kind,'position');
  const pending=await open('BTCUSDT','long',0.0025,100,'isolated','limit',49000);
  await quote('BTCUSDT',48000);
  const result=await run();
  assert.equal(result.filled,1);
  const row=(await db.query('SELECT status FROM public.futures_orders WHERE id=$1',[pending.id])).rows[0];
  assert.equal(row.status,'filled');
  assert.equal((await db.query('SELECT is_open FROM public.futures_positions WHERE id=$1',[market.id])).rows[0].is_open,false);
});

test('Cross order affordability and preliminary maintenance estimates retain their existing rule', async () => {
  await db.exec('SAVEPOINT cross_rejection');
  await assert.rejects(()=>open('BTCUSDT','long',0.0025,100,'cross'),/trading costs and maintenance/);
  await db.exec('ROLLBACK TO SAVEPOINT cross_rejection');
  for(const side of ['long','short']) {
    const estimated=estimateDerivativeLiquidationPrice(side,50000,100);
    closeTo(estimated,side==='long'?49500:50500);
    const sql=(await db.query("SELECT public.futures_liquidation_price($1,50000,0.1,100,'isolated',0,0.005) AS price",[side])).rows[0].price;
    closeTo(sql,estimated);
    const expected=(50000*0.1+(side==='long'?-200:200))/(0.1*(side==='long'?0.995:1.005));
    closeTo(estimateDerivativeLiquidationPrice(side,50000,100,'cross',0.1,200),expected);
  }
});

test('stale quotes cannot liquidate an isolated position even after the full-loss price is crossed', async () => {
  const p=await open();
  await quote('BTCUSDT',49000,'7 minutes');
  assert.equal((await run()).closed,0);
  assert.equal((await db.query('SELECT is_open FROM public.futures_positions WHERE id=$1',[p.id])).rows[0].is_open,true);
});

test('migration switches existing open positions and future defaults without rewriting closed trades or cash', async () => {
  const old=await derivativeDatabase({fullIsolatedMargin:false});
  try {
    await old.query("SELECT set_config('request.jwt.claim.role','service_role',false)");
    const create=()=>old.query("SELECT public.place_derivative_order($1,'BTCUSDT','long',0.1,100,'isolated','market',50000) AS result",[client]);
    const existing=(await create()).rows[0].result;
    const closed=(await create()).rows[0].result;
    await old.query('SELECT public.close_futures_position($1,50000)',[closed.id]);
    const baseline=(await old.query('SELECT (SELECT to_jsonb(b) FROM public.balances b WHERE user_id=$1) AS wallet,(SELECT to_jsonb(h) FROM public.futures_position_history h WHERE id=$2) AS history',[client,closed.id])).rows[0];
    const sql=await migration('20261124140000_use_full_isolated_margin_before_liquidation');
    await old.exec(sql);
    await old.exec(sql); // Reapplication is safe.
    const rows=(await old.query('SELECT id,is_open,maintenance_model FROM public.futures_positions')).rows;
    assert.equal(rows.find(p=>p.id===existing.id).maintenance_model,1);
    assert.equal(rows.find(p=>p.id===closed.id).maintenance_model,2);
    assert.equal(rows.find(p=>p.id===closed.id).is_open,false);
    const after=(await old.query('SELECT (SELECT to_jsonb(b) FROM public.balances b WHERE user_id=$1) AS wallet,(SELECT to_jsonb(h) FROM public.futures_position_history h WHERE id=$2) AS history',[client,closed.id])).rows[0];
    assert.deepEqual(after,baseline);
    const future=(await create()).rows[0].result;
    assert.equal((await old.query('SELECT maintenance_model FROM public.futures_positions WHERE id=$1',[future.id])).rows[0].maintenance_model,1);
  } finally { await old.close(); }
});
