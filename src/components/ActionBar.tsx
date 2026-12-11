import type { GenerationStatus } from '../types';
import { SparkIcon } from './icons';

interface Props {
  readyCount: number;
  status: GenerationStatus;
  canGenerate: boolean;
  onGenerate: () => void;
}

export function ActionBar({ readyCount, status, canGenerate, onGenerate }: Props) {
  const loading = status === 'loading';
  const statusText = loading
    ? 'Generating…'
    : status === 'success'
      ? 'Result ready'
      : status === 'error'
        ? 'Generation failed'
        : readyCount === 2
          ? 'Ready to generate'
          : 'Add both images';

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex w-full sm:w-auto">
        <button
          type="button"
          onClick={onGenerate}
          disabled={!canGenerate}
          aria-disabled={!canGenerate}
          className="flex h-11 flex-1 items-center justify-between gap-6 bg-black px-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:cursor-not-allowed disabled:bg-neutral-400 sm:w-[170px] sm:flex-none"
        >
          {loading ? 'Generating' : status === 'success' ? 'Regenerate' : 'Generate'}
          {loading ? (
            <span className="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
          ) : (
            <SparkIcon />
          )}
        </button>
        <div className="flex h-11 flex-1 items-center border border-l-0 border-black px-4 text-[11px] font-semibold uppercase tracking-[0.08em] sm:w-[170px] sm:flex-none">
          {statusText}
        </div>
      </div>
      <p className="text-xs">
        {readyCount} of 2 images
      </p>
    </div>
  );
}
