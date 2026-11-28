/**
 * Decides whether the passkey autofill request may be restarted after it
 * failed. Restarting keeps the autofill menu working on a page left open, and
 * the budget stops a tight loop when every attempt fails (server down, rate
 * limited). A user action calls reset() to start a fresh budget.
 */
export function createRearmPolicy(options: { maxAttempts: number; windowMs: number }) {
  let attempts: number[] = [];

  return {
    allow(now: number): boolean {
      attempts = attempts.filter((time) => now - time < options.windowMs);
      if (attempts.length >= options.maxAttempts) {
        return false;
      }
      attempts.push(now);
      return true;
    },

    reset(): void {
      attempts = [];
    },
  };
}
