import { ChevronIcon } from './icons';

export function Breadcrumb() {
  const items = ['Studio', 'Tools', 'Image Merge'];
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex items-center gap-2 text-xs">
        {items.map((item, i) => (
          <li key={item} className="flex items-center gap-2">
            {i > 0 && <ChevronIcon className="text-muted" width={10} height={10} />}
            <span className={i === items.length - 1 ? 'text-muted' : ''} aria-current={i === items.length - 1 ? 'page' : undefined}>
              {item}
            </span>
          </li>
        ))}
      </ol>
    </nav>
  );
}
