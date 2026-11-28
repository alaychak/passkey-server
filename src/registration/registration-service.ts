import { randomBytes, randomUUID } from 'node:crypto';
import {
  type CredentialDeviceType,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  type VerifiedRegistrationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { eq } from 'drizzle-orm';
import type { Config } from '../config.ts';
import type { Database } from '../db/database.ts';
import { type Passkey, passkeys, type User, users } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { type ChallengeStore, challengeNotFound } from '../webauthn/challenge-store.ts';

export type RegistrationService = ReturnType<typeof createRegistrationService>;

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type RegistrationInfo = Extract<
  VerifiedRegistrationResponse,
  { verified: true }
>['registrationInfo'];

function usernameTaken(): AppError {
  return new AppError(409, 'USERNAME_TAKEN', 'That username is taken. Choose another one.');
}

function registrationFailed(cause?: unknown): AppError {
  return new AppError(
    400,
    'REGISTRATION_FAILED',
    'Your passkey could not be verified. Try again.',
    cause === undefined ? undefined : { cause },
  );
}

export function defaultPasskeyName(deviceType: CredentialDeviceType, transports: string[]): string {
  if (deviceType === 'multiDevice') {
    return 'Synced passkey';
  }
  if (transports.some((transport) => ['usb', 'nfc', 'ble'].includes(transport))) {
    return 'Security key';
  }
  return 'Device passkey';
}

async function insertPasskey(tx: Transaction, userId: string, info: RegistrationInfo) {
  const duplicate = await tx.query.passkeys.findFirst({
    where: eq(passkeys.id, info.credential.id),
    columns: { id: true },
  });
  if (duplicate) {
    throw new AppError(
      409,
      'PASSKEY_ALREADY_REGISTERED',
      'This passkey is already registered to an account.',
    );
  }

  const transports = info.credential.transports ?? [];
  const [passkey] = await tx
    .insert(passkeys)
    .values({
      id: info.credential.id,
      userId,
      name: defaultPasskeyName(info.credentialDeviceType, transports),
      publicKey: isoBase64URL.fromBuffer(info.credential.publicKey),
      counter: info.credential.counter,
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      transports,
    })
    .returning();
  if (!passkey) {
    throw new Error('Passkey insert returned no row');
  }
  return passkey;
}

export function createRegistrationService(deps: {
  db: Database;
  challenges: ChallengeStore;
  relyingParty: Config['relyingParty'];
}) {
  const { db, challenges, relyingParty } = deps;

  async function createOptions(options: {
    userName: string;
    userDisplayName: string;
    userID: Uint8Array<ArrayBuffer>;
    excludeCredentials?: { id: string; transports: string[] }[];
  }) {
    return generateRegistrationOptions({
      rpName: relyingParty.name,
      rpID: relyingParty.id,
      attestationType: 'none',
      authenticatorSelection: {
        // A discoverable credential is what makes sign-in without a username possible.
        residentKey: 'required',
        userVerification: 'required',
      },
      ...options,
    });
  }

  async function verify(expectedChallenge: string, response: RegistrationResponseJSON) {
    let verification: VerifiedRegistrationResponse;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: relyingParty.expectedOrigins,
        expectedRPID: relyingParty.id,
        requireUserVerification: true,
      });
    } catch (error) {
      throw registrationFailed(error);
    }
    if (!verification.verified) {
      throw registrationFailed();
    }
    return verification.registrationInfo;
  }

  return {
    async startAccountRegistration(
      sessionId: string,
      account: { username: string; displayName: string },
    ): Promise<PublicKeyCredentialCreationOptionsJSON> {
      const existing = await db.query.users.findFirst({
        where: eq(users.username, account.username),
        columns: { id: true },
      });
      if (existing) {
        throw usernameTaken();
      }

      const webauthnUserId = randomBytes(32);
      const options = await createOptions({
        userName: account.username,
        userDisplayName: account.displayName,
        userID: webauthnUserId,
      });
      await challenges.save(sessionId, 'registration', {
        challenge: options.challenge,
        pendingAccount: { ...account, webauthnUserId: isoBase64URL.fromBuffer(webauthnUserId) },
      });
      return options;
    },

    /**
     * Verifies the attestation and stores the new account and its first
     * passkey together. The account is only created once the passkey is proven,
     * so an abandoned ceremony leaves nothing behind.
     */
    async finishAccountRegistration(
      sessionId: string,
      response: RegistrationResponseJSON,
    ): Promise<{ user: User; passkey: Passkey }> {
      const stored = await challenges.consume(sessionId, 'registration');
      const pendingAccount = stored.pendingAccount;
      if (!pendingAccount) {
        throw challengeNotFound();
      }
      const info = await verify(stored.challenge, response);

      // A write transaction serializes these checks with the inserts, so two
      // people racing for the same username cannot both succeed.
      return db.transaction(async (tx) => {
        const taken = await tx.query.users.findFirst({
          where: eq(users.username, pendingAccount.username),
          columns: { id: true },
        });
        if (taken) {
          throw usernameTaken();
        }
        const [user] = await tx
          .insert(users)
          .values({ id: randomUUID(), ...pendingAccount })
          .returning();
        if (!user) {
          throw new Error('User insert returned no row');
        }
        const passkey = await insertPasskey(tx, user.id, info);
        return { user, passkey };
      });
    },

    /** Starts adding another passkey to a signed-in account. */
    async startPasskeyAddition(
      sessionId: string,
      userId: string,
    ): Promise<PublicKeyCredentialCreationOptionsJSON> {
      const user = await db.query.users.findFirst({
        where: eq(users.id, userId),
        with: { passkeys: { columns: { id: true, transports: true } } },
      });
      if (!user) {
        throw new AppError(401, 'NOT_SIGNED_IN', 'Sign in to continue.');
      }

      const options = await createOptions({
        userName: user.username,
        userDisplayName: user.displayName,
        // Every passkey on an account shares one user handle, which is what
        // sign-in checks the assertion's user handle against.
        userID: isoBase64URL.toBuffer(user.webauthnUserId),
        // Stops an authenticator that already holds one of these passkeys
        // from creating a second one for the same account.
        excludeCredentials: user.passkeys.map(({ id, transports }) => ({ id, transports })),
      });
      await challenges.save(sessionId, 'registration', {
        challenge: options.challenge,
        userId: user.id,
      });
      return options;
    },

    async finishPasskeyAddition(
      sessionId: string,
      userId: string,
      response: RegistrationResponseJSON,
    ): Promise<Passkey> {
      const stored = await challenges.consume(sessionId, 'registration');
      if (stored.userId !== userId) {
        throw challengeNotFound();
      }
      const info = await verify(stored.challenge, response);
      return db.transaction((tx) => insertPasskey(tx, userId, info));
    },
  };
}
