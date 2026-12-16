// Portable fetch handler: works in Cloudflare Workers, Deno, Bun and Node 18+.
// Proxies a small allowlist of ZebPay futures endpoints and adds CORS headers.

const UPSTREAM = 'https://futuresbe.zebpay.com';

/** Only these upstream routes are proxied (method + path). */
const ROUTES = {
  'GET /exchange/exchangeInfo': true,
  'POST /market/klines': true,
};

const DEFAULT_ORIGINS = ['https://claudejatin1.github.io', 'http://localhost:5173', 'http://127.0.0.1:5173'];

function allowedOrigins(env) {
  const raw = env?.ALLOWED_ORIGINS;
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const h = {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, accept',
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

export async function handle(request, env = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (url.pathname === '/' || url.pathname === '/health') return json(200, { ok: true, upstream: UPSTREAM }, cors);

  const key = `${request.method} ${url.pathname}`;
  if (!ROUTES[key]) return json(404, { error: `not proxied: ${key}` }, cors);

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
    upstream = await fetch(UPSTREAM + url.pathname + url.search, { method: request.method, headers, body });
  } catch (e) {
    return json(502, { error: `upstream fetch failed: ${e?.message ?? e}` }, cors);
  }
  const text = await upstream.text();
  const ct = upstream.headers.get('content-type') || 'application/json';
  const cache = key.startsWith('GET') && upstream.ok ? { 'cache-control': 'public, max-age=300' } : {};
  return new Response(text, { status: upstream.status, headers: { 'content-type': ct, ...cache, ...cors } });
}
