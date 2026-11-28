import { afterEach, expect, test } from 'vitest';
import { isUniqueViolation } from '../src/db/errors.ts';
import { users } from '../src/db/schema.ts';
import { createTestApp, insertUser, type TestApp } from './support/test-app.ts';

let testApp: TestApp | undefined;

afterEach(async () => {
  await testApp?.close();
});

test('recognizes a duplicate value for a specific column', async () => {
  testApp = await createTestApp();
  const user = await insertUser(testApp.db, { username: 'ada' });

  const error = await testApp.db
    .insert(users)
    .values({ ...user, id: 'another-id', webauthnUserId: 'another-handle' })
    .catch((caught: unknown) => caught);

  expect(isUniqueViolation(error, 'users.username')).toBe(true);
  expect(isUniqueViolation(error, 'passkeys.id')).toBe(false);
  expect(isUniqueViolation(new Error('something else'), 'users.username')).toBe(false);
});
