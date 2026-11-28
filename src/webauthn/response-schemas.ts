import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';

// Only the outer shape is checked here. @simplewebauthn/server decodes and
// verifies every field, so duplicating that would add nothing but drift.
const credentialShape = z.looseObject({
  id: z.string().min(1).max(1024),
  rawId: z.string().min(1).max(1024),
  type: z.literal('public-key'),
  response: z.looseObject({ clientDataJSON: z.string().min(1) }),
});

export const registrationResponseSchema = z.custom<RegistrationResponseJSON>(
  (value) => credentialShape.safeParse(value).success,
);

export const authenticationResponseSchema = z.custom<AuthenticationResponseJSON>(
  (value) => credentialShape.safeParse(value).success,
);
