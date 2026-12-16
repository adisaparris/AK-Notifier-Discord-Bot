import { PlainProblem } from '../providers/problem.js';
import type { Candidate, Provider } from '../providers/types.js';
import { errorMessage } from './logger.js';

// What /follow does with what someone typed (PLAN.md section 3):
// a link is recognized with no type needed; a name runs one search, and if
// no type was given, the type is asked first. Nothing searches per keystroke.

/** Most matches a name search shows. */
export const MAX_MATCHES = 5;

export type ProviderChoice =
  | { kind: 'provider'; provider: Provider }
  | { kind: 'ask-type'; providers: Provider[] }
  | { kind: 'problem'; text: string };

/**
 * Which source to search: the type given, the source whose link it is, or
 * ask. `followable` lists the sources /follow offers, in order.
 */
export function chooseProvider(
  followable: readonly Provider[],
  text: string,
  type?: string | null,
): ProviderChoice {
  const trimmed = text.trim();
  if (trimmed === '')
    return { kind: 'problem', text: 'Type a link, an @handle or a name.' };
  const provider = type
    ? followable.find((candidate) => candidate.id === type)
    : followable.find((candidate) => candidate.isLink?.(trimmed) === true);
  if (type && !provider)
    return {
      kind: 'problem',
      text: 'That kind of thing can’t be followed in this version.',
    };
  if (!provider) return { kind: 'ask-type', providers: [...followable] };
  const unavailable = provider.unavailable?.();
  if (unavailable) return { kind: 'problem', text: unavailable };
  return { kind: 'provider', provider };
}

export type FindResult =
  | {
      kind: 'found';
      candidates: Candidate[];
      /**
       * A link or @handle that matched one thing: follow it straight away.
       * A name search always shows its matches, even one, to confirm.
       */
      exact: boolean;
    }
  | { kind: 'problem'; text: string };

/** One search (or one lookup, for a link) and its matches. */
export async function findCandidates(
  provider: Provider,
  text: string,
): Promise<FindResult> {
  const trimmed = text.trim();
  let candidates: Candidate[];
  try {
    candidates = (await provider.resolve(trimmed)).slice(0, MAX_MATCHES);
  } catch (error) {
    return {
      kind: 'problem',
      text:
        error instanceof PlainProblem
          ? error.message
          : `Couldn’t search ${provider.label}: ${errorMessage(error)}`,
    };
  }
  if (candidates.length === 0) {
    return {
      kind: 'problem',
      text: `Nothing on ${provider.label} matches “${trimmed.slice(0, 100)}”. Try a link, or check the spelling.`,
    };
  }
  const direct = provider.isLink?.(trimmed) === true || trimmed.startsWith('@');
  return {
    kind: 'found',
    candidates,
    exact: direct && candidates.length === 1,
  };
}
