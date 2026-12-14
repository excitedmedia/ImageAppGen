import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { handleGenerate, UPSTREAM_TIMEOUT_MS } from '../api/generate.ts';
import { GET as health } from '../api/health.ts';
import { config } from './config.ts';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// Security headers + strict CSP for the served frontend. Keep in sync with vercel.json "headers".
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

const generateLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  limit: config.rateLimitMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a few minutes and try again.' },
});

// Single in-flight generation per client IP to prevent request flooding.
const inFlight = new Set<string>();
function oneAtATime(req: Request, res: Response, next: NextFunction) {
  const key = req.ip ?? 'unknown';
  if (inFlight.has(key)) {
    res.status(429).json({ error: 'A generation is already in progress. Please wait for it to finish.' });
    return;
  }
  inFlight.add(key);
  const release = () => inFlight.delete(key);
  res.on('finish', release);
  res.on('close', release);
  next();
}

/** Runs a Web-standard handler (the same code Vercel runs from api/) behind Express. */
function webRoute(handler: (request: globalThis.Request) => globalThis.Response | Promise<globalThis.Response>) {
  return async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clientGone = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) clientGone.abort();
    });

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    const request = new Request(new URL(req.originalUrl, `http://${req.get('host') ?? 'localhost'}`), {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : (Readable.toWeb(req) as ReadableStream),
      signal: clientGone.signal,
      duplex: 'half',
    } as RequestInit);

    const response = await handler(request);

    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (!response.body) {
      res.end();
      return;
    }
    Readable.fromWeb(response.body as import('node:stream/web').ReadableStream).pipe(res);
  } catch (err) {
    next(err);
  }
  };
}

app.get('/api/health', webRoute(() => health()));
app.all(
  '/api/generate',
  generateLimiter,
  oneAtATime,
  webRoute((request) => handleGenerate(request, { trustForwardedHost: Boolean(config.trustProxy) })),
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
  console.error(`[${new Date().toISOString()}] unhandled error`, err instanceof Error ? err.stack : err);
  res.status(500).json({ error: 'Internal server error.' });
});

const server = app.listen(config.port, config.host, () => {
  console.log(`Server listening on http://${config.host}:${config.port}`);
});
server.on('error', (err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
server.requestTimeout = UPSTREAM_TIMEOUT_MS + 30_000; // > Vite proxy (75 s) > client (65 s)
server.headersTimeout = 30_000;
