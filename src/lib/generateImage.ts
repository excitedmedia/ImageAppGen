export const GENERATE_ENDPOINT = '/api/generate';
export const REQUEST_TIMEOUT_MS = 120_000;

export class GenerationError extends Error {}

export interface GenerationResult {
  blob: Blob;
  mimeType: string;
}

async function readErrorMessage(response: Response): Promise<string> {
  const fallback = `The server responded with status ${response.status}.`;
  try {
    const text = await response.text();
    if (!text) return fallback;
    try {
      const json = JSON.parse(text) as { error?: unknown; message?: unknown };
      if (typeof json.error === 'string') return json.error;
      if (typeof json.message === 'string') return json.message;
    } catch {
      /* not JSON */
    }
    return text.length < 300 && !text.trim().startsWith('<') ? text : fallback;
  } catch {
    return fallback;
  }
}

/** POSTs both images as multipart/form-data and returns the binary image response. */
export async function generateImage(
  image1: File,
  image2: File,
  externalSignal?: AbortSignal,
): Promise<GenerationResult> {
  const form = new FormData();
  form.append('image1', image1, image1.name);
  form.append('image2', image2, image2.name);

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
          throw new GenerationError('The request timed out after 2 minutes. Please try again.');
        }
        throw err; // cancelled by caller
      }
      throw new GenerationError('Network error — could not reach the server. Check your connection and try again.');
    }

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      throw new GenerationError(await readErrorMessage(response));
    }
    if (contentType.includes('application/json') || contentType.startsWith('text/')) {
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
