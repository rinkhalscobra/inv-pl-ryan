# Derivative accounting audit — 17 November 2026

The audit found inconsistent gross/net P&L between Dashboard and the trading
pages, different quote sources on closing, missing cross-currency conversion in
Dashboard, incorrect Cross loss caps, outdated browser spread settings, a broken
referral settlement schema, and limit fills ignoring price improvement. The
changes make client and CRM opening use one server valuation and settlement
model. They do not backfill historical trades or change their entry prices.

## Accounting contract

Quantities are base units for crypto and contract units for CFD. CFD lot inputs
are multiplied by the shared instrument contract size once. Long gross P&L is
`(mark − entry) × quantity`; Short reverses the price difference. Forex profits
are converted from the quote currency to USD using a fresh direct or inverse
quote. USD-base forex notional is the base quantity; other notional is quantity
times price, converted to USD where necessary. Leverage divides required margin;
it does not multiply an already sized position's P&L. These conventions agree
with [linear contract P&L](https://www.bybit.com/en/help-center/article/Profit-Loss-calculations-USDT-Contract)
and [quote-to-account conversion](https://help.oanda.com/us/en/faqs/account-statement.htm?Highlight=exchange+rates).

Estimated net P&L subtracts the stored opening spread, an estimated closing
spread from the current database configuration, and financing accrued since its
checkpoint plus previously booked financing. ROI is net P&L divided by initial
margin. Financing uses current notional and the existing instrument daily rate;
leverage is not an additional multiplier. Closing at the same quote and time
posts this same net amount to cash and history. Later quote movement and elapsed
financing can change the final amount.

Opening reserves margin without deducting cash. Pending orders reserve margin
once; filling releases that reservation and creates the position at the actual
executable quote, including favorable slippage. Margin and costs are recomputed
at the fill. Cancellation releases the reservation without crediting cash. Orders
that cannot fund margin, both spread legs and maintenance are cancelled at fill.

The existing USD-nominal settlement model uses the legacy `usdt_balance` column.
This audit preserves that convention. It does not silently reinterpret historical
contract prices or migrate account denominations. EUR/USD presentation converts
monetary values once; forex rates remain instrument rates. Available trading
margin is settlement cash minus open-position and pending-order reservations.
Portfolio value also includes valued assets, robot allocation, active stakes
and position net P&L, without adding that P&L twice.

Isolated losses cannot exceed the smaller of isolated margin and remaining
settlement cash. Cross losses may exceed initial position margin but cannot
consume cash reserved for other open isolated positions. Final settlement never
posts a loss larger than the cash debit. Cross account risk uses remaining Cross
collateral and the account's Cross position P&L.

The user explicitly chose **new positions only** for the corrected isolated
maintenance rule. Migration adds `maintenance_model=1` to existing rows and
sets the insert default to `2`. Legacy isolated trades retain the full-margin
loss threshold; new trades use `margin + uncapped net P&L <= current notional ×
maintenance rate`. The normal rate is 0.5%. The internal version cannot be edited
through the generic CRM record editor. TP/SL and Cross risk remain server tasks.
Liquidation prices are estimates; actual risk exits evaluate equity at fresh
quotes and can cross the threshold during gaps or between worker runs.

Profitable closes use the existing referred account's configured commission
rate (default 1%). Payouts require a real settled history row and same-company,
non-self referrer, use the deployed referral schema, and post once per position.
Browser callers cannot invoke commission posting directly. Client and CRM
opening use retry references to prevent a repeated request creating another
position. Server authorization always determines the actor and target client.

## Quotes and updates

Twelve Data remains the source. The canonical helper reads `crypto_market_quotes`
or `cfd_market_quotes`; the old `market_data` mirror is only a fallback when no
primary row exists. A stale primary row cannot be bypassed by the mirror.
Opening, closing, FX conversion, limit execution and risk exits share a maximum
source age of six minutes and one minute of allowed clock skew.

Quote collection and the server worker run every minute. Realtime quote,
position, order and balance events refresh the client snapshots. Dashboard,
Futures and CFD consume the same server net values. Missing FX for one position
or pending order does not abort unrelated accounts. The UI labels unavailable
or stale valuations. Switching browser tabs does not trigger a forced reload.
This is a minute-based feed; neither prices nor TP/SL execution are tick-by-tick
or guaranteed at the requested threshold.

## Verification and release

Deployed to Atlas Supabase project `vvomlpkrfehkgkxnglrn`:

- `20261117160000_unify_derivative_position_valuation.sql`.
- `futures-engine`, version 8, active; gateway JWT verification preserved.

The migration dry run contained only this migration. The unrelated pending
network-management migration was excluded. The matching frontend changes are
in this checkout and need the normal frontend publication.

Validation passed:

- `npm run test:accounting`: 39 SQL-accounting and actual Edge-handler tests,
  covering both sides, six instrument cases, currency conversion, financing,
  reservations, retries, settlement, referral payout, risk exits, legacy rules
  and failure isolation.
- `npm run test:crm-trading`: 12 ownership, lot, margin, idempotency, permission
  and audit rollback tests.
- Existing regressions: 14 chart, 7 market-refresh, 5 session, 10 scoped handler
  and 25 CRM/funding tests passed.
- Hosted accounting regression: 8 market/side cases, 5 worker checks and 14
  ledger checks, passed before and after deployment. It runs a fixture-only
  clone of the worker and rolls back every test account, quote and trade.
- Hosted CRM opening: 2 positions. Hosted scoped workspace: all 5 roles,
  10 positions and 79 denied out-of-scope operations. All fixtures rolled back.
- Browser checks used the real app and a local SQL engine with synthetic
  accounts: Dashboard/Futures/CFD totals, price changes, USD/EUR conversion,
  closing settlement and a CRM-opened position arriving through Realtime.
- Production build and targeted lint passed. Full-project TypeScript checking
  still reports unrelated existing errors; it is not a clean project-wide gate.

The live pre-deployment preview valued all 22 open positions without error.
After deployment all 22 baseline positions remained open with model 1; the
new-row default was 2. The worker remained active every minute with no failed
runs in the preceding 15 minutes. No audit fixtures remained in the database.

These checks establish tested behavior, not an absolute zero-defect guarantee.
Provider availability, market gaps, network delay and minute scheduling still
bound update and execution timing.

## Unexpected exits investigation — 23 November 2026

The current source still imported `background/processor` on browser startup.
That module called `process-trading-logic`, which invoked the older limit-order
and TP/SL workers and `run_background_processes`. The latter still called the
2025 `update_futures_positions` and `check_futures_liquidations` implementations.
Those functions bypassed the 17 November valuation model: raw quote-currency
P&L, no source-age guard on `market_data`, position deletion on liquidation,
and a Cross liquidation branch that reset cash to zero. Older limit fills also
used the retired debit-on-opening model. These functions serve both CFD and
crypto Futures positions.

Local PostgreSQL reproduction: a 1,000-unit USD/JPY Long opened at 150 with
10x leverage has $100 margin. At 149.8, gross USD loss is about $1.34. The old
worker instead stores -200 as USD P&L and deletes the position as liquidated.
A stale divergent `market_data` quote can similarly delete an otherwise
healthy crypto position even when the primary provider cache is current.
This establishes a code defect; production incident attribution still needs
the affected trades and deployed function definitions.

The prepared `20261123120000_retire_legacy_derivative_processing.sql` migration
replaces old workers with compatibility functions using the canonical engine
or canonical mark-to-market helper. Legacy limit execution ignores supplied
prices and uses current provider quotes. Background processing retains its
Spot tasks. Browser roles lose permission to start these global workers; the
existing service and database schedules retain access. The frontend no longer
imports or automatically starts the browser processor.

Validation: all 48 accounting and Edge-handler tests pass, including nine new
regressions covering JPY conversion, Cross cash protection, stale CFD/crypto
mirrors, worker grants, legacy limit retries, Spot processing, and valid
stop-loss settlement. The production frontend build also passes.

Release status: **database fix applied and recorded** on production project
`vvomlpkrfehkgkxnglrn`, 23 November 2026. After project access was restored, the
first live inspection found the compatibility definitions already present but
the migration record absent. The idempotent migration was then reapplied and
recorded in one transaction, without applying any unrelated pending migration.
Hashes of positions, history, balances and orders verified that this deployment
changed no financial rows. The frontend startup cleanup remains local; the
database compatibility layer protects calls from the published frontend.

Live system logs and matching history confirm a USD/JPY liquidation at
12:32:17 Berlin time on 23 November: 2,000 units, entry 159.08560, exit 159.07065,
margin $20, booked loss $20. The gross currency-converted loss at that exit was
about $0.19 before costs; the old worker instead used the raw -29.90 JPY as USD.
Other legacy liquidation records also require individual review. A bounded
14-day incident extract is saved privately under ignored `supabase/.temp/`;
it is not a complete lifetime ledger audit. No compensating balance entries,
history changes or position reopenings were made.

Hosted rollback-only rehearsal passed 8 market/side cases, 9 worker checks and
16 ledger checks, using worker clones restricted to temporary fixture users.
All fixtures rolled back. Post-deployment verification found 27 open positions,
all with fresh primary quotes and finite net valuations. Stored prices matched
all primary quotes; maximum net drift from elapsed financing was under $0.000004.
The minute worker remained active, last succeeded at 15:40 Berlin time, and had
no failed runs in the preceding 15 minutes. There were no negative settlement
wallets and no remaining fixture accounts or markets. Historical closures with
no recorded reason cannot all be attributed to this defect from history alone.

## Full isolated-margin liquidation policy — 24 November 2026

The user superseded the 17 November new-positions-only maintenance policy and
requested the full isolated loss allowance for **existing and future positions**.
Isolated positions now liquidate when uncapped net P&L, including opening and
closing spread and financing, exhausts the smaller of reserved position margin
and remaining settlement cash. A 100x position no longer liquidates at roughly
50% margin loss because of the former 0.5% notional maintenance buffer.

Migration `20261124140000_use_full_isolated_margin_before_liquidation.sql`
updates the canonical valuation, actual worker predicate, preliminary estimate,
market-opening affordability and limit-fill affordability together. New rows
default to model 1, all open isolated rows use model 1, and the historical model
marker cannot reactivate early maintenance liquidation. Cross collateral and
maintenance, TP/SL, quote freshness and settlement loss caps retain their rules.
The Futures pre-trade estimate uses the corresponding full-margin formula;
open-position estimates continue to come from the server including actual costs.

Applied and recorded on production project `vvomlpkrfehkgkxnglrn` at **13:55:54
Berlin time**. All 27 open positions were isolated; 23 markers changed. In the
deployment transaction, hashes verified that position financial fields,
balances, history and pending orders were unchanged. Previously closed trades
were not reopened or adjusted.

Validation: 68 accounting/Edge/compatibility-worker tests and 12 CRM tests pass,
including both sides of crypto, USD and JPY forex, cross-currency forex, gold and
stocks. Coverage includes partial versus full margin loss, exact net-loss and
financing boundaries, reduced wallets, pending fills, old worker entry points,
stale quotes, retries and migration reapplication. Targeted lint and the
production frontend build pass. Hosted rehearsal and post-deployment checks use
fixture-scoped worker clones and roll back all test data; eight market/side
valuation cases, eleven worker checks and fourteen ledger checks passed.

The live verification at 13:56:31 Berlin found all 27 open positions valued
with fresh quotes and matching stored prices, no negative settlement wallets,
no remaining fixtures, and no failed minute-worker runs in the prior 15 minutes.
The worker succeeded at 13:56:00, after the policy deployment. At 100x, roughly
a 1% adverse price move can still consume full isolated margin; costs can make
the boundary earlier. Full-margin liquidation does not disable risk exits or
guarantee executions exactly at the displayed estimate.

The matching frontend was published to `www.atlasmarketstrade.com` and
`atlasmarketstrade.com`, Vercel production deployment
`dpl_H5x3rZSS22ZdtuWv9c7MkUxnRzYb`. At 14:00:05 Berlin, the live landing page
and application bundle returned HTTP 200; the served bundle's SHA-256 matched
the locally tested production build. The 14:00:06 database verification again
found 27 fresh, finite valuations and no worker failures; the last successful
worker run was at 14:00:01. Private deployment results, previous function
definitions, rollback-only hosted checks, and the requested 23–24 November
client log export are retained under ignored `supabase/.temp/`.
