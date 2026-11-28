import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * SameSite=Lax already keeps the session cookie off most cross-site requests.
 * Checking Origin on every state-changing request closes the remaining gaps
 * (for example sibling subdomains, which count as same-site).
 */
export function registerSameOriginCheck(app: FastifyInstance, expectedOrigins: string[]): void {
  const allowed = new Set(expectedOrigins);

  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) {
      return;
    }
    const origin = request.headers.origin;
    if (!origin || !allowed.has(origin)) {
      throw new AppError(
        403,
        'CROSS_ORIGIN_REQUEST',
        'This request was blocked because it did not come from this site.',
      );
    }
  });
}
