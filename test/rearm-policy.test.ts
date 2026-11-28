import { expect, test } from 'vitest';
import { createRearmPolicy } from '../web/src/rearm-policy.ts';

test('allows a few restarts, then stops until the window passes', () => {
  const policy = createRearmPolicy({ maxAttempts: 3, windowMs: 60_000 });

  expect([0, 1_000, 2_000, 3_000].map((now) => policy.allow(now))).toEqual([
    true,
    true,
    true,
    false,
  ]);
  expect(policy.allow(59_999)).toBe(false);
  expect(policy.allow(60_000)).toBe(true);
});

test('a user action starts a fresh budget', () => {
  const policy = createRearmPolicy({ maxAttempts: 1, windowMs: 60_000 });
  policy.allow(0);

  policy.reset();

  expect(policy.allow(1)).toBe(true);
});
