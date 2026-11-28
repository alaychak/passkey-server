import { createHash, randomBytes } from 'node:crypto';
import { eq, lte } from 'drizzle-orm';
import type { Database } from '../db/database.ts';
import { type Session, sessions } from '../db/schema.ts';

// Anonymous sessions only carry in-flight challenges, so they can be short-lived.
const ANONYMOUS_SESSION_TTL_MS = 60 * 60 * 1000;

export type SessionStore = ReturnType<typeof createSessionStore>;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

export function createSessionStore(db: Database, options: { signedInTtlMs: number }) {
  return {
    async create(userId: string | null): Promise<{ token: string; session: Session }> {
      const token = randomBytes(32).toString('base64url');
      const ttl = userId ? options.signedInTtlMs : ANONYMOUS_SESSION_TTL_MS;
      const [session] = await db
        .insert(sessions)
        .values({ id: hashToken(token), userId, expiresAt: new Date(Date.now() + ttl) })
        .returning();
      if (!session) {
        throw new Error('Session insert returned no row');
      }
      return { token, session };
    },

    async find(token: string): Promise<Session | undefined> {
      const id = hashToken(token);
      const session = await db.query.sessions.findFirst({ where: eq(sessions.id, id) });
      if (!session) {
        return undefined;
      }
      if (session.expiresAt.getTime() <= Date.now()) {
        await db.delete(sessions).where(eq(sessions.id, id));
        return undefined;
      }
      return session;
    },

    async delete(sessionId: string): Promise<void> {
      await db.delete(sessions).where(eq(sessions.id, sessionId));
    },

    async deleteExpired(): Promise<number> {
      const deleted = await db
        .delete(sessions)
        .where(lte(sessions.expiresAt, new Date()))
        .returning({ id: sessions.id });
      return deleted.length;
    },
  };
}
