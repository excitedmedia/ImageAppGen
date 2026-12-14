/**
 * GET /api/health — shows whether this deployment is live and configured, without calling n8n.
 *
 * Self-contained (Vercel compiles each api/ file on its own). The URL checks mirror
 * readN8nConfig in api/generate.ts: keep them in sync. Never returns the webhook path or id.
 */

function webhookStatus(env: Record<string, string | undefined>): { configured: boolean; webhookHost: string | null; problem: string | null } {
  const raw = env.N8N_WEBHOOK_URL?.trim();
  if (!raw) return { configured: false, webhookHost: null, problem: 'N8N_WEBHOOK_URL is not set' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { configured: false, webhookHost: null, problem: 'N8N_WEBHOOK_URL is not a valid URL' };
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) {
    return { configured: false, webhookHost: url.host, problem: 'N8N_WEBHOOK_URL must use https://' };
  }
  if (url.pathname.includes('/webhook-test/')) {
    return { configured: true, webhookHost: url.host, problem: 'test URL (/webhook-test/): use the Production URL (/webhook/)' };
  }
  return { configured: true, webhookHost: url.host, problem: null };
}

export function GET(): Response {
  const env = process.env;
  const hook = webhookStatus(env);
  const body = {
    ok: hook.configured,
    configured: hook.configured,
    webhookHost: hook.webhookHost,
    problem: hook.problem,
    authHeader: Boolean(env.N8N_AUTH_HEADER_NAME?.trim() && env.N8N_AUTH_HEADER_VALUE?.trim()),
    runtime: env.VERCEL ? 'vercel' : 'local',
    env: env.VERCEL_ENV ?? null,
    commit: env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
    region: env.VERCEL_REGION ?? null,
    time: new Date().toISOString(),
  };
  return new Response(JSON.stringify(body), {
    status: hook.configured ? 200 : 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
