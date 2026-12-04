# CFD quotes

Twelve Data is the sole provider for displayed CFD prices, charts, and order
execution. The `cfd-market-data` Edge Function stores provider prices and their
source timestamps in `cfd_market_quotes`; the browser reads those rows through
Supabase. API credentials remain in Edge Function secrets.

CFD and crypto use the same provider fetcher in
`supabase/functions/_shared/twelveDataQuotes.ts`. The daily `/quote` response
supplies daily changes, high/low and volume. When an open market's source time
is missing or stale, the refresh also requests
the latest one-minute `/time_series` bar in UTC. Its close and source time
replace the execution quote together; daily statistics remain daily. A stale,
invalid or mismatched intraday response cannot make a quote current. Closed
markets and provider permission errors do not trigger this additional request.
Run `npm run test:live-markets` to exercise complete CFD and crypto catalog
refreshes through the Edge Function handlers, provider response failures,
conversion rates, contract multipliers, authentication and browser scheduling.

Natural gas (`NATGAS/USD`) is not listed by Twelve Data's `/commodities`
catalog and remains view-only pending a supported feed. `NGAS` is an ETF
symbol and must not be used as a substitute natural-gas commodity price.
The other active entries blocked by the current provider configuration are
`CORN/USD`, `WHEAT/USD`, `SUGAR/USD`, `CAC`, `ASX` and `STOXX50`.
These need verified mappings and feed entitlements;
successful refreshes of supported markets do not establish coverage for them.

Samsung uses the verified `005930:KRX` common share, with KRW prices converted
to the platform's canonical USD using a current `USD/KRW` quote. Its source
timestamp remains the older stock/FX timestamp. Historical candles use the
matching historical minute's FX close and skip minutes without a valid rate.
The catalog's existing Japan and Korea ETF proxies use verified `EWJ:NYSE`
and `EWY:NYSE` listings. They remain labelled proxies, not native index feeds.
Qualified responses must match both the base symbol and exchange. `STXX`
cannot supply STOXX50: the vendor identifies it as a different security.
Migration `20261204110000_enable_verified_twelve_markets.sql` adds the three
verified mappings to the CRM catalog with the same contract sizes as client
selectors; it changes no positions, orders or balances.

Both CFD and Futures catalog jobs fetch supported instruments every minute.
The authenticated browser now requests **both complete catalogs** on startup
and every minute while visible and online, including unselected markets used
for positions and wallet values. These requests share each server's `catalog`
lease with cron and other browsers. A client cannot force a catalog refresh
past that lease. Crypto permits authenticated `sync_all` requests while keeping
history warm-up restricted to the scheduled service token. Per-symbol failures
are returned in `unavailable` without discarding other symbols' updates; CFD
responses also distinguish markets reported closed by the provider.

Crypto conversion requires a current `USDT/USD` reference and a current asset
quote within the same six-minute execution window. Converted prices retain
the older of the two source times, including direct-USDT and 1000-unit contracts.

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

The catalog-wide change requires deployment of **both** `cfd-market-data` and
`twelve-crypto-market-data` before publishing the frontend. The frontend alone
cannot fix hosted provider requests. Run
`supabase/diagnostics/live_market_data.sql` against the intended project before
and after deployment to check both caches, cron and refresh leases. Keep the
existing `TWELVE_DATA_API_KEY` and `CFD_SYNC_TOKEN` in Edge Function secrets.
Verify current source timestamps for each supported open market and inspect
the sync response's `unavailable` list; a successful HTTP response alone is not
proof that the whole catalog has live coverage.

On 4 December 2026 both updated Edge Functions and the frontend were published
to the existing Supabase/Vercel production projects. The public domain serves
the catalog refresh and closed-market labels. Source downloads were retained
under the ignored `supabase/.temp/live-market-backup` directory. No quote ages
or order freshness limits were widened.

Live provider checks found oil source times several minutes behind request
time in both daily quotes and minute bars. A WebSocket check also returned an
older Brent source time, while its BTC control was current. Natural gas returned
404 for `NG/USD`, `XNG/USD` and `NATGAS/USD`. Some crypto feeds also have sparse
source updates. Polling more frequently cannot establish a newer source time
when the vendor has not published one. These cases remain feed limitations.

For additional coverage, [Capital.com's free demo account](https://capital.com/en-int/trading-platforms/demo-account)
and [API](https://open-api.capital.com/) are a possible evaluation route with
real-time quotes and an account-generated key. Exact instrument coverage and
permission to redistribute quotes to clients must be established before using
it on this platform. [API Ninjas' free commodity tier](https://api-ninjas.com/api/commodityprice)
supplies daily settlement prices rather than live quotes. Pyth's public catalog
can be read without a key, but a live price request returned HTTP 401;
[its free plan](https://app.pyth.com/products) does not include the REST API.
No replacement provider has been connected. Samsung and the existing Japan
and Korea ETF proxies were enabled only after their Twelve Data listings were
verified; the seven unsupported entries remain blocked.
