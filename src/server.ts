import { resolve } from 'node:path';
import { buildApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { openDatabase } from './db/database.ts';
import { createSessionStore } from './sessions/session-store.ts';

const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const { db, close } = await openDatabase(config.databaseUrl);
// Resolves to <project>/dist/public from both src/ and dist/.
const publicDir = resolve(import.meta.dirname, '../dist/public');
const app = await buildApp({ config, db, publicDir });

// Expired rows are already ignored on read; pruning only keeps the table small.
const sessionStore = createSessionStore(db, { signedInTtlMs: config.sessionTtlMs });
const pruneExpiredSessions = async () => {
  const count = await sessionStore.deleteExpired();
  if (count > 0) {
    app.log.info({ count }, 'Deleted expired sessions');
  }
};
await pruneExpiredSessions();
const pruneTimer = setInterval(() => {
  pruneExpiredSessions().catch((error: unknown) => {
    app.log.error({ err: error }, 'Failed to delete expired sessions');
  });
}, PRUNE_INTERVAL_MS);
pruneTimer.unref();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    clearInterval(pruneTimer);
    await app.close();
    close();
    process.exit(0);
  });
}

await app.listen({ host: config.host, port: config.port });
