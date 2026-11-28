import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { passkeys, users } from '../src/db/schema.ts';
import { createClient, createTestApp, insertUser, type TestApp } from './support/test-app.ts';
import {
  fakeRegistrationResponse,
  registerAccount,
  verifiedRegistration,
} from './support/webauthn.ts';

vi.mock('@simplewebauthn/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@simplewebauthn/server')>();
  return { ...actual, verifyRegistrationResponse: vi.fn() };
});

let testApp: TestApp;

beforeEach(async () => {
  testApp = await createTestApp();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(verifyRegistrationResponse).mockReset();
  await testApp.close();
});

async function startRegistration(client: ReturnType<typeof createClient>, username = 'ada') {
  const response = await client.post('/api/registration/options', {
    username,
    displayName: 'Ada Lovelace',
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ challenge: string }>();
}

function verifyAs(client: ReturnType<typeof createClient>, credentialId: string) {
  return client.post('/api/registration/verify', {
    response: fakeRegistrationResponse(credentialId),
  });
}

describe('account registration', () => {
  test('creates the account, stores the passkey and signs the user in', async () => {
    const client = createClient(testApp.app);

    const options = await startRegistration(client);
    const anonymousToken = client.cookies.get('sid');
    expect(options).toMatchObject({
      rp: { id: 'localhost', name: 'Passkey Server' },
      user: { name: 'ada', displayName: 'Ada Lovelace' },
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });

    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(
      verifiedRegistration({ credentialId: 'cred-1' }),
    );
    const verify = await verifyAs(client, 'cred-1');

    expect(verify.statusCode).toBe(201);
    expect(verify.json().user).toMatchObject({ username: 'ada', displayName: 'Ada Lovelace' });
    expect(verifyRegistrationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: ['http://localhost:3000'],
        expectedRPID: 'localhost',
        requireUserVerification: true,
      }),
    );

    // Signing in issues a new session token rather than upgrading the anonymous one.
    expect(client.cookies.get('sid')).not.toBe(anonymousToken);
    expect((await client.get('/api/session')).json().user.username).toBe('ada');

    const [passkey] = await testApp.db.select().from(passkeys);
    expect(passkey).toMatchObject({
      id: 'cred-1',
      name: 'Synced passkey',
      counter: 0,
      deviceType: 'multiDevice',
      backedUp: true,
      transports: ['internal', 'hybrid'],
    });
  });

  test('normalizes the username and rejects invalid ones', async () => {
    const client = createClient(testApp.app);

    const user = await registerAccount(client, { username: '  Ada.L ', credentialId: 'cred-1' });
    expect(user.username).toBe('ada.l');

    const invalid = await client.post('/api/registration/options', {
      username: 'a!',
      displayName: 'Ada',
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toEqual({
      code: 'INVALID_REQUEST',
      message: 'Check these fields and try again: username.',
    });
  });

  test('refuses a username that is already taken', async () => {
    await insertUser(testApp.db, { username: 'ada' });

    const response = await createClient(testApp.app).post('/api/registration/options', {
      username: 'ada',
      displayName: 'Ada',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('USERNAME_TAKEN');
  });

  test('refuses the username if someone claims it before verification finishes', async () => {
    const client = createClient(testApp.app);
    await startRegistration(client);
    await insertUser(testApp.db, { username: 'ada' });

    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(
      verifiedRegistration({ credentialId: 'cred-1' }),
    );
    const verify = await verifyAs(client, 'cred-1');

    expect(verify.statusCode).toBe(409);
    expect(verify.json().error.code).toBe('USERNAME_TAKEN');
    expect(await testApp.db.select().from(passkeys)).toEqual([]);
  });

  test('does not create an account when verification fails', async () => {
    const client = createClient(testApp.app);
    await startRegistration(client);

    vi.mocked(verifyRegistrationResponse).mockRejectedValueOnce(
      new Error('Unexpected registration response origin "https://evil.example"'),
    );
    const verify = await verifyAs(client, 'cred-1');

    expect(verify.statusCode).toBe(400);
    expect(verify.json().error).toEqual({
      code: 'REGISTRATION_FAILED',
      message: 'Your passkey could not be verified. Try again.',
    });
    expect(await testApp.db.select().from(users)).toEqual([]);
  });

  test('rejects a body that is not a WebAuthn credential', async () => {
    const client = createClient(testApp.app);
    await startRegistration(client);

    const verify = await client.post('/api/registration/verify', {
      response: { id: 'cred-1', type: 'password' },
    });

    expect(verify.statusCode).toBe(400);
    expect(verify.json().error.code).toBe('INVALID_REQUEST');
    expect(verifyRegistrationResponse).not.toHaveBeenCalled();
  });
});

describe('registration challenges', () => {
  test('can only be used once, even after a failed attempt', async () => {
    const client = createClient(testApp.app);
    await startRegistration(client);
    vi.mocked(verifyRegistrationResponse).mockRejectedValueOnce(new Error('bad signature'));
    await verifyAs(client, 'cred-1');

    const retry = await verifyAs(client, 'cred-1');

    expect(retry.statusCode).toBe(400);
    expect(retry.json().error.code).toBe('CHALLENGE_NOT_FOUND');
    expect(verifyRegistrationResponse).toHaveBeenCalledTimes(1);
  });

  test('expire after the configured time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const client = createClient(testApp.app);
    await startRegistration(client);

    vi.setSystemTime(Date.now() + 301_000);
    const verify = await verifyAs(client, 'cred-1');

    expect(verify.statusCode).toBe(400);
    expect(verify.json().error.code).toBe('CHALLENGE_EXPIRED');
    expect(verifyRegistrationResponse).not.toHaveBeenCalled();
  });

  test('are bound to the session that requested them', async () => {
    await startRegistration(createClient(testApp.app));

    const verify = await verifyAs(createClient(testApp.app), 'cred-1');

    expect(verify.statusCode).toBe(400);
    expect(verify.json().error.code).toBe('CHALLENGE_NOT_FOUND');
  });
});

describe('registration hardening', () => {
  test('two browsers racing for one username: one gets it, the other a 409', async () => {
    const first = createClient(testApp.app);
    const second = createClient(testApp.app);
    await startRegistration(first);
    await startRegistration(second);
    // Hold both verifications until each has started, so both requests reach
    // the database write at the same moment.
    let arrived = 0;
    let releaseBoth = () => {};
    const bothArrived = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    vi.mocked(verifyRegistrationResponse).mockImplementation(async ({ response }) => {
      arrived += 1;
      if (arrived === 2) {
        releaseBoth();
      }
      await bothArrived;
      return verifiedRegistration({ credentialId: response.id });
    });

    const results = await Promise.all([verifyAs(first, 'cred-1'), verifyAs(second, 'cred-2')]);

    expect(results.map((result) => result.statusCode).sort()).toEqual([201, 409]);
    expect(await testApp.db.select().from(users)).toHaveLength(1);
  });

  test('keeps only known transports, once each', async () => {
    const client = createClient(testApp.app);
    await startRegistration(client);
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(
      verifiedRegistration({
        credentialId: 'cred-1',
        transports: ['usb', 'usb', 'x'.repeat(500), 'internal', 'carrier-pigeon'],
      }),
    );

    await verifyAs(client, 'cred-1');

    const [passkey] = await testApp.db.select().from(passkeys);
    expect(passkey?.transports).toEqual(['usb', 'internal']);
  });

  test('uses a __Host- cookie with Secure, HttpOnly and SameSite=Lax outside localhost', async () => {
    const secureApp = await createTestApp({
      RP_ID: 'example.com',
      EXPECTED_ORIGINS: 'https://example.com',
    });
    try {
      const client = createClient(secureApp.app, { origin: 'https://example.com' });
      const response = await client.post('/api/registration/options', {
        username: 'ada',
        displayName: 'Ada',
      });

      expect(response.statusCode).toBe(200);
      expect(response.cookies).toEqual([
        expect.objectContaining({
          name: '__Host-sid',
          path: '/',
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        }),
      ]);
    } finally {
      await secureApp.close();
    }
  });

  test('rate limits the ceremony endpoints', async () => {
    const limitedApp = await createTestApp({ AUTH_RATE_LIMIT_PER_MINUTE: '2' });
    try {
      const client = createClient(limitedApp.app);
      const body = { username: 'ada', displayName: 'Ada' };
      await client.post('/api/registration/options', body);
      await client.post('/api/registration/options', body);

      const limited = await client.post('/api/registration/options', body);

      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await limitedApp.close();
    }
  });
});
