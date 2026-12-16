/** Lowercase, trim and strip diacritics (á→a, ç→c), so PT-BR matching ignores accents. */
export function normalizeText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}
