export type SortDir = 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K;
  dir: SortDir;
}

export type SortValue = string | number | null | undefined;

function isMissingSortValue(v: SortValue): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return !Number.isFinite(v);
  return String(v).trim() === '';
}

/**
 * Compare two primitive table cell values in ascending or descending order.
 * Empty/missing/non-finite values always sort after populated values so blanks stay at the bottom.
 */
export function compareSortValues(a: SortValue, b: SortValue, dir: SortDir): number {
  const aMissing = isMissingSortValue(a);
  const bMissing = isMissingSortValue(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  let cmp = 0;
  if (typeof a === 'number' && typeof b === 'number') {
    cmp = a === b ? 0 : a < b ? -1 : 1;
  } else {
    cmp = String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }
  return dir === 'asc' ? cmp : -cmp;
}

/**
 * Compute next sort state when a column header is clicked.
 */
export function nextSortState<K extends string>(
  prev: SortState<K>,
  key: K,
  defaultDir: SortDir = 'asc'
): SortState<K> {
  if (prev.key === key) {
    return { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
  }
  return { key, dir: defaultDir };
}

/**
 * Return a new sorted copy of `items` using `getValue` and an optional tie-breaker.
 */
export function sortByColumn<T, K extends string>(
  items: T[],
  state: SortState<K>,
  getValue: (item: T, key: K) => SortValue,
  tieBreak?: (a: T, b: T) => number
): T[] {
  return [...items].sort((a, b) => {
    const cmp = compareSortValues(getValue(a, state.key), getValue(b, state.key), state.dir);
    if (cmp !== 0) return cmp;
    return tieBreak ? tieBreak(a, b) : 0;
  });
}

/**
 * Compact header arrow indicator for active sort columns.
 */
export function sortArrow<K extends string>(state: SortState<K>, key: K): string {
  if (state.key !== key) return '';
  return state.dir === 'asc' ? ' ▴' : ' ▾';
}
