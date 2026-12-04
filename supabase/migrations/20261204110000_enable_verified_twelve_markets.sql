/* These existing markets now have verified Twelve Data feeds. Keep the CRM
   catalog aligned with client selectors and their existing contract sizes.
   This changes no positions, orders or balances. */
INSERT INTO crm_private.client_trade_markets(symbol,market,instrument_type,contract_size)
VALUES ('SAMSUNG','cfd','stock',100),
       ('NI225','cfd','index',1),
       ('KOSPI','cfd','index',1)
ON CONFLICT (symbol) DO UPDATE SET
  market=EXCLUDED.market,
  instrument_type=EXCLUDED.instrument_type,
  contract_size=EXCLUDED.contract_size;
