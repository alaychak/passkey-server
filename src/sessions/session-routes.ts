import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/database.ts';
import { type User, users } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { requireSignedIn, type SessionManager } from './session-plugin.ts';

export type PublicUser = Pick<User, 'id' | 'username' | 'displayName'>;

export function toPublicUser(user: User): PublicUser {
  return { id: user.id, username: user.username, displayName: user.displayName };
}

export function registerSessionRoutes(
  app: FastifyInstance,
  deps: { db: Database; sessions: SessionManager },
): void {
  const { db, sessions } = deps;

  app.get('/api/session', async (request) => {
    const { userId } = requireSignedIn(request);
    const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) {
      throw new AppError(401, 'NOT_SIGNED_IN', 'Sign in to continue.');
    }
    return { user: toPublicUser(user) };
  });

  app.post('/api/session/sign-out', async (request, reply) => {
    await sessions.signOut(request, reply);
    return reply.status(204).send();
  });
}
