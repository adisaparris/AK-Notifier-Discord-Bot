// Spaces out requests to one service, so a check of many sources stays under
// its limit: MangaDex at 2 a second, TVmaze under 20 per 10 seconds.

export class Pacer {
  private readonly gapMs: number;
  private next = 0;

  constructor(gapMs: number) {
    this.gapMs = gapMs;
  }

  /** Resolves when the next request may go. */
  async wait(): Promise<void> {
    if (this.gapMs <= 0) return;
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gapMs;
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
  }
}
