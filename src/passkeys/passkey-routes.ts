import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../errors.ts';
import type { RegistrationService } from '../registration/registration-service.ts';
import { authRateLimit } from '../security/rate-limit.ts';
import { requireRecentSignIn, requireSignedIn } from '../sessions/session-plugin.ts';
import { registrationResponseSchema } from '../webauthn/response-schemas.ts';
import { type PasskeyService, toPasskeySummary } from './passkey-service.ts';

const passkeyParams = z.object({ id: z.string().min(1).max(1024) });
const renameBody = z.object({ name: z.string().trim().min(1).max(64) });
const addBody = z.object({ response: registrationResponseSchema });

export function registerPasskeyRoutes(
  app: FastifyInstance,
  deps: {
    passkeys: PasskeyService;
    registration: RegistrationService;
    rateLimitPerMinute: number;
  },
): void {
  const { passkeys, registration } = deps;
  const limited = authRateLimit(deps.rateLimitPerMinute);

  app.get('/api/passkeys', async (request) => {
    const { userId } = requireSignedIn(request);
    return { passkeys: await passkeys.list(userId) };
  });

  app.post('/api/passkeys/options', limited, async (request) => {
    const { sessionId, userId } = requireRecentSignIn(request);
    return registration.startPasskeyAddition(sessionId, userId);
  });

  app.post('/api/passkeys', limited, async (request, reply) => {
    const { sessionId, userId } = requireSignedIn(request);
    const { response } = parseBody(addBody, request.body);
    const passkey = await registration.finishPasskeyAddition(sessionId, userId, response);
    return reply.status(201).send({ passkey: toPasskeySummary(passkey) });
  });

  app.patch('/api/passkeys/:id', async (request) => {
    const { userId } = requireSignedIn(request);
    const { id } = parseBody(passkeyParams, request.params);
    const { name } = parseBody(renameBody, request.body);
    return { passkey: await passkeys.rename(userId, id, name) };
  });

  app.delete('/api/passkeys/:id', async (request, reply) => {
    const { sessionId, userId } = requireRecentSignIn(request);
    const { id } = parseBody(passkeyParams, request.params);
    await passkeys.remove(userId, id, sessionId);
    return reply.status(204).send();
  });
}
