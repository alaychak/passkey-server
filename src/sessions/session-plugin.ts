import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Session } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { SessionStore } from './session-store.ts';

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
}

export type SessionManager = ReturnType<typeof createSessionManager>;

/**
 * Cookie-backed server-side sessions. The cookie holds only a random token; the
 * session row (and anything bound to it, such as challenges) stays on the server.
 */
export function createSessionManager(store: SessionStore, options: { secureCookies: boolean }) {
  // The __Host- prefix makes the browser refuse the cookie unless it is Secure,
  // host-only and scoped to "/", which rules out subdomain cookie injection.
  const cookieName = options.secureCookies ? '__Host-sid' : 'sid';

  function setCookie(reply: FastifyReply, token: string, session: Session): void {
    reply.setCookie(cookieName, token, {
      path: '/',
      httpOnly: true,
      secure: options.secureCookies,
      sameSite: 'lax',
      expires: session.expiresAt,
    });
  }

  function clearCookie(reply: FastifyReply): void {
    reply.clearCookie(cookieName, {
      path: '/',
      httpOnly: true,
      secure: options.secureCookies,
      sameSite: 'lax',
    });
  }

  return {
    cookieName,

    async register(app: FastifyInstance): Promise<void> {
      await app.register(cookie);
      app.decorateRequest('session', null);
      // preHandler runs after the same-origin check and rate limiting, so a
      // blocked request never costs a session lookup.
      app.addHook('preHandler', async (request) => {
        const token = request.cookies[cookieName];
        request.session = token ? ((await store.find(token)) ?? null) : null;
      });
    },

    /** Returns the current session, starting an anonymous one if there is none. */
    async ensure(request: FastifyRequest, reply: FastifyReply): Promise<Session> {
      if (request.session) {
        return request.session;
      }
      const { token, session } = await store.create(null);
      setCookie(reply, token, session);
      request.session = session;
      return session;
    },

    /**
     * Replaces the current session with a signed-in one. Issuing a new token on
     * sign-in prevents session fixation, and deleting the old row also discards
     * any challenges that were bound to it.
     */
    async signIn(request: FastifyRequest, reply: FastifyReply, userId: string): Promise<Session> {
      if (request.session) {
        await store.delete(request.session.id);
      }
      const { token, session } = await store.create(userId);
      setCookie(reply, token, session);
      request.session = session;
      return session;
    },

    async signOut(request: FastifyRequest, reply: FastifyReply): Promise<void> {
      if (request.session) {
        await store.delete(request.session.id);
        request.session = null;
      }
      clearCookie(reply);
    },
  };
}

export function requireSignedIn(request: FastifyRequest): { sessionId: string; userId: string } {
  const session = request.session;
  if (!session?.userId) {
    throw new AppError(401, 'NOT_SIGNED_IN', 'Sign in to continue.');
  }
  return { sessionId: session.id, userId: session.userId };
}

// Sensitive changes need a sign-in this recent, so a session that was stolen
// (or left open) cannot quietly add or remove passkeys days later.
const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

/** Like requireSignedIn, but also requires that the user signed in within the last few minutes. */
export function requireRecentSignIn(request: FastifyRequest): {
  sessionId: string;
  userId: string;
} {
  const signedIn = requireSignedIn(request);
  const signedInAt = request.session?.createdAt.getTime() ?? 0;
  if (Date.now() - signedInAt > RECENT_SIGN_IN_MS) {
    throw new AppError(
      403,
      'REAUTH_REQUIRED',
      'For your security, confirm it is you with a passkey before making this change.',
    );
  }
  return signedIn;
}
