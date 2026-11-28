import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../errors.ts';
import { authRateLimit } from '../security/rate-limit.ts';
import type { SessionManager } from '../sessions/session-plugin.ts';
import { toPublicUser } from '../sessions/session-routes.ts';
import { registrationResponseSchema } from '../webauthn/response-schemas.ts';
import type { RegistrationService } from './registration-service.ts';

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, 'Use 3–32 letters, numbers, dots, dashes or underscores.');

const startBody = z.object({
  username: usernameSchema,
  displayName: z.string().trim().min(1).max(64),
});

const finishBody = z.object({ response: registrationResponseSchema });

export function registerRegistrationRoutes(
  app: FastifyInstance,
  deps: { registration: RegistrationService; sessions: SessionManager; rateLimitPerMinute: number },
): void {
  const { registration, sessions } = deps;
  const limited = authRateLimit(deps.rateLimitPerMinute);

  app.post('/api/registration/options', limited, async (request, reply) => {
    const account = parseBody(startBody, request.body);
    const session = await sessions.ensure(request, reply);
    return registration.startAccountRegistration(session.id, account);
  });

  app.post('/api/registration/verify', limited, async (request, reply) => {
    const { response } = parseBody(finishBody, request.body);
    const session = await sessions.ensure(request, reply);
    const { user } = await registration.finishAccountRegistration(session.id, response);
    await sessions.signIn(request, reply, user.id);
    return reply.status(201).send({ user: toPublicUser(user) });
  });
}
