/**
 * lib/searchSort.ts
 * Shared relevance-based search filtering and sorting across all HR Admin tabs.
 */

export function normalizeSearchText(value: string): string {
  const norm = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (norm === "vishal shau") return "vishal sahu";
  if (norm === "dharam" || norm === "dharam mehera") return "dharam mehra";
  return norm;
}

/**
 * Returns -1 if no match, otherwise lower score = stronger match:
 * 0 = primary name starts with query
 * 1 = any word in primary name starts with query
 * 2 = primary name contains query
 * 3 = secondary metadata (code/email/reason/date/editor) matches query
 */
export function getSearchMatchScore(
  query: string,
  primaryText: string,
  secondaryTexts: Array<string | number | undefined | null> = []
): number {
  const q = normalizeSearchText(query);
  if (!q) return 0;

  const primary = normalizeSearchText(primaryText);
  if (primary) {
    if (primary.startsWith(q)) return 0;
    if (primary.split(/\s+/).some((word) => word.startsWith(q))) return 1;
    if (primary.includes(q)) return 2;
  }

  for (const extra of secondaryTexts) {
    if (extra === undefined || extra === null) continue;
    const normExtra = normalizeSearchText(String(extra));
    if (normExtra && normExtra.includes(q)) return 3;
  }

  return -1;
}

/**
 * Filter items matching `query` and sort by match relevance first,
 * then by optional `tieBreaker` or alphabetical primary text.
 */
export function sortAndFilterBySearch<T>(
  items: T[],
  query: string,
  getPrimaryText: (item: T) => string,
  getSecondaryTexts: (item: T) => Array<string | number | undefined | null> = () => [],
  tieBreaker?: (a: T, b: T) => number
): T[] {
  const trimmed = query.trim();
  if (!trimmed) return items;

  const scored: Array<{ item: T; score: number; primary: string }> = [];
  for (const item of items) {
    const primary = getPrimaryText(item) ?? "";
    const score = getSearchMatchScore(trimmed, primary, getSecondaryTexts(item));
    if (score >= 0) {
      scored.push({ item, score, primary });
    }
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const nameCmp = a.primary.localeCompare(b.primary);
    if (nameCmp !== 0) return nameCmp;
    return tieBreaker ? tieBreaker(a.item, b.item) : 0;
  });

  return scored.map((entry) => entry.item);
}
