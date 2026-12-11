import { mimeToExt } from '../lib/mimeToExt';
import type { GenerationStatus } from '../types';
import { DownloadIcon, ImageIcon } from './icons';

interface Props {
  status: GenerationStatus;
  resultUrl: string | null;
  resultMimeType: string | null;
  errorMessage: string | null;
  canGenerate: boolean;
  onRegenerate: () => void;
  onStartOver: () => void;
  onImageError: () => void;
}

export function ResultCard({ status, resultUrl, resultMimeType, errorMessage, canGenerate, onRegenerate, onStartOver, onImageError }: Props) {
  const ext = mimeToExt(resultMimeType);

  return (
    <article className="flex flex-col border border-line" aria-busy={status === 'loading'}>
      <div className="flex aspect-[4/5] w-full items-center justify-center overflow-hidden bg-tile">
        {status === 'success' && resultUrl ? (
          <img src={resultUrl} alt="Generated image combining image 1 and image 2" onError={onImageError} className="size-full object-contain p-4" />
        ) : status === 'loading' ? (
          <div className="flex flex-col items-center gap-4 px-6 text-center">
            <span className="size-8 animate-spin rounded-full border-2 border-neutral-300 border-t-black" aria-hidden="true" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em]">Generating</span>
            <span className="text-xs text-muted">This can take up to 2 minutes.</span>
          </div>
        ) : status === 'error' ? (
          <div className="flex flex-col items-center gap-3 px-6 text-center">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-red-700">Generation failed</span>
            <span className="text-xs">{errorMessage}</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 px-6 text-center text-muted">
            <ImageIcon />
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em]">Your result appears here</span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 border-t border-line p-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em]">Result</p>
        {status === 'success' && resultUrl ? (
          <>
            <p className="text-xs text-muted">generated-image.{ext}</p>
            <a
              href={resultUrl}
              download={`generated-image.${ext}`}
              className="mt-2 flex h-10 items-center justify-between bg-black px-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
            >
              Download <DownloadIcon />
            </a>
            <div className="mt-1 flex gap-4 text-xs">
              <button type="button" onClick={onRegenerate} disabled={!canGenerate} className="underline underline-offset-2 hover:opacity-60 disabled:opacity-40">
                Regenerate
              </button>
              <button type="button" onClick={onStartOver} className="underline underline-offset-2 hover:opacity-60">
                Start over
              </button>
            </div>
          </>
        ) : status === 'error' ? (
          <div className="mt-1 flex gap-4 text-xs">
            <button type="button" onClick={onRegenerate} disabled={!canGenerate} className="underline underline-offset-2 hover:opacity-60 disabled:opacity-40">
              Try again
            </button>
            <button type="button" onClick={onStartOver} className="underline underline-offset-2 hover:opacity-60">
              Start over
            </button>
          </div>
        ) : (
          <p className="text-xs text-muted">{status === 'loading' ? 'Please keep this page open.' : 'Add both images, then press Generate.'}</p>
        )}
      </div>
    </article>
  );
}
