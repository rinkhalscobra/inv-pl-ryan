/* EUR request amounts are native EUR. The primary trading ledger remains
   USD-denominated; USD cash is a separate wallet. Never reinterpret old cash. */
CREATE OR REPLACE FUNCTION public.get_current_eur_usd_rate()
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_rate numeric; v_at timestamptz;
BEGIN
  SELECT q.price,q.timestamp INTO v_rate,v_at FROM public.cfd_market_quotes q WHERE q.symbol='EUR/USD';
  IF NOT FOUND THEN
    SELECT m.price,m.timestamp INTO v_rate,v_at FROM public.market_data m
    WHERE replace(replace(upper(m.symbol),'/',''),'=X','')='EURUSD'
    ORDER BY m.timestamp DESC NULLS LAST LIMIT 1;
  END IF;
  -- Preserve the existing closed-market allowance, using the primary feed and
  -- never bypassing an invalid primary quote with a different mirror price.
  IF v_rate IS NULL OR v_rate<=0 OR v_rate::text IN('NaN','Infinity','-Infinity')
    OR v_at IS NULL OR v_at NOT BETWEEN now()-interval '72 hours' AND now()+interval '1 minute' THEN
    RAISE EXCEPTION 'A current EUR/USD market rate is unavailable. Please try again shortly.';
  END IF;
  RETURN v_rate;
END; $$;

REVOKE ALL ON FUNCTION public.get_current_eur_usd_rate() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_current_eur_usd_rate() TO authenticated;

CREATE TABLE IF NOT EXISTS crm_private.funding_operation_requests(
  request_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  operation text NOT NULL,
  parameters jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON crm_private.funding_operation_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION crm_private.funding_retry_result(p_request_id uuid,p_client uuid,p_operation text,p_parameters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_existing crm_private.funding_operation_requests;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request reference is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('funding-operation:'||p_request_id::text,0));
  SELECT * INTO v_existing FROM crm_private.funding_operation_requests WHERE request_id=p_request_id;
  IF FOUND THEN
    IF v_existing.actor_id IS DISTINCT FROM auth.uid() OR v_existing.client_id IS DISTINCT FROM p_client
      OR v_existing.operation IS DISTINCT FROM p_operation OR v_existing.parameters IS DISTINCT FROM p_parameters THEN
      RAISE EXCEPTION 'Request reference already used for a different funding operation';
    END IF;
    RETURN v_existing.result;
  END IF;
  RETURN NULL;
END; $$;
REVOKE ALL ON FUNCTION crm_private.funding_retry_result(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION crm_private.withdrawable_primary_cash(p_user uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT greatest(COALESCE(b.usdt_balance,0)
    -COALESCE((SELECT sum(p.margin) FROM public.futures_positions p WHERE p.user_id=p_user AND p.is_open),0)
    -COALESCE((SELECT sum(o.reserved_margin) FROM public.futures_orders o WHERE o.user_id=p_user AND o.status='open'),0)
    -greatest(-COALESCE((SELECT sum(p.unrealized_pnl) FROM public.futures_positions p
       WHERE p.user_id=p_user AND p.is_open AND p.margin_type='cross'),0),0),0)
  FROM public.balances b WHERE b.user_id=p_user;
$$;
REVOKE ALL ON FUNCTION crm_private.withdrawable_primary_cash(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.request_fiat_withdrawal(
  p_currency text,p_amount numeric,p_bank_name text,p_account_number text,p_routing_number text,p_beneficiary_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_user uuid:=auth.uid(); v_currency text:=upper(btrim(p_currency));
  v_rate numeric:=1; v_ledger numeric; v_balance numeric; v_available numeric; v_id uuid; v_is_iban boolean;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF v_currency IS NULL OR v_currency NOT IN('EUR','USD') THEN RAISE EXCEPTION 'Unsupported withdrawal currency'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=v_user AND kyc_status='verified') THEN
    RAISE EXCEPTION 'Identity verification is required before withdrawing funds';
  END IF;
  IF p_amount IS NULL OR p_amount::text IN('NaN','Infinity','-Infinity') OR p_amount<>round(p_amount,2)
    OR p_amount<100 OR p_amount>1000000 THEN RAISE EXCEPTION 'Withdrawal amount must be between 100 and 1,000,000'; END IF;
  IF btrim(COALESCE(p_bank_name,''))='' OR btrim(COALESCE(p_account_number,''))=''
    OR btrim(COALESCE(p_routing_number,''))='' OR btrim(COALESCE(p_beneficiary_name,''))='' THEN
    RAISE EXCEPTION 'Complete bank details are required';
  END IF;
  SELECT CASE WHEN v_currency='EUR' THEN usdt_balance ELSE usd_balance END INTO v_balance
    FROM public.balances WHERE user_id=v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Wallet balance not found'; END IF;
  IF v_currency='EUR' THEN
    v_rate:=public.get_current_eur_usd_rate(); v_ledger:=round(p_amount*v_rate,8);
    v_available:=crm_private.withdrawable_primary_cash(v_user);
  ELSE v_ledger:=p_amount; v_available:=greatest(v_balance,0); END IF;
  IF v_ledger>v_available THEN RAISE EXCEPTION 'Insufficient withdrawable % balance',v_currency; END IF;
  UPDATE public.balances SET
    usdt_balance=usdt_balance-CASE WHEN v_currency='EUR' THEN v_ledger ELSE 0 END,
    usd_balance=usd_balance-CASE WHEN v_currency='USD' THEN v_ledger ELSE 0 END,updated_at=now()
    WHERE user_id=v_user;
  v_is_iban:=upper(replace(btrim(p_routing_number),' ','')) ~ '^[A-Z]{2}[0-9]{2}';
  INSERT INTO public.transactions(user_id,type,amount,currency,description,status,withdrawal_details,balance_effect,balance_processed_at)
  VALUES(v_user,'withdrawal',-p_amount,v_currency,'Bank withdrawal of '||v_currency||' '||trim(to_char(p_amount,'FM999999999999990.00'))||' via '||btrim(p_bank_name),'pending',
    jsonb_strip_nulls(jsonb_build_object('currency',v_currency,'amount',p_amount,'source_amount_usd',v_ledger,
      'payout_currency',v_currency,'estimated_payout',p_amount,'fee',0,'eur_usd_rate',CASE WHEN v_currency='EUR' THEN v_rate END,
      'bank_name',btrim(p_bank_name),'account_number',btrim(p_account_number),
      'iban',CASE WHEN v_is_iban THEN upper(replace(btrim(p_routing_number),' ','')) END,
      'routing_number',CASE WHEN NOT v_is_iban THEN btrim(p_routing_number) END,
      'beneficiary_name',btrim(p_beneficiary_name),'withdrawal_type','bank','created_at',now())),
    jsonb_build_object('ledger_asset',CASE WHEN v_currency='EUR' THEN 'USDT' ELSE 'USD' END,'ledger_amount',v_ledger),now()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('success',true,'transaction_id',v_id,'currency',v_currency,'status','pending','fee',0,'estimated_payout',p_amount);
END; $$;

CREATE OR REPLACE FUNCTION public.request_fiat_withdrawal_once(
  p_currency text,p_amount numeric,p_bank_name text,p_account_number text,p_routing_number text,p_beneficiary_name text,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_params jsonb; v_result jsonb;
BEGIN
  v_params:=jsonb_build_object('currency',upper(btrim(p_currency)),'amount',p_amount,'bank_name',btrim(p_bank_name),
    'account_number',btrim(p_account_number),'bank_code',btrim(p_routing_number),'beneficiary_name',btrim(p_beneficiary_name));
  v_result:=crm_private.funding_retry_result(p_request_id,auth.uid(),'fiat_withdrawal',v_params);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_result:=public.request_fiat_withdrawal(p_currency,p_amount,p_bank_name,p_account_number,p_routing_number,p_beneficiary_name);
  INSERT INTO crm_private.funding_operation_requests VALUES(p_request_id,auth.uid(),auth.uid(),'fiat_withdrawal',v_params,v_result,now());
  RETURN v_result;
END; $$;

CREATE OR REPLACE FUNCTION public.request_bank_withdrawal(
  p_amount_eur numeric,p_bank_name text,p_account_number text,p_routing_number text,p_beneficiary_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  RETURN public.request_fiat_withdrawal('EUR',p_amount_eur,p_bank_name,p_account_number,p_routing_number,p_beneficiary_name);
END; $$;

CREATE OR REPLACE FUNCTION public.admin_add_user_deposit_once(
  p_target_user_id uuid,p_amount numeric,p_currency text,p_reference text,p_reason text,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_params jsonb; v_result jsonb;
BEGIN
  PERFORM crm_private.require_client_management(p_target_user_id);
  IF p_amount IS NULL OR p_amount::text IN('NaN','Infinity','-Infinity') OR p_amount<=0 OR p_amount<>round(p_amount,2) THEN
    RAISE EXCEPTION 'Enter a positive deposit amount with at most two decimal places';
  END IF;
  v_params:=jsonb_build_object('amount',p_amount,'currency',upper(btrim(p_currency)),'reference',NULLIF(btrim(p_reference),''),'reason',btrim(p_reason));
  v_result:=crm_private.funding_retry_result(p_request_id,p_target_user_id,'crm_deposit',v_params);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_result:=public.admin_add_user_deposit(p_target_user_id,p_amount,p_currency,p_reference,p_reason);
  INSERT INTO crm_private.funding_operation_requests VALUES(p_request_id,auth.uid(),p_target_user_id,'crm_deposit',v_params,v_result,now());
  RETURN v_result;
END; $$;

CREATE OR REPLACE FUNCTION public.admin_set_user_fiat_balances(
  p_target_user_id uuid,p_eur_balance numeric,p_usd_balance numeric,p_btc_balance numeric,p_reason text,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_params jsonb; v_result jsonb; v_rate numeric; v_primary numeric; v_usd numeric; v_btc numeric;
BEGIN
  PERFORM crm_private.require_client_management(p_target_user_id);
  IF p_eur_balance IS NOT NULL AND (p_eur_balance::text IN('NaN','Infinity','-Infinity') OR p_eur_balance<0 OR p_eur_balance<>round(p_eur_balance,2))
    OR (p_usd_balance IS NOT NULL AND (p_usd_balance::text IN('NaN','Infinity','-Infinity') OR p_usd_balance<0 OR p_usd_balance<>round(p_usd_balance,2)))
    OR (p_btc_balance IS NOT NULL AND (p_btc_balance::text IN('NaN','Infinity','-Infinity') OR p_btc_balance<0 OR p_btc_balance<>round(p_btc_balance,8))) THEN
    RAISE EXCEPTION 'Enter valid nonnegative wallet amounts (two decimals for EUR/USD, eight for BTC)';
  END IF;
  v_params:=jsonb_build_object('eur',p_eur_balance,'usd',p_usd_balance,'btc',p_btc_balance,'reason',btrim(p_reason));
  v_result:=crm_private.funding_retry_result(p_request_id,p_target_user_id,'crm_balances',v_params);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  SELECT usdt_balance,usd_balance,btc_balance INTO v_primary,v_usd,v_btc FROM public.balances WHERE user_id=p_target_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Wallet balance not found'; END IF;
  IF p_eur_balance IS NOT NULL THEN v_rate:=public.get_current_eur_usd_rate(); v_primary:=round(p_eur_balance*v_rate,8); END IF;
  v_result:=public.admin_set_user_balances(p_target_user_id,v_primary,COALESCE(p_usd_balance,v_usd),COALESCE(p_btc_balance,v_btc),p_reason);
  v_result:=jsonb_build_object('balance',v_result,'eur_usd_rate',v_rate);
  INSERT INTO crm_private.funding_operation_requests VALUES(p_request_id,auth.uid(),p_target_user_id,'crm_balances',v_params,v_result,now());
  RETURN v_result;
END; $$;

/* Keep the existing non-funding modules and historical ledger semantics. */
DO $patch$
DECLARE d text; old text;
BEGIN
  SELECT pg_get_functiondef('public.admin_add_user_deposit(uuid,numeric,text,text,text)'::regprocedure) INTO d;
  old:='IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000000000 THEN';
  IF position(old IN d)>0 THEN
    EXECUTE replace(d,old,'IF p_amount IS NULL OR p_amount::text IN(''NaN'',''Infinity'',''-Infinity'') OR p_amount <= 0 OR p_amount <> round(p_amount,2) OR p_amount > 1000000000000 THEN');
  END IF;
  SELECT pg_get_functiondef('crm_private.reconcile_crm_wallet_status(public.transactions,public.transactions)'::regprocedure) INTO d;
  old:='IF v_balance + v_delta < 0 THEN';
  IF position('A funding reversal cannot consume reserved trading funds' IN d)=0 THEN
    IF position(old IN d)=0 THEN RAISE EXCEPTION 'Unexpected wallet reconciliation definition'; END IF;
    d:=replace(d,old,$guard$
      IF v_asset='USDT' AND v_delta<0 AND v_balance+v_delta>=0 AND -v_delta>crm_private.withdrawable_primary_cash(p_old.user_id) THEN
        RAISE EXCEPTION 'A funding reversal cannot consume reserved trading funds';
      END IF;
      IF v_balance + v_delta < 0 THEN$guard$);
    EXECUTE d;
  END IF;
  SELECT pg_get_functiondef('public.apply_wallet_transaction_balance()'::regprocedure) INTO d;
  old:='IF v_balance < v_ledger_amount THEN RAISE EXCEPTION ''The credited deposit has already been used and cannot be deleted''; END IF;';
  IF position(old IN d)>0 THEN
    EXECUTE replace(d,old,'IF v_ledger_amount > crm_private.withdrawable_primary_cash(OLD.user_id) THEN RAISE EXCEPTION ''The credited deposit has already been used and cannot be deleted''; END IF;');
  END IF;
END; $patch$;

REVOKE ALL ON FUNCTION public.request_fiat_withdrawal_once(text,numeric,text,text,text,text,uuid),
  public.admin_add_user_deposit_once(uuid,numeric,text,text,text,uuid),
  public.admin_set_user_fiat_balances(uuid,numeric,numeric,numeric,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.request_fiat_withdrawal_once(text,numeric,text,text,text,text,uuid),
  public.admin_add_user_deposit_once(uuid,numeric,text,text,text,uuid),
  public.admin_set_user_fiat_balances(uuid,numeric,numeric,numeric,text,uuid) TO authenticated;

-- Remove the old fee only from unpaid pending bank requests. Keep the original
-- metadata privately for audit; reservations, balances and completed payouts
-- are unchanged. The table lock prevents any writer seeing a disabled trigger.
CREATE TABLE IF NOT EXISTS crm_private.funding_fee_adjustments(
  transaction_id uuid PRIMARY KEY REFERENCES public.transactions(id) ON DELETE CASCADE,
  before_details jsonb NOT NULL,after_details jsonb NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON crm_private.funding_fee_adjustments FROM PUBLIC,anon,authenticated,service_role;
LOCK TABLE public.transactions IN ACCESS EXCLUSIVE MODE;
ALTER TABLE public.transactions DISABLE TRIGGER apply_wallet_transaction_balance_trigger;
WITH candidates AS (
  SELECT id,withdrawal_details AS before_details,
    withdrawal_details || jsonb_build_object('fee',0,'estimated_payout',abs(amount))
      || CASE WHEN withdrawal_details ? 'fee_eur' OR withdrawal_details ? 'estimated_payout_eur'
         THEN jsonb_build_object('fee_eur',0,'estimated_payout_eur',abs(amount)) ELSE '{}'::jsonb END AS after_details
  FROM public.transactions
  WHERE type='withdrawal' AND status='pending' AND currency IN('EUR','USD')
    AND withdrawal_details->>'withdrawal_type'='bank'
    AND (COALESCE(withdrawal_details->>'fee','0')<>'0' OR COALESCE(withdrawal_details->>'fee_eur','0')<>'0')
), saved AS (
  INSERT INTO crm_private.funding_fee_adjustments(transaction_id,before_details,after_details)
  SELECT id,before_details,after_details FROM candidates ON CONFLICT(transaction_id) DO NOTHING
  RETURNING transaction_id,after_details
)
UPDATE public.transactions t SET withdrawal_details=s.after_details FROM saved s WHERE t.id=s.transaction_id;
ALTER TABLE public.transactions ENABLE TRIGGER apply_wallet_transaction_balance_trigger;

NOTIFY pgrst,'reload schema';
