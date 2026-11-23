/* Old Edge Functions and scheduled_market_sync still reach the 2025 workers.
   Those workers use raw quote-currency P&L, stale market_data prices and the
   retired debit-on-opening model. Retain their signatures, but use the same
   canonical quotes, valuation and settlement as CFD and Futures today. */

CREATE OR REPLACE FUNCTION public.update_futures_positions()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_position public.futures_positions; v_price numeric; v_at timestamptz;
BEGIN
  FOR v_position IN SELECT * FROM public.futures_positions WHERE is_open FOR UPDATE SKIP LOCKED LOOP
    SELECT q.price,q.quoted_at INTO v_price,v_at FROM crm_private.derivative_market_quote(v_position.symbol) q;
    IF v_price>0 AND v_at BETWEEN now()-interval '6 minutes' AND now()+interval '1 minute' THEN
      BEGIN
        PERFORM crm_private.mark_derivative_position(v_position.id,v_price);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Position % could not be valued: %',v_position.id,SQLERRM;
      END;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_futures_liquidations()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  PERFORM public.process_futures_engine();
END;
$$;

CREATE OR REPLACE FUNCTION public.check_liquidations()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  PERFORM public.process_futures_engine();
END;
$$;

CREATE OR REPLACE FUNCTION public.process_futures_orders()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  PERFORM public.process_futures_engine();
END;
$$;

CREATE OR REPLACE FUNCTION public.recalculate_liquidation_prices()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  PERFORM public.update_futures_positions();
END;
$$;

CREATE OR REPLACE FUNCTION public.execute_pending_limit_orders()
RETURNS json LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_checked integer; v_result jsonb;
BEGIN
  SELECT count(*) INTO v_checked FROM public.futures_orders WHERE status='open' AND type='limit';
  v_result:=public.process_futures_engine();
  RETURN json_build_object('success',true,'orders_checked',v_checked,
    'orders_executed',v_result->'filled','executions',json_build_array(),'engine',v_result);
END;
$$;

CREATE OR REPLACE FUNCTION public.check_and_execute_futures_order(order_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.futures_orders WHERE id=order_id AND status='open' AND type='limit') THEN RETURN false; END IF;
  PERFORM public.process_futures_engine();
  RETURN EXISTS(SELECT 1 FROM public.futures_orders WHERE id=order_id AND status='filled');
END;
$$;

CREATE OR REPLACE FUNCTION public.process_futures_limit_order(order_id uuid,current_price numeric)
RETURNS json LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_position public.futures_positions;
BEGIN
  /* Caller-supplied current_price is deliberately ignored. */
  IF NOT public.check_and_execute_futures_order(order_id) THEN
    RETURN json_build_object('success',false,'details','Limit order was not executable');
  END IF;
  SELECT fp.* INTO v_position FROM public.futures_positions fp
    JOIN public.futures_orders fo ON fo.position_id=fp.id WHERE fo.id=order_id;
  RETURN json_build_object('success',true,'position_id',v_position.id,
    'entry_price',v_position.entry_price,'current_price',v_position.current_price,'margin',v_position.margin);
END;
$$;

CREATE OR REPLACE FUNCTION public.run_background_processes()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM public.process_all_pending_orders();
  PERFORM public.process_futures_engine();
  PERFORM public.check_stop_orders();
END;
$$;

/* Existing scheduled/Edge callers keep working. Browser roles cannot launch
   global processing through these SECURITY DEFINER compatibility functions. */
REVOKE ALL ON FUNCTION public.update_futures_positions(),public.check_futures_liquidations(),
  public.check_liquidations(),public.process_futures_orders(),public.recalculate_liquidation_prices(),
  public.execute_pending_limit_orders(),public.check_and_execute_futures_order(uuid),
  public.process_futures_limit_order(uuid,numeric),public.run_background_processes()
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_futures_positions(),public.check_futures_liquidations(),
  public.check_liquidations(),public.process_futures_orders(),public.recalculate_liquidation_prices(),
  public.execute_pending_limit_orders(),public.check_and_execute_futures_order(uuid),
  public.process_futures_limit_order(uuid,numeric),public.run_background_processes()
  TO service_role;

/* This older scheduler is also a SECURITY DEFINER route to global processing. */
DO $$
BEGIN
  IF to_regprocedure('public.scheduled_market_sync()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.scheduled_market_sync() FROM PUBLIC,anon,authenticated;
    GRANT EXECUTE ON FUNCTION public.scheduled_market_sync() TO service_role;
  END IF;
END;
$$;

NOTIFY pgrst,'reload schema';
