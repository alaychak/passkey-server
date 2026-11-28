import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { inject } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { type Database, openDatabase } from '../../src/db/database.ts';
import { type User, users } from '../../src/db/schema.ts';

export const TEST_ORIGIN = 'http://localhost:3000';

export type TestApp = {
  app: FastifyInstance;
  db: Database;
  close: () => Promise<void>;
};

/** Builds the app against a fresh SQLite file so no two tests share state. */
export async function createTestApp(env: Record<string, string> = {}): Promise<TestApp> {
  const config = loadConfig({
    DATABASE_URL: pathToFileURL(join(inject('databaseRoot'), `${randomUUID()}.db`)).href,
    LOG_LEVEL: 'silent',
    ...env,
  });
  const database = await openDatabase(config.databaseUrl);
  const app = await buildApp({ config, db: database.db });

  return {
    app,
    db: database.db,
    async close() {
      await app.close();
      database.close();
    },
  };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/**
 * A tiny browser stand-in: it sends the Origin header and keeps the session
 * cookie between requests, the way a real page would.
 */
export function createClient(app: FastifyInstance, options: { origin?: string } = {}) {
  const cookies = new Map<string, string>();

  async function send(method: Method, url: string, payload?: InjectOptions['payload']) {
    const headers: Record<string, string> = { origin: options.origin ?? TEST_ORIGIN };
    if (cookies.size > 0) {
      headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }

    const response = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

    for (const cookie of response.cookies) {
      const expired = cookie.expires !== undefined && cookie.expires.getTime() <= Date.now();
      if (cookie.value === '' || expired) {
        cookies.delete(cookie.name);
      } else {
        cookies.set(cookie.name, cookie.value);
      }
    }
    return response;
  }

  return {
    cookies,
    get: (url: string) => send('GET', url),
    post: (url: string, payload?: InjectOptions['payload']) => send('POST', url, payload),
    patch: (url: string, payload?: InjectOptions['payload']) => send('PATCH', url, payload),
    delete: (url: string) => send('DELETE', url),
  };
}

export async function insertUser(db: Database, overrides: Partial<User> = {}): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({
      id: randomUUID(),
      username: `user-${randomUUID().slice(0, 8)}`,
      displayName: 'Test User',
      webauthnUserId: randomUUID(),
      ...overrides,
    })
    .returning();
  if (!user) {
    throw new Error('User insert returned no row');
  }
  return user;
}
