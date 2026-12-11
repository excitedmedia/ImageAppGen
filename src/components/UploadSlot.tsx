import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { ImageSlot } from '../hooks/useImageSlot';
import { ACCEPT_ATTR, formatBytes } from '../lib/validateImage';
import { CloseIcon, PlusIcon } from './icons';

interface Props {
  index: 1 | 2;
  slot: ImageSlot;
  disabled: boolean;
}

export function UploadSlot({ index, slot, disabled }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const label = `Image ${index}`;
  const errorId = `slot-${index}-error`;

  const browse = () => {
    if (!disabled) inputRef.current?.click();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      browse();
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) slot.select(file);
  };

  return (
    <article className="flex flex-col border border-line">
      <div className="relative">
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled}
          aria-label={slot.file ? `${label}: ${slot.file.name}. Press to replace.` : `${label}: drop an image or press to browse`}
          aria-describedby={slot.error ? errorId : undefined}
          onClick={browse}
          onKeyDown={onKeyDown}
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={[
            'flex aspect-[4/5] w-full items-center justify-center overflow-hidden bg-tile outline-offset-[-2px] transition',
            disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-neutral-200/60',
            dragging ? 'outline-2 outline-dashed outline-black' : 'focus-visible:outline-2 focus-visible:outline-black',
          ].join(' ')}
        >
          {slot.previewUrl && slot.file ? (
            <img src={slot.previewUrl} alt={`Preview of ${label.toLowerCase()}: ${slot.file.name}`} className="size-full object-contain p-4" />
          ) : (
            <div className="flex flex-col items-center gap-3 px-6 text-center">
              <PlusIcon />
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em]">
                {dragging ? 'Release to upload' : 'Drop image or click to browse'}
              </span>
            </div>
          )}
        </div>
        {slot.file && (
          <button
            type="button"
            onClick={slot.clear}
            disabled={disabled}
            aria-label={`Remove ${label.toLowerCase()}`}
            className="absolute right-2.5 top-2.5 p-1 hover:opacity-60 focus-visible:outline-2 focus-visible:outline-black disabled:cursor-not-allowed disabled:opacity-40"
          >
            <CloseIcon />
          </button>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ATTR}
        className="hidden"
        tabIndex={-1}
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) slot.select(file);
          e.target.value = '';
        }}
      />

      <div className="flex flex-1 flex-col gap-1 border-t border-line p-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em]">{label}</p>
        {slot.file ? (
          <>
            <p className="truncate text-xs" title={slot.file.name}>
              {slot.file.name}
            </p>
            <p className="text-xs text-muted">{formatBytes(slot.file.size)}</p>
            <div className="mt-1 flex gap-4 text-xs">
              <button type="button" onClick={browse} disabled={disabled} className="underline underline-offset-2 hover:opacity-60 disabled:opacity-40">
                Replace
              </button>
              <button type="button" onClick={slot.clear} disabled={disabled} className="underline underline-offset-2 hover:opacity-60 disabled:opacity-40">
                Remove
              </button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted">JPEG, PNG or WebP · up to 10 MB</p>
        )}
        {slot.error && (
          <p id={errorId} role="alert" className="mt-1 text-xs text-red-700">
            {slot.error}
          </p>
        )}
      </div>
    </article>
  );
}
