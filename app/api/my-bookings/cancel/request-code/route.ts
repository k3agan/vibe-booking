import { NextRequest, NextResponse } from 'next/server';
import { getBookingByRef } from '@/lib/database';
import { calculateSelfServiceRefund } from '@/lib/cancellation-policy';
import {
  createSelfCancelToken,
  generateVerificationCode,
  getSelfCancelSecret,
  SELF_CANCEL_TTL_SECONDS,
} from '@/lib/self-cancel-token';
import { stripeAccountForObjectId } from '@/lib/stripe-account-id';
import { sendSelfCancelVerificationEmail } from '@/app/lib/email';

/**
 * Step 1 of self-service booking cancellation:
 * Verify booking reference + email match, evaluate the cancellation policy,
 * and email a 6-digit verification code to the booking's customer_email.
 * The 6-digit code is never returned in the HTTP response.
 */
export async function POST(request: NextRequest) {
  try {
    const secret = getSelfCancelSecret();
    if (!secret) {
      return NextResponse.json(
        { success: false, message: 'Self-service cancellation is temporarily unavailable. Please email info@caphillhall.ca.' },
        { status: 503 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, message: 'Invalid JSON body' }, { status: 400 });
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, message: 'Invalid request body' }, { status: 400 });
    }

    const { bookingRef, email } = body as { bookingRef?: unknown; email?: unknown };
    if (typeof bookingRef !== 'string' || !bookingRef.trim() || typeof email !== 'string' || !email.trim()) {
      return NextResponse.json(
        { success: false, message: 'Booking reference and email address are required' },
        { status: 400 }
      );
    }

    const normalizedRef = bookingRef.trim();
    const normalizedEmail = email.trim().toLowerCase();

    const booking = await getBookingByRef(normalizedRef);
    if (!booking || booking.customer_email.trim().toLowerCase() !== normalizedEmail) {
      return NextResponse.json(
        { success: false, message: 'Booking not found for that email address' },
        { status: 404 }
      );
    }

    if (booking.status === 'cancelled') {
      return NextResponse.json(
        { success: false, message: 'This booking is already cancelled' },
        { status: 400 }
      );
    }

    if (booking.status !== 'confirmed') {
      return NextResponse.json(
        { success: false, message: 'Only confirmed bookings can be cancelled online. Please contact info@caphillhall.ca.' },
        { status: 400 }
      );
    }

    const policy = calculateSelfServiceRefund({
      selectedDate: booking.selected_date,
      startTime: booking.start_time,
      calculatedPrice: booking.calculated_price,
      comped: booking.comped,
      paymentStatus: booking.payment_status,
    });

    if (!policy.eligible) {
      return NextResponse.json(
        { success: false, message: policy.ineligibleReason || 'This booking cannot be cancelled online.' },
        { status: 400 }
      );
    }

    const isSecondary = stripeAccountForObjectId(booking.payment_intent_id) === 'secondary';
    const refundRail: 'stripe' | 'etransfer' | 'none' =
      policy.refundAmount <= 0 ? 'none' : isSecondary ? 'etransfer' : 'stripe';

    const code = generateVerificationCode();
    const token = createSelfCancelToken(
      {
        bookingId: booking.id,
        bookingRef: booking.booking_ref,
        email: booking.customer_email,
      },
      code,
      secret
    );

    const emailResult = await sendSelfCancelVerificationEmail({
      customerName: booking.customer_name,
      customerEmail: booking.customer_email,
      bookingRef: booking.booking_ref,
      eventDate: booking.selected_date,
      startTime: booking.start_time,
      endTime: booking.end_time,
      code,
      refundAmount: policy.refundAmount,
      cancellationFee: policy.cancellationFee,
      refundRail,
    });

    if (!emailResult.success) {
      return NextResponse.json(
        {
          success: false,
          message: 'We could not send your verification email right now. Please try again or email info@caphillhall.ca.',
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      token,
      expiresInMinutes: Math.round(SELF_CANCEL_TTL_SECONDS / 60),
      policy: {
        ...policy,
        refundRail,
      },
      message: `Verification code sent to ${booking.customer_email}`,
    });
  } catch (error) {
    console.error('Error in self-cancel request-code API:', error);
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
