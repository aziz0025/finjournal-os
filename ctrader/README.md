# FinJournal Sync (cTrader robot)

Sends the trades of your own cTrader account to your FinJournal OS journal.
One way: it never trades and never needs your cTrader password.

- Ready file: `public/ctrader/FinJournalSync.algo` (also in the app: Settings > cTrader).
- Source: `FinJournalSync/FinJournalSync.cs`.
- Build it again: `dotnet build -c Release` in `FinJournalSync/` (needs the .NET SDK), then copy
  `bin/Release/net6.0/FinJournalSync.algo` to `public/ctrader/`.
- Run it in cTrader on Windows or Mac. Robots in the cTrader cloud may have no internet access.
- Needs SQL 0038 (`supabase/migrations/0038_v14_21_0_ctrader_sync.sql`).
