import helmet from '@fastify/helmet';
import type { FastifyInstance } from 'fastify';

/**
 * Standard security headers. The pages load only their own bundled scripts
 * and styles, so the default same-origin Content Security Policy fits as is.
 */
export async function registerSecurityHeaders(
  app: FastifyInstance,
  options: { https: boolean },
): Promise<void> {
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        // Upgrading requests would break plain-HTTP localhost development.
        upgradeInsecureRequests: options.https ? [] : null,
      },
    },
    strictTransportSecurity: options.https,
  });
}
