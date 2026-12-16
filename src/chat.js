// AI backtest chat: forwards the conversation to Claude, which runs backtests through
// ChartBE's own MCP server (/mcp) via the Messages API MCP connector.
import Anthropic from '@anthropic-ai/sdk';
import { getResult } from './backtest.js';

const MODEL = 'claude-opus-5-5';
const BETAS = ['mcp-client-2025-11-20', 'server-side-fallback-2026-07-01'];
const MAX_BODY = 600_000;
const MAX_CONTINUATIONS = 4;

const SYSTEM = `You are the backtesting assistant inside VelaChart, a charting app for Delta Exchange India perpetual futures (BTCUSD, ETHUSD, ...).

The user shares trading scripts (usually Pine Script, sometimes plain-language rules) and asks how they would have performed. Use the chartbe MCP tools:
- run_backtest runs a Pine Script v4/v5/v6 strategy on real Delta candles. Always call it rather than estimating results yourself.
- If the user's script is an indicator, or rules in words, write an equivalent Pine strategy() (keep their logic and inputs; state the entry/exit rules you chose) and backtest that.
- Unless the user says otherwise, use BTCUSD, 1h bars, the last 90 days, initial_capital=10000, 100% of equity per trade, and commission 0.05% per side, and say which defaults you used.
- If a run fails, read the error, fix the script, and retry (at most 3 attempts) before asking the user.
- Use list_markets to check a symbol, get_candles to look at price action, and get_backtest_trades for deeper trade analysis.

After each backtest, reply with: what was tested (symbol, timeframe, date range, key settings), a short table of the headline numbers (net profit %, trades, win rate, profit factor, max drawdown %, Sharpe, buy & hold %), and two or three plain observations about strengths and weaknesses. The app shows a "View full results" button for every run automatically, so do not paste result URLs or ids. Be concise. Past performance does not guarantee future results; say so once if the user seems to be about to trade on it, not in every reply.`;

let client;
function anthropic(env) {
  if (!env.ANTHROPIC_API_KEY) throw Object.assign(new Error('ANTHROPIC_API_KEY is not set on the server'), { status: 503 });
  client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  return client;
}

function mcpServers(env) {
  const base = (env.PUBLIC_URL || 'https://chartbe.onrender.com').replace(/\/$/, '');
  const servers = [{ type: 'url', name: 'chartbe', url: env.MCP_SERVER_URL || `${base}/mcp`, ...(env.MCP_TOKEN ? { authorization_token: env.MCP_TOKEN } : {}) }];
  if (env.EXTRA_MCP_SERVERS) {
    // JSON array of {name, url, authorization_token?} for any other MCP servers Claude should use.
    for (const s of JSON.parse(env.EXTRA_MCP_SERVERS)) servers.push({ type: 'url', ...s });
  }
  return servers;
}

/** Backtest result ids that this turn's MCP tool results mention. */
function resultIds(content) {
  const ids = [];
  for (const b of content) {
    if (b.type !== 'mcp_tool_result') continue;
    const parts = Array.isArray(b.content) ? b.content : [{ type: 'text', text: String(b.content ?? '') }];
    for (const p of parts) {
      if (p.type !== 'text') continue;
      try {
        const id = JSON.parse(p.text)?.result_id;
        if (id && !ids.includes(id)) ids.push(id);
      } catch {}
    }
  }
  return ids;
}

/**
 * POST /ai/chat  { messages: MessageParam[] }  →  { content, stop_reason, results }
 * The browser keeps the conversation and sends it back whole each turn (content blocks unchanged).
 */
export async function chat(body, env) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || !messages.length || messages.at(-1).role !== 'user') {
    throw Object.assign(new Error('messages must be a non-empty array ending with a user message'), { status: 400 });
  }
  const servers = mcpServers(env);
  const params = {
    model: env.ANTHROPIC_MODEL || MODEL,
    max_tokens: 32000,
    betas: BETAS,
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    output_config: { effort: env.ANTHROPIC_EFFORT || 'high' },
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    mcp_servers: servers,
    tools: servers.map((s) => ({ type: 'mcp_toolset', mcp_server_name: s.name })),
    messages: [...messages],
  };

  // MCP tools run server-side at Anthropic; a long turn can pause and must be resumed.
  const content = [];
  let response;
  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    response = await anthropic(env).beta.messages.stream(params).finalMessage();
    content.push(...response.content);
    if (response.stop_reason !== 'pause_turn') break;
    params.messages = [...messages, { role: 'assistant', content }];
  }

  const results = resultIds(content).map(getResult).filter(Boolean);
  return {
    content,
    stop_reason: response.stop_reason,
    stop_details: response.stop_details ?? null,
    model: response.model,
    results,
  };
}

export { MAX_BODY };
