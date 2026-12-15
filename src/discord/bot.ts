import {
  type ChatInputCommandInteraction,
  Client,
  DiscordAPIError,
  DiscordjsErrorCodes,
  Events,
  GatewayIntentBits,
  type Interaction,
  MessageFlags,
} from 'discord.js';
import { buildAlertMessage } from '../core/alert.js';
import { resolveTheme, soundEffectsOn } from '../core/cards.js';
import { errorMessage } from '../core/logger.js';
import { filtersFor } from '../providers/filters.js';
import { buildStatusReport } from '../core/status.js';
import { commands } from './commands.js';
import type { BotDeps } from './deps.js';
import { Interactions } from './interactions.js';
import { cardAttachment, toDiscordMessage } from './sender.js';
import { statusView } from './status-view.js';

export type { BotDeps } from './deps.js';

export function createDiscordClient(): Client {
  return new Client({
    // Guilds only: no privileged intents (PLAN.md section 9).
    intents: [GatewayIntentBits.Guilds],
    // A safety net. Every message also sets its own exact list.
    allowedMentions: { parse: [] },
    enforceNonce: true,
  });
}

/** Logs in, waits until Discord is ready, and registers the commands in the home server. */
export async function connectBot(client: Client, deps: BotDeps): Promise<void> {
  const { log, config } = deps;
  const interactions = new Interactions(deps);
  client.on(Events.InteractionCreate, (interaction) => {
    handleInteraction(interaction, deps, interactions).catch(
      (error: unknown) => {
        log.error('Command failed', { error });
      },
    );
  });
  client.on(Events.Error, (error) =>
    log.error('Discord connection error', { error }),
  );
  client.on(Events.Warn, (message) => log.warn(message));
  client.on(Events.GuildCreate, (guild) => {
    if (guild.id !== config.guildId) {
      log.warn('Added to a server that is not the home server; ignoring it', {
        server: guild.id,
      });
    }
  });

  const ready = new Promise<void>((resolve) =>
    client.once(Events.ClientReady, () => resolve()),
  );
  try {
    await client.login(config.discordToken);
  } catch (error) {
    throw new Error(loginProblem(error), { cause: error });
  }
  await ready;
  log.info('Connected to Discord', { as: client.user?.tag });

  const guild = await client.guilds
    .fetch(config.guildId)
    .catch(() => undefined);
  if (!guild) {
    log.error(
      'The bot is not in the server named by DISCORD_GUILD_ID. Invite it with the link in docs/SETUP.md.',
    );
    return;
  }
  await guild.commands.set(commands.map((command) => command.toJSON()));
  log.info('Commands registered', {
    server: guild.name,
    commands: commands.length,
  });
}

async function handleInteraction(
  interaction: Interaction,
  deps: BotDeps,
  interactions: Interactions,
): Promise<void> {
  if (interaction.guildId !== deps.config.guildId) {
    if (interaction.isRepliable()) {
      await interaction.reply({
        content: 'This bot only works in its home server.',
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === 'status')
      return handleStatus(interaction, deps);
    if (interaction.commandName === 'test')
      return handleTest(interaction, deps);
  }
  await interactions.handle(interaction);
}

export async function handleStatus(
  interaction: ChatInputCommandInteraction,
  deps: BotDeps,
): Promise<void> {
  if (interaction.user.id !== deps.config.ownerId) {
    await interaction.reply({
      content: 'Only the owner can use /status.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const report = buildStatusReport(
    deps.store,
    deps.providers,
    deps.clock.now(),
    deps.startedAt,
    deps.version,
  );
  const labels = new Map(
    deps.providers.map((provider) => [provider.id, provider.label]),
  );
  await interaction.reply({
    components: [statusView(report, labels)],
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
}

export async function handleTest(
  interaction: ChatInputCommandInteraction,
  deps: BotDeps,
): Promise<void> {
  const reply = (content: string) =>
    interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });

  const followId = Number(interaction.options.getString('follow', true));
  const follow = Number.isInteger(followId)
    ? deps.store.getFollow(followId)
    : undefined;
  if (!follow) {
    await reply(
      'Pick something from the list. Nothing is followed yet if the list is empty.',
    );
    return;
  }
  const source = deps.store.getSource(follow.sourceId);
  const provider = deps.providers.find(
    (candidate) => candidate.id === source?.provider,
  );
  if (!source || !provider) {
    await reply('That follow points to a source this version cannot read.');
    return;
  }
  const event = deps.store.latestEvent(source.id);
  if (!event) {
    await reply(
      `Nothing to preview yet: the first check of ${source.title} hasn't run. Try again in a minute.`,
    );
    return;
  }
  const pings = deps.store
    .subscribers(follow.id)
    .filter((subscriber) => subscriber.mode === 'ping')
    .map((subscriber) => subscriber.userId);
  const data = provider.card(
    event,
    source,
    filtersFor(provider, follow.filters),
  );
  const alert = buildAlertMessage(data, pings);
  if (!deps.cards) {
    const message = toDiscordMessage(alert);
    await interaction.reply({
      content: message.content ?? '',
      components: message.components ?? [],
      // A private preview: nobody is pinged, whatever it says.
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral | MessageFlags.SuppressEmbeds,
    });
    return;
  }

  // Drawing the card can take longer than Discord waits for an answer.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const card = await deps.cards.make(data, {
    category: provider.category,
    theme: resolveTheme(deps.store, follow.theme, provider.category),
    soundEffects: soundEffectsOn(deps.store),
  });
  const message = toDiscordMessage(alert);
  const file = cardAttachment(card, deps.cards.dir);
  await interaction.editReply({
    content: message.content ?? '',
    components: message.components ?? [],
    files: file ? [file] : [],
    allowedMentions: { parse: [] },
  });
}

/** What went wrong at login, in words that say what to do. Never includes the token. */
export function loginProblem(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (
    code === DiscordjsErrorCodes.TokenInvalid ||
    (error instanceof DiscordAPIError && error.status === 401)
  ) {
    return 'Discord rejected DISCORD_TOKEN. Reset the token on the Bot page of the Developer Portal, put the new one in .env, and run scripts/deploy.sh.';
  }
  if (code === DiscordjsErrorCodes.DisallowedIntents) {
    return 'Discord refused the intents the bot asked for. It needs no privileged intents: see docs/SETUP.md, step 2.';
  }
  return `Could not connect to Discord (${errorMessage(error)}). Check the server's internet connection. Docker restarts the bot and it tries again.`;
}
