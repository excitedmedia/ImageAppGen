import { existsSync } from 'node:fs';
import { readN8nConfig } from '../api/generate.ts';

// Load .env (server-side only). Values are never sent to the browser.
if (existsSync('.env')) process.loadEnvFile('.env');

function fail(message: string): never {
  console.error(`Configuration error: ${message}`);
  process.exit(1);
}

// Same validation the Vercel function uses; locally a bad config stops startup instead.
const n8n = readN8nConfig();
if (!n8n.ok) fail(`${n8n.error} Copy .env.example to .env and fill it in.`);
for (const w of n8n.warnings) console.warn(`Configuration warning: ${w}`);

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
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: readInt('PORT', 3001, 1, 65535),
  rateLimitMax: readInt('RATE_LIMIT_MAX', 20, 1, 10_000),
  rateLimitWindowMs: readInt('RATE_LIMIT_WINDOW_MINUTES', 15, 1, 1440) * 60_000,
  trustProxy: readTrustProxy(),
});
