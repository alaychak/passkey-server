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
