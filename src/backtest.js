// Runs a Pine Script strategy backtest on Delta Exchange India candles and stores the result.
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fetchCandles, normalizeResolution, RESOLUTIONS, MAX_BARS } from './delta.js';

const WORKER = fileURLToPath(new URL('./backtestWorker.js', import.meta.url));
const TIMEOUT_MS = 60_000;
const MAX_SCRIPT = 100_000;

/** In-memory result store (most recent 200). Results are also returned to the browser, which keeps its own copy. */
const results = new Map();
const KEEP = 200;

export function getResult(id) {
  return results.get(id) ?? null;
}

function save(result) {
  results.set(result.id, result);
  while (results.size > KEEP) results.delete(results.keys().next().value);
}

function toSec(v, name) {
  if (v == null || v === '') return null;
  const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  if (!Number.isFinite(ms)) throw new Error(`invalid ${name} "${v}"; use an ISO date like 2026-01-31`);
  return Math.floor(ms / 1000);
}

function runInChild(job) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [], { execArgv: ['--max-old-space-size=384'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`backtest timed out after ${TIMEOUT_MS / 1000}s`)); }, TIMEOUT_MS);
    child.once('message', (msg) => {
      clearTimeout(timer);
      child.kill();
      msg.ok ? resolve(msg.result) : reject(new Error(msg.error));
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`backtest process exited (${code})${stderr ? `: ${stderr.slice(0, 500)}` : ''}`));
    });
    child.send(job);
  });
}

/**
 * @param {object} p
 * @param {string} p.script   Pine Script v4/v5/v6 source with a strategy(...) declaration
 * @param {string} p.symbol   Delta perpetual symbol, e.g. BTCUSD
 * @param {string} p.resolution e.g. 15m, 1h, 1d
 * @param {string|number} [p.start] ISO date or unix time; default: `days` before end
 * @param {string|number} [p.end]   ISO date or unix time; default: now
 * @param {number} [p.days]   look-back when start is omitted (default 90)
 */
export async function runBacktest(p) {
  const script = String(p.script ?? '');
  if (!script.trim()) throw new Error('script is required');
  if (script.length > MAX_SCRIPT) throw new Error('script is too long');
  if (!/\bstrategy\s*\(/.test(script)) {
    throw new Error('script has no strategy(...) declaration. Convert it to a Pine strategy that places orders with strategy.entry / strategy.close / strategy.exit, then run it again.');
  }
  const symbol = String(p.symbol || 'BTCUSD').toUpperCase();
  const resolution = normalizeResolution(p.resolution || '1h');
  const step = RESOLUTIONS[resolution].sec;
  const endSec = toSec(p.end, 'end') ?? Math.floor(Date.now() / 1000);
  const days = Number(p.days) > 0 ? Number(p.days) : 90;
  let startSec = toSec(p.start, 'start') ?? endSec - Math.round(days * 86400);
  if (startSec >= endSec) throw new Error('start must be before end');
  if ((endSec - startSec) / step > MAX_BARS) startSec = endSec - MAX_BARS * step;

  const bars = await fetchCandles(symbol, resolution, startSec, endSec);
  if (bars.length < 50) throw new Error(`only ${bars.length} ${resolution} bars for ${symbol} in that range; check the symbol (see list_markets) or widen the range`);

  const out = await runInChild({ script, bars, symbol, timeframe: RESOLUTIONS[resolution].tf });
  const result = {
    id: randomUUID(),
    created_at: new Date().toISOString(),
    symbol,
    resolution,
    from: new Date(bars[0].openTime).toISOString(),
    to: new Date(bars[bars.length - 1].openTime).toISOString(),
    bars: bars.length,
    script,
    ...out,
  };
  save(result);
  return result;
}

/** Compact view for the model: headline numbers and a handful of trades, not the full series. */
export function summarizeForModel(r, resultBaseUrl) {
  return {
    result_id: r.id,
    result_url: resultBaseUrl ? `${resultBaseUrl}?id=${r.id}` : undefined,
    strategy_name: r.strategy_name,
    symbol: r.symbol,
    resolution: r.resolution,
    from: r.from,
    to: r.to,
    bars: r.bars,
    summary: r.summary,
    first_trades: r.trades.slice(0, 5),
    last_trades: r.trades.length > 10 ? r.trades.slice(-5) : r.trades.slice(5),
  };
}
