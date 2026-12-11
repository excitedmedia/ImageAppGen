import { useState } from 'react';
import { CloseIcon } from './icons';

export function InfoStrip() {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <div className="relative border-b border-line px-10 py-3 text-center text-[11px] font-semibold uppercase tracking-[0.08em]">
      <span className="underline underline-offset-2">Tip</span> &amp; use two clear, well-lit images for the best result.
      <button
        type="button"
        onClick={() => setOpen(false)}
        aria-label="Dismiss tip"
        className="absolute right-3 top-1/2 -translate-y-1/2 p-1 hover:opacity-60 focus-visible:outline-2 focus-visible:outline-black"
      >
        <CloseIcon />
      </button>
    </div>
  );
}
