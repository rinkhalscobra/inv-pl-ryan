import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { derivativeDatabase, client, migration, sqlFunction } from './helpers/derivativeTestDatabase.mjs';

let db;
before(async () => {
  db = await derivativeDatabase();
  await db.exec(`
    ALTER TABLE public.futures_position_history ALTER COLUMN id SET DEFAULT gen_random_uuid();
    CREATE TABLE public.system_logs(action text,details text);
    CREATE TABLE public.spot_worker_calls(name text);
    CREATE FUNCTION public.process_all_pending_orders() RETURNS void LANGUAGE sql AS $$ INSERT INTO public.spot_worker_calls VALUES('spot') $$;
    CREATE FUNCTION public.check_stop_orders() RETURNS void LANGUAGE sql AS $$ INSERT INTO public.spot_worker_calls VALUES('stops') $$;
  `);
  const old = (await migration('20251029150000_fix_liquidation_pnl_calculation'))
    .replaceAll('FUNCTION check_futures_liquidations(', 'FUNCTION public.check_futures_liquidations(')
    .replaceAll('FUNCTION update_futures_positions(', 'FUNCTION public.update_futures_positions(');
  for (const name of ['public.check_futures_liquidations','public.update_futures_positions']) await db.exec(sqlFunction(old,name));
  const background = (await migration('20250625163029_restless_pebble'))
    .replace('FUNCTION run_background_processes(', 'FUNCTION public.run_background_processes(');
  await db.exec(sqlFunction(background,'public.run_background_processes'));
  await db.exec(await migration('20261123120000_retire_legacy_derivative_processing'));
});
beforeEach(async () => {
  await db.exec('BEGIN');
  await db.query("SELECT set_config('request.jwt.claim.role','service_role',true),set_config('request.jwt.claim.sub',$1,true)",[client]);
});
afterEach(async () => { await db.exec('ROLLBACK'); });
after(async () => { await db?.close(); });

async function open(symbol='USD/JPY',mode='isolated',sl=null) {
  return (await db.query("SELECT public.place_derivative_order($1,$2,'long',1000,10,$3,'market',150,NULL,$4,NULL) result",[client,symbol,mode,sl])).rows[0].result;
}
async function stored(id) { return (await db.query('SELECT * FROM public.futures_positions WHERE id=$1',[id])).rows[0]; }
async function cash() { return Number((await db.query('SELECT usdt_balance FROM public.balances WHERE user_id=$1',[client])).rows[0].usdt_balance); }
async function price(price,age='0 minutes') {
  await db.query("UPDATE public.cfd_market_quotes SET price=$1,timestamp=now()-$2::interval WHERE symbol='USD/JPY'",[price,age]);
  await db.query("UPDATE public.market_data SET price=$1,timestamp=now()-$2::interval WHERE symbol='USD/JPY'",[price,age]);
}

test('legacy liquidation entry point keeps a small JPY loss open and converts it to USD',async()=>{
  const p=await open(); await price(149.8);
  await db.exec('SELECT public.check_futures_liquidations()');
  const row=await stored(p.id);
  assert.equal(row?.is_open,true,'a 0.13% price move must not liquidate a 10x position');
  assert.ok(Number(row.unrealized_pnl)>-2 && Number(row.unrealized_pnl)<-1);
  assert.equal(await cash(),2000);
  assert.equal((await db.query('SELECT count(*)::int n FROM public.futures_position_history')).rows[0].n,0);
});

test('all legacy workers keep a 100x position open after half its margin is lost',async()=>{
  const p=(await db.query("SELECT public.place_derivative_order($1,'USD/JPY','long',2000,100,'isolated','market',150) result",[client])).rows[0].result;
  await price(149.25);
  for(const worker of ['check_futures_liquidations','check_liquidations','process_futures_orders','run_background_processes']) {
    await db.exec(`SELECT public.${worker}()`);
    assert.equal((await stored(p.id))?.is_open,true,worker);
  }
  await price(148.4);
  await db.exec('SELECT public.check_futures_liquidations()');
  assert.equal((await stored(p.id))?.is_open,false);
});

test('legacy mark-to-market cannot overwrite net USD valuation with raw JPY P&L',async()=>{
  const p=await open(); await price(149.8);
  await db.exec('SELECT public.update_futures_positions()');
  const row=await stored(p.id);
  assert.ok(Number(row.unrealized_pnl)>-2 && Number(row.unrealized_pnl)<-1,`unexpected USD P&L: ${row.unrealized_pnl}`);
});

test('legacy cross liquidation never wipes cash on a small JPY loss',async()=>{
  const p=await open('USD/JPY','cross'); await price(147);
  await db.exec('SELECT public.check_futures_liquidations()');
  assert.equal((await stored(p.id))?.is_open,true);
  assert.equal(await cash(),2000);
});

test('stale or divergent legacy mirror cannot trigger liquidation',async()=>{
  const p=await open();
  await db.query("UPDATE public.market_data SET price=1,timestamp=now()-interval '1 day' WHERE symbol='USD/JPY'");
  await db.exec('SELECT public.check_futures_liquidations()');
  assert.equal((await stored(p.id))?.is_open,true);
  assert.equal(Number((await stored(p.id)).current_price),150);
  assert.equal(await cash(),2000);
});

test('Futures ignores a stale crypto mirror that would otherwise liquidate a healthy trade',async()=>{
  const p=(await db.query("SELECT public.place_derivative_order($1,'BTCUSDT','long',0.01,10,'isolated','market',50000,NULL,NULL,NULL) result",[client])).rows[0].result;
  await db.exec("UPDATE public.market_data SET price=1,timestamp=now()-interval '1 day' WHERE symbol='BTCUSDT'");
  await db.exec('SELECT public.check_futures_liquidations()');
  assert.equal((await stored(p.id))?.is_open,true);
  assert.equal(Number((await stored(p.id)).current_price),50000);
  assert.equal(await cash(),2000);
});

test('all compatibility workers reject browser roles and preserve service execution',async()=>{
  for (const signature of ['update_futures_positions()','check_futures_liquidations()','check_liquidations()',
    'process_futures_orders()','recalculate_liquidation_prices()','execute_pending_limit_orders()',
    'check_and_execute_futures_order(uuid)','process_futures_limit_order(uuid,numeric)','run_background_processes()']) {
    for(const role of ['anon','authenticated','service_role']) {
      const allowed=(await db.query('SELECT has_function_privilege($1,$2,\'EXECUTE\') allowed',[role,'public.'+signature])).rows[0].allowed;
      assert.equal(allowed,role==='service_role',`${role}: ${signature}`);
    }
  }
});

test('legacy limit execution ignores supplied prices and never debits reserved margin',async()=>{
  const p=(await db.query("SELECT public.place_derivative_order($1,'BTCUSDT','long',0.01,10,'isolated','limit',50000,49000,NULL,NULL) result",[client])).rows[0].result;
  let result=(await db.query('SELECT public.process_futures_limit_order($1,1) result',[p.id])).rows[0].result;
  assert.equal(result.success,false);
  await db.exec("UPDATE public.crypto_market_quotes SET price=48000,timestamp=now() WHERE symbol='BTCUSDT'");
  result=(await db.query('SELECT public.process_futures_limit_order($1,1) result',[p.id])).rows[0].result;
  assert.equal(result.success,true);
  assert.equal(Number(result.entry_price),48000);
  assert.equal(await cash(),2000);
  const retry=(await db.query('SELECT public.execute_pending_limit_orders() result')).rows[0].result;
  assert.equal(retry.orders_executed,0);
  assert.equal((await db.query('SELECT count(*)::int n FROM public.futures_positions')).rows[0].n,1);
});

test('legacy background processing keeps spot work and uses reservation-based derivative fills',async()=>{
  await db.query("SELECT public.place_derivative_order($1,'BTCUSDT','long',0.01,10,'isolated','limit',50000,49000,NULL,NULL)",[client]);
  await db.exec("UPDATE public.crypto_market_quotes SET price=48000,timestamp=now() WHERE symbol='BTCUSDT'");
  await db.exec('SELECT public.run_background_processes()');
  const positions=(await db.query('SELECT * FROM public.futures_positions')).rows;
  assert.equal(positions.length,1);
  assert.equal(Number(positions[0].entry_price),48000);
  assert.equal(Number(positions[0].margin),48);
  assert.equal(await cash(),2000);
  assert.deepEqual((await db.query('SELECT name FROM public.spot_worker_calls ORDER BY name')).rows.map(r=>r.name),['spot','stops']);
});

test('real stop-loss exits through old callers settle once and retain the position row',async()=>{
  const p=await open('USD/JPY','isolated',149); await price(148.9);
  const before=await cash();
  await db.exec('SELECT public.check_futures_liquidations()');
  assert.equal((await stored(p.id))?.is_open,false);
  const history=(await db.query('SELECT * FROM public.futures_position_history WHERE id=$1',[p.id])).rows[0];
  assert.ok(history);
  assert.ok(Math.abs(await cash()-before-Number(history.pnl))<1e-7);
  await db.exec('SELECT public.check_futures_liquidations()');
  assert.equal((await db.query('SELECT count(*)::int n FROM public.futures_position_history')).rows[0].n,1);
});
