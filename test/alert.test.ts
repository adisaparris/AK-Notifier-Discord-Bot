import { describe, expect, it } from 'vitest';
import {
  buildAlertMessage,
  plainText,
  TEXT_LINE_LIMIT,
  truncate,
} from '../src/core/alert.js';
import type { CardData } from '../src/providers/types.js';

const card = (overrides: Partial<CardData> = {}): CardData => ({
  label: 'New episode',
  name: 'Saltwater Kings',
  title: 'S2 E7: The Drowned Bell',
  facts: [],
  linkLabel: 'Watch',
  link: 'https://example.com/saltwater-kings/s2e7',
  ...overrides,
});

describe('alert text line', () => {
  it('puts the name first and the mentions last', () => {
    const message = buildAlertMessage(card(), [
      '200000000000000001',
      '200000000000000002',
    ]);
    expect(message.content).toBe(
      'Saltwater Kings: S2 E7: The Drowned Bell <@200000000000000001> <@200000000000000002>',
    );
    expect(message.allowedUserIds).toEqual([
      '200000000000000001',
      '200000000000000002',
    ]);
  });

  it('pings nobody when nobody is subscribed, whatever the title says', () => {
    const message = buildAlertMessage(
      card({ title: '@everyone @here <@200000000000000009>' }),
      [],
    );
    expect(message.allowedUserIds).toEqual([]);
    expect(message.content).not.toMatch(/@everyone|@here|<@\d+>/);
  });

  it('lists each person once', () => {
    const message = buildAlertMessage(card(), [
      '200000000000000001',
      '200000000000000001',
    ]);
    expect(message.allowedUserIds).toEqual(['200000000000000001']);
  });

  it('keeps the line to 100 characters before the mentions', () => {
    const message = buildAlertMessage(card({ title: 'x'.repeat(300) }), [
      '200000000000000001',
    ]);
    const [line] = message.content.split(' <@');
    expect(Array.from(line ?? '').length).toBeLessThanOrEqual(TEXT_LINE_LIMIT);
    expect(line?.endsWith('…')).toBe(true);
  });

  it('shows Markdown characters as typed', () => {
    expect(
      plainText('**bold** _it_ ~~gone~~ `code` [link](https://x.test)'),
    ).toBe(
      '\\*\\*bold\\*\\* \\_it\\_ \\~\\~gone\\~\\~ \\`code\\` \\[link](https://x.test)',
    );
    expect(plainText('# Not a heading')).toBe('\\# Not a heading');
  });

  it('does not split an emoji or a Japanese character when cutting', () => {
    const cut = truncate('葬送のフリーレン 🎉🎉🎉', 10);
    expect(Array.from(cut).length).toBeLessThanOrEqual(10);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('adds a link button only for web links', () => {
    expect(buildAlertMessage(card(), []).linkButton).toEqual({
      label: 'Watch',
      url: 'https://example.com/saltwater-kings/s2e7',
    });
    expect(
      buildAlertMessage(card({ link: 'javascript:alert(1)' }), []).linkButton,
    ).toBeUndefined();
  });

  it('uses the source’s own wording when it has one', () => {
    const message = buildAlertMessage(
      card({ text: 'Saltwater Kings S2 E7 is out now' }),
      [],
    );
    expect(message.content).toBe('Saltwater Kings S2 E7 is out now');
  });
});
