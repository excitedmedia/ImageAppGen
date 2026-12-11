export function FormatChips() {
  const chips = ['JPEG', 'PNG', 'WebP', 'Max 10 MB each', '2 images required'];
  return (
    <ul aria-label="Upload requirements" className="flex flex-wrap gap-2">
      {chips.map((c) => (
        <li key={c} className="rounded-full border border-black px-3 py-1 text-xs">
          {c}
        </li>
      ))}
    </ul>
  );
}
