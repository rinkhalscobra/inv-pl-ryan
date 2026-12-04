-- Read-only hosted diagnostics. No account balances, tokens or secrets.
SELECT market, count(*) AS stored_quotes,
  count(*) FILTER (WHERE timestamp > now() - interval '6 minutes'
    AND timestamp <= now() + interval '1 minute') AS current_quotes,
  max(timestamp) AS latest_source_time, max(updated_at) AS latest_refresh
FROM (
  SELECT 'cfd' AS market, timestamp, updated_at FROM public.cfd_market_quotes
  UNION ALL
  SELECT 'crypto', timestamp, updated_at FROM public.crypto_market_quotes
) quotes GROUP BY market ORDER BY market;

SELECT market, symbol, provider_symbol, timestamp AS source_time, updated_at,
  CASE WHEN timestamp > now() + interval '1 minute' THEN 'invalid future source time'
    WHEN market = 'cfd' AND is_market_open = false THEN 'provider reports closed'
    WHEN timestamp > now() - interval '6 minutes' THEN 'current'
    ELSE 'stale' END AS status
FROM (
  SELECT 'cfd' AS market, symbol, provider_symbol, timestamp, updated_at, is_market_open
  FROM public.cfd_market_quotes
  UNION ALL
  SELECT 'crypto', symbol, provider_symbol, timestamp, updated_at, NULL::boolean
  FROM public.crypto_market_quotes
) quotes ORDER BY market, symbol;

SELECT jobname, schedule, active FROM cron.job
WHERE jobname IN ('sync-twelve-data-cfd-quotes', 'sync-twelve-data-crypto-quotes');

SELECT market, cache_key, last_attempt_at, last_success_at, next_refresh_at, lease_until
FROM (
  SELECT 'cfd' AS market, * FROM public.cfd_quote_refresh_state
  UNION ALL
  SELECT 'crypto', * FROM public.crypto_quote_refresh_state
) refreshes ORDER BY market, cache_key;

SELECT started_at, completed_at, scope, requested_count, updated_count, error
FROM public.cfd_quote_sync_runs ORDER BY started_at DESC LIMIT 20;
