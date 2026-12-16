import { findTheme, isHexColor } from '../core/custom-themes.js';
import { withFilters } from '../core/follows.js';
import { errorMessage } from '../core/logger.js';
import { isButtonKind, isCardSize } from '../core/settings.js';
import { templateProblem } from '../core/templates.js';
import type { FollowPatch, FollowRow, Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { Provider } from '../providers/types.js';
import type { FollowDraft, Problem } from './api-types.js';

// The follow editor's changes, checked the same way for Save, the live
// preview and Send test. Unknown text template variables are refused with
// the variable's name (PLAN.md section 7).

/** The delays /edit offers, and any number of minutes up to a day here. */
const MAX_DELAY = 24 * 60;
const CHANNEL_ID = /^\d{15,25}$/;

export type DraftResult =
  | { ok: true; follow: FollowRow; patch: FollowPatch }
  | { ok: false; problems: Problem[] };

export function applyDraft(
  store: Store,
  provider: Provider,
  follow: FollowRow,
  draft: FollowDraft,
): DraftResult {
  const problems: Problem[] = [];
  const patch: FollowPatch = {};

  if (draft.channelId !== undefined) {
    if (!CHANNEL_ID.test(draft.channelId))
      problems.push({ field: 'channelId', message: 'Pick a channel.' });
    else patch.channelId = draft.channelId;
  }
  if (draft.theme !== undefined) {
    if (draft.theme !== null && !findTheme(store, draft.theme))
      problems.push({ field: 'theme', message: 'That theme was deleted.' });
    else patch.theme = draft.theme;
  }
  if (draft.cardSize !== undefined) {
    if (draft.cardSize !== null && !isCardSize(draft.cardSize))
      problems.push({ field: 'cardSize', message: 'Pick a card size.' });
    else patch.cardSize = draft.cardSize;
  }
  if (draft.accent !== undefined) {
    const accent = draft.accent?.trim() || null;
    if (accent !== null && !isHexColor(accent))
      problems.push({
        field: 'accent',
        message: `${draft.accent ?? ''} isn’t a colour. Use one such as #FFB65C.`,
      });
    else patch.accent = accent?.toUpperCase() ?? null;
  }
  if (draft.textTemplate !== undefined) {
    const text = draft.textTemplate?.trim() || null;
    const problem = text === null ? undefined : templateProblem(text);
    if (problem) problems.push({ field: 'textTemplate', message: problem });
    else patch.textTemplate = text;
  }
  if (draft.buttons !== undefined) {
    if (
      draft.buttons !== null &&
      (!Array.isArray(draft.buttons) || !draft.buttons.every(isButtonKind))
    )
      problems.push({ field: 'buttons', message: 'Unknown button.' });
    else patch.buttons = draft.buttons;
  }
  if (draft.deliveryMode !== undefined) {
    if (!['instant', 'daily', 'weekly'].includes(draft.deliveryMode))
      problems.push({ field: 'deliveryMode', message: 'Pick how it arrives.' });
    else patch.deliveryMode = draft.deliveryMode;
  }
  if (draft.delayMinutes !== undefined) {
    const minutes = draft.delayMinutes;
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_DELAY)
      problems.push({
        field: 'delayMinutes',
        message: 'The delay is 0 to 1,440 minutes.',
      });
    else patch.delayMinutes = minutes;
  }

  let filters = filtersFor(provider, follow.filters) as Record<string, unknown>;
  if (draft.filters !== undefined) {
    try {
      filters = withFilters(provider, filters, draft.filters);
      patch.filters = filters;
    } catch (error) {
      problems.push({
        field: 'filters',
        message: `Those filters can’t be saved: ${errorMessage(error)}`,
      });
    }
  }
  for (const [key, values] of Object.entries(draft.forms ?? {})) {
    const form = provider.filterForms?.find((each) => each.key === key);
    if (!form) {
      problems.push({ field: `forms.${key}`, message: 'Unknown form.' });
      continue;
    }
    const parsed = form.parse(values, filters);
    if ('problem' in parsed)
      problems.push({ field: `forms.${key}`, message: parsed.problem });
    else {
      filters = parsed.filters;
      patch.filters = filters;
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  const next: FollowRow = {
    ...follow,
    ...patch,
    filters: patch.filters ?? follow.filters,
  };
  return { ok: true, follow: next, patch };
}
