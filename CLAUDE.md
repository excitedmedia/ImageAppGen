# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A web app where the user uploads two images and gets one generated image back. The browser sends both images to a local Express proxy (`POST /api/generate`). The proxy forwards them as `multipart/form-data` (fields `image1`, `image2`) to an n8n webhook, buffers the binary image n8n returns (capped at 25 MB), checks it, and sends it back. The page shows the result and offers a download. There is no mock or fake result path: every Generate makes a real call to n8n, which takes about 30 s.

## Commands

```bash
npm run dev        # Vite (http://localhost:5173) + API server on 127.0.0.1:3001 (node --watch), via concurrently
npm run build      # typecheck, then vite build → dist/
npm start          # API server that also serves dist/ at http://localhost:3001 (run build first)
npm run typecheck  # tsc on tsconfig.json (src/) AND tsconfig.server.json (server/ + vite.config.ts)
npm run lint       # eslint (flat config; browser rules for src/, node rules for server/)
```

There is no test suite. To verify the backend, use curl against the running server, for example:
`curl -F image1=@a.jpg -F image2=@b.png http://127.0.0.1:3001/api/generate -o out.png`

## Environment quirks

- **Node must run with `--use-system-ca`.** Something on this Windows machine (an antivirus or proxy) intercepts TLS, so Node's built-in CA store fails with `SELF_SIGNED_CERT_IN_CHAIN`. The npm scripts already pass the flag. Any new script that makes HTTPS calls needs it too. Never work around it with `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- The server runs TypeScript directly via `node --import tsx`; nothing is compiled. Server-side imports use explicit `.ts` extensions (`allowImportingTsExtensions` in `tsconfig.server.json`).
- Stack: Vite 8, React 19, Tailwind v4 via `@tailwindcss/vite`. There is no `tailwind.config`; theme tokens (`line`, `tile`, `muted`, `accent`) live in `@theme` in `src/index.css`.

## Configuration and secrets

- `.env` holds `N8N_WEBHOOK_URL` and optional settings, and git ignores it. `.env.example` documents every variable using placeholders only. Never put the real webhook URL in `.env.example`, the source code, or anything with a `VITE_` prefix (Vite would inline it into the client bundle).
- `server/config.ts` loads `.env` with `process.loadEnvFile`, checks every setting, and **exits at startup** if something is wrong: missing or non-https webhook URL (plain `http` is allowed only for `localhost`/`127.0.0.1`/`::1`, e.g. a local n8n), a half-configured auth header, out-of-range numbers. Variables already set in the shell win over `.env`.
- Optional `N8N_AUTH_HEADER_NAME`/`N8N_AUTH_HEADER_VALUE`: the proxy sends this header to n8n, to pair with Header Auth on the n8n Webhook node.
- `HOST` defaults to `127.0.0.1`. `TRUST_PROXY` (a hop count) turns on HSTS and `upgrade-insecure-requests`. Keep both off on plain-HTTP localhost, or the page breaks.

## Architecture

### Server (`server/index.ts`): request pipeline order matters
For `/api/generate` the middleware runs in this order: helmet (strict CSP) → `sameOriginOnly` → rate limiter → in-flight lock (one generation per IP at a time) → multer → handler.

- `sameOriginOnly` rejects cross-site `Sec-Fetch-Site` values and any `Origin` whose host matches neither `Host` nor `X-Forwarded-Host`. The Vite dev proxy does **not** use `changeOrigin` (see `vite.config.ts`), so `Host` stays `localhost:5173` and matches the browser's `Origin`. The comment in `sameOriginOnly` that says Vite uses `changeOrigin` is out of date. The server never sends CORS headers.
- Multer stores files in memory, allows only fields `image1`/`image2`, max 10 MB each, and accepts no text fields. Its `fileFilter` rejects files by their declared MIME type first. The handler then checks the real bytes.
- **Limits are duplicated between client and server.** The allowed types and the 10 MB limit exist in both `src/lib/validateImage.ts` and `server/index.ts`. Change them together.
- **Timeouts are chained:** client `AbortController` 120 s → Vite proxy 130 s (`vite.config.ts`) → upstream fetch 120 s and `server.requestTimeout` 135 s (`server/index.ts`). Raising the n8n timeout means raising all of them, outer layers longer than inner ones.
- `server/imageType.ts` detects JPEG/PNG/WebP from the actual file bytes ("magic bytes"). It checks both the uploads and n8n's response. The response's `Content-Type` is set from the detected type, not from n8n's header, because n8n may send `application/octet-stream`.
- Uploads are forwarded under sanitized filenames. Upstream fetch uses `redirect: 'error'`, a 120 s timeout, and aborts if the client disconnects.
- n8n error details are logged on the server only. The client gets generic JSON `{ error }` messages, and all API errors use that shape.
- The CSP allows Google Fonts (loaded in `index.html`), `blob:` images (for previews and the result), and `connect-src 'self'` only. If you add an external resource, update the helmet directives.

### Client (`src/`)
- `lib/generateImage.ts` builds the `FormData`, POSTs to `/api/generate` without setting Content-Type, and uses a 120 s `AbortController` timeout. It turns failures into `GenerationError` with user-facing messages: timeout vs. network vs. server `{error}`.
- `hooks/useImageSlot.ts` manages one upload slot: validation, preview object URL. `hooks/useGeneration.ts` manages the `idle | loading | success | error` lifecycle plus the result object URL and mime type. **Both hooks own their object URLs.** They keep them in a ref, call `revokeObjectURL` on every replace/clear/reset, and on unmount. Keep that invariant whenever you touch them.
- On error the uploaded files are kept. `App.tsx` wires two slots and the generation hook into presentational components.
- The download filename extension comes from `lib/mimeToExt.ts` (`generated-image.<ext>`).

### Design
The UI copies the *style* of a minimal monochrome e-commerce listing page (`Screenshot 2026-12-11 222136.png`): white background, 1px gray borders, square corners, uppercase tracked small labels, a black block primary button, pill chips, and product-tile-style cards. The wordmark is the original name "Compose Studio". Don't reproduce the reference site's brand.
