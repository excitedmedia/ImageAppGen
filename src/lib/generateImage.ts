import { fitForUpload } from './prepareUpload';

export const GENERATE_ENDPOINT = '/api/generate';
/** Longer than the server's 50 s n8n timeout (Vercel caps the function at 60 s), so the server's message arrives first. */
export const REQUEST_TIMEOUT_MS = 65_000;

export class GenerationError extends Error {}

export interface GenerationResult {
  blob: Blob;
  mimeType: string;
}

/** Platform errors (Vercel/proxies) arrive as plain text or HTML, not our { error } JSON. */
function platformMessage(status: number, text: string): string | null {
  if (status === 413 || /FUNCTION_PAYLOAD_TOO_LARGE/.test(text)) {
    return 'The images are too large to upload together. Try smaller images.';
  }
  if (status === 404) return 'The generation service was not found on the server (404). Please contact the site owner.';
  if (status === 504 || /FUNCTION_INVOCATION_TIMEOUT/.test(text)) return 'The server timed out. Please try again.';
  if (/FUNCTION_INVOCATION_FAILED/.test(text)) return 'The server crashed while generating. Please try again.';
  return null;
}

async function readErrorMessage(response: Response): Promise<string> {
  const ref = response.headers.get('x-request-id') ?? response.headers.get('x-vercel-id');
  const withRef = (msg: string) => (ref ? `${msg} (ref ${ref.slice(0, 32)})` : msg);
  const fallback = `The server responded with status ${response.status}.`;
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text) as { error?: unknown; message?: unknown };
      if (typeof json.error === 'string') return withRef(json.error);
      if (typeof json.message === 'string') return withRef(json.message);
    } catch {
      /* not JSON */
    }
    const platform = platformMessage(response.status, text);
    if (platform) return withRef(platform);
    return withRef(text && text.length < 300 && !text.trim().startsWith('<') ? text : fallback);
  } catch {
    return withRef(fallback);
  }
}

/** POSTs both images as multipart/form-data (fields image1, image2) and returns the binary image. */
export async function generateImage(
  image1: File,
  image2: File,
  externalSignal?: AbortSignal,
): Promise<GenerationResult> {
  let upload: File[];
  try {
    upload = await fitForUpload([image1, image2]);
  } catch {
    throw new GenerationError('The images are too large to upload, even after compressing them. Try smaller images.');
  }

  const form = new FormData();
  form.append('image1', upload[0], upload[0].name);
  form.append('image2', upload[1], upload[1].name);

  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort);

  try {
    let response: Response;
    try {
      // Content-Type is intentionally not set so the browser adds the multipart boundary.
      response = await fetch(GENERATE_ENDPOINT, { method: 'POST', body: form, signal: controller.signal });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (timedOut) {
          throw new GenerationError('The request timed out after about a minute. Please try again.');
        }
        throw err; // cancelled by caller
      }
      throw new GenerationError('Network error — could not reach the server. Check your connection and try again.');
    }

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      throw new GenerationError(await readErrorMessage(response));
    }
    if (!contentType.startsWith('image/')) {
      throw new GenerationError(await readErrorMessage(response));
    }

    const blob = await response.blob();
    if (blob.size === 0) throw new GenerationError('The server returned an empty image.');
    const mimeType = (contentType.split(';')[0] || blob.type || 'image/png').trim();
    return { blob, mimeType };
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
