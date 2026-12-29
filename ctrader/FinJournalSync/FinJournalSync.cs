// FinJournal Sync - sends your cTrader trades to your FinJournal OS journal.
// One way only: it reads positions and history and posts them. It never
// opens, changes or closes a position and never sees your password.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using cAlgo.API;
using cAlgo.API.Internals;

namespace cAlgo.Robots
{
    [Robot(TimeZone = TimeZones.UTC, AccessRights = AccessRights.None)]
    public class FinJournalSync : Robot
    {
        [Parameter("Connection code", DefaultValue = "",
            Description = "FinJournal OS > Settings > cTrader > Create connection code")]
        public string Code { get; set; }

        private const int BatchSize = 100;
        private readonly HashSet<int> _sent = new();
        private readonly Dictionary<int, string> _reasons = new();
        private string _url, _api, _key;
        private DateTime? _from;
        private long _account;
        private bool _dirty = true;
        private DateTime _next = DateTime.MinValue;
        private int _failures;

        protected override void OnStart()
        {
            var parts = (Code ?? "").Trim().Split('|');
            if (parts.Length != 3 || !parts[0].StartsWith("https://") || parts[2].Length != 64)
            {
                Print("Connection code is missing or incomplete. Create one in FinJournal OS: Settings > cTrader.");
                Stop();
                return;
            }
            _url = parts[0].TrimEnd('/') + "/rest/v1/rpc/ctrader_sync";
            _api = parts[1];
            _key = parts[2];
            Positions.Opened += _ => _dirty = true;
            Positions.Modified += _ => _dirty = true;
            Positions.Closed += e =>
            {
                _reasons[e.Position.Id] = e.Reason == PositionCloseReason.TakeProfit ? "take_profit"
                    : e.Reason == PositionCloseReason.Closed ? "manual_close" : "stop_loss";
                _dirty = true;
            };
            Timer.Start(5);
        }

        protected override void OnTimer()
        {
            // After a change at once, otherwise once a minute for open profit.
            var now = DateTime.UtcNow;
            if (now < _next || (!_dirty && now < _next.AddSeconds(55))) return;
            _next = now.AddSeconds(5);
            try
            {
                if (_account != Account.Number)
                {
                    _account = Account.Number; _sent.Clear(); _from = null;
                }
                if (_from == null)
                {
                    var hello = Call(null);
                    if (hello == null) return;
                    _from = hello.Value.GetProperty("from").GetDateTime().ToUniversalTime();
                    Print("Connected to FinJournal OS.");
                }
                _dirty = false;
                if (!Sync()) _dirty = true;
            }
            catch (Exception e)
            {
                _dirty = true;
                Failed(e.Message);
            }
        }

        private bool Sync()
        {
            var open = Positions.ToDictionary(p => p.Id);
            var history = History.GroupBy(h => h.PositionId).ToDictionary(g => g.Key, g => g.ToList());
            var orders = new Dictionary<int, HistoricalOrder>();
            foreach (var o in HistoricalOrders)
                if (o.PositionId is int id && o.Status == HistoricalOrderStatus.Filled
                    && o.OrderType != HistoricalOrderType.StopLossTakeProfit && o.OrderType != HistoricalOrderType.StopOut
                    && (!orders.TryGetValue(id, out var first) || o.SubmittedTime < first.SubmittedTime))
                    orders[id] = o;

            var closed = history.Where(h => !open.ContainsKey(h.Key)
                && h.Value.Max(d => d.ClosingTime) >= _from.Value).ToList();
            // What the account held before the first trade that is sent.
            var start = Account.Balance - closed.Sum(h => h.Value.Sum(d => d.NetProfit))
                - history.Where(h => open.ContainsKey(h.Key)).Sum(h => h.Value.Sum(d => d.NetProfit));

            var trades = new List<(int Id, bool Closed, object Row)>();
            foreach (var h in closed.Where(h => !_sent.Contains(h.Key)).OrderBy(h => h.Value.Max(d => d.ClosingTime)))
                trades.Add((h.Key, true, ClosedRow(h.Key, h.Value, orders.GetValueOrDefault(h.Key))));
            foreach (var p in open.Values)
                trades.Add((p.Id, false, OpenRow(p, orders.GetValueOrDefault(p.Id),
                    history.TryGetValue(p.Id, out var part) ? part.Sum(d => d.NetProfit) : 0)));

            // An empty list is sent once too: it creates the account in the app.
            for (var i = 0; i == 0 || i < trades.Count; i += BatchSize)
            {
                var batch = trades.Skip(i).Take(BatchSize).ToList();
                var answer = Call(new
                {
                    account = AccountRow(start),
                    trades = batch.Select(t => t.Row).ToArray()
                });
                if (answer == null) return false;
                foreach (var t in batch.Where(t => t.Closed)) _sent.Add(t.Id);
                if (batch.Any(t => t.Closed)) Print("Sent {0} closed trade(s).", batch.Count(t => t.Closed));
            }
            return true;
        }

        private object AccountRow(double start) => new
        {
            number = Account.Number.ToString(),
            broker = Account.BrokerName,
            live = Account.IsLive,
            currency = Account.Asset.Name,
            leverage = Account.PreciseLeverage,
            start_balance = Math.Round(start, 2)
        };

        private object OpenRow(Position p, HistoricalOrder order, double realised)
        {
            var sl = order?.StopLoss ?? p.StopLoss;
            return Row(p.Id, p.SymbolName, p.TradeType, order, p.EntryTime, null, p.EntryPrice, null, sl,
                order?.TakeProfit ?? p.TakeProfit, p.Quantity, p.VolumeInUnits, p.NetProfit + realised, null);
        }

        private object ClosedRow(int id, List<HistoricalTrade> deals, HistoricalOrder order)
        {
            var units = deals.Sum(d => d.VolumeInUnits);
            var last = deals.OrderBy(d => d.ClosingTime).Last();
            var exit = deals.Sum(d => d.ClosingPrice * d.VolumeInUnits) / units;
            var entry = deals.Sum(d => d.EntryPrice * d.VolumeInUnits) / units;
            _reasons.TryGetValue(id, out var reason);
            return Row(id, last.SymbolName, last.TradeType, order, deals.Min(d => d.EntryTime), last.ClosingTime, entry, exit,
                order?.StopLoss, order?.TakeProfit, deals.Sum(d => d.Quantity), units, deals.Sum(d => d.NetProfit), reason);
        }

        private object Row(int id, string name, TradeType side, HistoricalOrder order, DateTime opened, DateTime? closed,
            double entry, double? exit, double? sl, double? tp, double lots, double units, double pnl, string reason)
        {
            Symbol s = null;
            try { s = Symbols.GetSymbol(name); } catch { /* no longer offered by the broker */ }
            var type = side == TradeType.Buy ? "buy" : "sell";
            if (order?.OrderType == HistoricalOrderType.Limit) type += "_limit";
            else if (order?.OrderType == HistoricalOrderType.Stop || order?.OrderType == HistoricalOrderType.StopLimit) type += "_stop";
            var digits = s?.Digits ?? 5;
            // Risk in the account currency, from the broker's own tick value.
            double? risk = s != null && sl is double stop && s.TickSize > 0
                ? Math.Round(Math.Abs(entry - stop) / s.TickSize * s.TickValue * units, 2) : null;
            return new
            {
                id, symbol = name, order_type = type,
                opened_at = Iso(opened), closed_at = closed is DateTime c ? Iso(c) : null,
                entry = Math.Round(entry, digits + 1),
                exit = exit is double x ? Math.Round(x, digits + 1) : (double?)null,
                sl = Price(sl, digits), tp = Price(tp, digits), lots = Math.Round(lots, 4),
                pnl = Math.Round(pnl, 2), risk = risk is double r && double.IsFinite(r) ? risk : null, reason,
                digits, pip_size = s?.PipSize, lot_units = s?.LotSize, quote = s?.QuoteAsset?.Name
            };
        }

        private static double? Price(double? v, int digits) => v is double d && d > 0 ? Math.Round(d, digits) : null;
        private static string Iso(DateTime t) => DateTime.SpecifyKind(t, DateTimeKind.Utc).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");

        /// <summary>The answer, or null when it did not work (tried again later).</summary>
        private JsonElement? Call(object data)
        {
            data ??= new { account = AccountRow(0) };
            var request = new HttpRequest(new Uri(_url))
            {
                Method = HttpMethod.Post,
                Timeout = TimeSpan.FromSeconds(20),
                Body = JsonSerializer.Serialize(new { p_key = _key, p_data = data })
            };
            request.Headers.Add("Content-Type", "application/json");
            request.Headers.Add("apikey", _api);
            var response = Http.Send(request);
            if (!response.IsSuccessful)
            {
                Failed("server answered " + response.StatusCode);
                return null;
            }
            var json = JsonDocument.Parse(response.Body).RootElement;
            if (json.GetProperty("ok").GetBoolean())
            {
                _failures = 0;
                return json;
            }
            var error = json.GetProperty("error").GetString();
            if (error == "invalid_key")
            {
                Print("This connection code is no longer valid. Create a new one in FinJournal OS: Settings > cTrader.");
                Stop();
                return null;
            }
            Failed(error + (json.TryGetProperty("detail", out var d) ? ": " + d.GetString() : ""));
            return null;
        }

        private void Failed(string why)
        {
            _failures++;
            var wait = Math.Min(300, 10 * (1 << Math.Min(_failures, 5)));
            _next = DateTime.UtcNow.AddSeconds(wait);
            Print("Not sent ({0}). Next try in {1} seconds.", why, wait);
        }
    }
}
