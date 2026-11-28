import Fastify, { type FastifyInstance } from 'fastify';
import { registerAuthenticationRoutes } from './authentication/authentication-routes.ts';
import { createAuthenticationService } from './authentication/authentication-service.ts';
import type { Config } from './config.ts';
import type { Database } from './db/database.ts';
import { registerErrorHandling } from './errors.ts';
import { registerPasskeyRoutes } from './passkeys/passkey-routes.ts';
import { createPasskeyService } from './passkeys/passkey-service.ts';
import { registerRegistrationRoutes } from './registration/registration-routes.ts';
import { createRegistrationService } from './registration/registration-service.ts';
import { registerRateLimit } from './security/rate-limit.ts';
import { registerSameOriginCheck } from './security/same-origin.ts';
import { createSessionManager } from './sessions/session-plugin.ts';
import { registerSessionRoutes } from './sessions/session-routes.ts';
import { createSessionStore } from './sessions/session-store.ts';
import { createChallengeStore } from './webauthn/challenge-store.ts';

export type AppOptions = {
  config: Config;
  db: Database;
};

export async function buildApp({ config, db }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
  });

  const sessionStore = createSessionStore(db, { signedInTtlMs: config.sessionTtlMs });
  const sessions = createSessionManager(sessionStore, { secureCookies: config.secureCookies });
  const challenges = createChallengeStore(db, { ttlMs: config.challengeTtlMs });
  const registration = createRegistrationService({
    db,
    challenges,
    relyingParty: config.relyingParty,
  });
  const authentication = createAuthenticationService({
    db,
    challenges,
    relyingParty: config.relyingParty,
  });

  registerErrorHandling(app);
  registerSameOriginCheck(app, config.relyingParty.expectedOrigins);
  await sessions.register(app);
  await registerRateLimit(app);

  app.get('/api/health', async () => ({ status: 'ok' }));
  registerSessionRoutes(app, { db, sessions });
  registerRegistrationRoutes(app, {
    registration,
    sessions,
    rateLimitPerMinute: config.authRateLimitPerMinute,
  });
  registerAuthenticationRoutes(app, {
    authentication,
    sessions,
    rateLimitPerMinute: config.authRateLimitPerMinute,
  });
  registerPasskeyRoutes(app, {
    passkeys: createPasskeyService(db),
    registration,
    rateLimitPerMinute: config.authRateLimitPerMinute,
  });

  await app.ready();
  return app;
}
