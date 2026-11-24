# Funding audit — 24 November 2026

The EUR/USD funding fixes were applied to Supabase project
`vvomlpkrfehkgkxnglrn` and published to `https://atlasmarketstrade.com`.
Production deployment: `dpl_HNGY3MwufrCf5dfMe7YzDF9K7FvV`.

## Confirmed findings and fixes

| Finding | Result |
| --- | --- |
| Dashboard converted transaction amounts that were already native EUR. At EUR/USD 1.09565, EUR 200 became EUR 182.54. | Dashboard and wallet now share a formatter that preserves recorded EUR, USD and BTC amounts. |
| Bank withdrawals deducted a 0.5% fee from the quoted payout. | EUR and USD bank fees are zero through both current and legacy withdrawal functions. One pending bank request was updated with its original metadata retained privately. |
| Retrying withdrawals or CRM direct deposits could create another financial entry. | New authenticated RPCs serialize each request UUID and return the original result on retry. Changed parameters or actor cannot reuse a reference. |
| CRM converted EUR balance edits using the browser quote and submitted all wallets together. | EUR conversion now happens on the server. Unedited wallets are left unchanged, including when the rate is unavailable. |
| Server conversion ignored the fresh primary EUR/USD feed and could accept future-dated mirror quotes. | Primary feed takes precedence; invalid, nonfinite, stale or future-dated primary quotes fail closed. Mirror fallback requires an absent primary quote. |
| Withdrawal Max could round a fractional cent above available cash. | Max rounds down to cents. |
| EUR withdrawals ignored net Cross losses; CRM reopening/reversing or deleting funding could consume reserved trading cash. | Availability checks now protect open-position margin, pending-order reservations and cash covering net Cross losses. |
| Tiny CRM deposit inputs could round to a zero-value completed entry. | Positive, finite amounts with no fractional cents are required. |
| USD withdrawal form described every bank code as an IBAN. | USD accepts an IBAN, routing number or SWIFT/BIC. EUR can use its IBAN without a redundant separate account number. |

The EUR 200 deposits inspected in the database had the correct USD ledger
equivalent. No missing-credit adjustment was justified by the display defect.
The client for the reported example was unidentified, so the exact screen and
transaction cannot be attributed to a specific customer.

The reviewed latest-24-hour RPC logs showed successful funding queue and CRM
deposit calls, with no financial RPC failures in that sample. They did not show
client withdrawal, funding-review or balance-setting calls in that period.
This does not establish that every browser interaction succeeded.

## Verification and release

- 35 funding/CRM database integration tests passed, including original status
  transitions, EUR/USD/BTC wallet separation, authorization, audit records,
  refunds, retries, conversion validation and reserved-fund protections.
- Five display and request-key tests passed, including the EUR 200/EUR 182.54
  reproduction and withdrawal Max rounding.
- All 68 trading-accounting regression tests passed.
- Hosted rehearsals used temporary accounts and actual database functions to
  exercise both EUR and USD deposits, review, direct CRM deposits, balance edits,
  withdrawals, retries and exact refunds. Every fixture and operation was rolled
  back, both before and after applying the migration.
- The migration compared before/after hashes of balances, positions, position
  history, orders and financial ledger fields. They were unchanged. Settled
  withdrawal details were also unchanged.
- The ledger trigger remains enabled. No fixture accounts remain. Anonymous
  withdrawal access is denied; authenticated EUR/USD quote access is enabled.
- No pending EUR/USD bank withdrawal retains the old fee.
- Production build and targeted lint passed. Broader lint/type checks still
  report existing unrelated issues in the repository; they are not clean gates.
- The live production entry bundle returned HTTP 200 and matched the local
  build SHA-256. It contains the new withdrawal, CRM deposit and native EUR
  balance RPCs. Authenticated browser clicking was not part of this verification.

Migration applied: `20261124230000_correct_fiat_funding_and_remove_bank_fees.sql`.
No manual migration run is required for this deployed project.

## Configuration and settlement boundaries

The primary trading cash ledger is denominated in USD and displayed in EUR at
the current rate. Its EUR valuation can still move with EUR/USD. The separate
USD cash wallet remains nominal USD. Transaction statements retain their native
currency amounts. Changing the trading ledger to native EUR would require a
separate accounting migration; this release does not reinterpret existing cash.

No bank deposit instructions were configured in the reviewed CRM data. An admin
must enter the actual receiving bank details under **Client → Deposits &
withdrawals → Deposit payment instructions → Bank transfer**. Shared instructions
apply to that company; a client override takes precedence. The audit cannot
supply missing bank account details.

Deposits start pending until staff confirm receipt. Withdrawals reserve funds
when requested; staff arrange the external payout and then approve, or reject to
refund the original reservation. The app does not initiate actual bank transfers.
BTC retains its separate network fee. Completed payouts were not recalculated.

Private database metadata tables `crm_private.funding_operation_requests` and
`crm_private.funding_fee_adjustments` retain retry receipts and the pending-fee
correction audit. Raw investigation evidence is kept in ignored
`supabase/.temp/funding-*` files and was excluded from the web deployment.
