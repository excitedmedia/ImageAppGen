const MAP: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
};

export function mimeToExt(mime: string | null): string {
  if (!mime) return 'png';
  return MAP[mime.split(';')[0].trim().toLowerCase()] ?? 'png';
}
