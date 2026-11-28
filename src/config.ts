import { z } from 'zod';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

const envSchema = z
  .object({
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TRUST_PROXY: booleanFromEnv.default(false),
    DATABASE_URL: z.string().min(1).default('file:data/passkeys.db'),
    RP_ID: z.string().min(1).default('localhost'),
    RP_NAME: z.string().min(1).default('Passkey Server'),
    EXPECTED_ORIGINS: z.string().min(1).default('http://localhost:3000'),
    SESSION_TTL_HOURS: z.coerce.number().int().positive().default(168),
    CHALLENGE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  })
  .transform((env, context) => {
    const expectedOrigins = env.EXPECTED_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    for (const origin of expectedOrigins) {
      const problem = checkOrigin(origin, env.RP_ID);
      if (problem) {
        context.addIssue({ code: 'custom', path: ['EXPECTED_ORIGINS'], message: problem });
      }
    }

    return {
      host: env.HOST,
      port: env.PORT,
      logLevel: env.LOG_LEVEL,
      trustProxy: env.TRUST_PROXY,
      databaseUrl: env.DATABASE_URL,
      relyingParty: { id: env.RP_ID, name: env.RP_NAME, expectedOrigins },
      // Browsers only treat plain-HTTP localhost as a secure context, so it is
      // the one place a cookie can work without the Secure attribute.
      secureCookies: env.RP_ID !== 'localhost',
      sessionTtlMs: env.SESSION_TTL_HOURS * 60 * 60 * 1000,
      challengeTtlMs: env.CHALLENGE_TTL_SECONDS * 1000,
      authRateLimitPerMinute: env.AUTH_RATE_LIMIT_PER_MINUTE,
    };
  });

export type Config = z.output<typeof envSchema>;

/**
 * WebAuthn rejects ceremonies whose origin is not the RP ID or a subdomain of
 * it, so a mismatch here would only surface later as a confusing sign-in failure.
 */
function checkOrigin(origin: string, rpId: string): string | undefined {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return `"${origin}" is not a valid URL.`;
  }

  if (url.origin !== origin) {
    return `"${origin}" must be a bare origin such as https://example.com (no path or trailing slash).`;
  }

  const isLocalhost = url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(isLocalhost && url.protocol === 'http:')) {
    return `"${origin}" must use https (plain http is only allowed for localhost).`;
  }

  if (url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`)) {
    return `"${origin}" does not belong to the RP ID "${rpId}".`;
  }

  return undefined;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`Invalid configuration:\n${details}`);
  }
  return result.data;
}
