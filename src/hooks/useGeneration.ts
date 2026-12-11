import { useCallback, useEffect, useRef, useState } from 'react';
import { GenerationError, generateImage } from '../lib/generateImage';
import type { GenerationStatus } from '../types';

export function useGeneration() {
  const [status, setStatus] = useState<GenerationStatus>('idle');
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [resultMimeType, setResultMimeType] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const setUrl = useCallback((next: string | null) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = next;
    setResultUrl(next);
  }, []);

  const generate = useCallback(
    async (image1: File, image2: File) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setUrl(null);
      setResultMimeType(null);
      setErrorMessage(null);
      setStatus('loading');

      try {
        const { blob, mimeType } = await generateImage(image1, image2, controller.signal);
        if (controller.signal.aborted) return;
        setUrl(URL.createObjectURL(blob));
        setResultMimeType(mimeType);
        setStatus('success');
      } catch (err) {
        if (controller.signal.aborted) return;
        setErrorMessage(
          err instanceof GenerationError ? err.message : 'Something went wrong while generating the image.',
        );
        setStatus('error');
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [setUrl],
  );

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setUrl(null);
    setResultMimeType(null);
    setErrorMessage(null);
    setStatus('idle');
  }, [setUrl]);

  /** The result image failed to decode (e.g. corrupt payload). */
  const markBrokenResult = useCallback(() => {
    setUrl(null);
    setResultMimeType(null);
    setErrorMessage('The returned file could not be displayed as an image.');
    setStatus('error');
  }, [setUrl]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    },
    [],
  );

  return { status, resultUrl, resultMimeType, errorMessage, generate, reset, markBrokenResult };
}
