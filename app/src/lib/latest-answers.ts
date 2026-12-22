/**
 * Numbered reads of several lists, where a slow answer must not overwrite a
 * newer one. Each read takes a number with `next()`; its answer is applied
 * only if `take(list, n)` says so, which it does unless the list already shows
 * the answer of a newer read.
 *
 * The number is claimed by the answer that lands, not by the read that
 * starts: a newer read that fails leaves the older answer free to fill the
 * list, so a network error never leaves it empty when an older read succeeded.
 */
export interface LatestAnswers {
  next(): number;
  take(list: string, n: number): boolean;
}

export function latestAnswers(): LatestAnswers {
  let issued = 0;
  const shown = new Map<string, number>();
  return {
    next: () => ++issued,
    take(list, n) {
      if (n < (shown.get(list) ?? 0)) return false;
      shown.set(list, n);
      return true;
    },
  };
}
