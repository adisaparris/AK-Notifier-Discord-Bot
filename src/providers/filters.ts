import { z } from 'zod';
import type { Provider } from './types.js';

// Filters every source shares: words a title must or must not contain
// (PLAN.md section 7). Each source adds its own on top.

const words = z
  .array(z.string().trim().min(1).max(60))
  .max(20)
  .default([])
  .catch([]);

export const wordFilters = z.object({
  /** At least one of these must be in the title. Empty: no requirement. */
  include: words,
  /** None of these may be in the title. */
  exclude: words,
});

/** The words filters as a reason to skip, or undefined if the title passes. */
export function checkWords(
  title: string,
  filters: { include: string[]; exclude: string[] },
): string | undefined {
  const lower = title.toLocaleLowerCase();
  const blocked = filters.exclude.find((word) =>
    lower.includes(word.toLocaleLowerCase()),
  );
  if (blocked) return `The title contains "${blocked}", which is excluded`;
  if (
    filters.include.length > 0 &&
    !filters.include.some((word) => lower.includes(word.toLocaleLowerCase()))
  ) {
    return `The title contains none of: ${filters.include.join(', ')}`;
  }
  return undefined;
}

/**
 * A follow's filters with the source's defaults filled in. A saved value that
 * no longer fits (from an older version, say) falls back to the defaults
 * rather than stopping alerts.
 */
export function filtersFor(provider: Provider, saved: unknown): unknown {
  const parsed = provider.filters.safeParse(saved ?? {});
  if (parsed.success) return parsed.data;
  return provider.filters.parse({});
}

/** "include: a, b" style words from what someone typed: commas or new lines between. */
export function parseWords(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,\n]/)
        .map((word) => word.trim())
        .filter((word) => word.length > 0)
        .map((word) => word.slice(0, 60)),
    ),
  ].slice(0, 20);
}
