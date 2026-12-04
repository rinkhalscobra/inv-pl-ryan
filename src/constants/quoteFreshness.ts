// Both markets refresh each minute. The same bounded source-time window is
// enforced by client forms, CRM, execution, valuation and settlement.
export const MARKET_QUOTE_MAX_AGE_MS = 6 * 60_000;
export const CFD_QUOTE_MAX_AGE_MS = MARKET_QUOTE_MAX_AGE_MS;

// Keep the crypto execution window aligned with the shared trading engine.
export const CRYPTO_QUOTE_MAX_AGE_MS = MARKET_QUOTE_MAX_AGE_MS;
