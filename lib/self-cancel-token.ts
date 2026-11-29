import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Server-only stateless HMAC verification tokens for self-service booking
 * cancellations.
 *
 * The 6-digit code sent to the renter's email is mixed into the HMAC signature
 * and NEVER embedded inside the token, so the browser cannot read or forge it
 * without receiving the email. No database migration or session store needed.
 */

export const SELF_CANCEL_TTL_SECONDS = 15 * 60; // 15 minutes
const TOKEN_VERSION = 'v1';

export interface SelfCancelTokenPayload {
  bookingId: string;
  bookingRef: string;
  email: string;
}

export function getSelfCancelSecret(): string | null {
  const secret =
    process.env.SELF_CANCEL_SECRET ||
    process.env.ADMIN_API_SECRET ||
    process.env.CRON_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    '';
  return secret.trim() ? secret : null;
}

export function generateVerificationCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function computeSignature(body: string, code: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`chh-self-cancel:${body}:${code}`)
    .digest('hex');
}

function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest()
  );
}

export function createSelfCancelToken(
  payload: SelfCancelTokenPayload,
  code: string,
  secret: string,
  nowMs: number = Date.now()
): string {
  const expires = Math.floor(nowMs / 1000) + SELF_CANCEL_TTL_SECONDS;
  const encoded = Buffer.from(
    JSON.stringify({
      bookingId: payload.bookingId,
      bookingRef: payload.bookingRef,
      email: normalizeEmail(payload.email),
    }),
    'utf8'
  ).toString('base64url');
  const body = `${TOKEN_VERSION}.${expires}.${encoded}`;
  const sig = computeSignature(body, code.trim(), secret);
  return `${body}.${sig}`;
}

export type VerifySelfCancelTokenResult =
  | { valid: true; payload: SelfCancelTokenPayload }
  | { valid: false; reason: 'malformed' | 'expired' | 'invalid_code' };

export function verifySelfCancelToken(
  token: string,
  code: string,
  secret: string,
  nowMs: number = Date.now()
): VerifySelfCancelTokenResult {
  if (typeof token !== 'string' || typeof code !== 'string') {
    return { valid: false, reason: 'malformed' };
  }
  const trimmedCode = code.trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    return { valid: false, reason: 'invalid_code' };
  }

  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) {
    return { valid: false, reason: 'malformed' };
  }

  const [version, expiresStr, encoded, providedSig] = parts;
  if (!/^\d{10}$/.test(expiresStr) || !/^[a-f0-9]{64}$/.test(providedSig)) {
    return { valid: false, reason: 'malformed' };
  }

  const expires = Number(expiresStr);
  const nowSec = Math.floor(nowMs / 1000);
  if (expires <= nowSec || expires > nowSec + SELF_CANCEL_TTL_SECONDS + 60) {
    return { valid: false, reason: 'expired' };
  }

  const body = `${version}.${expiresStr}.${encoded}`;
  const expectedSig = computeSignature(body, trimmedCode, secret);
  if (!constantTimeEquals(providedSig, expectedSig)) {
    return { valid: false, reason: 'invalid_code' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SelfCancelTokenPayload>;
    if (
      typeof parsed.bookingId !== 'string' || !parsed.bookingId ||
      typeof parsed.bookingRef !== 'string' || !parsed.bookingRef ||
      typeof parsed.email !== 'string' || !parsed.email
    ) {
      return { valid: false, reason: 'malformed' };
    }
    return {
      valid: true,
      payload: {
        bookingId: parsed.bookingId,
        bookingRef: parsed.bookingRef,
        email: normalizeEmail(parsed.email),
      },
    };
  } catch {
    return { valid: false, reason: 'malformed' };
  }
}

// ─── Self-Service Modify Token (6-digit email code, 15 min TTL) ──────────────

export interface SelfModifyTokenPayload {
  bookingId: string;
  bookingRef: string;
  email: string;
  newDate: string;
  newStartTime: string;
  newEndTime: string;
  newDuration: number;
  newBookingType: 'hourly' | 'fullday';
  newPrice: number;
  chargeAmount: number;
  refundAmount: number;
  refundFrozen: boolean;
}

function computeModifySig(body: string, code: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`chh-self-modify:${body}:${code}`)
    .digest('hex');
}

export function createSelfModifyToken(
  payload: SelfModifyTokenPayload,
  code: string,
  secret: string,
  nowMs: number = Date.now()
): string {
  const expires = Math.floor(nowMs / 1000) + SELF_CANCEL_TTL_SECONDS;
  const encoded = Buffer.from(
    JSON.stringify({ ...payload, email: normalizeEmail(payload.email) }),
    'utf8'
  ).toString('base64url');
  const body = `${TOKEN_VERSION}.${expires}.${encoded}`;
  const sig = computeModifySig(body, code.trim(), secret);
  return `${body}.${sig}`;
}

export type VerifySelfModifyTokenResult =
  | { valid: true; payload: SelfModifyTokenPayload }
  | { valid: false; reason: 'malformed' | 'expired' | 'invalid_code' };

export function verifySelfModifyToken(
  token: string,
  code: string,
  secret: string,
  nowMs: number = Date.now()
): VerifySelfModifyTokenResult {
  if (typeof token !== 'string' || typeof code !== 'string') {
    return { valid: false, reason: 'malformed' };
  }
  const trimmedCode = code.trim();
  if (!/^\d{6}$/.test(trimmedCode)) return { valid: false, reason: 'invalid_code' };

  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) return { valid: false, reason: 'malformed' };

  const [version, expiresStr, encoded, providedSig] = parts;
  if (!/^\d{10}$/.test(expiresStr) || !/^[a-f0-9]{64}$/.test(providedSig)) {
    return { valid: false, reason: 'malformed' };
  }
  const expires = Number(expiresStr);
  const nowSec = Math.floor(nowMs / 1000);
  if (expires <= nowSec || expires > nowSec + SELF_CANCEL_TTL_SECONDS + 60) {
    return { valid: false, reason: 'expired' };
  }

  const body = `${version}.${expiresStr}.${encoded}`;
  const expectedSig = computeModifySig(body, trimmedCode, secret);
  if (!constantTimeEquals(providedSig, expectedSig)) return { valid: false, reason: 'invalid_code' };

  try {
    const p = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SelfModifyTokenPayload>;
    if (
      typeof p.bookingId !== 'string' || !p.bookingId ||
      typeof p.bookingRef !== 'string' || !p.bookingRef ||
      typeof p.email !== 'string' || !p.email ||
      typeof p.newDate !== 'string' || !p.newDate ||
      typeof p.newStartTime !== 'string' || !p.newStartTime ||
      typeof p.newEndTime !== 'string' || !p.newEndTime ||
      typeof p.newDuration !== 'number' ||
      (p.newBookingType !== 'hourly' && p.newBookingType !== 'fullday') ||
      typeof p.newPrice !== 'number' ||
      typeof p.chargeAmount !== 'number' ||
      typeof p.refundAmount !== 'number'
    ) {
      return { valid: false, reason: 'malformed' };
    }
    return {
      valid: true,
      payload: {
        bookingId: p.bookingId,
        bookingRef: p.bookingRef,
        email: normalizeEmail(p.email),
        newDate: p.newDate,
        newStartTime: p.newStartTime,
        newEndTime: p.newEndTime,
        newDuration: p.newDuration,
        newBookingType: p.newBookingType,
        newPrice: p.newPrice,
        chargeAmount: p.chargeAmount,
        refundAmount: p.refundAmount,
        refundFrozen: Boolean(p.refundFrozen),
      },
    };
  } catch {
    return { valid: false, reason: 'malformed' };
  }
}

// ─── Self-Service Card Update Token (24-hour signed email link) ─────────────

export const CARD_UPDATE_TTL_SECONDS = 24 * 60 * 60; // 24 hours

function computeCardUpdateSig(body: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`chh-card-update:${body}`)
    .digest('hex');
}

export function createCardUpdateToken(
  payload: SelfCancelTokenPayload,
  secret: string,
  nowMs: number = Date.now()
): string {
  const expires = Math.floor(nowMs / 1000) + CARD_UPDATE_TTL_SECONDS;
  const encoded = Buffer.from(
    JSON.stringify({
      bookingId: payload.bookingId,
      bookingRef: payload.bookingRef,
      email: normalizeEmail(payload.email),
    }),
    'utf8'
  ).toString('base64url');
  const body = `${TOKEN_VERSION}.${expires}.${encoded}`;
  const sig = computeCardUpdateSig(body, secret);
  return `${body}.${sig}`;
}

export type VerifyCardUpdateTokenResult =
  | { valid: true; payload: SelfCancelTokenPayload }
  | { valid: false; reason: 'malformed' | 'expired' | 'invalid_signature' };

export function verifyCardUpdateToken(
  token: string,
  secret: string,
  nowMs: number = Date.now()
): VerifyCardUpdateTokenResult {
  if (typeof token !== 'string') return { valid: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) return { valid: false, reason: 'malformed' };

  const [version, expiresStr, encoded, providedSig] = parts;
  if (!/^\d{10}$/.test(expiresStr) || !/^[a-f0-9]{64}$/.test(providedSig)) {
    return { valid: false, reason: 'malformed' };
  }
  const expires = Number(expiresStr);
  const nowSec = Math.floor(nowMs / 1000);
  if (expires <= nowSec || expires > nowSec + CARD_UPDATE_TTL_SECONDS + 60) {
    return { valid: false, reason: 'expired' };
  }

  const body = `${version}.${expiresStr}.${encoded}`;
  const expectedSig = computeCardUpdateSig(body, secret);
  if (!constantTimeEquals(providedSig, expectedSig)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SelfCancelTokenPayload>;
    if (
      typeof parsed.bookingId !== 'string' || !parsed.bookingId ||
      typeof parsed.bookingRef !== 'string' || !parsed.bookingRef ||
      typeof parsed.email !== 'string' || !parsed.email
    ) {
      return { valid: false, reason: 'malformed' };
    }
    return {
      valid: true,
      payload: {
        bookingId: parsed.bookingId,
        bookingRef: parsed.bookingRef,
        email: normalizeEmail(parsed.email),
      },
    };
  } catch {
    return { valid: false, reason: 'malformed' };
  }
}
