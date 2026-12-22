-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.2 delta (0012):
-- Market candle price-sanity cleanup + versioned source
-- ============================================================================
-- Run AFTER v13.14.0 schema (upgrade-v13.14.sql). Idempotent.
-- Fixes mis-scaled own candles (EURUSD/GBPUSD stored as 0.00011 when
-- an already-real FX price was divided by the IG points scale):
--   1. Deletes market_candles rows whose OHLC is outside the symbol's
--      sanity range (shared market data only, never user finances).
--   2. record_market_quotes rejects implausible prices, replaces a
--      mis-scaled existing bucket wholesale instead of merging into
--      its high/low, and stores the versioned source sent by the
--      Edge Function (ig_snapshot:v13.14.2 / public_fallback:v13.14.2).
-- ============================================================================

delete from public.market_candles
where not (
  case symbol
    when 'XAUUSD' then open between 100 and 20000 and high between 100 and 20000
                   and low between 100 and 20000 and close between 100 and 20000
    when 'BTCUSD' then open between 1000 and 1000000 and high between 1000 and 1000000
                   and low between 1000 and 1000000 and close between 1000 and 1000000
    when 'EURUSD' then open between 0.2 and 5 and high between 0.2 and 5
                   and low between 0.2 and 5 and close between 0.2 and 5
    when 'GBPUSD' then open between 0.2 and 5 and high between 0.2 and 5
                   and low between 0.2 and 5 and close between 0.2 and 5
    when 'US30'   then open between 1000 and 200000 and high between 1000 and 200000
                   and low between 1000 and 200000 and close between 1000 and 200000
    when 'NAS100' then open between 1000 and 200000 and high between 1000 and 200000
                   and low between 1000 and 200000 and close between 1000 and 200000
    else false
  end
);

create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  observed timestamptz;
  bucket timestamptz;
  price numeric;
  lo numeric;
  hi numeric;
  src text;
  changed integer := 0;
begin
  if p_environment not in ('demo','live') or jsonb_typeof(p_quotes) <> 'array' then return 0; end if;
  for q in select value from jsonb_array_elements(p_quotes) loop
    select r.lo, r.hi into lo, hi from (values
      ('XAUUSD',100,20000),('BTCUSD',1000,1000000),
      ('EURUSD',0.2,5),('GBPUSD',0.2,5),
      ('US30',1000,200000),('NAS100',1000,200000)
    ) as r(symbol, lo, hi) where r.symbol = coalesce(q->>'symbol','');
    if lo is null then continue; end if;
    price := nullif(q->>'mid','')::numeric;
    -- Reject mis-scaled / zero prices: never store 0.00011 EURUSD.
    if price is null or price < lo or price > hi then continue; end if;
    src := coalesce(nullif(q->>'source',''), 'ig_snapshot:v13.14.2');
    if src !~ '^(ig_snapshot|public_fallback)(:v[0-9.]+)?$' then
      src := 'ig_snapshot:v13.14.2';
    end if;
    observed := coalesce(nullif(q->>'observed_at','')::timestamptz, now());
    for tf in select * from (values
      ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
    ) as t(timeframe, seconds) loop
      bucket := to_timestamp(floor(extract(epoch from observed) / tf.seconds) * tf.seconds);
      insert into public.market_candles as c
        (environment,symbol,timeframe,bucket_start,open,high,low,close,bid,ask,spread,ticks,source,first_seen_at,updated_at)
      values (
        p_environment, q->>'symbol', tf.timeframe, bucket, price, price, price, price,
        case when nullif(q->>'bid','')::numeric between lo and hi
             then (q->>'bid')::numeric end,
        case when nullif(q->>'ask','')::numeric between lo and hi
             then (q->>'ask')::numeric end,
        case when nullif(q->>'bid','')::numeric between lo and hi
              and nullif(q->>'ask','')::numeric between lo and hi
          then (q->>'ask')::numeric - (q->>'bid')::numeric end,
        1, src, observed, observed)
      on conflict (environment,symbol,timeframe,bucket_start) do update set
        -- A mis-scaled legacy bucket is replaced wholesale; a sane
        -- bucket merges normally (open preserved, high/low expand).
        open  = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then c.open else excluded.open end,
        high  = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then greatest(c.high, excluded.high) else excluded.high end,
        low   = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then least(c.low, excluded.low) else excluded.low end,
        close = case when not (c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi)
                     then excluded.close
                     when excluded.updated_at >= c.updated_at then excluded.close
                     else c.close end,
        bid   = case when excluded.updated_at >= c.updated_at then excluded.bid else c.bid end,
        ask   = case when excluded.updated_at >= c.updated_at then excluded.ask else c.ask end,
        spread = case when excluded.updated_at >= c.updated_at then excluded.spread else c.spread end,
        ticks = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then c.ticks + 1 else 1 end,
        source = case when c.source like 'seed%' then 'seed+' || src else src end,
        updated_at = greatest(c.updated_at, excluded.updated_at);
      changed := changed + 1;
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.14.2'), ('app_version','13.14.2')
on conflict (key) do update set value=excluded.value, updated_at=now();
