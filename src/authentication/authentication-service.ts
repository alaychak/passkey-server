import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  type VerifiedAuthenticationResponse,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { eq } from 'drizzle-orm';
import type { Config } from '../config.ts';
import type { Database } from '../db/database.ts';
import { passkeys, type User, users } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { ChallengeStore } from '../webauthn/challenge-store.ts';

export type AuthenticationService = ReturnType<typeof createAuthenticationService>;

function authenticationFailed(cause?: unknown): AppError {
  return new AppError(
    401,
    'AUTHENTICATION_FAILED',
    'Your passkey could not be verified. Try again.',
    cause === undefined ? undefined : { cause },
  );
}

function passkeyNotRecognized(): AppError {
  return new AppError(
    401,
    'PASSKEY_NOT_RECOGNIZED',
    'This passkey is not registered here. It may have been removed. Try another passkey.',
  );
}

export function createAuthenticationService(deps: {
  db: Database;
  challenges: ChallengeStore;
  relyingParty: Config['relyingParty'];
}) {
  const { db, challenges, relyingParty } = deps;

  return {
    /**
     * With a username, the browser is told which credentials may answer. Without
     * one, any discoverable passkey for this RP can, which is what powers
     * autofill and signing in from another device by QR code.
     */
    async startAuthentication(
      sessionId: string,
      username?: string,
    ): Promise<PublicKeyCredentialRequestOptionsJSON> {
      let userId: string | undefined;
      let allowCredentials: { id: string; transports: string[] }[] = [];

      if (username) {
        const user = await db.query.users.findFirst({
          where: eq(users.username, username),
          with: { passkeys: { columns: { id: true, transports: true } } },
        });
        if (!user) {
          throw new AppError(
            404,
            'ACCOUNT_NOT_FOUND',
            'No account uses that username. Check it, or create an account.',
          );
        }
        userId = user.id;
        allowCredentials = user.passkeys.map(({ id, transports }) => ({ id, transports }));
      }

      const options = await generateAuthenticationOptions({
        rpID: relyingParty.id,
        allowCredentials,
        userVerification: 'required',
      });
      await challenges.save(sessionId, 'authentication', {
        challenge: options.challenge,
        ...(userId ? { userId } : {}),
      });
      return options;
    },

    /**
     * The account is identified only by what the authenticator returns: the
     * credential ID, cross-checked against the user handle. Nothing about the
     * account is taken from the session, because the assertion may come from a
     * different device (a phone scanning a QR code) than the one that started.
     */
    async finishAuthentication(
      sessionId: string,
      response: AuthenticationResponseJSON,
    ): Promise<User> {
      const stored = await challenges.consume(sessionId, 'authentication');

      const passkey = await db.query.passkeys.findFirst({
        where: eq(passkeys.id, response.id),
        with: { user: true },
      });
      if (!passkey) {
        throw passkeyNotRecognized();
      }
      const { user } = passkey;

      // Without a username nothing identified the account up front, so the
      // authenticator must say whose passkey this is (WebAuthn section 7.2).
      const userHandle = response.response.userHandle;
      if (userHandle === undefined ? stored.userId === null : userHandle !== user.webauthnUserId) {
        throw authenticationFailed();
      }
      // A username sign-in must be answered by one of that account's passkeys.
      if (stored.userId !== null && stored.userId !== user.id) {
        throw authenticationFailed();
      }

      let verification: VerifiedAuthenticationResponse;
      try {
        verification = await verifyAuthenticationResponse({
          response,
          expectedChallenge: stored.challenge,
          expectedOrigin: relyingParty.expectedOrigins,
          expectedRPID: relyingParty.id,
          requireUserVerification: true,
          credential: {
            id: passkey.id,
            publicKey: isoBase64URL.toBuffer(passkey.publicKey),
            counter: passkey.counter,
            transports: passkey.transports,
          },
        });
      } catch (error) {
        throw authenticationFailed(error);
      }
      if (!verification.verified) {
        throw authenticationFailed();
      }

      const { newCounter, credentialBackedUp, credentialDeviceType } =
        verification.authenticationInfo;
      // Backup state can change after registration, for example when a user
      // turns on a password manager's sync, so it is refreshed on every use.
      await db
        .update(passkeys)
        .set({
          counter: newCounter,
          backedUp: credentialBackedUp,
          deviceType: credentialDeviceType,
          lastUsedAt: new Date(),
        })
        .where(eq(passkeys.id, passkey.id));

      return user;
    },
  };
}
