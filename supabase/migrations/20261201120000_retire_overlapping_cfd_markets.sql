/* Stop new orders in overlapping ETFs. Preserve positions, pending orders,
   balances, historical metadata and the quotes required to settle them. */
DELETE FROM crm_private.client_trade_markets
WHERE market='cfd' AND symbol IN ('VOO','SOXX','GLD','SLV','BITO');

CREATE OR REPLACE FUNCTION public.retired_cfd_quote_symbols()
RETURNS TABLE(symbol text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required';
  END IF;
  RETURN QUERY
    SELECT p.symbol FROM public.futures_positions p
    WHERE p.is_open AND p.symbol IN ('VOO','SOXX','GLD','SLV','BITO')
    UNION
    SELECT o.symbol FROM public.futures_orders o
    WHERE o.status='open' AND o.symbol IN ('VOO','SOXX','GLD','SLV','BITO');
END;
$$;
REVOKE ALL ON FUNCTION public.retired_cfd_quote_symbols() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.retired_cfd_quote_symbols() TO service_role;

/* Guard the shared new-order entry point, including older browser sessions.
   The pending-order worker and position-closing functions remain available. */
DO $migration$
DECLARE v_definition text; v_anchor text; v_guard text;
BEGIN
  SELECT pg_get_functiondef('public.place_derivative_order(uuid,text,text,numeric,integer,text,text,numeric,numeric,numeric,numeric)'::regprocedure)
    INTO v_definition;
  v_anchor := 'IF v_symbol = '''' OR p_side NOT IN (''long'', ''short'') THEN RAISE EXCEPTION ''Invalid market or side''; END IF;';
  v_guard := $guard$IF v_symbol = ANY(ARRAY['VOO','SOXX','GLD','SLV','BITO']) THEN
    RAISE EXCEPTION 'This market is no longer available for new orders';
  END IF;$guard$;
  IF position(v_guard IN v_definition)=0 THEN
    IF position(v_anchor IN v_definition)=0 THEN
      RAISE EXCEPTION 'Expected derivative order validation was not found';
    END IF;
    EXECUTE replace(v_definition,v_anchor,v_guard||chr(10)||'  '||v_anchor);
  END IF;
END;
$migration$;
NOTIFY pgrst,'reload schema';
