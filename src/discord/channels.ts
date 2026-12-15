import {
  ChannelType,
  PermissionFlagsBits,
  type RepliableInteraction,
} from 'discord.js';

/**
 * Why alerts can't go to a channel, or undefined if they can: the person must
 * be able to post there, and so must the bot.
 */
export async function channelProblem(
  interaction: RepliableInteraction,
  channelId: string,
): Promise<string | undefined> {
  if (!interaction.inCachedGuild())
    return 'Use this in the server, not in a DM.';
  const channel = await interaction.guild.channels
    .fetch(channelId)
    .catch(() => null);
  if (
    !channel ||
    (channel.type !== ChannelType.GuildText &&
      channel.type !== ChannelType.GuildAnnouncement)
  )
    return 'Alerts need a text or announcement channel. Pick one with the channel option.';
  const person = channel.permissionsFor(interaction.member);
  if (
    !person.has(PermissionFlagsBits.ViewChannel) ||
    !person.has(PermissionFlagsBits.SendMessages)
  )
    return `You can only send alerts to a channel you can post in, and <#${channel.id}> isn’t one.`;
  const me = interaction.guild.members.me;
  const bot = me ? channel.permissionsFor(me) : null;
  const missing = (
    [
      [PermissionFlagsBits.ViewChannel, 'View Channel'],
      [PermissionFlagsBits.SendMessages, 'Send Messages'],
      [PermissionFlagsBits.EmbedLinks, 'Embed Links'],
      [PermissionFlagsBits.AttachFiles, 'Attach Files'],
    ] as const
  )
    .filter(([flag]) => !bot?.has(flag))
    .map(([, name]) => name);
  if (missing.length > 0)
    return `The bot can’t post in <#${channel.id}>: it needs ${missing.join(', ')} there.`;
  return undefined;
}
