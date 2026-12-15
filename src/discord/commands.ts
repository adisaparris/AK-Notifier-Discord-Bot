import { InteractionContextType, SlashCommandBuilder } from 'discord.js';

// Phase 1 commands. The rest of PLAN.md section 3 arrives in later phases.

export const statusCommand = new SlashCommandBuilder()
  .setName('status')
  .setDescription(
    'Source health, quota used today and recent problems (owner only)',
  )
  .setContexts(InteractionContextType.Guild)
  // Hidden from members without Administrator. The handler also checks the owner ID.
  .setDefaultMemberPermissions(0);

export const testCommand = new SlashCommandBuilder()
  .setName('test')
  .setDescription('Privately preview the alert for something being followed')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((option) =>
    option
      .setName('follow')
      .setDescription('What to preview')
      .setRequired(true)
      .setAutocomplete(true),
  );

export const commands = [statusCommand, testCommand];
