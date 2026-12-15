import { describe, expect, it } from 'vitest';
import { APP_NAME, startupMessage } from '../src/index.js';

describe('empty app', () => {
  it('names itself', () => {
    expect(APP_NAME).toBe('AK Notifier');
    expect(startupMessage()).toContain(APP_NAME);
  });
});
