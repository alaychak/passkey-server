import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../errors.ts';
import { usernameSchema } from '../registration/registration-routes.ts';
import { authRateLimit } from '../security/rate-limit.ts';
import type { SessionManager } from '../sessions/session-plugin.ts';
import { toPublicUser } from '../sessions/session-routes.ts';
import { authenticationResponseSchema } from '../webauthn/response-schemas.ts';
import type { AuthenticationService } from './authentication-service.ts';

const startBody = z.object({
  // An empty username means "let the browser offer any passkey for this site".
  username: z.union([z.literal(''), usernameSchema]).optional(),
});

const finishBody = z.object({ response: authenticationResponseSchema });

export function registerAuthenticationRoutes(
  app: FastifyInstance,
  deps: {
    authentication: AuthenticationService;
    sessions: SessionManager;
    rateLimitPerMinute: number;
  },
): void {
  const { authentication, sessions } = deps;
  const limited = authRateLimit(deps.rateLimitPerMinute);

  app.post('/api/authentication/options', limited, async (request, reply) => {
    const { username } = parseBody(startBody, request.body);
    const session = await sessions.ensure(request, reply);
    return authentication.startAuthentication(session.id, username || undefined);
  });

  app.post('/api/authentication/verify', limited, async (request, reply) => {
    const { response } = parseBody(finishBody, request.body);
    const session = await sessions.ensure(request, reply);
    const user = await authentication.finishAuthentication(session.id, response);
    await sessions.signIn(request, reply, user.id);
    return { user: toPublicUser(user) };
  });
}
