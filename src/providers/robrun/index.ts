import type { Store } from '../../db/store.js';
import type { Fetch } from '../http.js';
import type { Provider } from '../types.js';
import { MetaForge } from './api.js';
import { DEFAULT_CYCLE_HOURS, SETTINGS } from './model.js';
import { createOpeningsProvider } from './openings.js';
import { createServerProvider } from './server.js';

// Rob Run (PLAN-ROBRUN.md): two sources sharing one MetaForge client, so
// together they stay under 10 requests a minute.

export interface RobRun {
  openings: Provider;
  server: Provider;
  client: MetaForge;
}

export function createRobRun(options: {
  store: Store;
  now: () => number;
  fetch?: Fetch;
  key?: string | undefined;
  cycleHours?: number | undefined;
  /** 0 in the demo and tests. */
  gapMs?: number;
  countApiCall?: (service: string, count?: number) => void;
}): RobRun {
  const client = new MetaForge({
    fetch: options.fetch ?? fetch,
    key: options.key,
    now: options.now,
    ...(options.gapMs === undefined ? {} : { gapMs: options.gapMs }),
    count: () => options.countApiCall?.('metaforge'),
    // Saved at most once a minute, so Connections shows it after a restart.
    onSuccess: (at) => {
      const saved = options.store.getSettingJson<number>(SETTINGS.lastSuccess);
      if (saved === undefined || at - saved >= 60_000)
        options.store.setSettingJson(SETTINGS.lastSuccess, at);
    },
  });
  const shared = {
    store: options.store,
    client,
    cycleHours: options.cycleHours ?? DEFAULT_CYCLE_HOURS,
  };
  return {
    openings: createOpeningsProvider(shared),
    server: createServerProvider(shared),
    client,
  };
}
