/* Lower the client bank minimum, including the legacy EUR wrapper and retry RPC. */
DO $migration$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('public.request_fiat_withdrawal(text,numeric,text,text,text,text)'::regprocedure) INTO definition;
  IF position('p_amount<100 OR' IN definition) = 0 THEN
    IF position('p_amount<10 OR' IN definition) = 0 THEN
      RAISE EXCEPTION 'Unexpected fiat withdrawal validation';
    END IF;
  ELSE
    EXECUTE replace(replace(definition,'p_amount<100 OR','p_amount<10 OR'),
      'between 100 and 1,000,000','between 10 and 1,000,000');
  END IF;
END; $migration$;

/* Only the dedicated audited RPC may amend an active reservation. Keep all
   other posted transaction edits subject to the existing immutability guard. */
CREATE OR REPLACE FUNCTION crm_private.reconcile_pending_withdrawal_edit(
  p_old public.transactions, p_new public.transactions
) RETURNS public.transactions LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_asset text; v_old numeric; v_new numeric; v_delta numeric; v_balance numeric; v_available numeric;
BEGIN
  PERFORM crm_private.require_client_management(p_old.user_id);
  IF p_old.type <> 'withdrawal' OR p_old.status <> 'pending'
    OR p_old.balance_processed_at IS NULL OR p_old.balance_reversed_at IS NOT NULL
    OR (to_jsonb(p_old) - ARRAY['amount','description','withdrawal_details','balance_effect','updated_at'])
       IS DISTINCT FROM (to_jsonb(p_new) - ARRAY['amount','description','withdrawal_details','balance_effect','updated_at']) THEN
    RAISE EXCEPTION 'Only pending withdrawal amounts and payout details may be edited';
  END IF;
  v_asset := p_old.balance_effect->>'ledger_asset';
  v_old := (p_old.balance_effect->>'ledger_amount')::numeric;
  v_new := (p_new.balance_effect->>'ledger_amount')::numeric;
  IF v_asset IS NULL OR v_asset NOT IN ('USDT','USD','BTC')
    OR p_new.balance_effect->>'ledger_asset' IS DISTINCT FROM v_asset
    OR v_old IS NULL OR v_new IS NULL OR v_old <= 0 OR v_new <= 0
    OR v_old::text IN ('NaN','Infinity','-Infinity') OR v_new::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'This withdrawal has no valid active reservation';
  END IF;
  SELECT CASE v_asset WHEN 'BTC' THEN btc_balance WHEN 'USD' THEN usd_balance ELSE usdt_balance END
    INTO v_balance FROM public.balances WHERE user_id=p_old.user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Wallet balance not found'; END IF;
  v_delta := v_new-v_old;
  v_available := CASE WHEN v_asset='USDT' THEN crm_private.withdrawable_primary_cash(p_old.user_id)
    ELSE greatest(v_balance,0) END;
  IF v_delta > v_available THEN RAISE EXCEPTION 'Insufficient withdrawable balance'; END IF;
  UPDATE public.balances SET
    usdt_balance=usdt_balance-CASE WHEN v_asset='USDT' THEN v_delta ELSE 0 END,
    usd_balance=usd_balance-CASE WHEN v_asset='USD' THEN v_delta ELSE 0 END,
    btc_balance=btc_balance-CASE WHEN v_asset='BTC' THEN v_delta ELSE 0 END,updated_at=now()
    WHERE user_id=p_old.user_id;
  RETURN p_new;
END; $$;
REVOKE ALL ON FUNCTION crm_private.reconcile_pending_withdrawal_edit(public.transactions,public.transactions)
  FROM PUBLIC,anon,authenticated,service_role;

DO $migration$
DECLARE definition text; marker text := 'IF TG_OP = ''DELETE'' THEN';
BEGIN
  SELECT pg_get_functiondef('public.apply_wallet_transaction_balance()'::regprocedure) INTO definition;
  IF position('crm.pending_withdrawal_edit' IN definition)=0 THEN
    IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Unexpected wallet trigger definition'; END IF;
    EXECUTE replace(definition,marker,$branch$
      IF TG_OP='UPDATE' AND COALESCE(current_setting('crm.pending_withdrawal_edit',true),'')=OLD.id::text THEN
        RETURN crm_private.reconcile_pending_withdrawal_edit(OLD,NEW);
      END IF;
      IF TG_OP = 'DELETE' THEN$branch$);
  END IF;
END; $migration$;

CREATE OR REPLACE FUNCTION public.admin_save_client_withdrawal(
  p_target_user_id uuid, p_transaction_id uuid, p_currency text, p_amount numeric,
  p_details jsonb, p_reason text, p_request_id uuid, p_expected jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_currency text:=upper(btrim(p_currency)); v_params jsonb; v_result jsonb;
  v_before public.transactions; v_after public.transactions; v_asset text;
  v_ledger numeric; v_rate numeric:=1; v_available numeric; v_balance numeric;
  v_details jsonb; v_description text; v_network text; v_address text; v_previous_flag text;
  v_bank text; v_account text; v_code text; v_beneficiary text; v_is_iban boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  PERFORM crm_private.require_client_management(p_target_user_id);
  IF NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=p_target_user_id AND NOT COALESCE(u.is_admin,false)
    AND NOT EXISTS(SELECT 1 FROM public.crm_staff_roles sr WHERE sr.user_id=u.id)) THEN
    RAISE EXCEPTION 'Select a client account';
  END IF;
  IF length(btrim(COALESCE(p_reason,'')))<3 THEN RAISE EXCEPTION 'Enter an audit reason (at least 3 characters)'; END IF;
  v_params:=jsonb_build_object('transaction_id',p_transaction_id,'currency',v_currency,'amount',p_amount,
    'details',p_details,'reason',btrim(p_reason),'expected',p_expected);
  v_result:=crm_private.funding_retry_result(p_request_id,p_target_user_id,'crm_withdrawal',v_params);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  IF v_currency IS NULL OR v_currency NOT IN ('EUR','USD','BTC') THEN RAISE EXCEPTION 'Unsupported withdrawal currency'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_target_user_id AND kyc_status='verified') THEN
    RAISE EXCEPTION 'Identity verification is required before withdrawing funds';
  END IF;
  IF p_amount IS NULL OR p_amount::text IN ('NaN','Infinity','-Infinity') OR
    (v_currency='BTC' AND (p_amount<0.001 OR p_amount<>round(p_amount,8))) OR
    (v_currency<>'BTC' AND (p_amount<10 OR p_amount>1000000 OR p_amount<>round(p_amount,2))) THEN
    RAISE EXCEPTION 'Use 10 to 1,000,000 for bank withdrawals, or at least 0.001 BTC';
  END IF;
  IF p_details IS NULL OR jsonb_typeof(p_details)<>'object' OR length(p_details::text)>20000 THEN
    RAISE EXCEPTION 'Valid payout details are required';
  END IF;
  IF p_transaction_id IS NOT NULL THEN
    SELECT * INTO v_before FROM public.transactions WHERE id=p_transaction_id AND user_id=p_target_user_id AND type='withdrawal' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Withdrawal not found for this client'; END IF;
    IF v_before.status<>'pending' THEN RAISE EXCEPTION 'Only pending withdrawals can be edited'; END IF;
    IF v_before.currency IS DISTINCT FROM v_currency THEN RAISE EXCEPTION 'Withdrawal currency cannot be changed; create a new request'; END IF;
    IF p_expected IS NULL OR p_expected IS DISTINCT FROM jsonb_build_object('amount',v_before.amount,
      'currency',v_before.currency,'withdrawal_details',v_before.withdrawal_details) THEN
      RAISE EXCEPTION 'This withdrawal changed. Refresh the requests and reopen the editor';
    END IF;
    IF v_before.balance_processed_at IS NULL OR v_before.balance_reversed_at IS NOT NULL
      OR NOT(v_before.balance_effect ? 'ledger_amount') THEN RAISE EXCEPTION 'This withdrawal has no active reservation'; END IF;
  END IF;

  v_asset:=CASE v_currency WHEN 'EUR' THEN 'USDT' ELSE v_currency END;
  IF v_currency='EUR' THEN
    -- Preserve the booked exchange rate when changing an existing reservation.
    IF p_transaction_id IS NULL THEN v_rate:=public.get_current_eur_usd_rate();
    ELSE v_rate:=(v_before.balance_effect->>'ledger_amount')::numeric/abs(v_before.amount); END IF;
    IF v_rate IS NULL OR v_rate<=0 OR v_rate::text IN ('NaN','Infinity','-Infinity') THEN
      RAISE EXCEPTION 'Invalid recorded exchange rate';
    END IF;
  END IF;
  v_ledger:=round(p_amount*v_rate,8);
  IF v_currency='BTC' THEN
    v_network:=upper(btrim(p_details->>'network')); v_address:=btrim(p_details->>'recipient_address');
    IF v_network IS NULL OR v_network NOT IN ('BTC','LIGHTNING') OR v_address IS NULL
      OR (v_network='BTC' AND v_address !~* '^(bc1|[13])[a-zA-HJ-NP-Z0-9]{20,}$')
      OR (v_network='LIGHTNING' AND v_address !~* '^lnbc[0-9a-z]{20,}$') THEN RAISE EXCEPTION 'Enter a valid BTC destination and network'; END IF;
    v_details:=jsonb_build_object('currency','BTC','amount',p_amount,'recipient_address',v_address,
      'network',v_network,'fee_btc',0.0005,'estimated_payout_btc',p_amount-0.0005,'withdrawal_type','crypto');
    v_description:='BTC withdrawal of '||p_amount||' BTC to '||left(v_address,8)||'...'||right(v_address,8);
  ELSE
    v_bank:=btrim(p_details->>'bank_name'); v_account:=btrim(p_details->>'account_number');
    v_code:=COALESCE(NULLIF(btrim(p_details->>'iban'),''),NULLIF(btrim(p_details->>'routing_number'),''));
    v_beneficiary:=btrim(p_details->>'beneficiary_name');
    IF COALESCE(v_bank,'')='' OR COALESCE(v_account,'')='' OR COALESCE(v_code,'')='' OR COALESCE(v_beneficiary,'')='' THEN
      RAISE EXCEPTION 'Complete bank details are required';
    END IF;
    v_is_iban:=upper(replace(v_code,' ','')) ~ '^[A-Z]{2}[0-9]{2}';
    v_details:=jsonb_strip_nulls(jsonb_build_object('currency',v_currency,'amount',p_amount,'source_amount_usd',v_ledger,
      'payout_currency',v_currency,'estimated_payout',p_amount,'fee',0,'eur_usd_rate',CASE WHEN v_currency='EUR' THEN v_rate END,
      'bank_name',v_bank,'account_number',v_account,'iban',CASE WHEN v_is_iban THEN upper(replace(v_code,' ','')) END,
      'routing_number',CASE WHEN NOT v_is_iban THEN v_code END,'beneficiary_name',v_beneficiary,'withdrawal_type','bank'));
    v_description:='Bank withdrawal of '||v_currency||' '||trim(to_char(p_amount,'FM999999999999990.00'))||' via '||v_bank;
  END IF;
  v_details:=v_details||jsonb_build_object('created_at',COALESCE(v_before.withdrawal_details->>'created_at',now()::text));
  IF p_transaction_id IS NULL THEN
    SELECT CASE v_asset WHEN 'BTC' THEN btc_balance WHEN 'USD' THEN usd_balance ELSE usdt_balance END
      INTO v_balance FROM public.balances WHERE user_id=p_target_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Wallet balance not found'; END IF;
    v_available:=CASE WHEN v_asset='USDT' THEN crm_private.withdrawable_primary_cash(p_target_user_id) ELSE greatest(v_balance,0) END;
    IF v_ledger>v_available THEN RAISE EXCEPTION 'Insufficient withdrawable % balance',v_currency; END IF;
    UPDATE public.balances SET
      usdt_balance=usdt_balance-CASE WHEN v_asset='USDT' THEN v_ledger ELSE 0 END,
      usd_balance=usd_balance-CASE WHEN v_asset='USD' THEN v_ledger ELSE 0 END,
      btc_balance=btc_balance-CASE WHEN v_asset='BTC' THEN v_ledger ELSE 0 END,updated_at=now() WHERE user_id=p_target_user_id;
    INSERT INTO public.transactions(user_id,type,amount,currency,description,status,withdrawal_details,balance_effect,balance_processed_at)
      VALUES(p_target_user_id,'withdrawal',-p_amount,v_currency,v_description,'pending',v_details,
        jsonb_build_object('ledger_asset',v_asset,'ledger_amount',v_ledger),now()) RETURNING * INTO v_after;
  ELSE
    v_previous_flag:=current_setting('crm.pending_withdrawal_edit',true);
    PERFORM set_config('crm.pending_withdrawal_edit',p_transaction_id::text,true);
    UPDATE public.transactions SET amount=-p_amount,withdrawal_details=v_details,description=v_description,
      balance_effect=v_before.balance_effect||jsonb_build_object('ledger_asset',v_asset,'ledger_amount',v_ledger)
      WHERE id=p_transaction_id AND user_id=p_target_user_id RETURNING * INTO v_after;
    PERFORM set_config('crm.pending_withdrawal_edit',COALESCE(v_previous_flag,''),true);
  END IF;
  INSERT INTO public.admin_action_logs(admin_user_id,target_user_id,company_id,action,before_data,after_data,reason)
    SELECT auth.uid(),p_target_user_id,u.company_id,CASE WHEN p_transaction_id IS NULL THEN 'create_client_withdrawal' ELSE 'edit_client_withdrawal' END,
      CASE WHEN p_transaction_id IS NOT NULL THEN to_jsonb(v_before) END,to_jsonb(v_after),btrim(p_reason)
    FROM public.users u WHERE u.id=p_target_user_id;
  v_result:=jsonb_build_object('success',true,'transaction_id',v_after.id,'transaction',to_jsonb(v_after),'status','pending');
  INSERT INTO crm_private.funding_operation_requests VALUES(p_request_id,auth.uid(),p_target_user_id,'crm_withdrawal',v_params,v_result,now());
  RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.admin_save_client_withdrawal(uuid,uuid,text,numeric,jsonb,text,uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_save_client_withdrawal(uuid,uuid,text,numeric,jsonb,text,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
