import { and, asc, count, eq, ne, sql } from 'drizzle-orm';
import type { Database } from '../db/database.ts';
import { type Passkey, passkeys, sessions } from '../db/schema.ts';
import { AppError } from '../errors.ts';

export type PasskeyService = ReturnType<typeof createPasskeyService>;

export type PasskeySummary = Pick<
  Passkey,
  'id' | 'name' | 'deviceType' | 'backedUp' | 'transports' | 'createdAt' | 'lastUsedAt'
>;

export function toPasskeySummary(passkey: Passkey): PasskeySummary {
  const { id, name, deviceType, backedUp, transports, createdAt, lastUsedAt } = passkey;
  return { id, name, deviceType, backedUp, transports, createdAt, lastUsedAt };
}

function passkeyNotFound(): AppError {
  return new AppError(404, 'PASSKEY_NOT_FOUND', 'That passkey does not exist on your account.');
}

export function createPasskeyService(db: Database) {
  const ownedBy = (userId: string, passkeyId: string) =>
    and(eq(passkeys.id, passkeyId), eq(passkeys.userId, userId));

  return {
    async list(userId: string): Promise<PasskeySummary[]> {
      const rows = await db
        .select()
        .from(passkeys)
        .where(eq(passkeys.userId, userId))
        .orderBy(asc(passkeys.createdAt), asc(passkeys.id));
      return rows.map(toPasskeySummary);
    },

    async rename(userId: string, passkeyId: string, name: string): Promise<PasskeySummary> {
      const [passkey] = await db
        .update(passkeys)
        .set({ name })
        .where(ownedBy(userId, passkeyId))
        .returning();
      if (!passkey) {
        throw passkeyNotFound();
      }
      return toPasskeySummary(passkey);
    },

    /**
     * Deletes a passkey unless it is the account's last one, since a passkey is
     * the only way back in. The count is part of the DELETE itself, so two
     * concurrent deletions cannot remove the final two passkeys together.
     *
     * Removing a passkey also signs the account out everywhere except the
     * current session. Someone who added a passkey from a stolen session would
     * otherwise keep that session after the owner removed their passkey.
     */
    async remove(userId: string, passkeyId: string, currentSessionId: string): Promise<void> {
      const passkeyCount = db
        .select({ total: count() })
        .from(passkeys)
        .where(eq(passkeys.userId, userId));
      const deleted = await db
        .delete(passkeys)
        .where(and(ownedBy(userId, passkeyId), sql`(${passkeyCount}) > 1`))
        .returning({ id: passkeys.id });
      if (deleted.length > 0) {
        await db
          .delete(sessions)
          .where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)));
        return;
      }

      const exists = await db.query.passkeys.findFirst({
        where: ownedBy(userId, passkeyId),
        columns: { id: true },
      });
      if (!exists) {
        throw passkeyNotFound();
      }
      throw new AppError(
        409,
        'LAST_PASSKEY',
        'You cannot remove your only passkey. Add another passkey first.',
      );
    },
  };
}
