import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { detectImageType, type ImageMime } from './imageType.ts';

const UPSTREAM_TIMEOUT_MS = 120_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES = new Set<string>(['image/jpeg', 'image/png', 'image/webp']);
const EXT: Record<ImageMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// Security headers + strict CSP for the served frontend.
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", 'https://fonts.googleapis.com'],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        'img-src': ["'self'", 'blob:', 'data:'],
        'connect-src': ["'self'"],
        'object-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        // Only force HTTPS when deployed behind a TLS-terminating proxy.
        'upgrade-insecure-requests': config.trustProxy ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    strictTransportSecurity: config.trustProxy ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  }),
);
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
});

// Only same-origin browser requests may call the API (no CORS headers are ever sent).
function sameOriginOnly(req: Request, res: Response, next: NextFunction) {
  const fetchSite = req.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
    return;
  }
  const origin = req.get('origin');
  if (origin) {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      res.status(403).json({ error: 'Invalid origin.' });
      return;
    }
    // In dev, Vite proxies with changeOrigin, so allow its forwarded host too.
    const allowed = new Set([req.get('host'), req.get('x-forwarded-host')].filter(Boolean));
    if (!allowed.has(originHost)) {
      res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
      return;
    }
  }
  next();
}

const generateLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  limit: config.rateLimitMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a few minutes and try again.' },
});

// Single in-flight generation per client IP to prevent request flooding.
const inFlight = new Set<string>();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 2, fields: 0, parts: 2 },
  fileFilter: (_req, file, cb) => {
    if (!['image1', 'image2'].includes(file.fieldname)) {
      cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
    } else if (!ALLOWED_UPLOAD_TYPES.has(file.mimetype)) {
      cb(new UserError('Only JPEG, PNG or WebP images are allowed.'));
    } else {
      cb(null, true);
    }
  },
});

class UserError extends Error {}

app.post(
  '/api/generate',
  sameOriginOnly,
  generateLimiter,
  (req, res, next) => {
    const key = req.ip ?? 'unknown';
    if (inFlight.has(key)) {
      res.status(429).json({ error: 'A generation is already in progress. Please wait for it to finish.' });
      return;
    }
    inFlight.add(key);
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        inFlight.delete(key);
      }
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  },
  upload.fields([
    { name: 'image1', maxCount: 1 },
    { name: 'image2', maxCount: 1 },
  ]),
  async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const image1 = files?.image1?.[0];
    const image2 = files?.image2?.[0];
    if (!image1 || !image2) {
      res.status(400).json({ error: 'Both image1 and image2 are required.' });
      return;
    }

    // Verify real file contents (magic bytes), never trust the client-declared MIME type.
    const type1 = detectImageType(image1.buffer);
    const type2 = detectImageType(image2.buffer);
    if (!type1 || !type2) {
      res.status(400).json({ error: 'One of the files is not a valid JPEG, PNG or WebP image.' });
      return;
    }

    // Send sanitized filenames upstream; user-supplied names are never forwarded.
    const form = new FormData();
    form.append('image1', new Blob([new Uint8Array(image1.buffer)], { type: type1 }), `image1.${EXT[type1]}`);
    form.append('image2', new Blob([new Uint8Array(image2.buffer)], { type: type2 }), `image2.${EXT[type2]}`);

    const headers: Record<string, string> = {};
    if (config.authHeader) headers[config.authHeader.name] = config.authHeader.value;

    // Abort upstream if the client disconnects or the timeout elapses.
    const clientAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) clientAbort.abort();
    });

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(config.webhookUrl, {
        method: 'POST',
        body: form,
        headers,
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(UPSTREAM_TIMEOUT_MS), clientAbort.signal]),
      });
    } catch (err) {
      if (clientAbort.signal.aborted) return;
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      log('upstream request failed', err instanceof Error ? `${err.name}: ${(err.cause as { code?: string })?.code ?? err.message}` : err);
      res
        .status(isTimeout ? 504 : 502)
        .json({ error: isTimeout ? 'The image service timed out.' : 'Could not reach the image service.' });
      return;
    }

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      log(`upstream status ${upstream.status}`, detail.slice(0, 500));
      // Internal n8n details are logged server-side only, never returned to the browser.
      res.status(502).json({ error: `The image service failed (status ${upstream.status}). Please try again.` });
      return;
    }

    const declaredLength = Number(upstream.headers.get('content-length') ?? 0);
    if (declaredLength > MAX_RESPONSE_BYTES) {
      await upstream.body?.cancel().catch(() => {});
      log('upstream response too large', declaredLength);
      res.status(502).json({ error: 'The generated image is too large.' });
      return;
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (buffer.length > MAX_RESPONSE_BYTES) {
      log('upstream response too large', buffer.length);
      res.status(502).json({ error: 'The generated image is too large.' });
      return;
    }

    // Only pass through verified image bytes; set Content-Type from the real contents.
    const resultType = detectImageType(buffer);
    if (!resultType) {
      log(
        `upstream returned non-image (${upstream.headers.get('content-type')})`,
        buffer.subarray(0, 300).toString('utf8'),
      );
      res.status(502).json({ error: 'The image service did not return a valid image. Please try again.' });
      return;
    }

    res.setHeader('Content-Type', resultType);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  },
);

app.all('/api/{*rest}', (_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

// Serve the built frontend.
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (existsSync(distDir)) {
  app.use(express.static(distDir, { index: 'index.html', dotfiles: 'deny' }));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
}

// Central error handler: never leak stack traces.
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const msg =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Each image must be 10 MB or smaller.'
        : err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_FIELD_COUNT' || err.code === 'LIMIT_PART_COUNT'
          ? 'Unexpected form data. Send only image1 and image2.'
          : 'Invalid upload.';
    res.status(400).json({ error: msg });
    return;
  }
  if (err instanceof UserError) {
    res.status(400).json({ error: err.message });
    return;
  }
  log('unhandled error', err instanceof Error ? err.stack : err);
  res.status(500).json({ error: 'Internal server error.' });
});

function log(message: string, detail?: unknown) {
  console.error(`[${new Date().toISOString()}] ${message}`, detail ?? '');
}

const server = app.listen(config.port, config.host, () => {
  console.log(`Server listening on http://${config.host}:${config.port}`);
});
server.on('error', (err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
server.requestTimeout = UPSTREAM_TIMEOUT_MS + 15_000;
server.headersTimeout = 30_000;
