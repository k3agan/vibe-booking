import { NextRequest, NextResponse } from 'next/server';
import { getBookingById } from '@/lib/database';
import { supabase } from '@/lib/supabase';
import { calculateEventTimes } from '@/lib/booking';
import { checkCalendarSlotAvailable, updateCalendarEventForBooking } from '@/lib/booking-server';
import { calculateModificationQuote } from '@/lib/modification-policy';
import { getSelfCancelSecret, verifySelfModifyToken } from '@/lib/self-cancel-token';
import { createStripeClient, stripeSecretKeyFor } from '@/lib/stripe-accounts';
import { stripeAccountForObjectId } from '@/lib/stripe-account-id';
import { deleteAccessCodesForBooking } from '@/lib/seam';
import { alertDetailsTable, sendAdminAlertEmail, sendBookingModifiedEmail } from '@/app/lib/email';

/**
 * Step 2 of self-service booking modification:
 * Verifies the signed token + 6-digit email code, re-checks availability,
 * verifies any upgrade payment, issues partial refund on PRIMARY (or alerts
 * admin for e-Transfer on SECONDARY — never Stripe-refunds SECONDARY!),
 * updates Supabase + Google Calendar + revokes old Seam door codes, and
 * emails confirmation to renter + admins.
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
    const { token, code, paymentIntentId } = (body ?? {}) as {
      token?: unknown;
      code?: unknown;
      paymentIntentId?: unknown;
    };

    if (typeof token !== 'string' || !token.trim() || typeof code !== 'string' || !code.trim()) {
      return NextResponse.json({ success: false, message: 'Verification code is required' }, { status: 400 });
    }

    const verified = verifySelfModifyToken(token.trim(), code.trim(), secret);
    if (!verified.valid) {
      const msg =
        verified.reason === 'expired'
          ? 'This verification code has expired. Please request a new code.'
          : 'Invalid verification code. Please check your email and try again.';
      return NextResponse.json({ success: false, message: msg }, { status: 401 });
    }

    const p = verified.payload;
    const booking = await getBookingById(p.bookingId);
    if (
      !booking ||
      booking.booking_ref !== p.bookingRef ||
      booking.customer_email.trim().toLowerCase() !== p.email
    ) {
      return NextResponse.json({ success: false, message: 'Booking not found' }, { status: 404 });
    }
    if (booking.status !== 'confirmed') {
      return NextResponse.json({ success: false, message: 'Only confirmed bookings can be modified' }, { status: 400 });
    }

    // Re-evaluate pricing & 21-day refund freeze server-side against live DB record
    const quote = calculateModificationQuote({
      originalDate: booking.selected_date,
      originalStartTime: booking.start_time,
      originalPrice: booking.calculated_price,
      comped: booking.comped,
      paymentStatus: booking.payment_status,
      newDate: p.newDate,
      newStartTime: p.newBookingType === 'hourly' ? p.newStartTime : undefined,
      newDuration: p.newDuration,
      newBookingType: p.newBookingType,
    });
    if (!quote.eligible) {
      return NextResponse.json({ success: false, message: quote.ineligibleReason || 'Modification not eligible' }, { status: 400 });
    }

    const { dateOnly, endDateOnly, startDateTime, endDateTime, startTime, endTime } = calculateEventTimes({
      selectedDate: p.newDate,
      startTime: p.newBookingType === 'hourly' ? quote.newStartTime : undefined,
      bookingType: p.newBookingType,
      duration: p.newDuration,
    });

    const availability = await checkCalendarSlotAvailable(startDateTime, endDateTime, booking.calendar_event_id);
    if (!availability.available) {
      return NextResponse.json(
        { success: false, message: 'Sorry — that time slot was just taken. Please pick another time.' },
        { status: 409 }
      );
    }

    // 1. If upgrade requires additional payment, verify PaymentIntent succeeded for the exact amount
    if (quote.chargeAmount > 0) {
      if (typeof paymentIntentId !== 'string' || !paymentIntentId.trim()) {
        return NextResponse.json({ success: false, message: 'Additional payment is required to complete this upgrade.' }, { status: 400 });
      }
      const primaryKey = stripeSecretKeyFor('primary');
      if (!primaryKey) {
        return NextResponse.json({ success: false, message: 'Payment verification unavailable.' }, { status: 503 });
      }
      const stripe = createStripeClient(primaryKey);
      const pi = await stripe.paymentIntents.retrieve(paymentIntentId.trim());
      const expectedCents = Math.round(quote.chargeAmount * 100);
      if (
        pi.status !== 'succeeded' ||
        pi.currency !== 'cad' ||
        pi.amount_received < expectedCents ||
        pi.metadata?.booking_id !== booking.id
      ) {
        return NextResponse.json({ success: false, message: 'Upgrade payment could not be verified.' }, { status: 402 });
      }
    }

    // 2. If downgrade outside 21-day freeze qualifies for a refund:
    //    PRIMARY → automatic partial Stripe refund; SECONDARY → NEVER Stripe-refund (route via e-Transfer alert)
    let refundedAmount = 0;
    let pendingETransferAmount = 0;
    let stripeRefundId: string | null = null;
    if (quote.refundAmount > 0) {
      const account = stripeAccountForObjectId(booking.payment_intent_id);
      if (account === 'primary' && booking.payment_intent_id) {
        const primaryKey = process.env.STRIPE_SECRET_KEY_PRIMARY;
        if (!primaryKey || primaryKey === process.env.STRIPE_SECRET_KEY_SECONDARY) {
          return NextResponse.json({ success: false, message: 'Primary Stripe key not configured for refunds.' }, { status: 503 });
        }
        const stripe = createStripeClient(primaryKey);
        const refund = await stripe.refunds.create(
          {
            payment_intent: booking.payment_intent_id,
            amount: Math.round(quote.refundAmount * 100),
            reason: 'requested_by_customer',
            metadata: {
              booking_ref: booking.booking_ref,
              booking_id: booking.id,
              purpose: 'self_service_modification_refund',
            },
          },
          { idempotencyKey: `modify-refund:${booking.id}:${dateOnly}:${startTime}` }
        );
        if (refund.status !== 'succeeded') {
          return NextResponse.json({ success: false, message: 'Refund could not be verified. Please contact info@caphillhall.ca.' }, { status: 502 });
        }
        refundedAmount = quote.refundAmount;
        stripeRefundId = refund.id;
      } else {
        // Secondary (or unknown) account — NEVER Stripe-refund; route via treasurer e-Transfer
        pendingETransferAmount = quote.refundAmount;
      }
    }

    // 3. Update Supabase DB (keep original price when refundFrozen so recorded revenue matches actual paid)
    const effectivePrice = quote.refundFrozen ? booking.calculated_price : quote.newPrice;
    const { data: updated, error: dbErr } = await supabase
      .from('bookings')
      .update({
        selected_date: dateOnly,
        start_time: `${startTime}:00`,
        end_time: `${endTime}:00`,
        duration: p.newDuration,
        booking_type: p.newBookingType,
        calculated_price: effectivePrice,
        reminder_sent: false,
        followup_sent: false,
        updated_at: new Date().toISOString(),
      })
      .eq('id', booking.id)
      .eq('status', 'confirmed')
      .select()
      .single();

    if (dbErr || !updated) {
      console.error('Failed updating booking on self-modify:', dbErr);
      return NextResponse.json({ success: false, message: 'Failed to save booking update. Please contact info@caphillhall.ca.' }, { status: 500 });
    }

    // 4. Update Google Calendar & revoke old Seam door codes
    const calendarUpdated = booking.calendar_event_id
      ? await updateCalendarEventForBooking(booking.calendar_event_id, {
          dateOnly,
          endDateOnly,
          startTime,
          endTime,
          bookingType: p.newBookingType,
          duration: p.newDuration,
        })
      : false;

    await deleteAccessCodesForBooking(booking.customer_name, booking.selected_date).catch((e) =>
      console.error('Non-blocking error revoking old door codes on modify:', e)
    );

    // 5. Email confirmation to renter + admin alert
    await sendBookingModifiedEmail({
      customerName: booking.customer_name,
      customerEmail: booking.customer_email,
      bookingRef: booking.booking_ref,
      newDate: dateOnly,
      newStartTime: startTime,
      newEndTime: endTime,
      newPrice: effectivePrice,
      chargedAmount: quote.chargeAmount > 0 ? quote.chargeAmount : undefined,
      refundedAmount: refundedAmount > 0 ? refundedAmount : undefined,
      pendingETransferAmount: pendingETransferAmount > 0 ? pendingETransferAmount : undefined,
    }).catch((e) => console.error('Non-blocking error sending modify email:', e));

    const alertSubject =
      pendingETransferAmount > 0
        ? `💸 Action needed: e-Transfer refund ($${pendingETransferAmount.toFixed(2)}) – self-modified ${booking.booking_ref}`
        : `ℹ️ Booking self-modified – ${booking.booking_ref} (${dateOnly})`;

    await sendAdminAlertEmail({
      subject: alertSubject,
      html:
        `<h2>${pendingETransferAmount > 0 ? '💸 Self-Service Modification — e-Transfer Refund Needed' : 'ℹ️ Self-Service Booking Modification'}</h2>` +
        alertDetailsTable([
          ['Booking ref', booking.booking_ref],
          ['Renter', `${booking.customer_name} <${booking.customer_email}>`],
          ['Old slot', `${booking.selected_date} ${booking.start_time.slice(0, 5)}–${booking.end_time.slice(0, 5)}`],
          ['New slot', `${dateOnly} ${startTime}–${endTime}`],
          ['Upgrade charged', quote.chargeAmount > 0 ? `$${quote.chargeAmount.toFixed(2)} CAD` : 'None'],
          [
            'Downgrade refund',
            pendingETransferAmount > 0
              ? `PENDING E-TRANSFER: $${pendingETransferAmount.toFixed(2)} CAD → ${booking.customer_email}`
              : refundedAmount > 0
                ? `Issued on PRIMARY Stripe: $${refundedAmount.toFixed(2)} CAD (${stripeRefundId})`
                : quote.refundFrozen
                  ? 'Frozen (< 21 days before original event)'
                  : 'None',
          ],
          ['Calendar updated', calendarUpdated ? 'yes' : 'no / manual check'],
        ]),
    }).catch((e) => console.error('Non-blocking error sending modify admin alert:', e));

    return NextResponse.json({
      success: true,
      booking: updated,
      chargedAmount: quote.chargeAmount,
      refundedAmount,
      pendingETransferAmount,
      calendarUpdated,
      message: `Booking ${booking.booking_ref} updated to ${dateOnly} (${startTime}–${endTime} PT).`,
    });
  } catch (error) {
    console.error('Error in modify confirm API:', error);
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 });
  }
}
