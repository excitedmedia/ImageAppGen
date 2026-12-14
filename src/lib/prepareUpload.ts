/**
 * Vercel Functions reject request bodies over 4.5 MB, so the two uploads together must stay
 * below that. Files that already fit are sent untouched; larger ones are re-encoded
 * (downscaled if needed) in the browser. Keep in sync with MAX_REQUEST_BYTES in api/generate.ts.
 */
export const MAX_UPLOAD_TOTAL_BYTES = 4_000_000; // headroom under 4.5 MB for multipart overhead

const QUALITIES = [0.9, 0.82, 0.74, 0.66];
const START_MAX_EDGE = 3072;
const MIN_EDGE = 512;

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function supportsWebpEncode(): Promise<boolean> {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const b = await canvasToBlob(c, 'image/webp', 0.8);
  return b?.type === 'image/webp';
}

async function shrinkImage(file: File, budget: number): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    // WebP keeps transparency (PNG/WebP sources); browsers that can't encode it fall back to JPEG.
    const keepAlpha = file.type !== 'image/jpeg';
    const type = keepAlpha && (await supportsWebpEncode()) ? 'image/webp' : 'image/jpeg';
    const ext = type === 'image/webp' ? 'webp' : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';

    let maxEdge = Math.min(START_MAX_EDGE, Math.max(bitmap.width, bitmap.height));
    while (maxEdge >= MIN_EDGE) {
      const scale = maxEdge / Math.max(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas is not available.');
      if (type === 'image/jpeg') {
        ctx.fillStyle = '#fff'; // JPEG has no alpha: flatten onto white, not black
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const q of QUALITIES) {
        const blob = await canvasToBlob(canvas, type, q);
        if (blob && blob.size <= budget) return new File([blob], `${baseName}.${ext}`, { type: blob.type });
      }
      maxEdge = Math.floor(maxEdge * 0.75);
    }
    throw new Error('Image could not be reduced enough.');
  } finally {
    bitmap.close();
  }
}

/** Returns the files to upload, re-encoding only as much as needed to fit the request limit. */
export async function fitForUpload(files: File[]): Promise<File[]> {
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total <= MAX_UPLOAD_TOTAL_BYTES) return files;

  // Small files keep their bytes; the remaining budget is split among the large ones.
  const fair = MAX_UPLOAD_TOTAL_BYTES / files.length;
  const small = files.filter((f) => f.size <= fair);
  const large = files.filter((f) => f.size > fair);
  const remaining = MAX_UPLOAD_TOTAL_BYTES - small.reduce((n, f) => n + f.size, 0);
  const perLarge = Math.floor(remaining / large.length);

  return Promise.all(files.map((f) => (f.size <= fair ? f : shrinkImage(f, perLarge))));
}
