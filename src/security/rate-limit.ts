import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, RouteShorthandOptions } from 'fastify';
import { AppError } from '../errors.ts';

export async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    // Only the routes that opt in (the WebAuthn ceremonies) are limited.
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError(
        context.statusCode,
        'RATE_LIMITED',
        `Too many attempts. Wait ${context.after} and try again.`,
      ),
  });
}

/** Route options that limit each client IP to `perMinute` requests per minute. */
export function authRateLimit(perMinute: number): RouteShorthandOptions {
  return { config: { rateLimit: { max: perMinute, timeWindow: '1 minute' } } };
}
