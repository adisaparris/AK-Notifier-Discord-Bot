// AK Notifier entry point. Phase 0 is an empty app: the engine arrives in Phase 1.

export const APP_NAME = 'AK Notifier';

export function startupMessage(): string {
  return `${APP_NAME}: no features yet. Phase 1 adds the engine.`;
}

if (import.meta.main) {
  console.log(startupMessage());
}
