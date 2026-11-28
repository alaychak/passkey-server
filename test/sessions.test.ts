import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { sessions } from '../src/db/schema.ts';
import { createSessionStore } from '../src/sessions/session-store.ts';
import { createClient, createTestApp, insertUser, type TestApp } from './support/test-app.ts';

const HOUR = 60 * 60 * 1000;

let testApp: TestApp;

beforeEach(async () => {
  testApp = await createTestApp({ SESSION_TTL_HOURS: '2' });
});

afterEach(async () => {
  vi.useRealTimers();
  await testApp.close();
});

async function signedInClient() {
  const user = await insertUser(testApp.db, { username: 'ada', displayName: 'Ada Lovelace' });
  const store = createSessionStore(testApp.db, { signedInTtlMs: 2 * HOUR });
  const { token, session } = await store.create(user.id);
  const client = createClient(testApp.app);
  client.cookies.set('sid', token);
  return { client, user, token, session };
}

describe('GET /api/session', () => {
  test('returns 401 with a stable error code when there is no session', async () => {
    const response = await createClient(testApp.app).get('/api/session');

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'NOT_SIGNED_IN', message: 'Sign in to continue.' },
    });
  });

  test('returns the signed-in user', async () => {
    const { client, user } = await signedInClient();

    const response = await client.get('/api/session');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user: { id: user.id, username: 'ada', displayName: 'Ada Lovelace' },
    });
  });

  test('stores only a hash of the session token', async () => {
    const { token, session } = await signedInClient();

    expect(session.id).not.toBe(token);
    const rows = await testApp.db.select().from(sessions);
    expect(rows.map((row) => row.id)).toEqual([session.id]);
  });

  test('treats an expired session as signed out and deletes it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { client, session } = await signedInClient();

    vi.setSystemTime(Date.now() + 2 * HOUR + 1);
    const response = await client.get('/api/session');

    expect(response.statusCode).toBe(401);
    const row = await testApp.db.query.sessions.findFirst({ where: eq(sessions.id, session.id) });
    expect(row).toBeUndefined();
  });
});

describe('POST /api/session/sign-out', () => {
  test('deletes the session and clears the cookie', async () => {
    const { client } = await signedInClient();

    const response = await client.post('/api/session/sign-out');

    expect(response.statusCode).toBe(204);
    expect(response.cookies).toContainEqual(expect.objectContaining({ name: 'sid', value: '' }));
    expect(await testApp.db.select().from(sessions)).toEqual([]);
    expect((await client.get('/api/session')).statusCode).toBe(401);
  });

  test('rejects requests from another origin', async () => {
    const { client } = await signedInClient();
    const attacker = createClient(testApp.app, { origin: 'https://evil.example' });
    attacker.cookies.set('sid', client.cookies.get('sid') ?? '');

    const response = await attacker.post('/api/session/sign-out');

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('CROSS_ORIGIN_REQUEST');
    expect(await testApp.db.select().from(sessions)).toHaveLength(1);
  });

  test('rejects state-changing requests without an Origin header', async () => {
    const response = await testApp.app.inject({ method: 'POST', url: '/api/session/sign-out' });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('CROSS_ORIGIN_REQUEST');
  });
});

describe('error responses', () => {
  test('unknown routes return a JSON error', async () => {
    const response = await createClient(testApp.app).get('/api/nope');

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'There is nothing at this address.' },
    });
  });

  test('malformed JSON gets a generic message without internals', async () => {
    const response = await testApp.app.inject({
      method: 'POST',
      url: '/api/session/sign-out',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: '{not json',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: 'The request could not be read.' },
    });
  });
});
