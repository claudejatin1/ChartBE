# ChartBE

Small CORS proxy that lets [VelaChart](https://claudejatin1.github.io/VelaChart/) read exchange market data from the browser. Deployed on Render at https://chartbe.onrender.com.

| Method | Path | Upstream |
|---|---|---|
| GET | `/exchange/exchangeInfo` | `https://futuresbe.zebpay.com/exchange/exchangeInfo` |
| POST | `/market/klines` (JSON `{pair, interval, endTime, limit}`) | `https://futuresbe.zebpay.com/market/klines` |
| GET | `/delta/v2/{assets,products,tickers,history/candles,l2orderbook,trades}` | `https://api.india.delta.exchange/v2/...` |
| GET | `/deltacdn/v2/...` (same paths) | `https://cdn.india.deltaex.org/v2/...` |
| GET | `/health` | — |

VelaChart currently uses the Delta routes; ZebPay blocks Render's IP (403).

Paths mirror ZebPay's, so VelaChart only needs its base URL swapped: open
`https://claudejatin1.github.io/VelaChart/?api=<chartbe-url>` or build VelaChart with `VITE_ZEBPAY_BASE_URL=<chartbe-url>`.

No dependencies. One handler (`src/handler.js`) runs on Cloudflare Workers, Deno, Bun or Node 18+.

## Configuration (env vars)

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
