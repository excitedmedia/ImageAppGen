import type { GenerationStatus } from '../types';

interface Props {
  readyCount: number;
  status: GenerationStatus;
}

const STEPS = ['Upload', 'Generate', 'Download'] as const;

export function Header({ readyCount, status }: Props) {
  const active = status === 'success' ? 2 : status === 'loading' || readyCount === 2 ? 1 : 0;

  return (
    <header className="border-b border-line">
      <p className="py-1.5 text-center text-[11px] font-medium uppercase tracking-[0.08em]">
        <span className="underline underline-offset-2">Two images in</span>, one new image out: upload now!
      </p>
      <div className="flex justify-center px-4 py-3">
        <a href="/" className="text-2xl font-medium uppercase tracking-[0.18em] sm:text-[28px]">
          Compose&nbsp;Studio
        </a>
      </div>
      <nav aria-label="Workflow steps" className="pb-3">
        <ol className="flex flex-wrap justify-center gap-x-6 gap-y-1 text-[11px] font-semibold uppercase tracking-[0.08em]">
          {STEPS.map((step, i) => (
            <li
              key={step}
              aria-current={i === active ? 'step' : undefined}
              className={i === active ? 'text-accent' : i < active ? 'text-black' : 'text-muted'}
            >
              {i + 1}. {step}
            </li>
          ))}
        </ol>
      </nav>
    </header>
  );
}
