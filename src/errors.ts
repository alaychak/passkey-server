import type { FastifyError, FastifyInstance } from 'fastify';
import type { z } from 'zod';

/**
 * An expected failure with a stable `code` the client can branch on and a
 * plain message it can show as is.
 */
export class AppError extends Error {
  override name = 'AppError';

  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type ErrorBody = { error: { code: string; message: string } };

export function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  body: unknown,
): z.output<Schema> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    const where = fields.filter(Boolean).join(', ');
    throw new AppError(
      400,
      'INVALID_REQUEST',
      where ? `Check these fields and try again: ${where}.` : 'The request body is not valid.',
    );
  }
  return result.data;
}

function isFastifyError(error: unknown): error is FastifyError {
  return error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number';
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      // The client only sees the plain message; keep the underlying reason
      // (for example why WebAuthn verification failed) in the server log.
      if (error.cause !== undefined) {
        request.log.info({ code: error.code, err: error.cause }, 'Request rejected');
      }
      return reply
        .status(error.statusCode)
        .send({ error: { code: error.code, message: error.message } } satisfies ErrorBody);
    }

    // Framework-level client errors (malformed JSON, wrong content type, body too
    // large) keep their status but get a generic message instead of internals.
    if (isFastifyError(error) && error.statusCode !== undefined && error.statusCode < 500) {
      return reply.status(error.statusCode).send({
        error: { code: 'BAD_REQUEST', message: 'The request could not be read.' },
      } satisfies ErrorBody);
    }

    request.log.error({ err: error }, 'Unhandled error');
    return reply.status(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Try again.' },
    } satisfies ErrorBody);
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      error: { code: 'NOT_FOUND', message: 'There is nothing at this address.' },
    } satisfies ErrorBody);
  });
}
