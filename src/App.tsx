import { useCallback } from 'react';
import { ActionBar } from './components/ActionBar';
import { Breadcrumb } from './components/Breadcrumb';
import { FormatChips } from './components/FormatChips';
import { Header } from './components/Header';
import { InfoStrip } from './components/InfoStrip';
import { ResultCard } from './components/ResultCard';
import { UploadSlot } from './components/UploadSlot';
import { useGeneration } from './hooks/useGeneration';
import { useImageSlot } from './hooks/useImageSlot';

export default function App() {
  const slot1 = useImageSlot();
  const slot2 = useImageSlot();
  const { status, resultUrl, resultMimeType, errorMessage, generate, reset, markBrokenResult } = useGeneration();

  const file1 = slot1.file;
  const file2 = slot2.file;
  const loading = status === 'loading';
  const readyCount = Number(Boolean(file1)) + Number(Boolean(file2));
  const canGenerate = Boolean(file1 && file2) && !loading;

  const handleGenerate = useCallback(() => {
    if (file1 && file2 && !loading) void generate(file1, file2);
  }, [file1, file2, loading, generate]);

  const clearSlot1 = slot1.clear;
  const clearSlot2 = slot2.clear;
  const handleStartOver = useCallback(() => {
    reset();
    clearSlot1();
    clearSlot2();
  }, [reset, clearSlot1, clearSlot2]);

  const liveMessage =
    status === 'loading'
      ? 'Generating your image. This can take up to 2 minutes.'
      : status === 'success'
        ? 'Your image is ready to download.'
        : status === 'error'
          ? `Generation failed: ${errorMessage ?? ''}`
          : '';

  return (
    <div className="min-h-screen">
      <Header readyCount={readyCount} status={status} />
      <InfoStrip />

      <main className="mx-auto w-full max-w-[1040px] px-5 pb-20 pt-8 sm:pt-10">
        <Breadcrumb />
        <h1 className="mt-6 text-[32px] font-medium leading-tight tracking-tight sm:text-[42px]">Merge Two Images</h1>
        <div className="mt-6">
          <FormatChips />
        </div>

        <div className="mt-10">
          <ActionBar readyCount={readyCount} status={status} canGenerate={canGenerate} onGenerate={handleGenerate} />
        </div>

        <p aria-live="polite" role="status" className="sr-only">
          {liveMessage}
        </p>

        <section aria-label="Images" className="mt-5 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 lg:gap-5">
          <UploadSlot index={1} slot={slot1} disabled={loading} />
          <UploadSlot index={2} slot={slot2} disabled={loading} />
          <ResultCard
            status={status}
            resultUrl={resultUrl}
            resultMimeType={resultMimeType}
            errorMessage={errorMessage}
            canGenerate={canGenerate}
            onRegenerate={handleGenerate}
            onStartOver={handleStartOver}
            onImageError={markBrokenResult}
          />
        </section>
      </main>
    </div>
  );
}
