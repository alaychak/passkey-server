import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { passkeys, users } from '../src/db/schema.ts';
import { createSessionStore } from '../src/sessions/session-store.ts';
import { createClient, createTestApp, type TestApp } from './support/test-app.ts';
import {
  type FakeCredential,
  fakeRegistrationResponse,
  registerAccount,
  verifiedRegistration,
} from './support/webauthn.ts';

vi.mock('@simplewebauthn/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@simplewebauthn/server')>();
  return { ...actual, verifyRegistrationResponse: vi.fn() };
});

type Client = ReturnType<typeof createClient>;

let testApp: TestApp;
let ada: Client;

beforeEach(async () => {
  testApp = await createTestApp();
  ada = createClient(testApp.app);
  await registerAccount(ada, { username: 'ada', credentialId: 'cred-1' });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(verifyRegistrationResponse).mockReset();
  await testApp.close();
});

async function addPasskey(client: Client, credential: FakeCredential) {
  const options = await client.post('/api/passkeys/options');
  expect(options.statusCode).toBe(200);
  vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(verifiedRegistration(credential));
  return client.post('/api/passkeys', {
    response: fakeRegistrationResponse(credential.credentialId),
  });
}

async function listIds(client: Client): Promise<string[]> {
  const response = await client.get('/api/passkeys');
  return response.json<{ passkeys: { id: string }[] }>().passkeys.map(({ id }) => id);
}

describe('GET /api/passkeys', () => {
  test("lists the signed-in user's passkeys", async () => {
    const response = await ada.get('/api/passkeys');

    expect(response.statusCode).toBe(200);
    expect(response.json().passkeys).toEqual([
      {
        id: 'cred-1',
        name: 'Synced passkey',
        deviceType: 'multiDevice',
        backedUp: true,
        transports: ['internal', 'hybrid'],
        createdAt: expect.any(String),
        lastUsedAt: null,
      },
    ]);
  });

  test('requires a signed-in session', async () => {
    const response = await createClient(testApp.app).get('/api/passkeys');

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('NOT_SIGNED_IN');
  });
});

describe('adding a passkey', () => {
  test('excludes existing passkeys and reuses the account user handle', async () => {
    const user = await testApp.db.query.users.findFirst({ where: eq(users.username, 'ada') });

    const options = await ada.post('/api/passkeys/options');

    expect(options.json()).toMatchObject({
      user: { id: user?.webauthnUserId, name: 'ada' },
      excludeCredentials: [{ id: 'cred-1', type: 'public-key' }],
    });
  });

  test('stores the new passkey with a name based on its type', async () => {
    const response = await addPasskey(ada, {
      credentialId: 'cred-2',
      deviceType: 'singleDevice',
      backedUp: false,
      transports: ['usb'],
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().passkey).toMatchObject({
      id: 'cred-2',
      name: 'Security key',
      backedUp: false,
    });
    expect(await listIds(ada)).toEqual(['cred-1', 'cred-2']);
  });

  test('refuses a passkey that is already registered', async () => {
    const response = await addPasskey(ada, { credentialId: 'cred-1' });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('PASSKEY_ALREADY_REGISTERED');
  });

  test('cannot finish with a challenge meant for a new account', async () => {
    await ada.post('/api/registration/options', { username: 'eve', displayName: 'Eve' });

    const response = await ada.post('/api/passkeys', {
      response: fakeRegistrationResponse('cred-eve'),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('CHALLENGE_NOT_FOUND');
    expect(verifyRegistrationResponse).toHaveBeenCalledTimes(1);
  });
});

describe('renaming a passkey', () => {
  test('trims and saves the new name', async () => {
    const response = await ada.patch('/api/passkeys/cred-1', { name: '  Work laptop ' });

    expect(response.statusCode).toBe(200);
    expect(response.json().passkey.name).toBe('Work laptop');
  });

  test('rejects an empty name', async () => {
    const response = await ada.patch('/api/passkeys/cred-1', { name: '   ' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
  });

  test("cannot rename another user's passkey", async () => {
    const bob = createClient(testApp.app);
    await registerAccount(bob, { username: 'bob', credentialId: 'cred-bob' });

    const response = await bob.patch('/api/passkeys/cred-1', { name: 'Mine now' });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('PASSKEY_NOT_FOUND');
    const passkey = await testApp.db.query.passkeys.findFirst({
      where: eq(passkeys.id, 'cred-1'),
    });
    expect(passkey?.name).toBe('Synced passkey');
  });
});

describe('deleting a passkey', () => {
  test('refuses to delete the last passkey', async () => {
    const response = await ada.delete('/api/passkeys/cred-1');

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toEqual({
      code: 'LAST_PASSKEY',
      message: 'You cannot remove your only passkey. Add another passkey first.',
    });
    expect(await listIds(ada)).toEqual(['cred-1']);
  });

  test('deletes a passkey when another one remains', async () => {
    await addPasskey(ada, { credentialId: 'cred-2' });

    const response = await ada.delete('/api/passkeys/cred-1');

    expect(response.statusCode).toBe(204);
    expect(await listIds(ada)).toEqual(['cred-2']);
    expect((await ada.delete('/api/passkeys/cred-2')).statusCode).toBe(409);
  });

  test('keeps at least one passkey when two deletions race', async () => {
    await addPasskey(ada, { credentialId: 'cred-2' });

    const results = await Promise.all([
      ada.delete('/api/passkeys/cred-1'),
      ada.delete('/api/passkeys/cred-2'),
    ]);

    expect(results.map((result) => result.statusCode).sort()).toEqual([204, 409]);
    expect(await listIds(ada)).toHaveLength(1);
  });

  test("cannot delete another user's passkey", async () => {
    const bob = createClient(testApp.app);
    await registerAccount(bob, { username: 'bob', credentialId: 'cred-bob' });
    await addPasskey(ada, { credentialId: 'cred-2' });

    const response = await bob.delete('/api/passkeys/cred-1');

    expect(response.statusCode).toBe(404);
    expect(await listIds(ada)).toEqual(['cred-1', 'cred-2']);
  });
});

describe('sensitive changes', () => {
  const ELEVEN_MINUTES = 11 * 60 * 1000;

  test('adding or removing a passkey needs a recent sign-in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await addPasskey(ada, { credentialId: 'cred-2' });

    vi.setSystemTime(Date.now() + ELEVEN_MINUTES);
    const options = await ada.post('/api/passkeys/options');
    const remove = await ada.delete('/api/passkeys/cred-2');

    expect(options.statusCode).toBe(403);
    expect(options.json().error.code).toBe('REAUTH_REQUIRED');
    expect(remove.statusCode).toBe(403);
    expect(remove.json().error.code).toBe('REAUTH_REQUIRED');
    expect(await listIds(ada)).toEqual(['cred-1', 'cred-2']);
  });

  test('listing and renaming still work on an older session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + ELEVEN_MINUTES);

    expect((await ada.get('/api/passkeys')).statusCode).toBe(200);
    expect((await ada.patch('/api/passkeys/cred-1', { name: 'Laptop' })).statusCode).toBe(200);
  });

  test('removing a passkey signs the account out everywhere else', async () => {
    await addPasskey(ada, { credentialId: 'cred-2' });
    const user = await testApp.db.query.users.findFirst({ where: eq(users.username, 'ada') });
    if (!user) {
      throw new Error('ada was not registered');
    }
    const store = createSessionStore(testApp.db, { signedInTtlMs: 60 * 60 * 1000 });
    const { token } = await store.create(user.id);
    const otherDevice = createClient(testApp.app);
    otherDevice.cookies.set('sid', token);
    const bob = createClient(testApp.app);
    await registerAccount(bob, { username: 'bob', credentialId: 'cred-bob' });

    const response = await ada.delete('/api/passkeys/cred-2');

    expect(response.statusCode).toBe(204);
    expect((await otherDevice.get('/api/session')).statusCode).toBe(401);
    expect((await ada.get('/api/session')).statusCode).toBe(200);
    expect((await bob.get('/api/session')).statusCode).toBe(200);
  });
});
