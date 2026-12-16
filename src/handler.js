// Portable fetch handler: works in Cloudflare Workers, Deno, Bun and Node 18+.
// Proxies a small allowlist of ZebPay futures endpoints and adds CORS headers.

const UPSTREAM = 'https://futuresbe.zebpay.com';

/** Only these upstream routes are proxied (method + path) → upstream base. */
const ROUTES = {
  'GET /exchange/exchangeInfo': UPSTREAM,
  'POST /market/klines': UPSTREAM,
};

/** Delta Exchange India public market data, under a /delta prefix (GET only). */
const DELTA_API = 'https://api.india.delta.exchange';
const DELTA_CDN = 'https://cdn.india.deltaex.org';
const DELTA_PATHS = ['/v2/assets', '/v2/products', '/v2/tickers', '/v2/history/candles'];

function resolve(method, pathname) {
  const key = `${method} ${pathname}`;
  if (ROUTES[key]) return { base: ROUTES[key], path: pathname };
  if (method !== 'GET') return null;
  for (const [prefix, base] of [['/delta', DELTA_API], ['/deltacdn', DELTA_CDN]]) {
    if (!pathname.startsWith(prefix + '/')) continue;
    const path = pathname.slice(prefix.length);
    if (DELTA_PATHS.some((p) => path === p || path.startsWith(p + '/'))) return { base, path };
  }
  return null;
}

const DEFAULT_ORIGINS = ['https://claudejatin1.github.io', 'http://localhost:5173', 'http://127.0.0.1:5173'];

function allowedOrigins(env) {
  const raw = env?.ALLOWED_ORIGINS;
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const h = {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, accept, authorization, x-chat-key, mcp-protocol-version, mcp-session-id',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
  if (origin && allowedOrigins(env).includes(origin)) h['access-control-allow-origin'] = origin;
  return h;
}

function json(status, body, extra) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extra },
  });
}

// Naive per-IP limiter for the AI chat (it spends the server's Anthropic credits).
const chatHits = new Map();
function rateLimited(request, env) {
  const limit = Number(env.CHAT_RATE_LIMIT) || 30; // requests per hour per IP
  const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  const now = Date.now();
  const hits = (chatHits.get(ip) || []).filter((t) => now - t < 3_600_000);
  if (hits.length >= limit) return true;
  hits.push(now);
  chatHits.set(ip, hits);
  return false;
}

/** AI backtest routes (Node only: they use child processes and the Anthropic SDK). */
async function handleAi(request, env, url, cors) {
  if (url.pathname === '/mcp') {
    const { handleMcp } = await import('./mcp.js');
    return handleMcp(request, env, cors);
  }
  if (url.pathname === '/ai/chat' && request.method === 'POST') {
    if (env.CHAT_ACCESS_KEY && request.headers.get('x-chat-key') !== env.CHAT_ACCESS_KEY) {
      return json(401, { error: 'chat access key required', code: 'access_key' }, cors);
    }
    if (rateLimited(request, env)) return json(429, { error: 'too many chat requests from this address; try again later' }, cors);
    const { chat, MAX_BODY } = await import('./chat.js');
    const text = await request.text();
    if (text.length > MAX_BODY) return json(413, { error: 'conversation too long; start a new chat' }, cors);
    try {
      return json(200, await chat(JSON.parse(text), env), cors);
    } catch (e) {
      const status = e?.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      console.error('[ai/chat]', status, e?.message ?? e);
      return json(status === 401 ? 502 : status, { error: String(e?.message ?? e) }, cors);
    }
  }
  const m = /^\/backtests\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (m && request.method === 'GET') {
    const { getResult } = await import('./backtest.js');
    const r = getResult(m[1]);
    return r ? json(200, r, cors) : json(404, { error: 'result not found (the server may have restarted)' }, cors);
  }
  return null;
}

export async function handle(request, env = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (url.pathname === '/' || url.pathname === '/health') return json(200, { ok: true, upstream: UPSTREAM, ai: Boolean(env.ANTHROPIC_API_KEY) }, cors);
  if (url.pathname === '/mcp' || url.pathname.startsWith('/ai/') || url.pathname.startsWith('/backtests')) {
    const res = await handleAi(request, env, url, cors);
    if (res) return res;
  }

  const key = `${request.method} ${url.pathname}`;
  const route = resolve(request.method, url.pathname);
  if (!route) return json(404, { error: `not proxied: ${key}` }, cors);

  const headers = { accept: 'application/json' };
  let body;
  if (request.method === 'POST') {
    body = await request.text();
    if (body.length > 10_000) return json(413, { error: 'body too large' }, cors);
    headers['content-type'] = 'application/json';
  }
  // Optional extra upstream headers, as JSON, e.g. {"origin":"https://zebpay.com"}.
  if (env.UPSTREAM_HEADERS) Object.assign(headers, JSON.parse(env.UPSTREAM_HEADERS));

  let upstream;
  try {
    upstream = await fetch(route.base + route.path + url.search, { method: request.method, headers, body });
  } catch (e) {
    return json(502, { error: `upstream fetch failed: ${e?.message ?? e}` }, cors);
  }
  const text = await upstream.text();
  const ct = upstream.headers.get('content-type') || 'application/json';
  const cache = key.startsWith('GET') && upstream.ok && !url.pathname.includes('candles') && !url.pathname.includes('tickers')
    ? { 'cache-control': 'public, max-age=300' }
    : {};
  return new Response(text, { status: upstream.status, headers: { 'content-type': ct, ...cache, ...cors } });
}
