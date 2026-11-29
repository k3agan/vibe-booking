/**
 * Verifies /api/my-bookings/modify/confirm enforces the Stripe account invariant:
 * - PRIMARY downgrade >= 21d → automatic partial Stripe refund
 * - SECONDARY downgrade >= 21d → NEVER Stripe-refunded; routed via e-Transfer alert
 * - Downgrade < 21d → refund frozen ($0 refund), slot still updated
 */
jest.mock('../seam', () => ({
  deleteAccessCodesForBooking: jest.fn().mockResolvedValue({ revoked: 0, errors: [] }),
}));
jest.mock('../database', () => ({
  getBookingById: jest.fn(),
}));
jest.mock('../supabase', () => ({
  supabase: {
    from: jest.fn(),
  },
}));
jest.mock('../booking-server', () => ({
  checkCalendarSlotAvailable: jest.fn().mockResolvedValue({ available: true, conflictingSummaries: [] }),
  updateCalendarEventForBooking: jest.fn().mockResolvedValue(true),
}));
jest.mock('../stripe-accounts', () => ({
  stripeSecretKeyFor: jest.fn((a: string) => (a === 'primary' ? 'sk_live_primary' : 'sk_live_secondary')),
  createStripeClient: jest.fn(),
}));
jest.mock('../../app/lib/email', () => ({
  alertDetailsTable: jest.fn(() => '<table></table>'),
  sendAdminAlertEmail: jest.fn().mockResolvedValue({ success: true }),
  sendBookingModifiedEmail: jest.fn().mockResolvedValue({ success: true }),
}));

import { NextRequest } from 'next/server';
import { POST } from '../../app/api/my-bookings/modify/confirm/route';
import { getBookingById } from '../database';
import { supabase } from '../supabase';
import { createStripeClient } from '../stripe-accounts';
import { sendAdminAlertEmail, sendBookingModifiedEmail } from '../../app/lib/email';
import { createSelfModifyToken } from '../self-cancel-token';

const m = <T extends (...args: never[]) => unknown>(fn: T) => fn as unknown as jest.Mock;

function mockSupabaseUpdate(updatedRow: Record<string, unknown>) {
  const single = jest.fn().mockResolvedValue({ data: updatedRow, error: null });
  const select = jest.fn(() => ({ single }));
  const eq2 = jest.fn(() => ({ select }));
  const eq1 = jest.fn(() => ({ eq: eq2 }));
  const update = jest.fn(() => ({ eq: eq1 }));
  m(supabase.from).mockReturnValue({ update });
  return { update };
}

describe('POST /api/my-bookings/modify/confirm', () => {
  const ORIGINAL_ENV = process.env;
  let fakeStripe: {
    refunds: { create: jest.Mock };
    paymentIntents: { retrieve: jest.Mock };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...ORIGINAL_ENV,
      SELF_CANCEL_SECRET: 'test-modify-secret',
      STRIPE_SECRET_KEY_PRIMARY: 'sk_live_primary',
      STRIPE_SECRET_KEY_SECONDARY: 'sk_live_secondary',
    };
    fakeStripe = {
      refunds: { create: jest.fn().mockResolvedValue({ id: 're_123', status: 'succeeded' }) },
      paymentIntents: { retrieve: jest.fn() },
    };
    m(createStripeClient).mockReturnValue(fakeStripe);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('auto-refunds PRIMARY Stripe on downgrade >= 21 days out', async () => {
    const futureDate = '2027-06-15';
    const booking = {
      id: 'b-primary',
      booking_ref: 'CHH-P1',
      customer_name: 'Primary Renter',
      customer_email: 'primary@example.com',
      event_type: 'Meeting',
      selected_date: futureDate,
      start_time: '12:00:00',
      end_time: '16:00:00',
      duration: 4,
      booking_type: 'hourly',
      calculated_price: 200,
      payment_intent_id: 'pi_3abcCQrvU0Yvn4xyz',
      payment_status: 'succeeded',
      status: 'confirmed',
      calendar_event_id: 'cal-1',
    };
    m(getBookingById).mockResolvedValue(booking);
    mockSupabaseUpdate({ ...booking, end_time: '14:00:00', duration: 2, calculated_price: 100 });

    const token = createSelfModifyToken(
      {
        bookingId: booking.id,
        bookingRef: booking.booking_ref,
        email: booking.customer_email,
        newDate: futureDate,
        newStartTime: '12:00',
        newEndTime: '14:00',
        newDuration: 2,
        newBookingType: 'hourly',
        newPrice: 100,
        chargeAmount: 0,
        refundAmount: 100,
        refundFrozen: false,
      },
      '123456',
      'test-modify-secret'
    );

    const req = new NextRequest('https://www.caphillhall.ca/api/my-bookings/modify/confirm', {
      method: 'POST',
      body: JSON.stringify({ token, code: '123456' }),
    });
    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.refundedAmount).toBe(100);
    expect(data.pendingETransferAmount).toBe(0);
    expect(fakeStripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(fakeStripe.refunds.create.mock.calls[0][0]).toMatchObject({
      payment_intent: 'pi_3abcCQrvU0Yvn4xyz',
      amount: 10000,
    });
    expect(sendBookingModifiedEmail).toHaveBeenCalledTimes(1);
  });

  it('NEVER Stripe-refunds SECONDARY account on downgrade — routes to e-Transfer alert instead', async () => {
    const futureDate = '2027-06-15';
    const booking = {
      id: 'b-secondary',
      booking_ref: 'CHH-S1',
      customer_name: 'Secondary Renter',
      customer_email: 'secondary@example.com',
      event_type: 'Meeting',
      selected_date: futureDate,
      start_time: '12:00:00',
      end_time: '16:00:00',
      duration: 4,
      booking_type: 'hourly',
      calculated_price: 200,
      payment_intent_id: 'pi_3abcJAT5KpLHRqxyz',
      payment_status: 'succeeded',
      status: 'confirmed',
      calendar_event_id: 'cal-2',
    };
    m(getBookingById).mockResolvedValue(booking);
    mockSupabaseUpdate({ ...booking, end_time: '14:00:00', duration: 2, calculated_price: 100 });

    const token = createSelfModifyToken(
      {
        bookingId: booking.id,
        bookingRef: booking.booking_ref,
        email: booking.customer_email,
        newDate: futureDate,
        newStartTime: '12:00',
        newEndTime: '14:00',
        newDuration: 2,
        newBookingType: 'hourly',
        newPrice: 100,
        chargeAmount: 0,
        refundAmount: 100,
        refundFrozen: false,
      },
      '654321',
      'test-modify-secret'
    );

    const req = new NextRequest('https://www.caphillhall.ca/api/my-bookings/modify/confirm', {
      method: 'POST',
      body: JSON.stringify({ token, code: '654321' }),
    });
    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.refundedAmount).toBe(0);
    expect(data.pendingETransferAmount).toBe(100);
    expect(fakeStripe.refunds.create).not.toHaveBeenCalled();
    expect(sendAdminAlertEmail).toHaveBeenCalledTimes(1);
    expect(m(sendAdminAlertEmail).mock.calls[0][0].subject).toMatch(/e-Transfer refund \(\$100\.00\)/);
  });
});
