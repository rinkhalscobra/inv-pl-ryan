import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatFundingAmount, formatTransactionAmount, maximumFiatWithdrawal, fundingRequestKey } from '../src/lib/funding.ts';

test('withdrawal Max floors cents and never spends more than available', () => {
  for (const available of [100.006, 100.009, 99.999, 0, -1, NaN]) {
    const result = maximumFiatWithdrawal(available);
    assert.ok(Number.isFinite(result) && result >= 0);
    if (available >= 0) assert.ok(result <= available);
  }
  assert.equal(maximumFiatWithdrawal(100.006), 100);
});

test('funding retries retain their request reference until inputs change', () => {
  const first = fundingRequestKey(null, { amount: 200, currency: 'EUR' });
  assert.equal(fundingRequestKey(first, { amount: 200, currency: 'EUR' }), first);
  assert.notEqual(fundingRequestKey(first, { amount: 200, currency: 'USD' }).id, first.id);
});

test('a EUR 200 deposit retains its native amount instead of being converted to EUR a second time', () => {
  const portfolioFormatter = (usd: number) => formatFundingAmount(usd / 1.09565, 'EUR');
  assert.equal(portfolioFormatter(200), '€182.54');
  assert.equal(formatTransactionAmount({amount:200,currency:'EUR'},portfolioFormatter), '€200.00');
});

test('USD transactions remain USD when the portfolio display currency is EUR', () => {
  assert.equal(formatTransactionAmount({amount:200,currency:'USD'},()=>'converted'), 'US$200.00');
  assert.equal(formatTransactionAmount({amount:-100,currency:' usd '},()=>'converted'), '-US$100.00');
});

test('BTC stays denominated in BTC and legacy settlement amounts use portfolio conversion', () => {
  assert.equal(formatTransactionAmount({amount:0.01,currency:'BTC'},()=>'converted'),'0.01000000 BTC');
  assert.equal(formatTransactionAmount({amount:0.01,description:'BTC funds added to account'},()=>'converted'),'0.01000000 BTC');
  assert.equal(formatTransactionAmount({amount:200,currency:'USDT'},value=>`settlement ${value}`),'settlement 200');
  assert.equal(formatTransactionAmount({amount:200},value=>`settlement ${value}`),'settlement 200');
});
