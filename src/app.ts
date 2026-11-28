import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.ts';
import type { Database } from './db/database.ts';
import { registerErrorHandling } from './errors.ts';
import { registerSameOriginCheck } from './security/same-origin.ts';
import { createSessionManager } from './sessions/session-plugin.ts';
import { registerSessionRoutes } from './sessions/session-routes.ts';
import { createSessionStore } from './sessions/session-store.ts';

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

  registerErrorHandling(app);
  registerSameOriginCheck(app, config.relyingParty.expectedOrigins);
  sessions.register(app);

  app.get('/api/health', async () => ({ status: 'ok' }));
  registerSessionRoutes(app, { db, sessions });

  await app.ready();
  return app;
}
