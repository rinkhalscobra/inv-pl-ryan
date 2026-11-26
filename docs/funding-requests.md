# Deposits and withdrawals

Before publishing the updated web app, apply the database migration
`20261116120000_manual_funding_requests.sql`, followed by
`20261124230000_correct_fiat_funding_and_remove_bank_fees.sql`, then
`20261126120000_crm_withdrawal_creation_and_editing.sql`.

The web app calls authenticated database functions directly. Redeploy
`create-manual-deposit` as well if older clients still use that Edge Function;
it now delegates to the same request function.

In the CRM, open a client and select **Deposits & withdrawals**:

- Use **Add withdrawal** to create a pending EUR, USD or BTC withdrawal for
  the selected client. Enter payout details and an audit reason. The server
  requires verified KYC and reserves only available funds. Bank minimum: 10 EUR
  or USD; BTC minimum: 0.001 BTC.
- Use **Edit withdrawal** on a pending request to correct the amount or payout
  details. Saving adjusts only the reservation difference and preserves the
  request ID, currency and original EUR conversion rate. Approved and rejected
  requests cannot be edited here. Concurrent changes require reopening the form.
  Creation and editing retain before/after audit records and support safe retries.
- Review pending deposits and withdrawals using **Approve** or **Reject**.
  A review note is required and saved in the audit log. Approve deposits after
  confirming receipt of payment. Arrange a withdrawal payout manually before
  marking it approved; the app does not send bank or blockchain payments.
- Under **Deposit payment instructions**, select BTC, crypto or bank and choose
  **This client only** or **All clients in this company**. Enter the destination
  and any additional instructions, then save. Client instructions override the
  shared instructions for that method. **Use shared instructions** removes an
  override. Existing client bank details remain available as a fallback.

Clients choose a method and amount in their wallet. BTC requests use BTC and
credit the BTC balance after approval. Crypto and bank requests use EUR or USD
and credit the selected account currency after approval. Every request starts
pending; retries of the same deposit submission cannot create duplicate credits.
Current payment instructions refresh automatically. Each deposit also retains
the instructions present at submission for audit purposes.

EUR, USD and BTC withdrawals reserve funds when submitted. Approval keeps the
reservation as the final debit; rejection returns the exact amount reserved.
Repeated review actions cannot apply the same credit or refund twice. Clients
cannot approve, rewrite or delete their own funding requests.

EUR and USD bank withdrawals have **zero platform withdrawal fee**. The November
24 migration also removes the old fee from pending bank withdrawals, preserving
their original details in `crm_private.funding_fee_adjustments`. Completed payouts,
wallet balances and reserved ledger amounts are not rewritten. BTC retains its
separate network fee.

Recorded EUR/USD transaction amounts are displayed in their original currency.
EUR 200 must display as EUR 200; converting that native amount again would
incorrectly display approximately EUR 182.54 at EUR/USD 1.09565.

The primary trading wallet remains USD-denominated (`usdt_balance`) and its EUR
valuation can change with EUR/USD. A EUR deposit converts once when credited;
the separate USD wallet stores nominal USD. This is the existing settlement
design, not a funding fee. The server uses the primary EUR/USD quote, validates
its timestamp and finite positive value, and falls back to the mirror only when
the primary quote is absent. The existing 72-hour closed-market allowance remains.

CRM balance edits send native EUR to `admin_set_user_fiat_balances`; conversion
happens on the server. NULL amounts leave that wallet unchanged, so editing USD
does not overwrite EUR trading cash or BTC. The client uses
`request_fiat_withdrawal_once` and CRM uses `admin_add_user_deposit_once` for retry
safety. Preserve each request UUID while retrying an uncertain response; reuse
with different parameters or a different actor is rejected. CRM authorization,
company scope and audit reasons remain enforced by the existing functions.

EUR withdrawals and CRM funding reversals cannot consume open-position margin,
pending-order margin or cash covering net Cross losses. Withdrawal Max floors
cents. If payment instructions are empty, an admin must save the real receiving
bank or wallet details in the CRM; creating a request does not transfer money.

Run `npm run test:crm-statuses` for database integration checks, including funding
submission, approval, rejection, permissions, instruction scope and ledger effects.
