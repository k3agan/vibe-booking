import { NextRequest, NextResponse } from 'next/server';
import { getBookingByRef } from '@/lib/database';
import { calculateEventTimes } from '@/lib/booking';
import { checkCalendarSlotAvailable } from '@/lib/booking-server';
import { calculateModificationQuote } from '@/lib/modification-policy';
import {
  createSelfModifyToken,
  generateVerificationCode,
  getSelfCancelSecret,
  SELF_CANCEL_TTL_SECONDS,
} from '@/lib/self-cancel-token';
import { createStripeClient, stripeSecretKeyFor } from '@/lib/stripe-accounts';
import { stripeAccountForObjectId } from '@/lib/stripe-account-id';
import { sendSelfModifyVerificationEmail } from '@/app/lib/email';

/**
 * Step 1 of self-service booking modification:
 * Validates availability + pricing, emails a 6-digit verification code to the
 * renter, returns a signed token bound to the exact requested change, and if
 * the new slot costs more creates a PRIMARY Stripe PaymentIntent for the exact
 * price difference.
 */
export async function POST(request: NextRequest) {
  try {
    const secret = getSelfCancelSecret();
    if (!secret) {
      return NextResponse.json({ success: false, message: 'Self-service modification is temporarily unavailable.' }, { status: 503 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, message: 'Invalid JSON body' }, { status: 400 });
    }
    const { bookingRef, email, newDate, newStartTime, newDuration, newBookingType } = (body ?? {}) as {
      bookingRef?: unknown;
      email?: unknown;
      newDate?: unknown;
      newStartTime?: unknown;
      newDuration?: unknown;
      newBookingType?: unknown;
    };

    if (
      typeof bookingRef !== 'string' || !bookingRef.trim() ||
      typeof email !== 'string' || !email.trim() ||
      typeof newDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(newDate.trim()) ||
      (newBookingType !== 'hourly' && newBookingType !== 'fullday')
    ) {
      return NextResponse.json({ success: false, message: 'Missing or invalid modification parameters' }, { status: 400 });
    }

    const durationNum = newBookingType === 'fullday' ? 14 : Number(newDuration);
    const booking = await getBookingByRef(bookingRef.trim());
    if (!booking || booking.customer_email.trim().toLowerCase() !== email.trim().toLowerCase()) {
      return NextResponse.json({ success: false, message: 'Booking not found' }, { status: 404 });
    }
    if (booking.status !== 'confirmed') {
      return NextResponse.json({ success: false, message: 'Only confirmed bookings can be modified' }, { status: 400 });
    }

    const quote = calculateModificationQuote({
      originalDate: booking.selected_date,
      originalStartTime: booking.start_time,
      originalPrice: booking.calculated_price,
      comped: booking.comped,
      paymentStatus: booking.payment_status,
      newDate: newDate.trim(),
      newStartTime: typeof newStartTime === 'string' ? newStartTime.trim() : undefined,
      newDuration: durationNum,
      newBookingType,
    });
    if (!quote.eligible) {
      return NextResponse.json({ success: false, message: quote.ineligibleReason || 'Modification not eligible' }, { status: 400 });
    }

    const { startDateTime, endDateTime } = calculateEventTimes({
      selectedDate: newDate.trim(),
      startTime: newBookingType === 'hourly' ? quote.newStartTime : undefined,
      bookingType: newBookingType,
      duration: durationNum,
    });

    const availability = await checkCalendarSlotAvailable(startDateTime, endDateTime, booking.calendar_event_id);
    if (!availability.available) {
      return NextResponse.json(
        { success: false, message: 'That new time slot is not available. Please pick another date or time.' },
        { status: 409 }
      );
    }

    const isSecondary = stripeAccountForObjectId(booking.payment_intent_id) === 'secondary';
    const refundRail: 'stripe' | 'etransfer' | 'none' =
      quote.refundAmount <= 0 ? 'none' : isSecondary ? 'etransfer' : 'stripe';

    // If renter must pay the price difference, create a PaymentIntent on PRIMARY
    let paymentClientSecret: string | null = null;
    let publishableKey: string | null = null;
    if (quote.chargeAmount > 0) {
      const primaryKey = stripeSecretKeyFor('primary');
      publishableKey = process.env.STRIPE_PUBLISHABLE_KEY_PRIMARY || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || null;
      if (!primaryKey || !publishableKey) {
        return NextResponse.json({ success: false, message: 'Payment system unavailable for upgrades.' }, { status: 503 });
      }
      const stripe = createStripeClient(primaryKey);
      const pi = await stripe.paymentIntents.create({
        amount: Math.round(quote.chargeAmount * 100),
        currency: 'cad',
        automatic_payment_methods: { enabled: true },
        receipt_email: booking.customer_email,
        description: `Booking modification upgrade (${booking.booking_ref}: ${newDate.trim()} ${quote.newStartTime}-${quote.newEndTime})`,
        metadata: {
          booking_id: booking.id,
          booking_ref: booking.booking_ref,
          purpose: 'booking_modification_upgrade',
          new_date: newDate.trim(),
          new_start_time: quote.newStartTime,
          new_end_time: quote.newEndTime,
        },
      });
      paymentClientSecret = pi.client_secret;
    }

    const code = generateVerificationCode();
    const token = createSelfModifyToken(
      {
        bookingId: booking.id,
        bookingRef: booking.booking_ref,
        email: booking.customer_email,
        newDate: newDate.trim(),
        newStartTime: quote.newStartTime,
        newEndTime: quote.newEndTime,
        newDuration: durationNum,
        newBookingType,
        newPrice: quote.newPrice,
        chargeAmount: quote.chargeAmount,
        refundAmount: quote.refundAmount,
        refundFrozen: quote.refundFrozen,
      },
      code,
      secret
    );

    const emailResult = await sendSelfModifyVerificationEmail({
      customerName: booking.customer_name,
      customerEmail: booking.customer_email,
      bookingRef: booking.booking_ref,
      oldDate: booking.selected_date,
      oldStartTime: booking.start_time,
      oldEndTime: booking.end_time,
      newDate: newDate.trim(),
      newStartTime: quote.newStartTime,
      newEndTime: quote.newEndTime,
      code,
      chargeAmount: quote.chargeAmount,
      refundAmount: quote.refundAmount,
      refundFrozen: quote.refundFrozen,
      refundRail,
    });

    if (!emailResult.success) {
      return NextResponse.json(
        { success: false, message: 'Could not send verification email right now. Please try again.' },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      token,
      expiresInMinutes: Math.round(SELF_CANCEL_TTL_SECONDS / 60),
      quote: { ...quote, refundRail },
      paymentClientSecret,
      publishableKey,
      message: `Verification code sent to ${booking.customer_email}`,
    });
  } catch (error) {
    console.error('Error in modify request-code API:', error);
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 });
  }
}
