import { afterEach, expect, test } from 'vitest';
import { createTestApp, type TestApp } from './support/test-app.ts';

let testApp: TestApp | undefined;

afterEach(async () => {
  await testApp?.close();
});

test('sends security headers on every response', async () => {
  testApp = await createTestApp();

  const response = await testApp.app.inject({ method: 'GET', url: '/api/health' });

  expect(response.headers['content-security-policy']).toContain("script-src 'self'");
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
  // HSTS and upgrade-insecure-requests would break plain-HTTP localhost.
  expect(response.headers['strict-transport-security']).toBeUndefined();
  expect(response.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
});

test('enables HSTS when the site is served over HTTPS', async () => {
  testApp = await createTestApp({ RP_ID: 'example.com', EXPECTED_ORIGINS: 'https://example.com' });

  const response = await testApp.app.inject({ method: 'GET', url: '/api/health' });

  expect(response.headers['strict-transport-security']).toMatch(/max-age=\d+/);
  expect(response.headers['content-security-policy']).toContain('upgrade-insecure-requests');
});

test.each([
  ['ignores X-Forwarded-For by default', {}, ['1.1.1.1', '2.2.2.2', '3.3.3.3']],
  [
    'uses only the address added by the trusted proxy',
    { TRUST_PROXY: '1' },
    ['1.1.1.1, 9.9.9.9', '2.2.2.2, 9.9.9.9', '3.3.3.3, 9.9.9.9'],
  ],
])('rate limiting %s', async (_label, env, forwardedFor) => {
  testApp = await createTestApp({ ...env, AUTH_RATE_LIMIT_PER_MINUTE: '2' });
  const { app } = testApp;

  const statuses = [];
  for (const header of forwardedFor) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/authentication/options',
      headers: { origin: 'http://localhost:3000', 'x-forwarded-for': header },
      payload: {},
    });
    statuses.push(response.statusCode);
  }

  // A client cannot dodge the limit by making up X-Forwarded-For entries.
  expect(statuses).toEqual([200, 200, 429]);
});

test('a trusted proxy can report different clients', async () => {
  testApp = await createTestApp({ TRUST_PROXY: '1', AUTH_RATE_LIMIT_PER_MINUTE: '1' });

  const statuses = [];
  for (const client of ['5.5.5.5', '6.6.6.6']) {
    const response = await testApp.app.inject({
      method: 'POST',
      url: '/api/authentication/options',
      headers: { origin: 'http://localhost:3000', 'x-forwarded-for': client },
      payload: {},
    });
    statuses.push(response.statusCode);
  }

  expect(statuses).toEqual([200, 200]);
});
