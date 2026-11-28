import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/database.ts';
import { type ChallengePurpose, challenges, type PendingAccount } from '../db/schema.ts';
import { AppError } from '../errors.ts';

export type StoredChallenge = {
  challenge: string;
  userId: string | null;
  pendingAccount: PendingAccount | null;
};

export type ChallengeStore = ReturnType<typeof createChallengeStore>;

export function challengeNotFound(): AppError {
  return new AppError(
    400,
    'CHALLENGE_NOT_FOUND',
    'This request has already been used or was never started. Start again.',
  );
}

/**
 * Challenges live on the server, bound to the session that requested them.
 * Each session holds at most one per purpose, so starting a new ceremony
 * replaces the previous one.
 */
export function createChallengeStore(db: Database, options: { ttlMs: number }) {
  return {
    async save(
      sessionId: string,
      purpose: ChallengePurpose,
      value: { challenge: string; userId?: string; pendingAccount?: PendingAccount },
    ): Promise<void> {
      const row = {
        challenge: value.challenge,
        userId: value.userId ?? null,
        pendingAccount: value.pendingAccount ?? null,
        expiresAt: new Date(Date.now() + options.ttlMs),
      };
      await db
        .insert(challenges)
        .values({ sessionId, purpose, ...row })
        .onConflictDoUpdate({ target: [challenges.sessionId, challenges.purpose], set: row });
    },

    /**
     * Removes and returns the challenge in one statement, so it can be used at
     * most once even when two verification requests race.
     */
    async consume(sessionId: string, purpose: ChallengePurpose): Promise<StoredChallenge> {
      const [row] = await db
        .delete(challenges)
        .where(and(eq(challenges.sessionId, sessionId), eq(challenges.purpose, purpose)))
        .returning();

      if (!row) {
        throw challengeNotFound();
      }
      if (row.expiresAt.getTime() <= Date.now()) {
        throw new AppError(400, 'CHALLENGE_EXPIRED', 'This request took too long. Start again.');
      }
      return { challenge: row.challenge, userId: row.userId, pendingAccount: row.pendingAccount };
    },
  };
}
