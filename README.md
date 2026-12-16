# ChartBE

Small CORS proxy that lets [VelaChart](https://claudejatin1.github.io/VelaChart/) read exchange market data from the browser. Deployed on Render at https://chartbe.onrender.com.

| Method | Path | Upstream |
|---|---|---|
| GET | `/exchange/exchangeInfo` | `https://futuresbe.zebpay.com/exchange/exchangeInfo` |
| POST | `/market/klines` (JSON `{pair, interval, endTime, limit}`) | `https://futuresbe.zebpay.com/market/klines` |
| GET | `/delta/v2/{assets,products,tickers,history/candles}` | `https://api.india.delta.exchange/v2/...` |
| GET | `/deltacdn/v2/...` (same paths) | `https://cdn.india.deltaex.org/v2/...` |
| GET | `/health` | — |
| POST | `/mcp` | Backtest MCP server (see below) |
| POST | `/ai/chat` | AI backtest chat (Claude + the MCP server) |
| GET | `/backtests/{id}` | A stored backtest result (in memory) |

VelaChart currently uses the Delta routes; ZebPay blocks Render's IP (403).

Paths mirror ZebPay's, so VelaChart only needs its base URL swapped: open
`https://claudejatin1.github.io/VelaChart/?api=<chartbe-url>` or build VelaChart with `VITE_ZEBPAY_BASE_URL=<chartbe-url>`.

The proxy routes have no dependencies. One handler (`src/handler.js`) runs on Cloudflare Workers, Deno, Bun or Node 18+.

## AI backtesting

VelaChart's `/backtest` page posts the chat to `POST /ai/chat` (`{messages}` → `{content, stop_reason, results}`).
ChartBE forwards it to Claude (`claude-opus-5-5`) with the Messages API MCP connector pointed at its own `/mcp`
endpoint, so Claude runs the tools there from Anthropic's servers:

| MCP tool | What it does |
|---|---|
| `list_markets` | Delta India perpetual symbols |
| `get_candles` | Recent OHLCV bars + range stats |
| `run_backtest` | Runs a Pine Script v4/v5/v6 `strategy()` on Delta candles with PineTS (TradingView-style broker emulation) and stores the report |
| `get_backtest_trades` | Full trade list of a stored result |

Backtests run in a child process (60 s timeout, 384 MB heap). Results live in memory (last 200) and are
also returned to the browser, which keeps its own copy for the `/result` page.
`/mcp` is a stateless Streamable HTTP MCP server, so other MCP clients (Claude Desktop, Claude Code) can use it too:
`claude mcp add --transport http chartbe https://chartbe.onrender.com/mcp --header "Authorization: Bearer $MCP_TOKEN"`.

`vendor/pinets.mjs` is PineTS (AGPL-3.0, see `vendor/PINETS-LICENSE`) bundled from VelaChart's vendored source by `scripts/build-pinets.mjs`.

## Configuration (env vars)

- `ANTHROPIC_API_KEY` — required for `/ai/chat`. Set it in the Render dashboard.
- `PUBLIC_URL` — this service's public URL; Claude reaches `${PUBLIC_URL}/mcp`. Default `https://chartbe.onrender.com`.
- `MCP_TOKEN` — if set, `/mcp` requires `Authorization: Bearer <token>` (the chat passes it to Claude automatically).
- `CHAT_ACCESS_KEY` — if set, `/ai/chat` requires header `x-chat-key` (VelaChart asks for it once). Recommended, since the page is public.
- `CHAT_RATE_LIMIT` — chat requests per hour per IP (default 30).
- `RESULT_PAGE_URL` — link returned with each backtest (default the VelaChart `/result/` page).
- `EXTRA_MCP_SERVERS` — optional JSON array of more MCP servers for Claude: `[{"name":"x","url":"https://...","authorization_token":"..."}]`.
- `ANTHROPIC_MODEL`, `ANTHROPIC_EFFORT` — overrides (default `claude-opus-5-5`, `high`).
- `DELTA_API_BASE` — Delta API base override (local testing through another proxy).

- `ALLOWED_ORIGINS` — comma-separated CORS origins. Default: `https://claudejatin1.github.io`, `http://localhost:5173`, `http://127.0.0.1:5173`.
- `UPSTREAM_HEADERS` — optional JSON object of extra headers sent to ZebPay.
- `PORT` — Node server port (default 8787).

## Run locally

```sh
npm start          # node server.js on :8787
curl localhost:8787/health
```

## Deploy

**Cloudflare Workers (recommended, free):** add repo secrets `CLOUDFLARE_API_TOKEN` (template "Edit Cloudflare Workers") and `CLOUDFLARE_ACCOUNT_ID`. Every push to `main` deploys via `.github/workflows/deploy-worker.yml` to `https://chartbe.<your-subdomain>.workers.dev`. Or run `npx wrangler deploy` locally.

**Render (free web service):** New → Blueprint → pick this repo; `render.yaml` sets it up.

**Anything with Docker:** `docker build -t chartbe . && docker run -p 8787:8787 chartbe`.

## Note on ZebPay blocking

ZebPay sits behind Cloudflare, which may refuse requests from some datacenter IPs (a 403 HTML page). The proxy passes that status straight through, so `/exchange/exchangeInfo` returning 403 means the host's IP is blocked, not a proxy bug. Try a different host/region if that happens.
