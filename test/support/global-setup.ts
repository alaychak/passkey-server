import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseRoot: string;
  }
}

// Each test creates its own database file under one shared folder, which is
// removed once all workers have exited. Deleting per test is unreliable on
// Windows, where SQLite files stay locked until the native handle is released.
export default async function setup(project: TestProject) {
  const root = await mkdtemp(join(tmpdir(), 'passkey-server-tests-'));
  project.provide('databaseRoot', root);

  return async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  };
}
