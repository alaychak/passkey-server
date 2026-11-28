import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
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
import { registerSecurityHeaders } from './security/headers.ts';
import { registerRateLimit } from './security/rate-limit.ts';
import { registerSameOriginCheck } from './security/same-origin.ts';
import { createSessionManager } from './sessions/session-plugin.ts';
import { registerSessionRoutes } from './sessions/session-routes.ts';
import { createSessionStore } from './sessions/session-store.ts';
import { createChallengeStore } from './webauthn/challenge-store.ts';

export type AppOptions = {
  config: Config;
  db: Database;
  /** Folder with the built web client. Skipped when it does not exist, as in tests. */
  publicDir?: string;
};

/**
 * Fastify's types take a hop count only as a function: trust the first
 * N addresses counted from the socket, which are our own proxies.
 */
function toTrustProxyOption(trustProxy: Config['trustProxy']) {
  if (typeof trustProxy === 'number') {
    return (_address: string, hop: number) => hop < trustProxy;
  }
  return trustProxy;
}

export async function buildApp({ config, db, publicDir }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: toTrustProxyOption(config.trustProxy),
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
  // The secure-cookie setting already means the site is served over HTTPS.
  await registerSecurityHeaders(app, { https: config.secureCookies });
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

  if (publicDir && existsSync(publicDir)) {
    // redirect: true sends /register to /register/ so each page's index.html is served.
    await app.register(fastifyStatic, { root: publicDir, redirect: true });
  } else {
    app.log.warn('Web client not built; run "pnpm build" to serve the pages.');
  }

  await app.ready();
  return app;
}
