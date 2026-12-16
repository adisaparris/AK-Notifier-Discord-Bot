import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  ContainerBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import { expect } from 'vitest';

// A click, select, form or command as discord.js hands it over, with only
// what the bot's menus use, and helpers to read what they answered.

export type Json = Record<string, unknown>;

export function walk(node: unknown, found: Json[] = []): Json[] {
  if (Array.isArray(node)) for (const child of node) walk(child, found);
  else if (node && typeof node === 'object') {
    const object = node as Json;
    if (typeof object.type === 'number') found.push(object);
    for (const key of ['components', 'component', 'accessory'])
      if (key in object) walk(object[key], found);
  }
  return found;
}

export const ids = (all: Json[]) =>
  all.map((component) => component.custom_id).filter(Boolean) as string[];

export const textOf = (all: Json[]) =>
  all
    .map((component) =>
      typeof component.content === 'string' ? component.content : '',
    )
    .join('\n');

export function inLimits(view: ContainerBuilder): Json[] {
  const all = walk([view.toJSON()]);
  expect(all.length).toBeLessThanOrEqual(40);
  expect(textOf(all).length).toBeLessThanOrEqual(4000);
  return all;
}

/** A click or form as discord.js hands it over, with only what the bot uses. */
export class FakeInteraction {
  deferred = false;
  replied = false;
  readonly answers: { how: string; payload: unknown }[] = [];
  modal: ModalBuilder | undefined;
  readonly user: { id: string };
  readonly customId: string;
  readonly values: string[];
  readonly message: {
    content: string;
    flags: { has: () => boolean };
  };
  readonly fields: {
    getTextInputValue: (key: string) => string;
    getStringSelectValues: (key: string) => readonly string[];
  };
  private readonly kind: 'button' | 'select' | 'modal' | 'command';

  constructor(
    kind: 'button' | 'select' | 'modal' | 'command',
    userId: string,
    customId = '',
    options: {
      v2?: boolean;
      content?: string;
      values?: Record<string, string | string[]>;
      /** What was picked in a select menu. */
      picked?: string[];
    } = {},
  ) {
    this.kind = kind;
    this.values = options.picked ?? [];
    this.user = { id: userId };
    this.customId = customId;
    this.message = {
      content: options.content ?? '',
      flags: { has: () => options.v2 ?? true },
    };
    const values = options.values ?? {};
    this.fields = {
      getTextInputValue: (key) => String(values[key] ?? ''),
      getStringSelectValues: (key) => {
        const value = values[key];
        return Array.isArray(value) ? value : [];
      },
    };
  }

  isMessageComponent() {
    return this.kind === 'button' || this.kind === 'select';
  }
  isModalSubmit() {
    return this.kind === 'modal';
  }
  isFromMessage() {
    return this.kind === 'modal';
  }
  isButton() {
    return this.kind === 'button';
  }
  isStringSelectMenu() {
    return this.kind === 'select';
  }
  isChatInputCommand() {
    return this.kind === 'command';
  }
  isAutocomplete() {
    return false;
  }
  isChannelSelectMenu() {
    return false;
  }
  isRepliable() {
    return true;
  }
  /** A command's name is given as its customId. */
  get commandName() {
    return this.customId;
  }
  showModal(modal: ModalBuilder) {
    this.modal = modal;
    this.replied = true;
    return Promise.resolve();
  }
  deferUpdate() {
    this.deferred = true;
    return Promise.resolve();
  }
  deferReply() {
    this.deferred = true;
    return Promise.resolve();
  }
  private answer(how: string, payload: unknown) {
    this.answers.push({ how, payload });
    this.replied = true;
    return Promise.resolve();
  }
  update(payload: unknown) {
    return this.answer('update', payload);
  }
  reply(payload: unknown) {
    return this.answer('reply', payload);
  }
  editReply(payload: unknown) {
    return this.answer('editReply', payload);
  }

  /** Every component in the last answer. */
  last(): Json[] {
    const payload = this.answers.at(-1)?.payload as
      { components?: unknown[] } | undefined;
    return walk(
      (payload?.components ?? []).map((component) =>
        component &&
        typeof component === 'object' &&
        'toJSON' in component &&
        typeof component.toJSON === 'function'
          ? (component.toJSON as () => unknown)()
          : component,
      ),
    );
  }

  get asButton(): ButtonInteraction {
    return this as unknown as ButtonInteraction;
  }
  get asModal(): ModalSubmitInteraction {
    return this as unknown as ModalSubmitInteraction;
  }
  get asSelect(): StringSelectMenuInteraction {
    return this as unknown as StringSelectMenuInteraction;
  }
  get asCommand(): ChatInputCommandInteraction {
    return this as unknown as ChatInputCommandInteraction;
  }
}
