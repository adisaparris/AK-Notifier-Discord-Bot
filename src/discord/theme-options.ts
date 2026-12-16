import {
  allThemes,
  findTheme,
  themeIdOf,
  themeNameOf,
  type ThemeChoice,
} from '../core/custom-themes.js';
import type { Store } from '../db/store.js';
import type { ThemeOption } from './views.js';

/** Every theme for a menu: the built-ins, then the custom ones from the dashboard. */
export function themeOptions(store: Store): ThemeOption[] {
  return allThemes(store).map((theme) => ({ id: theme.id, name: theme.name }));
}

export function themeOption(choice: ThemeChoice): ThemeOption {
  return { id: themeIdOf(choice), name: themeNameOf(choice) };
}

/** A theme picked from a menu, if it still exists. */
export function pickedTheme(store: Store, id: string): ThemeChoice | undefined {
  return findTheme(store, id);
}
