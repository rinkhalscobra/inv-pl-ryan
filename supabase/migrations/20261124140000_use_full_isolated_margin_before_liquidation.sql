/* Requested on 24 November: existing and future isolated positions use their
   full loss allowance, including both spread legs and financing. Cross keeps
   its account-level maintenance rule. Never reopen or rewrite settled trades. */
ALTER TABLE public.futures_positions ALTER COLUMN maintenance_model SET DEFAULT 1;
COMMENT ON COLUMN public.futures_positions.maintenance_model IS
  'Historical model marker. From 24 November 2026 all isolated positions use the full collateral loss limit; Cross retains maintenance.';

DO $migration$
DECLARE v_definition text; v_old text; v_new text;
BEGIN
  SELECT replace(pg_get_functiondef('crm_private.derivative_position_valuation(public.futures_positions,numeric,numeric,timestamptz)'::regprocedure),chr(13),'')
    INTO v_definition;
  v_old := 'p_position.margin_type=''isolated'' AND p_position.maintenance_model<2';
  IF position(v_old IN v_definition)>0 THEN
    EXECUTE replace(v_definition,v_old,'p_position.margin_type=''isolated''');
  ELSIF position('v_maintenance numeric:=CASE WHEN p_position.margin_type=''isolated''' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Unexpected isolated valuation definition';
  END IF;

  /* The public preliminary estimate must use the same isolated policy. The
     canonical valuation above adds actual costs and currency conversion. */
  SELECT replace(pg_get_functiondef('public.futures_liquidation_price(text,numeric,numeric,integer,text,numeric,numeric)'::regprocedure),chr(13),'')
    INTO v_definition;
  v_old := '  IF p_margin_type = ''cross'' AND COALESCE(p_cross_collateral, 0) > 0 THEN';
  v_new := '  IF p_margin_type = ''isolated'' THEN p_maintenance_rate := 0; END IF;';
  IF position(v_new IN v_definition)=0 THEN
    IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Unexpected liquidation estimate definition'; END IF;
    EXECUTE replace(v_definition,v_old,v_new||chr(10)||v_old);
  END IF;

  SELECT replace(pg_get_functiondef('public.place_derivative_order(uuid,text,text,numeric,integer,text,text,numeric,numeric,numeric,numeric)'::regprocedure),chr(13),'')
    INTO v_definition;
  v_old := 'AND margin+unrealized_pnl<=v_notional*0.005';
  v_new := 'AND margin+unrealized_pnl<=CASE WHEN p_margin_type=''isolated'' THEN 0 ELSE v_notional*0.005 END';
  IF position(v_old IN v_definition)>0 THEN
    EXECUTE replace(v_definition,v_old,v_new);
  ELSIF position(v_new IN v_definition)=0 THEN RAISE EXCEPTION 'Unexpected order affordability definition';
  END IF;

  SELECT replace(pg_get_functiondef('public.process_futures_engine()'::regprocedure),chr(13),'') INTO v_definition;
  IF position('v_risk_collateral numeric;' IN v_definition)=0 THEN
    v_old := 'v_risk_net numeric;';
    IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Unexpected worker declaration'; END IF;
    v_definition := replace(v_definition,v_old,v_old||' v_risk_collateral numeric;');
    v_old := $old$SELECT (crm_private.derivative_position_valuation(v_position,v_price,b.usdt_balance)->>'uncapped_unrealized_pnl')::numeric
        INTO v_risk_net FROM public.balances b WHERE b.user_id=v_position.user_id;$old$;
    v_new := $new$SELECT (crm_private.derivative_position_valuation(v_position,v_price,b.usdt_balance)->>'uncapped_unrealized_pnl')::numeric,
        crm_private.derivative_loss_limit(v_position,b.usdt_balance)
        INTO v_risk_net,v_risk_collateral FROM public.balances b WHERE b.user_id=v_position.user_id;$new$;
    IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Unexpected worker collateral lookup'; END IF;
    v_definition := replace(v_definition,v_old,v_new);
    v_old := 'v_position.margin+v_risk_net <= public.calculate_derivative_notional_usd(v_position.symbol,v_position.amount,v_price)*CASE WHEN v_position.maintenance_model>=2 THEN COALESCE(v_position.maintenance_margin_rate,0.005) ELSE 0 END';
    IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Unexpected isolated worker threshold'; END IF;
    v_definition := replace(v_definition,v_old,'v_risk_collateral+v_risk_net <= 0');
    v_old := 'v_margin-2*v_spread<=v_notional*0.005';
    IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Unexpected limit affordability definition'; END IF;
    v_definition := replace(v_definition,v_old,
      'v_margin-2*v_spread<=(CASE WHEN v_order.margin_type=''isolated'' THEN 0 ELSE v_notional*0.005 END)');
    EXECUTE v_definition;
  END IF;
END;
$migration$;

/* Existing positions opt in immediately. Entry, quantity, cash, history and
   order reservations are untouched. The regular worker refreshes estimates. */
UPDATE public.futures_positions SET maintenance_model=1
WHERE is_open AND margin_type='isolated' AND maintenance_model<>1;

NOTIFY pgrst,'reload schema';
