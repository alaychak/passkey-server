import type { CredentialDeviceType } from '@simplewebauthn/server';
import { relations } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  // The opaque user handle given to authenticators. It is random rather than
  // derived from the username so it reveals nothing about the account.
  webauthnUserId: text('webauthn_user_id').notNull().unique(),
  createdAt: createdAt(),
});

export const passkeys = sqliteTable(
  'passkeys',
  {
    // The credential ID (base64url) is globally unique, so it doubles as the key
    // that sign-in uses to find the account.
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull(),
    deviceType: text('device_type').$type<CredentialDeviceType>().notNull(),
    backedUp: integer('backed_up', { mode: 'boolean' }).notNull(),
    transports: text('transports', { mode: 'json' }).$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
  },
  (table) => [index('passkeys_user_id_idx').on(table.userId)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    // SHA-256 of the cookie token, so a leaked database cannot be replayed as cookies.
    id: text('id').primaryKey(),
    // Null until the visitor signs in. Anonymous sessions only exist to hold challenges.
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('sessions_expires_at_idx').on(table.expiresAt),
    index('sessions_user_id_idx').on(table.userId),
  ],
);

export const challengePurposes = ['registration', 'authentication'] as const;
export type ChallengePurpose = (typeof challengePurposes)[number];

export type PendingAccount = {
  username: string;
  displayName: string;
  webauthnUserId: string;
};

export const challenges = sqliteTable(
  'challenges',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    purpose: text('purpose', { enum: challengePurposes }).notNull(),
    challenge: text('challenge').notNull(),
    // Set when the ceremony is tied to a known account (username sign-in or adding a passkey).
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    // Set when the ceremony creates a new account.
    pendingAccount: text('pending_account', { mode: 'json' }).$type<PendingAccount>(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.purpose] })],
);

export const usersRelations = relations(users, ({ many }) => ({
  passkeys: many(passkeys),
}));

export const passkeysRelations = relations(passkeys, ({ one }) => ({
  user: one(users, { fields: [passkeys.userId], references: [users.id] }),
}));

export type User = typeof users.$inferSelect;
export type Passkey = typeof passkeys.$inferSelect;
export type Session = typeof sessions.$inferSelect;
