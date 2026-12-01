# CFD quotes

Twelve Data is the sole provider for displayed CFD prices, charts, and order
execution. The `cfd-market-data` Edge Function stores provider prices and their
source timestamps in `cfd_market_quotes`; the browser reads those rows through
Supabase. API credentials remain in Edge Function secrets.

Both CFD and Futures catalog jobs fetch supported instruments every minute.
VOO, SOXX, GLD, SLV and BITO are retired from the market selectors and new-order
catalog. Their metadata and historical quotes remain available. Migration
`20261201120000_retire_overlapping_cfd_markets.sql` blocks new market/limit
orders in the shared engine and removes them from the CRM catalog. Its
service-role-only `retired_cfd_quote_symbols()` query keeps each retired ETF
in the server's quote refresh only while it has an open position or pending
order. Existing positions can close and existing pending orders can fill or
be cancelled. Browser database reads retain these quotes for position valuation.
Deploy this migration before the updated `cfd-market-data` function and frontend.
Run `npm run test:retired-markets` to verify retirement and settlement continuity.

While either workspace is open, its selected market requests fresh prices and
one-minute OHLC candles from Twelve Data every minute. The
database refresh lease is anchored to the **start** of each request, with five
seconds of scheduling room, so a one-minute timer does not miss every second
tick. Both quote and candle refreshes follow this rule. Source timestamps,
rather than database write times, determine freshness. Closed markets retain
the provider's last published candle.

The chart defaults to one-minute Japanese candles and offers visible Candles and
Line controls. Chart type and timeframe are saved in the browser. Both the
selected market's provider candle cache and the browser's history poll refresh
every minute. After a selected CFD refresh completes, the browser also reloads
history so the chart includes the newly stored OHLC bars. Updates received
during an existing history request trigger another read when that request
finishes. Background tabs pause polling and resume on the existing timer
schedule. Switching browser tabs or returning to the website does not trigger
an extra refresh of charts, quotes, account data or client forms. Login token
renewals keep the same account identity so they do not reinitialise the workspace.

Both CFD and Futures initialise their chart view again after history finishes
loading. A quote-only or sparse cache uses at least 60 bar slots so one candle
cannot fill the screen; later history backfills are framed automatically until
the initial view is populated. Dragging or zooming preserves the chosen view
through subsequent updates and Candles/Line changes. Switching the market,
symbol or timeframe starts a fresh view with automatic price scaling.

The selected CFD quote can be used for orders while its source timestamp is
no more than six minutes old. The order form, Edge Function, and database
processing and settlement guards use the same limit. Older prices remain visible for reference
and cannot execute new orders or closes. The six-minute window accounts for Twelve
Data's minute-bar timestamp and normal request scheduling; it does not turn a
stale provider response into a current quote.

The 17 November accounting audit unified position valuation and closing on the
same provider quote cache. Position P&L includes opening spread, estimated
closing spread and accrued financing. See [the audit record](derivatives-audit.md)
for formulas, preserved legacy liquidation rules and validation results.

The one-minute server cadence was deployed to Atlas Supabase project
`vvomlpkrfehkgkxnglrn` on 16 November 2026, using migration
`20261116220000_refresh_markets_every_minute.sql` and the `cfd-market-data` and
`twelve-crypto-market-data` Edge Functions. The existing dashboard timers already
refresh selected quotes and chart history every 60 seconds. The browser change
that queues an update received during a history request is included in source
for the next frontend publication.

Run `npm run test:market-refresh` to check the one-minute schedules, concurrent
refresh protection, cooldowns and failure retries. `npm run test:chart` checks
OHLC aggregation, live quote handling, delayed history, sparse-cache backfills
and preservation of manual chart views.
`npm run test:session` checks that returning-tab session events preserve the
workspace identity while refreshed tokens, profile edits, account changes and
sign-out still take effect.

For diagnostics, compare `timestamp` and `updated_at` in `cfd_market_quotes`,
then inspect `cfd_quote_sync_runs` and `cfd_quote_refresh_state`. A recent
`updated_at` with an old `timestamp` means Twelve Data returned an old source
quote; repeated missing cron runs point to scheduling or lease trouble.
