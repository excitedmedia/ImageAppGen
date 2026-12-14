/**
 * POST /api/generate — the one generation endpoint, used in production and locally.
 *
 * On Vercel this file is a Vercel Function (Web-standard `POST(request)` export).
 * Locally, server/index.ts wraps `handleGenerate` in Express, so localhost runs the same code.
 *
 * Self-contained on purpose (no local imports): Vercel compiles each api/ file on its own.
 *
 * Flow: origin check → bounded body read (Vercel caps requests at 4.5 MB) → multipart parse
 * → magic-byte validation → forward image1/image2 to n8n → accept a binary image, or JSON
 * carrying an image URL / base64 → stream the verified image back (streamed responses are
 * exempt from Vercel's 4.5 MB response cap).
 */

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

/** Vercel rejects request bodies over 4.5 MB before the function runs; mirror that locally. */
export const MAX_REQUEST_BYTES = 4_500_000;
/**
 * n8n usually answers in ~30 s. Vercel Hobby (without fluid compute) kills functions at 60 s
 * (vercel.json maxDuration), so give up on n8n at 50 s and still answer with a clear 504.
 */
export const UPSTREAM_TIMEOUT_MS = 50_000;
const MAX_RESULT_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BYTES = 40 * 1024 * 1024; // base64 inflates ~4/3
const EXT: Record<ImageMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// ---------------------------------------------------------------------------
// Configuration (never exits: a serverless function must answer, not crash)
// ---------------------------------------------------------------------------

export interface N8nConfig {
  webhookUrl: string;
  authHeader: { name: string; value: string } | null;
}

export type ConfigResult = { ok: true; config: N8nConfig; warnings: string[] } | { ok: false; error: string };

export function readN8nConfig(env: Record<string, string | undefined> = process.env): ConfigResult {
  const raw = env.N8N_WEBHOOK_URL?.trim();
  if (!raw) return { ok: false, error: 'N8N_WEBHOOK_URL is not set.' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'N8N_WEBHOOK_URL is not a valid URL.' };
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) {
    return { ok: false, error: 'N8N_WEBHOOK_URL must use https://.' };
  }
  const warnings: string[] = [];
  if (url.pathname.includes('/webhook-test/')) {
    warnings.push(
      'N8N_WEBHOOK_URL is an n8n TEST URL (/webhook-test/). It only answers while "Listen for test event" is running in the editor. Use the Production URL (/webhook/) and activate the workflow.',
    );
  }

  const name = env.N8N_AUTH_HEADER_NAME?.trim();
  const value = env.N8N_AUTH_HEADER_VALUE?.trim();
  let authHeader: N8nConfig['authHeader'] = null;
  if (name || value) {
    if (!name || !value) return { ok: false, error: 'Set both N8N_AUTH_HEADER_NAME and N8N_AUTH_HEADER_VALUE, or neither.' };
    if (!/^[A-Za-z0-9-]+$/.test(name)) return { ok: false, error: 'N8N_AUTH_HEADER_NAME contains invalid characters.' };
    if (value.length < 16) return { ok: false, error: 'N8N_AUTH_HEADER_VALUE should be at least 16 characters.' };
    authHeader = { name, value };
  }
  return { ok: true, config: { webhookUrl: url.toString(), authHeader }, warnings };
}

/** Host + path with the last path segment (the webhook id) masked; never the query string. */
export function describeWebhook(webhookUrl: string): string {
  try {
    const u = new URL(webhookUrl);
    const parts = u.pathname.split('/');
    const last = parts.pop() ?? '';
    parts.push(last.length > 6 ? `${last.slice(0, 4)}…` : '…');
    return `${u.protocol}//${u.host}${parts.join('/')}`;
  } catch {
    return '(invalid url)';
  }
}

// ---------------------------------------------------------------------------
// Logging: one JSON line per event, tagged with a request id and a pipeline stage
// ---------------------------------------------------------------------------

type Stage =
  | 'config'
  | 'ratelimit'
  | 'method'
  | 'origin'
  | 'body'
  | 'parse'
  | 'validate'
  | 'upstream_send'
  | 'upstream_status'
  | 'upstream_body'
  | 'upstream_json'
  | 'result_fetch'
  | 'result_type'
  | 'done';

function sanitize(value: unknown, max = 500): string {
  const s = typeof value === 'string' ? value : value instanceof Error ? `${value.name}: ${value.message}` : JSON.stringify(value);
  // Strip control chars (log injection) and anything shaped like a bearer token / secret query param.
  return (s ?? '')
    // eslint-disable-next-line no-control-regex -- stripping control chars is the point
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/(authorization|x-webhook-secret|token|secret|apikey|api_key|key)(["'=:\s]+)[^\s"'&,}]+/gi, '$1$2[redacted]')
    .slice(0, max);
}

function makeLogger(rid: string) {
  const started = Date.now();
  const emit = (level: 'info' | 'warn' | 'error', stage: Stage, msg: string, extra?: Record<string, unknown>) => {
    const line: Record<string, unknown> = { level, rid, stage, msg, ms: Date.now() - started };
    if (extra) for (const [k, v] of Object.entries(extra)) line[k] = typeof v === 'number' || typeof v === 'boolean' ? v : sanitize(v);
    (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[generate] ${JSON.stringify(line)}`);
  };
  return {
    info: (stage: Stage, msg: string, extra?: Record<string, unknown>) => emit('info', stage, msg, extra),
    warn: (stage: Stage, msg: string, extra?: Record<string, unknown>) => emit('warn', stage, msg, extra),
    error: (stage: Stage, msg: string, extra?: Record<string, unknown>) => emit('error', stage, msg, extra),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function detectImageType(buf: Uint8Array): ImageMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length >= 8 && png.every((b, i) => buf[i] === b)) return 'image/png';
  const ascii = (from: number, to: number) => String.fromCharCode(...buf.subarray(from, to));
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function jsonError(status: number, error: string, rid: string, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error, requestId: rid }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Request-Id': rid, ...extraHeaders },
  });
}

/** Reads a stream fully, but gives up (returns null) as soon as it exceeds `limit` bytes. */
async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Only same-origin browser requests may call the API. No CORS headers are ever sent. */
export function checkOrigin(get: (name: string) => string | null | undefined, trustForwardedHost: boolean): string | null {
  const fetchSite = get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return `sec-fetch-site=${fetchSite}`;
  const origin = get('origin');
  if (!origin) return null;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return 'unparseable origin';
  }
  const allowed = new Set([get('host'), trustForwardedHost ? get('x-forwarded-host') : null].filter(Boolean));
  return allowed.has(originHost) ? null : `origin host ${originHost} not in [${[...allowed].join(', ')}]`;
}

function decodeBase64Image(s: string): Uint8Array | null {
  const m = /^data:image\/[a-z+.-]+;base64,(.*)$/is.exec(s.trim());
  const b64 = (m ? m[1] : s).replace(/\s+/g, '');
  if (b64.length < 64 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) return null;
  try {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  } catch {
    return null;
  }
}

/**
 * Finds the image in an n8n JSON response. Accepts common shapes:
 * { url | imageUrl | image_url | image | output | data | b64_json | base64 }, nested one level
 * (e.g. { data: [{ url }] }), or an array of those.
 */
function findImageInJson(json: unknown, depth = 0): { url?: string; bytes?: Uint8Array } | null {
  if (depth > 3 || json == null) return null;
  if (typeof json === 'string') {
    if (/^https?:\/\//i.test(json.trim())) return { url: json.trim() };
    const bytes = decodeBase64Image(json);
    return bytes ? { bytes } : null;
  }
  if (Array.isArray(json)) {
    for (const item of json) {
      const found = findImageInJson(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof json === 'object') {
    const obj = json as Record<string, unknown>;
    const keys = ['url', 'imageUrl', 'image_url', 'image', 'b64_json', 'base64', 'output', 'result', 'data'];
    for (const k of keys) {
      if (k in obj) {
        const found = findImageInJson(obj[k], depth + 1);
        if (found) return found;
      }
    }
  }
  return null;
}

function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  const CHUNK = 256 * 1024;
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + CHUNK));
      offset += CHUNK;
    },
  });
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export interface HandleOptions {
  /** Trust X-Forwarded-Host for the origin check (true on Vercel, where the edge sets it). */
  trustForwardedHost?: boolean;
  env?: Record<string, string | undefined>;
}

export async function handleGenerate(request: Request, opts: HandleOptions = {}): Promise<Response> {
  const rid = crypto.randomUUID().slice(0, 8);
  const log = makeLogger(rid);

  if (request.method !== 'POST') {
    log.warn('method', 'rejected method', { method: request.method });
    return jsonError(405, 'Method not allowed.', rid, { Allow: 'POST' });
  }

  const cfg = readN8nConfig(opts.env ?? process.env);
  if (!cfg.ok) {
    log.error('config', cfg.error, { hint: 'Set the variable in Vercel → Project → Settings → Environment Variables (not VITE_-prefixed), then redeploy.' });
    return jsonError(500, 'The server is not configured. Please contact the site owner.', rid);
  }
  for (const w of cfg.warnings) log.warn('config', w);
  const { webhookUrl, authHeader } = cfg.config;

  const originProblem = checkOrigin((n) => request.headers.get(n), opts.trustForwardedHost ?? false);
  if (originProblem) {
    log.warn('origin', 'cross-origin request rejected', { detail: originProblem });
    return jsonError(403, 'Cross-origin requests are not allowed.', rid);
  }

  // --- body -----------------------------------------------------------------
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    log.warn('body', 'wrong content-type', { contentType });
    return jsonError(415, 'Send the images as multipart/form-data.', rid);
  }
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_REQUEST_BYTES) {
    log.warn('body', 'request too large (declared)', { bytes: declared, limit: MAX_REQUEST_BYTES });
    return jsonError(413, 'The images are too large to upload together (4.5 MB limit). Try smaller images.', rid);
  }
  let body: Uint8Array | null;
  try {
    body = await readLimited(request.body, MAX_REQUEST_BYTES);
  } catch (err) {
    log.warn('body', 'client stream failed', { err });
    return jsonError(400, 'The upload was interrupted. Please try again.', rid);
  }
  if (!body) {
    log.warn('body', 'request too large (streamed)', { limit: MAX_REQUEST_BYTES });
    return jsonError(413, 'The images are too large to upload together (4.5 MB limit). Try smaller images.', rid);
  }

  // --- parse ----------------------------------------------------------------
  let form: FormData;
  try {
    form = await new Response(body as BodyInit, { headers: { 'Content-Type': contentType } }).formData();
  } catch (err) {
    log.warn('parse', 'multipart parse failed', { err, bytes: body.byteLength });
    return jsonError(400, 'The upload could not be read. Please try again.', rid);
  }
  const keys = [...form.keys()];
  const unexpected = keys.filter((k) => k !== 'image1' && k !== 'image2');
  if (unexpected.length || keys.length !== 2) {
    log.warn('parse', 'unexpected form fields', { keys: keys.join(',') });
    return jsonError(400, 'Unexpected form data. Send exactly image1 and image2.', rid);
  }
  const f1 = form.get('image1');
  const f2 = form.get('image2');
  if (!(f1 instanceof File) || !(f2 instanceof File)) {
    log.warn('parse', 'image fields are not files');
    return jsonError(400, 'Both image1 and image2 are required.', rid);
  }

  // --- validate (real bytes, not declared MIME) ------------------------------
  const b1 = new Uint8Array(await f1.arrayBuffer());
  const b2 = new Uint8Array(await f2.arrayBuffer());
  const t1 = detectImageType(b1);
  const t2 = detectImageType(b2);
  if (!t1 || !t2) {
    log.warn('validate', 'invalid image bytes', { image1: t1 ?? 'invalid', image2: t2 ?? 'invalid' });
    return jsonError(400, 'One of the files is not a valid JPEG, PNG or WebP image.', rid);
  }
  log.info('validate', 'uploads ok', { image1: `${t1} ${b1.byteLength}B`, image2: `${t2} ${b2.byteLength}B` });

  // --- forward to n8n (binary multipart, field names image1/image2) ----------
  const upstreamForm = new FormData();
  upstreamForm.append('image1', new Blob([b1 as BlobPart], { type: t1 }), `image1.${EXT[t1]}`);
  upstreamForm.append('image2', new Blob([b2 as BlobPart], { type: t2 }), `image2.${EXT[t2]}`);
  const headers: Record<string, string> = {};
  if (authHeader) headers[authHeader.name] = authHeader.value;

  const signal = AbortSignal.any([AbortSignal.timeout(UPSTREAM_TIMEOUT_MS), request.signal]);
  const target = describeWebhook(webhookUrl);
  log.info('upstream_send', 'calling n8n', { target, auth: Boolean(authHeader) });

  let upstream: Response;
  try {
    upstream = await fetch(webhookUrl, { method: 'POST', body: upstreamForm, headers, redirect: 'error', signal });
  } catch (err) {
    if (request.signal.aborted) {
      log.info('upstream_send', 'client disconnected; upstream aborted');
      return jsonError(499, 'Request cancelled.', rid);
    }
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const isTimeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    log.error('upstream_send', isTimeout ? 'n8n timed out' : 'n8n unreachable', {
      target,
      err: `${e?.name}: ${e?.cause?.code ?? e?.cause?.message ?? e?.message}`,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    });
    return isTimeout
      ? jsonError(504, 'The image service timed out. Please try again.', rid)
      : jsonError(502, 'Could not reach the image service.', rid);
  }

  const upstreamType = (upstream.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    const hint =
      upstream.status === 404
        ? 'n8n has no active webhook at this URL: activate the workflow and use the Production URL (/webhook/, not /webhook-test/). Check the HTTP method is POST.'
        : upstream.status === 401 || upstream.status === 403
          ? 'n8n rejected the credentials: check N8N_AUTH_HEADER_NAME/VALUE match the Webhook node Header Auth.'
          : upstream.status >= 500
            ? 'The n8n workflow failed: open Executions in n8n for this time to see which node errored.'
            : undefined;
    log.error('upstream_status', `n8n returned ${upstream.status}`, { target, contentType: upstreamType, body: detail, hint });
    return jsonError(502, `The image service failed (status ${upstream.status}). Please try again.`, rid);
  }

  // --- read result -----------------------------------------------------------
  const isJson = upstreamType.includes('json');
  let raw: Uint8Array | null;
  try {
    raw = await readLimited(upstream.body, isJson ? MAX_JSON_BYTES : MAX_RESULT_BYTES);
  } catch (err) {
    log.error('upstream_body', 'reading n8n response failed', { err });
    return jsonError(502, 'The image service response was interrupted. Please try again.', rid);
  }
  if (!raw) {
    log.error('upstream_body', 'n8n response too large', { limit: isJson ? MAX_JSON_BYTES : MAX_RESULT_BYTES });
    return jsonError(502, 'The generated image is too large.', rid);
  }

  let bytes: Uint8Array = raw;
  let type = detectImageType(raw);

  if (!type) {
    // Not raw image bytes: try JSON carrying an image URL or base64.
    const text = new TextDecoder().decode(raw);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      log.error('result_type', 'n8n returned neither an image nor JSON', {
        contentType: upstreamType,
        bytes: raw.byteLength,
        preview: text.slice(0, 300),
        hint: 'Set the n8n Webhook node "Respond" to "Using Respond to Webhook Node" and respond with Binary File (or JSON with an image URL).',
      });
      return jsonError(502, 'The image service did not return a valid image. Please try again.', rid);
    }
    const found = findImageInJson(json);
    if (!found) {
      const shape = Array.isArray(json) ? 'array' : json && typeof json === 'object' ? `keys: ${Object.keys(json).slice(0, 15).join(',')}` : typeof json;
      log.error('upstream_json', 'n8n JSON has no image', {
        shape,
        preview: text.slice(0, 300),
        hint: '"Workflow was started" means the Webhook node responds immediately: set Respond to "Using Respond to Webhook Node" / "When Last Node Finishes".',
      });
      return jsonError(502, 'The image service did not return an image. Please try again.', rid);
    }
    if (found.bytes) {
      bytes = found.bytes;
    } else if (found.url) {
      const imageUrl = found.url;
      if (!imageUrl.startsWith('https://')) {
        log.error('result_fetch', 'image URL is not https', { host: (() => { try { return new URL(imageUrl).host; } catch { return '?'; } })() });
        return jsonError(502, 'The image service returned an unusable image link.', rid);
      }
      log.info('result_fetch', 'fetching image URL from n8n JSON', { host: new URL(imageUrl).host });
      try {
        const r = await fetch(imageUrl, { signal });
        if (!r.ok) {
          log.error('result_fetch', `image URL returned ${r.status}`, { host: new URL(imageUrl).host });
          return jsonError(502, 'The generated image could not be downloaded.', rid);
        }
        const got = await readLimited(r.body, MAX_RESULT_BYTES);
        if (!got) {
          log.error('result_fetch', 'image at URL too large', { limit: MAX_RESULT_BYTES });
          return jsonError(502, 'The generated image is too large.', rid);
        }
        bytes = got;
      } catch (err) {
        log.error('result_fetch', 'downloading image URL failed', { err, host: new URL(imageUrl).host });
        return jsonError(502, 'The generated image could not be downloaded.', rid);
      }
    }
    type = detectImageType(bytes);
    if (!type) {
      log.error('result_type', 'decoded result is not JPEG/PNG/WebP', { bytes: bytes.byteLength });
      return jsonError(502, 'The image service did not return a valid image. Please try again.', rid);
    }
  }

  log.info('done', 'returning image', { type, bytes: bytes.byteLength, upstreamContentType: upstreamType });
  // Streamed body: exempt from Vercel's 4.5 MB response limit. Content-Type comes from the real bytes.
  return new Response(streamBytes(bytes), {
    status: 200,
    headers: {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Request-Id': rid,
    },
  });
}

// ---------------------------------------------------------------------------
// Vercel entry point, with best-effort rate limiting
// ---------------------------------------------------------------------------

/**
 * Per-instance memory: Vercel may run several instances, so this is a floor, not a guarantee.
 * Use a Vercel Firewall rate-limit rule for a hard limit. Locally Express limits instead.
 */
const RATE_MAX = 20;
const RATE_WINDOW_MS = 15 * 60_000;
const hits = new Map<string, number[]>();
const inFlight = new Set<string>();

function clientIp(request: Request): string {
  return (
    request.headers.get('x-real-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

function overLimit(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < RATE_WINDOW_MS)) hits.delete(k);
  return false;
}

/** Vercel Function entry point. */
export async function POST(request: Request): Promise<Response> {
  const ip = clientIp(request);
  if (inFlight.has(ip) || overLimit(ip)) {
    const rid = crypto.randomUUID().slice(0, 8);
    const busy = inFlight.has(ip);
    makeLogger(rid).warn('ratelimit', busy ? 'generation already in flight for client' : 'rate limit exceeded', { max: RATE_MAX });
    return jsonError(
      429,
      busy ? 'A generation is already in progress. Please wait for it to finish.' : 'Too many requests. Please wait a few minutes and try again.',
      rid,
      { 'Retry-After': busy ? '30' : String(RATE_WINDOW_MS / 1000) },
    );
  }
  inFlight.add(ip);
  try {
    return await handleGenerate(request, { trustForwardedHost: true });
  } finally {
    inFlight.delete(ip);
  }
}
