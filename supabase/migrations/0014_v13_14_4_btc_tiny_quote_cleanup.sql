-- FinJournal OS v13.14.4 delta (0014): delete implausible Market
-- candles (e.g. tiny positive BTC rows that displayed as 0.0).
-- Shared market data only; no user financial records touched.
delete from public.market_candles
where not (
  (symbol='XAUUSD' and open between 100 and 20000 and high between 100 and 20000 and low between 100 and 20000 and close between 100 and 20000)
  or (symbol='BTCUSD' and open between 1000 and 1000000 and high between 1000 and 1000000 and low between 1000 and 1000000 and close between 1000 and 1000000)
  or (symbol in ('EURUSD','GBPUSD') and open between 0.2 and 5 and high between 0.2 and 5 and low between 0.2 and 5 and close between 0.2 and 5)
  or (symbol in ('US30','NAS100') and open between 1000 and 200000 and high between 1000 and 200000 and low between 1000 and 200000 and close between 1000 and 200000)
);
insert into public.app_meta (key, value)
values ('schema_version','13.14.4'), ('app_version','13.14.4')
on conflict (key) do update set value=excluded.value, updated_at=now();
