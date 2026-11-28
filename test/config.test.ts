import { describe, expect, test } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';

describe('loadConfig', () => {
  test('uses local development defaults', () => {
    const config = loadConfig({});

    expect(config.relyingParty).toEqual({
      id: 'localhost',
      name: 'Passkey Server',
      expectedOrigins: ['http://localhost:3000'],
    });
    expect(config.secureCookies).toBe(false);
    expect(config.challengeTtlMs).toBe(300_000);
  });

  test('requires secure cookies for any real domain', () => {
    const config = loadConfig({
      RP_ID: 'example.com',
      EXPECTED_ORIGINS: 'https://example.com, https://login.example.com',
    });

    expect(config.secureCookies).toBe(true);
    expect(config.relyingParty.expectedOrigins).toEqual([
      'https://example.com',
      'https://login.example.com',
    ]);
  });

  test.each([
    ['an origin outside the RP ID', 'https://example.org', /does not belong to the RP ID/],
    ['plain http on a real domain', 'http://example.com', /must use https/],
    ['an origin with a path', 'https://example.com/app', /must be a bare origin/],
    ['something that is not a URL', 'example.com', /not a valid URL/],
  ])('rejects %s', (_label, origin, message) => {
    expect(() => loadConfig({ RP_ID: 'example.com', EXPECTED_ORIGINS: origin })).toThrow(message);
  });

  test('reports every invalid value at once', () => {
    let error: unknown;
    try {
      loadConfig({ PORT: 'not-a-port', CHALLENGE_TTL_SECONDS: '5' });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConfigError);
    expect(String(error)).toMatch(/PORT/);
    expect(String(error)).toMatch(/CHALLENGE_TTL_SECONDS/);
  });
});
