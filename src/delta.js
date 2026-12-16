// Delta Exchange India public market data (server-side, no CORS proxy needed).

// DELTA_API_BASE can point at another proxy (e.g. https://chartbe.onrender.com/delta) for local testing.
export const DELTA_API = (globalThis.process?.env?.DELTA_API_BASE || 'https://api.india.delta.exchange').replace(/\/$/, '');

/** Delta `resolution` → seconds per bar and the Pine timeframe string PineTS expects. */
export const RESOLUTIONS = {
  '1m': { sec: 60, tf: '1' },
  '3m': { sec: 180, tf: '3' },
  '5m': { sec: 300, tf: '5' },
  '15m': { sec: 900, tf: '15' },
  '30m': { sec: 1800, tf: '30' },
  '1h': { sec: 3600, tf: '60' },
  '2h': { sec: 7200, tf: '120' },
  '4h': { sec: 14400, tf: '240' },
  '6h': { sec: 21600, tf: '360' },
  '1d': { sec: 86400, tf: 'D' },
  '1w': { sec: 604800, tf: 'W' },
};

const ALIASES = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h', '360': '6h', D: '1d', '1D': '1d', W: '1w', '1W': '1w' };

export function normalizeResolution(r) {
  const s = String(r ?? '').trim();
  if (RESOLUTIONS[s]) return s;
  if (ALIASES[s]) return ALIASES[s];
  if (RESOLUTIONS[s.toLowerCase()]) return s.toLowerCase();
  throw new Error(`unsupported resolution "${r}"; use one of ${Object.keys(RESOLUTIONS).join(', ')}`);
}

const PAGE = 2000;
export const MAX_BARS = 20000;

async function getJson(path) {
  const res = await fetch(DELTA_API + path, { headers: { accept: 'application/json' } });
  const text = await res.text();
  if (!res.ok) throw new Error(`Delta ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/** Live perpetual futures markets. */
export async function listMarkets() {
  const body = await getJson('/v2/products');
  return (body.result || [])
    .filter((p) => p.contract_type === 'perpetual_futures' && (!p.state || p.state === 'live'))
    .map((p) => ({ symbol: p.symbol, description: p.description, tick_size: Number(p.tick_size) }));
}

/**
 * OHLCV bars, oldest first, between startSec and endSec (unix seconds), paging 2000 at a time.
 * Returns PineTS-shaped bars ({openTime, closeTime, open, high, low, close, volume}, ms).
 */
export async function fetchCandles(symbol, resolution, startSec, endSec) {
  const step = RESOLUTIONS[resolution].sec;
  if (Math.ceil((endSec - startSec) / step) > MAX_BARS) {
    throw new Error(`range is more than ${MAX_BARS} ${resolution} bars; use a shorter range or a higher resolution`);
  }
  const byTime = new Map();
  let end = endSec;
  while (end > startSec) {
    const start = Math.max(startSec, end - PAGE * step);
    const q = new URLSearchParams({ resolution, symbol, start: String(start), end: String(end) });
    const body = await getJson(`/v2/history/candles?${q}`);
    const list = body.result || [];
    for (const k of list) {
      const t = Number(k.time) * 1000;
      if (!Number.isFinite(t)) continue;
      byTime.set(t, {
        openTime: t,
        closeTime: t + step * 1000 - 1,
        open: Number(k.open),
        high: Number(k.high),
        low: Number(k.low),
        close: Number(k.close),
        volume: Number(k.volume ?? 0) || 0,
      });
    }
    if (!list.length && byTime.size) break; // ran past the market's history
    end = start - 1;
  }
  const bars = [...byTime.values()].sort((a, b) => a.openTime - b.openTime);
  // Drop the still-forming bar so results are reproducible.
  const now = Date.now();
  while (bars.length && bars[bars.length - 1].closeTime > now) bars.pop();
  return bars;
}
