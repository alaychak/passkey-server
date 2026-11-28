import {
  type AuthenticationResponseJSON,
  type CredentialDeviceType,
  type RegistrationResponseJSON,
  type VerifiedAuthenticationResponse,
  type VerifiedRegistrationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { expect, vi } from 'vitest';
import { type createClient, TEST_ORIGIN } from './test-app.ts';

// These helpers stand in for the browser and the authenticator. Test files
// mock @simplewebauthn/server's verify functions, so the payloads only need
// the outer shape the routes validate.

export function fakeRegistrationResponse(credentialId: string): RegistrationResponseJSON {
  return {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    response: {
      clientDataJSON: 'fake-client-data',
      attestationObject: 'fake-attestation',
      transports: ['internal', 'hybrid'],
    },
    clientExtensionResults: {},
  };
}

export type FakeCredential = {
  credentialId: string;
  deviceType?: CredentialDeviceType;
  backedUp?: boolean;
  transports?: string[];
};

export function verifiedRegistration(credential: FakeCredential): VerifiedRegistrationResponse {
  return {
    verified: true,
    registrationInfo: {
      fmt: 'none',
      aaguid: '00000000-0000-0000-0000-000000000000',
      credential: {
        id: credential.credentialId,
        publicKey: new Uint8Array([1, 2, 3, 4]),
        counter: 0,
        transports: credential.transports ?? ['internal', 'hybrid'],
      },
      credentialType: 'public-key',
      attestationObject: new Uint8Array(),
      userVerified: true,
      credentialDeviceType: credential.deviceType ?? 'multiDevice',
      credentialBackedUp: credential.backedUp ?? true,
      origin: TEST_ORIGIN,
      rpID: 'localhost',
    },
  };
}

/** Runs the full registration ceremony for a new account and checks it succeeded. */
export async function registerAccount(
  client: ReturnType<typeof createClient>,
  account: { username: string; displayName?: string; credentialId: string },
) {
  const options = await client.post('/api/registration/options', {
    username: account.username,
    displayName: account.displayName ?? 'Test User',
  });
  expect(options.statusCode).toBe(200);

  vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(
    verifiedRegistration({ credentialId: account.credentialId }),
  );
  const verify = await client.post('/api/registration/verify', {
    response: fakeRegistrationResponse(account.credentialId),
  });
  expect(verify.statusCode).toBe(201);
  return verify.json<{ user: { id: string; username: string; displayName: string } }>().user;
}

export function fakeAuthenticationResponse(
  credentialId: string,
  userHandle?: string,
): AuthenticationResponseJSON {
  return {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    response: {
      clientDataJSON: 'fake-client-data',
      authenticatorData: 'fake-authenticator-data',
      signature: 'fake-signature',
      ...(userHandle ? { userHandle } : {}),
    },
    clientExtensionResults: {},
  };
}

export function verifiedAuthentication(result: {
  credentialId: string;
  newCounter?: number;
  deviceType?: CredentialDeviceType;
  backedUp?: boolean;
}): VerifiedAuthenticationResponse {
  return {
    verified: true,
    authenticationInfo: {
      credentialID: result.credentialId,
      newCounter: result.newCounter ?? 1,
      userVerified: true,
      credentialDeviceType: result.deviceType ?? 'multiDevice',
      credentialBackedUp: result.backedUp ?? true,
      origin: TEST_ORIGIN,
      rpID: 'localhost',
    },
  };
}
