import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import * as schema from './schema.ts';

export type Database = ReturnType<typeof drizzle<typeof schema>>;

const migrationsFolder = resolve(import.meta.dirname, '../../drizzle');

function localFilePath(url: string): string | undefined {
  if (url.startsWith('file://')) {
    return fileURLToPath(url);
  }
  if (url.startsWith('file:')) {
    return url.slice('file:'.length);
  }
  return undefined;
}

export async function openDatabase(url: string): Promise<{ db: Database; close: () => void }> {
  const filePath = localFilePath(url);
  if (filePath) {
    // SQLite creates the file but not its parent folder.
    await mkdir(dirname(filePath), { recursive: true });
  }

  const client = createClient({ url });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });

  return { db, close: () => client.close() };
}
