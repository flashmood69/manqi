// Small SQL helpers (ARCHITECTURE §6.2).

/**
 * Pattern for a free-text "contains" search: `where name ILIKE likeContains(term)`.
 * Escapes `\`, `%` and `_` (PostgreSQL's default LIKE escape character is `\`) so they
 * match literally, then wraps the term in `%`. Always pass the result as a parameter.
 */
export function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}
