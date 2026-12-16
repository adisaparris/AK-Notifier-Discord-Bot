import { ChannelType, type Client } from 'discord.js';
import type { Directory } from '../web/directory.js';

/** Channel and people names from the connected bot. Guild intent only: no member list. */
export function discordDirectory(client: Client, guildId: string): Directory {
  return {
    channels() {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return [];
      return [...guild.channels.cache.values()]
        .filter(
          (channel) =>
            channel.type === ChannelType.GuildText ||
            channel.type === ChannelType.GuildAnnouncement,
        )
        .sort((a, b) =>
          'position' in a && 'position' in b ? a.position - b.position : 0,
        )
        .map((channel) => ({ id: channel.id, name: channel.name }));
    },
    async names(userIds) {
      const found = new Map<string, string>();
      await Promise.all(
        [...new Set(userIds)].map(async (id) => {
          try {
            const user =
              client.users.cache.get(id) ?? (await client.users.fetch(id));
            found.set(id, user.globalName ?? user.username);
          } catch {
            // Left the server or never existed: shown as the ID.
          }
        }),
      );
      return found;
    },
  };
}
