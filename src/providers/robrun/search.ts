import type { Store } from '../../db/store.js';
import { type MetaForge, parseServerId, type Region, REGIONS } from './api.js';
import { knownTypes, wipeAt } from './model.js';

// /robrun server (PLAN-ROBRUN.md section 2): find a server by ID or name.
// One search per region and type when the form is sent. An ID with one
// match can be followed straight away; a name never is: it always shows a
// menu with the name, ID, region, type and time left.

export interface FoundServer {
  region: Region;
  type: string;
  id: number;
  name: string;
  startTs: number;
  scheduled: boolean;
  wipeAt: number;
}

export type Search =
  | { ok: true; byId: boolean; servers: FoundServer[]; requests: number }
  | { ok: false; problem: string };

export async function searchServers(
  client: MetaForge,
  store: Store,
  input: string,
  options: { cycleHours: number; type?: string | undefined },
): Promise<Search> {
  const text = input.trim();
  const parsed = parseServerId(text);
  if (!parsed && text.length < 2)
    return {
      ok: false,
      problem:
        'Type the server’s ID, such as US-0 6330, or at least two letters of its name.',
    };
  const regions: readonly Region[] = parsed?.region ? [parsed.region] : REGIONS;
  const types = options.type
    ? [options.type]
    : knownTypes(store).map((type) => type.id);
  const servers: FoundServer[] = [];
  let requests = 0;
  try {
    for (const region of regions)
      for (const type of types) {
        requests++;
        const answer = await client.servers({
          region,
          type,
          q: parsed ? String(parsed.id) : text.slice(0, 40),
        });
        for (const server of answer.servers) {
          if (parsed && server.id !== parsed.id) continue;
          servers.push({
            region,
            type,
            id: server.id,
            name: server.name,
            startTs: server.startTs,
            scheduled: server.scheduled,
            wipeAt: wipeAt(server.startTs, options.cycleHours),
          });
        }
      }
  } catch (error) {
    return {
      ok: false,
      problem: `MetaForge can’t be searched right now (${error instanceof Error ? error.message : String(error)}). Try again in a minute.`,
    };
  }
  servers.sort((a, b) => b.startTs - a.startTs);
  return { ok: true, byId: parsed !== undefined, servers, requests };
}
