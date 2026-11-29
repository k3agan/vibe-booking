import { NextRequest, NextResponse } from 'next/server';
import { getBookingById } from '@/lib/database';
import { calculateSelfServiceRefund } from '@/lib/cancellation-policy';
import { getSelfCancelSecret, verifySelfCancelToken } from '@/lib/self-cancel-token';
import { cancelBooking, CancelBookingError, CancelBookingResult } from '@/lib/cancel-booking';
import { stripeAccountForObjectId } from '@/lib/stripe-account-id';
import { alertDetailsTable, escapeHtml, sendAdminAlertEmail } from '@/app/lib/email';
import { formatBookingTime, formatCalendarDate } from '@/lib/date-display';

/**
 * Step 2 of self-service booking cancellation:
 * Verify the signed token + 6-digit email code, compute the policy refund
 * server-side, and run the shared cancellation pipeline.
 *
 * Stripe account rule (hard invariant):
 *   - PRIMARY account: automatic Stripe refund of the policy-eligible amount.
 *   - SECONDARY account: NEVER Stripe-refund; cancel immediately with
 *     refundAmount = 0 (still releases damage deposit hold, deletes calendar
 *     event, revokes Seam door codes, emails renter about Interac e-Transfer),
 *     and send an admin alert email so the treasurer issues the e-Transfer.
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

    const { token, code, cancellationReason } = body as {
      token?: unknown;
      code?: unknown;
      cancellationReason?: unknown;
    };

    if (typeof token !== 'string' || !token.trim() || typeof code !== 'string' || !code.trim()) {
      return NextResponse.json(
        { success: false, message: 'Verification code is required' },
        { status: 400 }
      );
    }

    if (cancellationReason != null && typeof cancellationReason !== 'string') {
      return NextResponse.json(
        { success: false, message: 'Invalid cancellation reason' },
        { status: 400 }
      );
    }

    const verified = verifySelfCancelToken(token, code, secret);
    if (!verified.valid) {
      const msg =
        verified.reason === 'expired'
          ? 'This verification code has expired. Please request a new code.'
          : 'Invalid verification code. Please check the 6-digit code sent to your email and try again.';
      return NextResponse.json({ success: false, message: msg }, { status: 401 });
    }

    const booking = await getBookingById(verified.payload.bookingId);
    if (
      !booking ||
      booking.booking_ref !== verified.payload.bookingRef ||
      booking.customer_email.trim().toLowerCase() !== verified.payload.email
    ) {
      return NextResponse.json({ success: false, message: 'Booking not found' }, { status: 404 });
    }

    if (booking.status === 'cancelled') {
      return NextResponse.json({ success: false, message: 'This booking is already cancelled' }, { status: 400 });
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

    const trimmedReason = typeof cancellationReason === 'string' ? cancellationReason.trim().slice(0, 500) : '';
    const storedReason = trimmedReason
      ? `Renter self-service cancellation: ${trimmedReason}`
      : 'Renter self-service cancellation';

    const knownAccount = stripeAccountForObjectId(booking.payment_intent_id);
    let routedToETransfer = policy.refundAmount > 0 && knownAccount === 'secondary';
    let result: CancelBookingResult;

    try {
      result = await cancelBooking(booking, {
        refundAmount: routedToETransfer ? 0 : policy.refundAmount,
        cancellationReason: storedReason,
        cancelledBy: 'self-service',
        pendingETransferRefundAmount: routedToETransfer ? policy.refundAmount : null,
      });
    } catch (err) {
      // Unknown legacy PaymentIntent ID that turned out to live on SECONDARY:
      // lib/cancel-booking.ts refused BEFORE any writes. Safely route via e-Transfer.
      if (
        !routedToETransfer &&
        policy.refundAmount > 0 &&
        err instanceof CancelBookingError &&
        err.details?.code === 'SECONDARY_ACCOUNT_REFUND_REFUSED'
      ) {
        routedToETransfer = true;
        result = await cancelBooking(booking, {
          refundAmount: 0,
          cancellationReason: storedReason,
          cancelledBy: 'self-service',
          pendingETransferRefundAmount: policy.refundAmount,
        });
      } else if (err instanceof CancelBookingError) {
        return NextResponse.json(
          {
            success: false,
            message: err.details?.reconciliationRequired
              ? 'Your cancellation was partially processed. Please contact info@caphillhall.ca with your booking reference and do not retry.'
              : 'We could not automatically complete your cancellation right now. Please contact info@caphillhall.ca with your booking reference.',
            code: err.details?.code,
          },
          { status: err.status }
        );
      } else {
        throw err;
      }
    }

    const refundRail: 'stripe' | 'etransfer' | 'none' = routedToETransfer
      ? 'etransfer'
      : result.refundAmount != null && result.refundAmount > 0
        ? 'stripe'
        : 'none';

    const pendingETransferAmount = routedToETransfer ? policy.refundAmount : null;

    // Notify hall admins (especially critical when an e-Transfer refund is needed).
    const eventDisplay = `${formatCalendarDate(booking.selected_date, 'short')} ${formatBookingTime(booking.start_time)}–${formatBookingTime(booking.end_time)}`;
    const alertSubject = routedToETransfer
      ? `💸 Action needed: e-Transfer refund ($${policy.refundAmount.toFixed(2)}) – self-cancelled ${booking.booking_ref}`
      : `ℹ️ Booking self-cancelled – ${booking.booking_ref} (${booking.selected_date})`;

    const alertLead = routedToETransfer
      ? `<p>A renter cancelled their booking online. Because this payment sits on the <strong>SECONDARY</strong> Stripe account, no Stripe refund was issued — please send an <strong>Interac e-Transfer of $${policy.refundAmount.toFixed(2)} CAD</strong> to <strong>${escapeHtml(booking.customer_email)}</strong>.</p>`
      : `<p>A renter cancelled their booking via the self-service portal on caphillhall.ca/my-bookings.</p>`;

    await sendAdminAlertEmail({
      subject: alertSubject,
      idempotencyKey: `self-cancel-admin:${booking.id}`,
      html: `
        <h2>${routedToETransfer ? '💸 Self-Service Cancellation — e-Transfer Refund Required' : 'ℹ️ Self-Service Booking Cancellation'}</h2>
        ${alertLead}
        ${alertDetailsTable([
          ['Booking ref', booking.booking_ref],
          ['Renter', `${booking.customer_name} <${booking.customer_email}>`],
          ['Event', `${booking.event_type} · ${eventDisplay}`],
          ['Notice given', `${policy.daysUntilEvent} day(s) (${policy.fullRefund ? 'full refund window' : '50% fee, max $450'})`],
          ['Original rental', `$${booking.calculated_price.toFixed(2)} CAD`],
          ['Cancellation fee', `$${policy.cancellationFee.toFixed(2)} CAD`],
          [
            'Refund status',
            routedToETransfer
              ? `PENDING E-TRANSFER: $${policy.refundAmount.toFixed(2)} CAD → ${booking.customer_email}`
              : result.refundAmount
                ? `Issued on PRIMARY Stripe: $${result.refundAmount.toFixed(2)} CAD (${result.stripeRefundId})`
                : 'None ($0.00)',
          ],
          ['Damage deposit hold released', result.damageDepositReleased ? 'yes' : 'no / none authorized'],
          ['Calendar event deleted', result.calendarEventDeleted ? 'yes' : 'no / none'],
          ['Door codes revoked', `${result.accessCodes.revoked}${result.accessCodes.errors.length ? ` (errors: ${result.accessCodes.errors.join('; ')})` : ''}`],
          ['Renter reason', trimmedReason || '(none provided)'],
        ])}
      `,
    }).catch((alertErr) => {
      console.error('Non-blocking failure sending self-cancel admin alert:', alertErr);
    });

    const userMessage =
      refundRail === 'stripe'
        ? `Your booking (${booking.booking_ref}) is cancelled. A refund of $${result.refundAmount!.toFixed(2)} CAD has been issued to your original payment method (5–10 business days).`
        : refundRail === 'etransfer'
          ? `Your booking (${booking.booking_ref}) is cancelled. Your refund of $${pendingETransferAmount!.toFixed(2)} CAD will be sent via Interac e-Transfer to ${booking.customer_email} within 2–3 business days.`
          : `Your booking (${booking.booking_ref}) has been cancelled.`;

    return NextResponse.json({
      success: true,
      bookingRef: booking.booking_ref,
      status: 'cancelled',
      refundRail,
      refundAmount: result.refundAmount,
      pendingETransferRefundAmount: pendingETransferAmount,
      cancellationFee: policy.cancellationFee,
      damageDepositReleased: result.damageDepositReleased,
      calendarEventDeleted: result.calendarEventDeleted,
      message: userMessage,
    });
  } catch (error) {
    console.error('Error in self-cancel confirm API:', error);
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
