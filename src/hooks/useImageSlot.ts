import { useCallback, useEffect, useRef, useState } from 'react';
import { validateImage } from '../lib/validateImage';

export interface ImageSlot {
  file: File | null;
  previewUrl: string | null;
  error: string | null;
  select: (file: File) => void;
  clear: () => void;
}

export function useImageSlot(): ImageSlot {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);

  const replaceUrl = useCallback((next: string | null) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = next;
    setPreviewUrl(next);
  }, []);

  const select = useCallback(
    (next: File) => {
      const validationError = validateImage(next);
      if (validationError) {
        // Keep the previously valid file (if any); just surface the error.
        setError(validationError);
        return;
      }
      setError(null);
      setFile(next);
      replaceUrl(URL.createObjectURL(next));
    },
    [replaceUrl],
  );

  const clear = useCallback(() => {
    setFile(null);
    setError(null);
    replaceUrl(null);
  }, [replaceUrl]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    },
    [],
  );

  return { file, previewUrl, error, select, clear };
}
