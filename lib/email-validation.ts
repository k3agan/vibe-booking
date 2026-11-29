/**
 * Strict email validation for booking forms and server routes.
 * Catches common typos like missing TLD (`info@kindwellcare`) that HTML5
 * `type="email"` lets through in browsers.
 */

const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;

export function isValidEmailAddress(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (trimmed.includes('..')) return false;
  return STRICT_EMAIL_RE.test(trimmed);
}
