import { expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';

test('reports that the server is healthy', async () => {
  const app = await buildApp();

  const response = await app.inject({ method: 'GET', url: '/api/health' });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
  await app.close();
});
