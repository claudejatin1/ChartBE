// Minimal MCP server (Streamable HTTP transport, stateless JSON responses) exposing backtest tools.
// Claude reaches it through the Messages API MCP connector; any other MCP client can use it too.
import { listMarkets, fetchCandles, normalizeResolution, RESOLUTIONS } from './delta.js';
import { runBacktest, getResult, summarizeForModel } from './backtest.js';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export const TOOLS = [
  {
    name: 'list_markets',
    description: 'List the Delta Exchange India perpetual futures symbols that can be backtested (e.g. BTCUSD, ETHUSD). Optional substring filter.',
    inputSchema: { type: 'object', properties: { filter: { type: 'string', description: 'Case-insensitive substring of the symbol, e.g. "BTC".' } } },
  },
  {
    name: 'get_candles',
    description: 'Fetch recent OHLCV candles for a symbol to inspect price action. Returns at most 500 bars (oldest first) plus range statistics.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Delta perpetual symbol, e.g. BTCUSD.' },
        resolution: { type: 'string', enum: Object.keys(RESOLUTIONS) },
        bars: { type: 'integer', minimum: 1, maximum: 500, description: 'How many of the most recent closed bars (default 100).' },
      },
      required: ['symbol', 'resolution'],
    },
  },
  {
    name: 'run_backtest',
    description:
      'Backtest a Pine Script (v4/v5/v6; v4 is converted to v5 automatically) STRATEGY on Delta Exchange India candles with the PineTS engine (TradingView-compatible broker emulation). ' +
      'The script must declare strategy(...) and place orders with strategy.entry / strategy.exit / strategy.close; set initial_capital, default_qty_type/value, commission and slippage in the strategy() call. ' +
      'Returns the headline report (net profit, win rate, profit factor, max drawdown, Sharpe, Sortino, buy & hold) plus a result_id and result_url for the full report page. ' +
      'Up to 20000 bars per run.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'Complete Pine Script strategy source.' },
        symbol: { type: 'string', description: 'Delta perpetual symbol, e.g. BTCUSD (default).' },
        resolution: { type: 'string', enum: Object.keys(RESOLUTIONS), description: 'Bar size (default 1h).' },
        days: { type: 'number', description: 'Look-back from end in days when start is omitted (default 90).' },
        start: { type: 'string', description: 'Optional ISO start date, e.g. 2026-01-01.' },
        end: { type: 'string', description: 'Optional ISO end date (default now).' },
      },
      required: ['script'],
    },
  },
  {
    name: 'get_backtest_trades',
    description: 'Get the full trade list of an earlier run_backtest result, for deeper analysis (e.g. by side, by month, longest losing streak).',
    inputSchema: {
      type: 'object',
      properties: { result_id: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 500 } },
      required: ['result_id'],
    },
  },
];

async function callTool(name, args, env) {
  switch (name) {
    case 'list_markets': {
      const f = String(args.filter ?? '').toUpperCase();
      const m = await listMarkets();
      return m.filter((x) => !f || x.symbol.includes(f)).map((x) => x.symbol);
    }
    case 'get_candles': {
      const resolution = normalizeResolution(args.resolution);
      const n = Math.min(500, Math.max(1, Number(args.bars) || 100));
      const end = Math.floor(Date.now() / 1000);
      const bars = (await fetchCandles(String(args.symbol).toUpperCase(), resolution, end - (n + 2) * RESOLUTIONS[resolution].sec, end)).slice(-n);
      if (!bars.length) throw new Error('no candles; check the symbol with list_markets');
      const closes = bars.map((b) => b.close);
      return {
        symbol: String(args.symbol).toUpperCase(),
        resolution,
        stats: { first_close: closes[0], last_close: closes.at(-1), high: Math.max(...bars.map((b) => b.high)), low: Math.min(...bars.map((b) => b.low)), change_pct: +(((closes.at(-1) - closes[0]) / closes[0]) * 100).toFixed(2) },
        columns: ['time', 'open', 'high', 'low', 'close', 'volume'],
        bars: bars.map((b) => [new Date(b.openTime).toISOString(), b.open, b.high, b.low, b.close, b.volume]),
      };
    }
    case 'run_backtest':
      return summarizeForModel(await runBacktest(args), env.RESULT_PAGE_URL || 'https://claudejatin1.github.io/VelaChart/result/');
    case 'get_backtest_trades': {
      const r = getResult(String(args.result_id));
      if (!r) throw new Error('unknown result_id (results are kept in memory and are lost when the server restarts; run the backtest again)');
      const offset = Number(args.offset) || 0;
      const limit = Math.min(500, Number(args.limit) || 200);
      return { result_id: r.id, total: r.trades.length, offset, trades: r.trades.slice(offset, offset + limit) };
    }
    default:
      throw Object.assign(new Error(`unknown tool ${name}`), { rpc: -32602 });
  }
}

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function dispatch(msg, env) {
  const { id, method, params = {} } = msg || {};
  if (method === 'initialize') {
    const v = PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0];
    return rpcResult(id, {
      protocolVersion: v,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'chartbe-backtest', version: '1.0.0' },
      instructions: 'Backtest Pine Script strategies on Delta Exchange India perpetual futures.',
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') return rpcResult(id, { tools: TOOLS });
  if (method === 'tools/call') {
    try {
      const out = await callTool(params.name, params.arguments || {}, env);
      return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: Array.isArray(out) ? { items: out } : out });
    } catch (e) {
      if (e.rpc) return rpcError(id, e.rpc, e.message);
      return rpcResult(id, { content: [{ type: 'text', text: `Error: ${e?.message ?? e}` }], isError: true });
    }
  }
  if (id === undefined) return null; // notification (e.g. notifications/initialized)
  return rpcError(id, -32601, `method not found: ${method}`);
}

/** Handle an HTTP request to /mcp. Returns a Response. */
export async function handleMcp(request, env, extraHeaders = {}) {
  const json = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extraHeaders } });
  if (env.MCP_TOKEN && request.headers.get('authorization') !== `Bearer ${env.MCP_TOKEN}`) return json(401, { error: 'unauthorized' });
  if (request.method === 'GET') return new Response('MCP endpoint: POST JSON-RPC here', { status: 405, headers: { allow: 'POST', ...extraHeaders } });
  if (request.method === 'DELETE') return json(200, {});
  if (request.method !== 'POST') return json(405, { error: 'method not allowed' });
  let body;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return json(400, rpcError(null, -32700, 'parse error'));
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => dispatch(m, env)))).filter(Boolean);
    return out.length ? json(200, out) : json(202, null);
  }
  const out = await dispatch(body, env);
  return out ? json(200, out) : json(202, null);
}
