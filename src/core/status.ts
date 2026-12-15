import type { DeliveryStatus, Store } from '../db/store.js';
import type { Provider } from '../providers/types.js';
import { utcDay } from './clock.js';
import { type ServiceState, serviceKey } from './scheduler.js';

// The facts behind /status, kept separate from how Discord shows them.

export interface SourceStatus {
  id: number;
  title: string;
  provider: string;
  healthy: boolean;
  failuresInARow: number;
  lastError: string | null;
  lastSuccessAt: number | null;
  nextCheckAt: number;
}

export interface StatusReport {
  now: number;
  startedAt: number;
  version: string;
  sources: SourceStatus[];
  /** Deliveries created since midnight UTC, plus anything still waiting. */
  deliveriesToday: Record<DeliveryStatus, number>;
  /** API calls per service today (UTC). */
  apiUsageToday: Record<string, number>;
  /** When the Spotify login must be renewed; null when not connected. */
  spotifyReconnectBy: number | null;
  /** Services failing as a whole (down, out of quota, key rejected). */
  services: ({ provider: string } & ServiceState)[];
}

export function buildStatusReport(
  store: Store,
  providers: readonly Provider[],
  now: number,
  startedAt: number,
  version: string,
): StatusReport {
  const known = new Set(providers.map((provider) => provider.id));
  const midnight = Date.parse(`${utcDay(now)}T00:00:00Z`);
  return {
    now,
    startedAt,
    version,
    sources: store
      .followedSources()
      .filter((source) => known.has(source.provider))
      .map((source) => ({
        id: source.id,
        title: source.title,
        provider: source.provider,
        healthy: source.healthy,
        failuresInARow: source.failureCount,
        lastError: source.lastError,
        lastSuccessAt: source.lastSuccessAt,
        nextCheckAt: source.nextCheckAt,
      })),
    deliveriesToday: store.deliveryCounts(midnight),
    apiUsageToday: store.apiUsage(utcDay(now)),
    spotifyReconnectBy: store.getConnection('spotify')?.expiresAt ?? null,
    services: providers
      .map((provider) => ({
        provider: provider.id,
        ...(store.getSettingJson<ServiceState>(serviceKey(provider.id)) ?? {
          failures: 0,
        }),
      }))
      .filter((service) => service.failures > 0),
  };
}
