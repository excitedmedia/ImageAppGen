import { existsSync } from 'node:fs';

// Load .env (server-side only). Values are never sent to the browser.
if (existsSync('.env')) process.loadEnvFile('.env');

function fail(message: string): never {
  console.error(`Configuration error: ${message}`);
  process.exit(1);
}

function readWebhookUrl(): string {
  const raw = process.env.N8N_WEBHOOK_URL?.trim();
  if (!raw) fail('N8N_WEBHOOK_URL is not set. Copy .env.example to .env and fill it in.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail('N8N_WEBHOOK_URL is not a valid URL.');
  }
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !isLocal) fail('N8N_WEBHOOK_URL must use https://.');
  return url.toString();
}

function readAuthHeader(): { name: string; value: string } | null {
  const name = process.env.N8N_AUTH_HEADER_NAME?.trim();
  const value = process.env.N8N_AUTH_HEADER_VALUE?.trim();
  if (!name && !value) return null;
  if (!name || !value) fail('Set both N8N_AUTH_HEADER_NAME and N8N_AUTH_HEADER_VALUE, or neither.');
  if (!/^[A-Za-z0-9-]+$/.test(name)) fail('N8N_AUTH_HEADER_NAME contains invalid characters.');
  if (value.length < 16) fail('N8N_AUTH_HEADER_VALUE should be at least 16 characters.');
  return { name, value };
}

function readInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${name} must be an integer between ${min} and ${max}.`);
  return n;
}

function readTrustProxy(): boolean | number {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!raw || raw === 'false' || raw === '0') return false;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  fail('TRUST_PROXY must be false or a positive number of proxy hops.');
}

export const config = Object.freeze({
  webhookUrl: readWebhookUrl(),
  authHeader: readAuthHeader(),
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: readInt('PORT', 3001, 1, 65535),
  rateLimitMax: readInt('RATE_LIMIT_MAX', 20, 1, 10_000),
  rateLimitWindowMs: readInt('RATE_LIMIT_WINDOW_MINUTES', 15, 1, 1440) * 60_000,
  trustProxy: readTrustProxy(),
});
