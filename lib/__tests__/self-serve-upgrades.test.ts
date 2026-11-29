/**
 * Unit tests for PR #12 self-service upgrades:
 * - Strict email validation (prevents missing-TLD typos like info@kindwellcare)
 * - Self-service modification quote (upgrade charge, >=21d refund, <21d refund freeze, 10 PM cutoff)
 * - Signed modification & 24h card-update tokens
 */
import { isValidEmailAddress } from '../email-validation';
import { calculateModificationQuote } from '../modification-policy';
import {
  createCardUpdateToken,
  createSelfModifyToken,
  verifyCardUpdateToken,
  verifySelfModifyToken,
} from '../self-cancel-token';

describe('email-validation', () => {
  it('accepts standard emails with valid TLDs', () => {
    expect(isValidEmailAddress('info@kindwellcare.ca')).toBe(true);
    expect(isValidEmailAddress('jane.doe+hall@sub.example.com')).toBe(true);
    expect(isValidEmailAddress('info@caphillhall.ca')).toBe(true);
  });

  it('rejects emails missing a TLD or with invalid syntax', () => {
    expect(isValidEmailAddress('info@kindwellcare')).toBe(false);
    expect(isValidEmailAddress('info@kindwellcare.c')).toBe(false);
    expect(isValidEmailAddress('user@.com')).toBe(false);
    expect(isValidEmailAddress('user@domain..com')).toBe(false);
    expect(isValidEmailAddress('user name@example.com')).toBe(false);
    expect(isValidEmailAddress('')).toBe(false);
  });
});

describe('calculateModificationQuote', () => {
  // Reference "now": Tue 2026-12-01 12:00 PM PT (20:00 UTC)
  const NOW = new Date('2026-12-01T20:00:00.000Z');

  it('computes free reschedule when price is unchanged (Thu → Wed, same weekday rate)', () => {
    const q = calculateModificationQuote({
      originalDate: '2026-12-10', // Thu
      originalStartTime: '18:00',
      originalPrice: 150, // 3h weekday @ $50/hr
      newDate: '2026-12-09', // Wed
      newStartTime: '17:30',
      newDuration: 3,
      newBookingType: 'hourly',
      now: NOW,
    });
    expect(q.eligible).toBe(true);
    expect(q.chargeAmount).toBe(0);
    expect(q.refundAmount).toBe(0);
    expect(q.refundFrozen).toBe(false);
    expect(q.newStartTime).toBe('17:30');
    expect(q.newEndTime).toBe('20:30');
  });

  it('computes upgrade charge difference when extending hours or moving to weekend rate', () => {
    const q = calculateModificationQuote({
      originalDate: '2026-12-10', // Thu
      originalStartTime: '14:00',
      originalPrice: 100, // 2h @ $50
      newDate: '2026-12-10',
      newStartTime: '14:00',
      newDuration: 4, // 4h @ $50 = $200
      newBookingType: 'hourly',
      now: NOW,
    });
    expect(q.eligible).toBe(true);
    expect(q.oldPrice).toBe(100);
    expect(q.newPrice).toBe(200);
    expect(q.chargeAmount).toBe(100);
    expect(q.refundAmount).toBe(0);
    expect(q.refundFrozen).toBe(false);
  });

  it('refunds difference on downgrade when original event is >= 21 days away', () => {
    const q = calculateModificationQuote({
      originalDate: '2026-12-29', // Tue, 28 days away
      originalStartTime: '12:00',
      originalPrice: 200, // 4h weekday @ $50
      newDate: '2026-12-29',
      newStartTime: '12:00',
      newDuration: 2, // 2h weekday = $100
      newBookingType: 'hourly',
      now: NOW,
    });
    expect(q.eligible).toBe(true);
    expect(q.daysUntilOriginalEvent).toBe(28);
    expect(q.chargeAmount).toBe(0);
    expect(q.refundAmount).toBe(100);
    expect(q.refundFrozen).toBe(false);
  });

  it('freezes refund on downgrade when original event is < 21 days away', () => {
    const q = calculateModificationQuote({
      originalDate: '2026-12-15', // Tue, 14 days away
      originalStartTime: '12:00',
      originalPrice: 200, // 4h
      newDate: '2026-12-15',
      newStartTime: '12:00',
      newDuration: 2, // 2h = $100
      newBookingType: 'hourly',
      now: NOW,
    });
    expect(q.eligible).toBe(true);
    expect(q.daysUntilOriginalEvent).toBe(14);
    expect(q.chargeAmount).toBe(0);
    expect(q.refundAmount).toBe(0);
    expect(q.refundFrozen).toBe(true);
  });

  it('rejects modifications ending past 10:00 PM', () => {
    const q = calculateModificationQuote({
      originalDate: '2026-12-15',
      originalStartTime: '18:00',
      originalPrice: 150,
      newDate: '2026-12-15',
      newStartTime: '20:00',
      newDuration: 3, // ends 23:00
      newBookingType: 'hourly',
      now: NOW,
    });
    expect(q.eligible).toBe(false);
    expect(q.ineligibleReason).toMatch(/10:00 PM/i);
  });

  it('rejects modifying a booking that has already passed', () => {
    const q = calculateModificationQuote({
      originalDate: '2026-11-30',
      originalStartTime: '18:00',
      originalPrice: 150,
      newDate: '2026-12-15',
      newStartTime: '18:00',
      newDuration: 3,
      newBookingType: 'hourly',
      now: NOW,
    });
    expect(q.eligible).toBe(false);
    expect(q.ineligibleReason).toMatch(/already started or passed/i);
  });
});

describe('self-modify & card-update signed tokens', () => {
  const SECRET = 'unit-test-hmac-secret';

  it('round-trips and verifies self-modify token with matching 6-digit code', () => {
    const nowMs = 1_700_000_000_000;
    const token = createSelfModifyToken(
      {
        bookingId: 'b-1',
        bookingRef: 'CHH-999',
        email: 'Test@Example.com',
        newDate: '2026-12-20',
        newStartTime: '14:00',
        newEndTime: '16:00',
        newDuration: 2,
        newBookingType: 'hourly',
        newPrice: 100,
        chargeAmount: 0,
        refundAmount: 50,
        refundFrozen: false,
      },
      '482910',
      SECRET,
      nowMs
    );

    const ok = verifySelfModifyToken(token, '482910', SECRET, nowMs + 60_000);
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.payload.email).toBe('test@example.com');
      expect(ok.payload.refundAmount).toBe(50);
    }

    const wrongCode = verifySelfModifyToken(token, '000000', SECRET, nowMs + 60_000);
    expect(wrongCode.valid).toBe(false);

    const expired = verifySelfModifyToken(token, '482910', SECRET, nowMs + 3_600_000);
    expect(expired).toEqual({ valid: false, reason: 'expired' });
  });

  it('round-trips and enforces 24h expiry on card-update tokens', () => {
    const nowMs = 1_700_000_000_000;
    const token = createCardUpdateToken(
      { bookingId: 'b-2', bookingRef: 'CHH-888', email: 'Renter@Example.com' },
      SECRET,
      nowMs
    );

    const ok = verifyCardUpdateToken(token, SECRET, nowMs + 3_600_000);
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.payload.bookingRef).toBe('CHH-888');
      expect(ok.payload.email).toBe('renter@example.com');
    }

    const expired = verifyCardUpdateToken(token, SECRET, nowMs + 25 * 3_600_000);
    expect(expired).toEqual({ valid: false, reason: 'expired' });
  });
});
