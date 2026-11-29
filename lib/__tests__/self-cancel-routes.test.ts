import { NextRequest } from 'next/server';
import type { Booking } from '../supabase';

jest.mock('../supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('../seam', () => ({ revokeAccessCodesForBooking: jest.fn() }));
jest.mock('googleapis', () => ({ google: { auth: { GoogleAuth: jest.fn() }, calendar: jest.fn() } }));
jest.mock('../database', () => ({
  getBookingByRef: jest.fn(),
  getBookingById: jest.fn(),
}));
jest.mock('../cancel-booking', () => {
  const actual = jest.requireActual('../cancel-booking');
  return {
    ...actual,
    cancelBooking: jest.fn(),
  };
});
jest.mock('../../app/lib/email', () => ({
  sendSelfCancelVerificationEmail: jest.fn(),
  sendAdminAlertEmail: jest.fn(),
  escapeHtml: (v: unknown) => String(v ?? ''),
  alertDetailsTable: () => '<table></table>',
}));

import {
  createSelfCancelToken,
  generateVerificationCode,
  verifySelfCancelToken,
} from '../self-cancel-token';
import { GET as getMyBookings } from '../../app/api/my-bookings/route';
import { POST as requestCode } from '../../app/api/my-bookings/cancel/request-code/route';
import { POST as confirmCancel } from '../../app/api/my-bookings/cancel/confirm/route';
import { supabase } from '../supabase';
import { getBookingById, getBookingByRef } from '../database';
import { cancelBooking, CancelBookingError } from '../cancel-booking';
import { sendAdminAlertEmail, sendSelfCancelVerificationEmail } from '../../app/lib/email';

const SECRET = 'test-self-cancel-secret-value';
const originalEnv = process.env;

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'booking-123',
    booking_ref: 'CHH-1799999999999',
    customer_name: 'Jane Renter',
    customer_email: 'jane@example.com',
    customer_phone: '6045550199',
    event_type: 'birthday',
    selected_date: '2027-06-15',
    start_time: '17:00:00',
    end_time: '21:00:00',
    guest_count: 50,
    calculated_price: 400,
    booking_type: 'hourly',
    duration: 4,
    status: 'confirmed',
    payment_status: 'succeeded',
    payment_intent_id: 'pi_test_CQrvU0Yvn4',
    comped: false,
    created_at: '2026-11-01T12:00:00Z',
    updated_at: '2026-11-01T12:00:00Z',
    ...overrides,
  } as Booking;
}

function jsonPost(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...originalEnv, SELF_CANCEL_SECRET: SECRET };
  jest.mocked(sendSelfCancelVerificationEmail).mockResolvedValue({ success: true });
  jest.mocked(sendAdminAlertEmail).mockResolvedValue({ success: true });
});

afterAll(() => {
  process.env = originalEnv;
});

describe('self-cancel-token', () => {
  it('signs and verifies codes without embedding the code in the token', () => {
    const code = generateVerificationCode();
    expect(code).toMatch(/^\d{6}$/);
    const now = Date.UTC(2026, 10, 29, 20, 0, 0);
    const token = createSelfCancelToken(
      { bookingId: 'b1', bookingRef: 'CHH-1', email: 'Jane@Example.com' },
      code,
      SECRET,
      now
    );

    // Token must not leak the 6-digit code in plaintext or decoded payload.
    const payloadJson = Buffer.from(token.split('.')[2], 'base64url').toString('utf8');
    expect(payloadJson).not.toContain(code);

    expect(verifySelfCancelToken(token, code, SECRET, now + 60_000)).toEqual({
      valid: true,
      payload: { bookingId: 'b1', bookingRef: 'CHH-1', email: 'jane@example.com' },
    });
    expect(verifySelfCancelToken(token, '000000' === code ? '111111' : '000000', SECRET, now + 60_000)).toEqual({
      valid: false,
      reason: 'invalid_code',
    });
    expect(verifySelfCancelToken(token, code, SECRET, now + 16 * 60 * 1000)).toEqual({
      valid: false,
      reason: 'expired',
    });
  });
});

describe('GET /api/my-bookings', () => {
  it('uses case-insensitive email match and projects only non-sensitive public fields', async () => {
    const order = jest.fn().mockResolvedValue({ data: [{ id: '1', booking_ref: 'CHH-1' }], error: null });
    const ilike = jest.fn().mockReturnValue({ order });
    const select = jest.fn().mockReturnValue({ ilike });
    jest.mocked(supabase.from).mockReturnValue({ select } as never);

    const res = await getMyBookings(new NextRequest('https://www.caphillhall.ca/api/my-bookings?email=Jane@Example.com'));
    expect(res.status).toBe(200);
    const selectedCols = select.mock.calls[0][0] as string;
    expect(selectedCols).not.toContain('*');
    expect(selectedCols).not.toContain('payment_intent_id');
    expect(selectedCols).not.toContain('payment_method_id');
    expect(selectedCols).not.toContain('customer_phone');
    expect(selectedCols).not.toContain('damage_deposit_authorization_id');
    expect(ilike).toHaveBeenCalledWith('customer_email', 'Jane@Example.com');
  });
});

describe('POST /api/my-bookings/cancel/request-code', () => {
  it('emails a 6-digit code and returns a signed token without exposing the code', async () => {
    jest.mocked(getBookingByRef).mockResolvedValue(makeBooking());

    const res = await requestCode(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/request-code', {
        bookingRef: 'CHH-1799999999999',
        email: 'JANE@example.com',
      })
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(typeof data.token).toBe('string');
    expect(data.code).toBeUndefined();
    expect(data.policy.refundRail).toBe('stripe');
    expect(data.policy.refundAmount).toBe(400);

    const sentArgs = jest.mocked(sendSelfCancelVerificationEmail).mock.calls[0][0];
    expect(sentArgs.code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(data)).not.toContain(sentArgs.code);
  });

  it('marks SECONDARY Stripe bookings with refundRail=etransfer', async () => {
    jest.mocked(getBookingByRef).mockResolvedValue(
      makeBooking({ payment_intent_id: 'pi_test_JAT5KpLHRq', calculated_price: 300 })
    );

    const res = await requestCode(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/request-code', {
        bookingRef: 'CHH-1799999999999',
        email: 'jane@example.com',
      })
    );
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.policy.refundRail).toBe('etransfer');
    expect(data.policy.refundAmount).toBe(300);
  });

  it('rejects mismatched emails and already-cancelled bookings', async () => {
    jest.mocked(getBookingByRef).mockResolvedValue(makeBooking());
    const wrongEmail = await requestCode(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/request-code', {
        bookingRef: 'CHH-1799999999999',
        email: 'attacker@example.com',
      })
    );
    expect(wrongEmail.status).toBe(404);
    expect(sendSelfCancelVerificationEmail).not.toHaveBeenCalled();

    jest.mocked(getBookingByRef).mockResolvedValue(makeBooking({ status: 'cancelled' }));
    const cancelled = await requestCode(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/request-code', {
        bookingRef: 'CHH-1799999999999',
        email: 'jane@example.com',
      })
    );
    expect(cancelled.status).toBe(400);
  });
});

describe('POST /api/my-bookings/cancel/confirm', () => {
  it('cancels and refunds PRIMARY booking per policy when code is valid', async () => {
    const booking = makeBooking({ calculated_price: 400, payment_intent_id: 'pi_test_CQrvU0Yvn4' });
    jest.mocked(getBookingById).mockResolvedValue(booking);
    jest.mocked(cancelBooking).mockResolvedValue({
      booking: { ...booking, status: 'cancelled' },
      refundAmount: 400,
      stripeRefundId: 're_primary_123',
      damageDepositReleased: true,
      calendarEventDeleted: true,
      accessCodes: { revoked: 1, errors: [] },
      cancellationEmailSent: true,
    });

    const token = createSelfCancelToken(
      { bookingId: booking.id, bookingRef: booking.booking_ref, email: booking.customer_email },
      '654321',
      SECRET
    );

    const res = await confirmCancel(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/confirm', {
        token,
        code: '654321',
        cancellationReason: 'Plans changed',
      })
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.refundRail).toBe('stripe');
    expect(data.refundAmount).toBe(400);
    expect(cancelBooking).toHaveBeenCalledWith(booking, {
      refundAmount: 400,
      cancellationReason: 'Renter self-service cancellation: Plans changed',
      cancelledBy: 'self-service',
      pendingETransferRefundAmount: null,
    });
    expect(sendAdminAlertEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining('Booking self-cancelled') })
    );
  });

  it('NEVER Stripe-refunds a SECONDARY booking: passes refundAmount=0, routes e-Transfer, and alerts admin', async () => {
    const booking = makeBooking({ calculated_price: 300, payment_intent_id: 'pi_test_JAT5KpLHRq' });
    jest.mocked(getBookingById).mockResolvedValue(booking);
    jest.mocked(cancelBooking).mockResolvedValue({
      booking: { ...booking, status: 'cancelled' },
      refundAmount: null,
      stripeRefundId: null,
      damageDepositReleased: true,
      calendarEventDeleted: true,
      accessCodes: { revoked: 1, errors: [] },
      cancellationEmailSent: true,
    });

    const token = createSelfCancelToken(
      { bookingId: booking.id, bookingRef: booking.booking_ref, email: booking.customer_email },
      '123456',
      SECRET
    );

    const res = await confirmCancel(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/confirm', {
        token,
        code: '123456',
      })
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.refundRail).toBe('etransfer');
    expect(data.refundAmount).toBeNull();
    expect(data.pendingETransferRefundAmount).toBe(300);
    expect(cancelBooking).toHaveBeenCalledWith(booking, {
      refundAmount: 0,
      cancellationReason: 'Renter self-service cancellation',
      cancelledBy: 'self-service',
      pendingETransferRefundAmount: 300,
    });
    expect(sendAdminAlertEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining('Action needed: e-Transfer refund ($300.00)') })
    );
  });

  it('falls back safely to e-Transfer if an unknown-prefix PI turns out to live on SECONDARY', async () => {
    const booking = makeBooking({ calculated_price: 250, payment_intent_id: 'pi_legacy_unknown' });
    jest.mocked(getBookingById).mockResolvedValue(booking);
    jest.mocked(cancelBooking)
      .mockRejectedValueOnce(
        new CancelBookingError('Secondary refused', 409, {
          code: 'SECONDARY_ACCOUNT_REFUND_REFUSED',
          customerEmail: booking.customer_email,
        })
      )
      .mockResolvedValueOnce({
        booking: { ...booking, status: 'cancelled' },
        refundAmount: null,
        stripeRefundId: null,
        damageDepositReleased: false,
        calendarEventDeleted: true,
        accessCodes: { revoked: 0, errors: [] },
        cancellationEmailSent: true,
      });

    const token = createSelfCancelToken(
      { bookingId: booking.id, bookingRef: booking.booking_ref, email: booking.customer_email },
      '987654',
      SECRET
    );

    const res = await confirmCancel(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/confirm', {
        token,
        code: '987654',
      })
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.refundRail).toBe('etransfer');
    expect(data.pendingETransferRefundAmount).toBe(250);
    expect(cancelBooking).toHaveBeenNthCalledWith(2, booking, expect.objectContaining({
      refundAmount: 0,
      pendingETransferRefundAmount: 250,
    }));
  });

  it('rejects wrong verification codes with 401 before touching DB or Stripe', async () => {
    const token = createSelfCancelToken(
      { bookingId: 'booking-123', bookingRef: 'CHH-1799999999999', email: 'jane@example.com' },
      '111222',
      SECRET
    );

    const res = await confirmCancel(
      jsonPost('https://www.caphillhall.ca/api/my-bookings/cancel/confirm', {
        token,
        code: '999999',
      })
    );
    expect(res.status).toBe(401);
    expect(getBookingById).not.toHaveBeenCalled();
    expect(cancelBooking).not.toHaveBeenCalled();
  });
});
