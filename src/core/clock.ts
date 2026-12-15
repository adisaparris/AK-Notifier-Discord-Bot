// Every time is a UTC timestamp in milliseconds. A clock is passed around
// instead of calling Date.now() directly, so tests and the demo can control time.

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

export class ManualClock implements Clock {
  private time: number;

  constructor(start: number) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  advance(ms: number): void {
    this.time += ms;
  }
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** UTC calendar day, used to count API calls per day. */
export function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
