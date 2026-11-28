/**
 * True when the error (or anything in its cause chain) is SQLite rejecting a
 * duplicate value for `column`, written as "table.column".
 */
export function isUniqueViolation(error: unknown, column: string): boolean {
  let current: unknown = error;
  while (current instanceof Error) {
    if (current.message.includes(`UNIQUE constraint failed: ${column}`)) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
