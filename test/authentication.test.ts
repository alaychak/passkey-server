import { createHash } from 'node:crypto';
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { passkeys, sessions, users } from '../src/db/schema.ts';
import { createClient, createTestApp, type TestApp } from './support/test-app.ts';
import {
  fakeAuthenticationResponse,
  registerAccount,
  verifiedAuthentication,
} from './support/webauthn.ts';

vi.mock('@simplewebauthn/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@simplewebauthn/server')>();
  return { ...actual, verifyRegistrationResponse: vi.fn(), verifyAuthenticationResponse: vi.fn() };
});

let testApp: TestApp;

beforeEach(async () => {
  testApp = await createTestApp();
  // Two accounts, each registered from its own browser.
  await registerAccount(createClient(testApp.app), { username: 'ada', credentialId: 'cred-ada' });
  await registerAccount(createClient(testApp.app), { username: 'bob', credentialId: 'cred-bob' });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(verifyRegistrationResponse).mockReset();
  vi.mocked(verifyAuthenticationResponse).mockReset();
  await testApp.close();
});

async function userHandleOf(username: string): Promise<string> {
  const user = await testApp.db.query.users.findFirst({ where: eq(users.username, username) });
  if (!user) {
    throw new Error(`No user ${username}`);
  }
  return user.webauthnUserId;
}

async function startSignIn(client: ReturnType<typeof createClient>, username?: string) {
  const response = await client.post('/api/authentication/options', username ? { username } : {});
  expect(response.statusCode).toBe(200);
  return response.json<{ challenge: string; allowCredentials?: { id: string }[] }>();
}

/**
 * Answers the pending challenge with a passkey. Like a browser using a
 * discoverable passkey, it reports the owner's user handle unless told
 * otherwise; pass null to leave the user handle out.
 */
async function answerWith(
  client: ReturnType<typeof createClient>,
  credentialId: string,
  userHandle?: string | null,
) {
  let handle = userHandle ?? undefined;
  if (userHandle === undefined) {
    const passkey = await testApp.db.query.passkeys.findFirst({
      where: eq(passkeys.id, credentialId),
      with: { user: true },
    });
    handle = passkey?.user.webauthnUserId;
  }
  return client.post('/api/authentication/verify', {
    response: fakeAuthenticationResponse(credentialId, handle),
  });
}

describe('sign-in without a username', () => {
  test('finds the account from the credential ID, not from the session', async () => {
    // A browser that has never seen either account, like a laptop showing a
    // QR code that a phone answers.
    const laptop = createClient(testApp.app);
    const options = await startSignIn(laptop);
    expect(options.allowCredentials ?? []).toEqual([]);

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce(
      verifiedAuthentication({ credentialId: 'cred-bob' }),
    );
    const verify = await answerWith(laptop, 'cred-bob', await userHandleOf('bob'));

    expect(verify.statusCode).toBe(200);
    expect(verify.json().user.username).toBe('bob');
    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: ['http://localhost:3000'],
        expectedRPID: 'localhost',
        requireUserVerification: true,
        credential: {
          id: 'cred-bob',
          publicKey: new Uint8Array([1, 2, 3, 4]),
          counter: 0,
          transports: ['internal', 'hybrid'],
        },
      }),
    );
    expect((await laptop.get('/api/session')).json().user.username).toBe('bob');
  });

  test('requires a user handle, since nothing else identified the account', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);

    const verify = await answerWith(client, 'cred-ada', null);

    expect(verify.statusCode).toBe(401);
    expect(verify.json().error.code).toBe('AUTHENTICATION_FAILED');
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  test('rejects a user handle that does not match the passkey owner', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);

    const verify = await answerWith(client, 'cred-ada', await userHandleOf('bob'));

    expect(verify.statusCode).toBe(401);
    expect(verify.json().error.code).toBe('AUTHENTICATION_FAILED');
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  test('reports a passkey this server does not know', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);

    const verify = await answerWith(client, 'cred-deleted');

    expect(verify.statusCode).toBe(401);
    expect(verify.json().error.code).toBe('PASSKEY_NOT_RECOGNIZED');
    expect((await client.get('/api/session')).statusCode).toBe(401);
  });
});

describe('sign-in with a username', () => {
  test('accepts an assertion without a user handle', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client, 'ada');

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce(
      verifiedAuthentication({ credentialId: 'cred-ada' }),
    );
    const verify = await answerWith(client, 'cred-ada', null);

    expect(verify.statusCode).toBe(200);
    expect(verify.json().user.username).toBe('ada');
  });

  test("limits the prompt to that account's passkeys", async () => {
    const client = createClient(testApp.app);

    const options = await startSignIn(client, 'Ada');

    expect(options.allowCredentials).toEqual([
      { id: 'cred-ada', type: 'public-key', transports: ['internal', 'hybrid'] },
    ]);
  });

  test("rejects another account's passkey", async () => {
    const client = createClient(testApp.app);
    await startSignIn(client, 'ada');

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce(
      verifiedAuthentication({ credentialId: 'cred-bob' }),
    );
    const verify = await answerWith(client, 'cred-bob', await userHandleOf('bob'));

    expect(verify.statusCode).toBe(401);
    expect(verify.json().error.code).toBe('AUTHENTICATION_FAILED');
  });

  test('reports an unknown username', async () => {
    const response = await createClient(testApp.app).post('/api/authentication/options', {
      username: 'nobody',
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('ACCOUNT_NOT_FOUND');
  });
});

describe('after a successful assertion', () => {
  test('stores the new counter, backup state and last-used time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    const client = createClient(testApp.app);
    await startSignIn(client);

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce(
      verifiedAuthentication({
        credentialId: 'cred-ada',
        newCounter: 7,
        deviceType: 'singleDevice',
        backedUp: false,
      }),
    );
    await answerWith(client, 'cred-ada');

    const passkey = await testApp.db.query.passkeys.findFirst({
      where: eq(passkeys.id, 'cred-ada'),
    });
    expect(passkey).toMatchObject({
      counter: 7,
      deviceType: 'singleDevice',
      backedUp: false,
      lastUsedAt: new Date('2026-11-27T12:00:00Z'),
    });
  });

  test('replaces the anonymous session with a signed-in one', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);
    const anonymousToken = client.cookies.get('sid') ?? '';

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce(
      verifiedAuthentication({ credentialId: 'cred-ada' }),
    );
    await answerWith(client, 'cred-ada');

    expect(client.cookies.get('sid')).not.toBe(anonymousToken);
    const anonymousId = createHash('sha256').update(anonymousToken).digest('base64url');
    const anonymousSession = await testApp.db.query.sessions.findFirst({
      where: eq(sessions.id, anonymousId),
    });
    expect(anonymousSession).toBeUndefined();
  });
});

describe('failed assertions', () => {
  test('leave the counter untouched and the user signed out', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);

    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(
      new Error('Response counter value 0 was lower than expected 3'),
    );
    const verify = await answerWith(client, 'cred-ada');

    expect(verify.statusCode).toBe(401);
    expect(verify.json().error).toEqual({
      code: 'AUTHENTICATION_FAILED',
      message: 'Your passkey could not be verified. Try again.',
    });
    const passkey = await testApp.db.query.passkeys.findFirst({
      where: eq(passkeys.id, 'cred-ada'),
    });
    expect(passkey?.counter).toBe(0);
    expect(passkey?.lastUsedAt).toBeNull();
    expect((await client.get('/api/session')).statusCode).toBe(401);
  });

  test('cannot reuse a challenge in the same session', async () => {
    // The first attempt fails, so the session is not rotated and the replay
    // reaches the same session the challenge was bound to.
    const client = createClient(testApp.app);
    await startSignIn(client);
    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('bad signature'));
    const first = await answerWith(client, 'cred-ada');
    expect(first.statusCode).toBe(401);

    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(
      verifiedAuthentication({ credentialId: 'cred-ada' }),
    );
    const replay = await answerWith(client, 'cred-ada');

    expect(replay.statusCode).toBe(400);
    expect(replay.json().error.code).toBe('CHALLENGE_NOT_FOUND');
    expect(verifyAuthenticationResponse).toHaveBeenCalledTimes(1);
  });

  test('accepts only one of two simultaneous answers to a challenge', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(
      verifiedAuthentication({ credentialId: 'cred-ada' }),
    );

    const results = await Promise.all([
      answerWith(client, 'cred-ada'),
      answerWith(client, 'cred-ada'),
    ]);

    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 400]);
    expect(verifyAuthenticationResponse).toHaveBeenCalledTimes(1);
  });

  test('cannot use an expired challenge', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const client = createClient(testApp.app);
    await startSignIn(client);

    vi.setSystemTime(Date.now() + 301_000);
    const verify = await answerWith(client, 'cred-ada');

    expect(verify.statusCode).toBe(400);
    expect(verify.json().error.code).toBe('CHALLENGE_EXPIRED');
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  test('a newer challenge replaces the previous one in the same session', async () => {
    const client = createClient(testApp.app);
    await startSignIn(client);
    const latest = await startSignIn(client, 'ada');

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce(
      verifiedAuthentication({ credentialId: 'cred-ada' }),
    );
    await answerWith(client, 'cred-ada');

    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(
      expect.objectContaining({ expectedChallenge: latest.challenge }),
    );
  });
});
