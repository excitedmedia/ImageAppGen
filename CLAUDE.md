# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A web app where the user uploads two images and gets one generated image back. The browser POSTs both images to `/api/generate`. The handler forwards them as `multipart/form-data` (binary fields `image1`, `image2`, nothing else) to an n8n webhook and returns the generated image. There is no prompt or settings input, and the n8n workflow expects none. There is no mock or fake result path: every Generate makes a real call to n8n, which takes about 30 s.

It runs in production on **Vercel** (static `dist/` + the Vercel Function `api/generate.ts`) and locally on Express. **Both run the same handler** (`handleGenerate` in `api/generate.ts`). Express only wraps it, so localhost behaviour matches production.

## Commands

```bash
npm run dev        # Vite (http://localhost:5173) + API server on 127.0.0.1:3001 (node --watch), via concurrently
npm run build      # typecheck, then vite build → dist/   (also Vercel's build command)
npm start          # API server that also serves dist/ at http://localhost:3001 (run build first)
npm run typecheck  # tsc on tsconfig.json (src/), tsconfig.server.json (server/ + api/ + vite.config.ts), api/tsconfig.json
npm run lint       # eslint (flat config; browser rules for src/, node rules for server/ and api/)
```

There is no test suite. To verify the backend, use curl against the running server:
`curl -F image1=@a.jpg -F image2=@b.png http://127.0.0.1:3001/api/generate -o out.png`
To test failure modes without calling n8n, point `N8N_WEBHOOK_URL` at a local mock in the shell (shell vars win over `.env`; plain `http` is allowed for localhost only).

## Environment quirks

- **Node must run with `--use-system-ca`.** Something on this Windows machine (an antivirus or proxy) intercepts TLS, so Node's built-in CA store fails with `SELF_SIGNED_CERT_IN_CHAIN`. The npm scripts already pass the flag. Any new script that makes HTTPS calls needs it too. Never work around it with `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- The local server runs TypeScript directly via `node --import tsx`; server-side imports use explicit `.ts` extensions.
- **`api/generate.ts` must stay self-contained (no local imports).** Vercel compiles each `api/` file on its own, and it is unclear how it resolves `.ts` import extensions. Code is shared the other way: `server/` imports from `api/generate.ts`.
- Stack: Vite 8, React 19, Tailwind v4 via `@tailwindcss/vite`. There is no `tailwind.config`; theme tokens (`line`, `tile`, `muted`, `accent`) live in `@theme` in `src/index.css`.

## Configuration and secrets

- Locally, `.env` holds `N8N_WEBHOOK_URL` and optional settings, and git ignores it. On Vercel, set them in Project → Settings → Environment Variables, then redeploy. `.env.example` documents every variable using placeholders only. Never put the real webhook URL in `.env.example`, the source code, or anything with a `VITE_` prefix (Vite would inline it into the client bundle).
- `readN8nConfig` (in `api/generate.ts`) validates the webhook URL and the optional `N8N_AUTH_HEADER_NAME`/`N8N_AUTH_HEADER_VALUE` pair (sent to n8n, for Header Auth on the Webhook node). It warns about `/webhook-test/` URLs. Locally, `server/config.ts` **exits at startup** on bad config. On Vercel the function returns 500 and logs stage `config` instead.
- `HOST`, `PORT`, `RATE_LIMIT_*` and `TRUST_PROXY` are local-server only. `TRUST_PROXY` turns on HSTS and `upgrade-insecure-requests`; keep it off on plain-HTTP localhost, or the page breaks.

## Architecture

### Handler (`api/generate.ts`)
Order: method check → config → origin check → bounded body read → multipart parse → magic-byte validation → forward to n8n → interpret result → stream it back.

- **Vercel limits drive the design.** Request bodies over 4.5 MB are rejected by Vercel before the function runs, so `MAX_REQUEST_BYTES` mirrors that locally and the client shrinks uploads to fit (below). Responses over 4.5 MB fail too, *unless streamed*, so the result is always returned as a `ReadableStream` (never with a buffered body).
- **`maxDuration` must stay ≤ 60** in `vercel.json`. The project is on Hobby without fluid compute, where anything higher **fails the whole build**. Vercel then silently keeps serving the previous deployment; that is what caused the production 404 on `/api/generate`. If a deploy seems to have no effect, check `GET /api/health`: its `commit` field shows which build is live.
- `checkOrigin` rejects cross-site `Sec-Fetch-Site` and any `Origin` whose host differs from `Host`. `X-Forwarded-Host` is trusted only on Vercel (the edge sets it) or locally when `TRUST_PROXY` is on. The Vite dev proxy must **not** use `changeOrigin`. No CORS headers are ever sent.
- Uploads must be exactly `image1` and `image2`. Types are checked from the real bytes (`detectImageType`), and files are forwarded under sanitized names. The n8n fetch uses `redirect: 'error'`, a 50 s timeout, and aborts when the client disconnects (`request.signal`).
- n8n may answer with raw image bytes (any `Content-Type`; the response type is set from the detected bytes) or JSON containing an `https` image URL or base64 (`findImageInJson`). An image URL is downloaded server-side, so the client and CSP stay `self`-only.
- **Logging:** every event is one `[generate] {json}` line with a request id (`rid`) and a `stage` (`config`, `origin`, `body`, `parse`, `validate`, `upstream_send`, `upstream_status`, `upstream_json`, `result_fetch`, `result_type`, `done`). Failed upstream calls include a `hint` (e.g. 404 means the workflow is inactive or it's a test URL; "Workflow was started" means the Webhook node responds too early). Logs mask the webhook id, redact secret-looking values, and never include the auth header. The client gets `{ error, requestId }`, and `X-Request-Id` matches `rid`, so an error the user reports can be traced to a log line.

### Local server (`server/index.ts`)
helmet (strict CSP) → rate limiter → in-flight lock (one generation per IP) → `webRoute` adapter that turns the Express request into a Web `Request`, calls `handleGenerate`, and pipes the `Response` back. `/api/health` goes through the same adapter.

On Vercel the `POST` export applies its own in-memory limiter: 20 per 15 min per IP plus one in flight, keyed on `x-real-ip`. It's per instance, so it's best-effort; use a Vercel Firewall rule for a hard limit. `handleGenerate` itself never rate-limits, so local requests aren't counted twice.

### Health (`api/health.ts`)
`GET /api/health` returns `{ configured, webhookHost, problem, authHeader, runtime, env, commit, region }` and never calls n8n. It returns 503 when the webhook URL is missing or invalid. It has its own copy of the URL checks (self-contained rule): keep it in sync with `readN8nConfig`.

### Security headers
Express sets them with helmet. Vercel sets them from `vercel.json` `headers`. **Keep the two CSPs identical.** They allow Google Fonts (loaded in `index.html`), `blob:`/`data:` images, and `connect-src 'self'` only.

### Client (`src/`)
- `lib/prepareUpload.ts` (`fitForUpload`): if the two files together exceed 4 MB, it re-encodes the large ones in a canvas (WebP when the browser can encode it and the source may have alpha, otherwise JPEG on white), stepping quality down and then size, until they fit. Files that already fit are sent untouched. The UI still accepts up to 10 MB per file (`lib/validateImage.ts`).
- `lib/generateImage.ts` calls `fitForUpload`, builds the `FormData`, POSTs without setting Content-Type, and uses a 65 s timeout. It maps failures to `GenerationError` messages, including Vercel's own plain-text errors (`FUNCTION_PAYLOAD_TOO_LARGE`, `FUNCTION_INVOCATION_TIMEOUT`, 404), and appends `(ref <requestId>)`.
- **Timeouts are chained:** n8n fetch 50 s < Vercel `maxDuration` 60 s < client 65 s < Vite proxy 75 s < local `server.requestTimeout` 80 s. Change them together, keeping that order.
- `hooks/useImageSlot.ts` manages one upload slot: validation, preview object URL. `hooks/useGeneration.ts` manages the `idle | loading | success | error` lifecycle plus the result object URL and mime type. **Both hooks own their object URLs.** They keep them in a ref, call `revokeObjectURL` on every replace/clear/reset, and on unmount. Keep that invariant whenever you touch them.
- On error the uploaded files are kept. The download filename extension comes from `lib/mimeToExt.ts` (`generated-image.<ext>`).

### Design
The UI copies the *style* of a minimal monochrome e-commerce listing page (`Screenshot 2026-12-11 222136.png`): white background, 1px gray borders, square corners, uppercase tracked small labels, a black block primary button, pill chips, and product-tile-style cards. The wordmark is the original name "Compose Studio". Don't reproduce the reference site's brand.
