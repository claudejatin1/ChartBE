// Child process: runs one Pine Script strategy over the bars it is sent and reports the result.
// Kept out of the HTTP server process so a runaway or crashing script can be killed safely.
import { PineTS } from '../vendor/pinets.mjs';

const num = (v) => (Number.isFinite(v) ? v : null);
const round = (v, d = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

function downsample(arr, max) {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out = [];
  for (let i = 0; i < max; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
}

async function run({ script, bars, symbol, timeframe }) {
  const pine = new PineTS(bars, symbol, timeframe);
  pine.setMaxLoops(5_000_000);
  pine.setExecutionTimeout(45_000);
  const ctx = await pine.run(script);
  const s = ctx.strategy;
  if (!s) throw new Error('script is not a strategy: declare it with strategy(...) and place orders with strategy.entry / strategy.exit / strategy.close');

  const initial = s.initial_capital;
  const closed = s.closedtrades.map((t, i) => ({
    n: i + 1,
    side: t.size > 0 ? 'long' : 'short',
    entry_id: t.entry_id,
    entry_time: t.entry_time,
    entry_price: num(t.entry_price),
    entry_bar: t.entry_bar_index,
    exit_id: t.exit_id ?? null,
    exit_time: t.exit_time ?? null,
    exit_price: num(t.exit_price),
    exit_bar: t.exit_bar_index ?? null,
    qty: round(Math.abs(t.size), 8),
    profit: round(t.profit, 4),
    profit_pct: round((t.profit / Math.abs(t.entry_price * t.size)) * 100, 3),
    commission: round(t.commission ?? 0, 4),
    max_runup: round(t.max_runup, 4),
    max_drawdown: round(t.max_drawdown, 4),
    open: false,
  }));
  const open = s.opentrades.map((t, i) => {
    const last = bars[bars.length - 1].close;
    const profit = (last - t.entry_price) * t.size;
    return {
      n: closed.length + i + 1,
      side: t.size > 0 ? 'long' : 'short',
      entry_id: t.entry_id,
      entry_time: t.entry_time,
      entry_price: num(t.entry_price),
      entry_bar: t.entry_bar_index,
      exit_id: null, exit_time: null, exit_price: null, exit_bar: null,
      qty: round(Math.abs(t.size), 8),
      profit: round(profit, 4),
      profit_pct: round((profit / Math.abs(t.entry_price * t.size)) * 100, 3),
      commission: round(t.commission ?? 0, 4),
      open: true,
    };
  });
  const trades = [...closed, ...open];

  // Mark-to-market equity per bar, rebuilt from the trade list.
  const equity = [];
  let realized = 0;
  const exitsAt = new Map();
  for (const t of closed) exitsAt.set(t.exit_bar, (exitsAt.get(t.exit_bar) ?? 0) + t.profit);
  let peak = initial;
  let maxDd = 0;
  for (let i = 0; i < bars.length; i++) {
    realized += exitsAt.get(i) ?? 0;
    let unreal = 0;
    for (const t of trades) {
      if (t.entry_bar <= i && (t.open || t.exit_bar > i)) {
        const dir = t.side === 'long' ? 1 : -1;
        unreal += (bars[i].close - t.entry_price) * t.qty * dir;
      }
    }
    const eq = initial + realized + unreal;
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, peak - eq);
    equity.push({ time: bars[i].openTime, equity: round(eq, 2), drawdown: round(eq - peak, 2) });
  }

  const wins = closed.filter((t) => t.profit > 0);
  const losses = closed.filter((t) => t.profit < 0);
  const summary = {
    initial_capital: initial,
    final_equity: round(initial + s.netprofit + s.openprofit, 2),
    net_profit: round(s.netprofit, 2),
    net_profit_pct: round((s.netprofit / initial) * 100, 2),
    open_profit: round(s.openprofit, 2),
    gross_profit: round(s.grossprofit, 2),
    gross_loss: round(s.grossloss, 2),
    profit_factor: s.grossloss ? round(s.grossprofit / Math.abs(s.grossloss), 3) : null,
    total_closed_trades: closed.length,
    open_trades: open.length,
    winning_trades: wins.length,
    losing_trades: losses.length,
    win_rate_pct: closed.length ? round((wins.length / closed.length) * 100, 2) : null,
    avg_trade: closed.length ? round(s.netprofit / closed.length, 2) : null,
    avg_win: wins.length ? round(wins.reduce((a, t) => a + t.profit, 0) / wins.length, 2) : null,
    avg_loss: losses.length ? round(losses.reduce((a, t) => a + t.profit, 0) / losses.length, 2) : null,
    largest_win: wins.length ? round(Math.max(...wins.map((t) => t.profit)), 2) : null,
    largest_loss: losses.length ? round(Math.min(...losses.map((t) => t.profit)), 2) : null,
    max_drawdown: round(s.max_drawdown, 2),
    max_drawdown_pct: round(s.max_drawdown_percent_value, 2),
    max_drawdown_mtm: round(maxDd, 2),
    sharpe_ratio: round(s.sharpe_ratio, 3),
    sortino_ratio: round(s.sortino_ratio, 3),
    cagr_pct: round(s.cagr, 2),
    buy_and_hold_pct: round(s.buy_and_hold_per_gain, 2),
    commission_paid: round(trades.reduce((a, t) => a + (t.commission || 0), 0), 2),
    currency: s.account_currency || 'USD',
  };

  return {
    strategy_name: s.config?.title ?? null,
    summary,
    trades,
    equity: downsample(equity, 1500),
    prices: downsample(bars.map((b) => ({ time: b.openTime, close: b.close })), 1500),
  };
}

process.once('message', async (job) => {
  try {
    process.send({ ok: true, result: await run(job) });
  } catch (e) {
    process.send({ ok: false, error: String(e?.message ?? e) });
  }
});
