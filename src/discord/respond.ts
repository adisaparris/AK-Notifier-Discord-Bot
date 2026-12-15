import {
  type AttachmentPayload,
  type ContainerBuilder,
  type Interaction,
  MessageFlags,
  type RepliableInteraction,
} from 'discord.js';
import { noticeView } from './views.js';

// One way to answer with a menu: change the menu that was clicked, or open a
// new private one (for a command, or a button under an alert).

/** The interaction came from a click in one of the bot's menus. */
function fromMenu(interaction: Interaction): boolean {
  if (interaction.isMessageComponent())
    return interaction.message.flags.has(MessageFlags.IsComponentsV2);
  if (interaction.isModalSubmit() && interaction.isFromMessage())
    return interaction.message.flags.has(MessageFlags.IsComponentsV2);
  return false;
}

export async function respond(
  interaction: RepliableInteraction,
  menu: ContainerBuilder,
  files?: AttachmentPayload[],
): Promise<void> {
  const payload = {
    components: [menu],
    allowedMentions: { parse: [] },
    ...(files ? { files } : {}),
  };
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({
      ...payload,
      flags: MessageFlags.IsComponentsV2,
    });
    return;
  }
  if (
    fromMenu(interaction) &&
    (interaction.isMessageComponent() ||
      (interaction.isModalSubmit() && interaction.isFromMessage()))
  ) {
    await interaction.update(payload);
    return;
  }
  await interaction.reply({
    ...payload,
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
  });
}

/** A short answer in place of the menu, or privately. */
export function say(
  interaction: RepliableInteraction,
  content: string,
  tone: 'info' | 'problem' = 'info',
): Promise<void> {
  return respond(interaction, noticeView(content, tone));
}

/** Holds the answer open while something slow runs: up to 15 minutes. */
export async function hold(
  interaction: RepliableInteraction,
  how: 'update' | 'new',
): Promise<void> {
  if (interaction.deferred || interaction.replied) return;
  if (
    how === 'update' &&
    fromMenu(interaction) &&
    (interaction.isMessageComponent() ||
      (interaction.isModalSubmit() && interaction.isFromMessage()))
  ) {
    await interaction.deferUpdate();
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
}
