import { NextRequest, NextResponse } from 'next/server';
import {
  getBookingById,
  markDamageDepositAuthorized,
  recordDamageDepositAttempt,
  updateBookingPaymentMethod,
} from '@/lib/database';
import { getSelfCancelSecret, verifyCardUpdateToken } from '@/lib/self-cancel-token';
import { createStripeClient, stripeSecretKeyFor } from '@/lib/stripe-accounts';
import { resolveBookingStripeAccount, StripeAccountLabel } from '@/lib/stripe-account-id';
import {
  alertDetailsTable,
  sendAdminAlertEmail,
  sendDamageDepositAuthNotification,
} from '@/app/lib/email';

/**
 * Step 2 of 24-hour self-service card update:
 * Verifies the succeeded SetupIntent, saves the new payment_method_id, and
 * immediately places the manual-capture damage deposit hold so the renter gets
 * instant confirmation that their booking is safe.
 */
export async function POST(request: NextRequest) {
  try {
    const secret = getSelfCancelSecret();
    if (!secret) {
      return NextResponse.json({ success: false, message: 'Card update is temporarily unavailable.' }, { status: 503 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, message: 'Invalid JSON body' }, { status: 400 });
    }
    const { token, setupIntentId } = (body ?? {}) as { token?: unknown; setupIntentId?: unknown };
    if (
      typeof token !== 'string' || !token.trim() ||
      typeof setupIntentId !== 'string' || !setupIntentId.trim()
    ) {
      return NextResponse.json({ success: false, message: 'Token and setupIntentId are required' }, { status: 400 });
    }

    const verified = verifyCardUpdateToken(token.trim(), secret);
    if (!verified.valid) {
      return NextResponse.json({ success: false, message: 'Invalid or expired card update link.' }, { status: 401 });
    }

    const booking = await getBookingById(verified.payload.bookingId);
    if (
      !booking ||
      booking.booking_ref !== verified.payload.bookingRef ||
      booking.customer_email.trim().toLowerCase() !== verified.payload.email
    ) {
      return NextResponse.json({ success: false, message: 'Booking not found' }, { status: 404 });
    }
    if (booking.status !== 'confirmed') {
      return NextResponse.json({ success: false, message: 'This booking is no longer active.' }, { status: 400 });
    }
    if (booking.damage_deposit_authorization_status === 'authorized') {
      return NextResponse.json({
        success: true,
        message: 'Your damage deposit hold is already authorized.',
      });
    }

    const account: StripeAccountLabel = resolveBookingStripeAccount(booking) ?? 'primary';
    const secretKey = stripeSecretKeyFor(account);
    if (!secretKey) {
      return NextResponse.json({ success: false, message: 'Stripe key not configured' }, { status: 503 });
    }
    const stripe = createStripeClient(secretKey);

    const setupIntent = await stripe.setupIntents.retrieve(setupIntentId.trim());
    if (
      setupIntent.status !== 'succeeded' ||
      setupIntent.metadata?.booking_id !== booking.id ||
      typeof setupIntent.payment_method !== 'string'
    ) {
      return NextResponse.json(
        { success: false, message: 'Card setup has not succeeded yet. Please try again.' },
        { status: 400 }
      );
    }

    const newPaymentMethodId = setupIntent.payment_method;
    const customerId = typeof setupIntent.customer === 'string' ? setupIntent.customer : undefined;
    const depositAmount = Number(booking.damage_deposit_amount ?? 0);

    // Save the updated card first
    await updateBookingPaymentMethod(booking.id, newPaymentMethodId, depositAmount);

    // Immediately place the manual-capture damage deposit hold on the new card
    let holdIntent;
    try {
      holdIntent = await stripe.paymentIntents.create({
        amount: Math.round(depositAmount * 100),
        currency: 'cad',
        ...(customerId ? { customer: customerId } : {}),
        payment_method: newPaymentMethodId,
        capture_method: 'manual',
        confirm: true,
        off_session: true,
        metadata: {
          booking_ref: booking.booking_ref,
          booking_id: booking.id,
          type: 'damage_deposit',
          source: 'self_service_card_update',
          stripe_account: account,
        },
        description: `Damage deposit hold for ${booking.event_type} - ${booking.customer_name}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Your new card was declined for the deposit hold.';
      return NextResponse.json(
        { success: false, message: `Card saved, but the $${depositAmount.toFixed(2)} CAD deposit hold was declined: ${msg}. Please try a different card.` },
        { status: 402 }
      );
    }

    if (holdIntent.status !== 'requires_capture') {
      return NextResponse.json(
        { success: false, message: 'Your card could not complete the deposit hold. Please try a different card.' },
        { status: 402 }
      );
    }

    await markDamageDepositAuthorized(booking.id, holdIntent.id);
    await recordDamageDepositAttempt(booking.id, null, account.toUpperCase());

    await sendDamageDepositAuthNotification(
      {
        customerName: booking.customer_name,
        customerEmail: booking.customer_email,
        bookingRef: booking.booking_ref,
        eventDate: booking.selected_date,
        damageDepositAmount: depositAmount,
        eventType: booking.event_type,
      },
      { idempotencyKey: `deposit-authorized:${booking.id}` }
    ).catch((e) => console.error('Failed sending deposit auth confirmation:', e));

    await sendAdminAlertEmail({
      subject: `✅ Deposit hold recovered via self-service card update – ${booking.booking_ref}`,
      html:
        `<h2>Damage deposit hold authorized after card update</h2>` +
        alertDetailsTable([
          ['Booking ref', booking.booking_ref],
          ['Renter', `${booking.customer_name} <${booking.customer_email}>`],
          ['Event date', booking.selected_date],
          ['Deposit hold', `$${depositAmount.toFixed(2)} CAD (${holdIntent.id})`],
          ['Stripe account', account.toUpperCase()],
        ]),
      idempotencyKey: `deposit-recovered:${booking.id}:${holdIntent.id}`,
    }).catch((e) => console.error('Failed sending deposit recovery alert:', e));

    return NextResponse.json({
      success: true,
      message: `Card updated and your $${depositAmount.toFixed(2)} CAD damage deposit hold is now authorized. Your booking (${booking.booking_ref}) remains confirmed!`,
    });
  } catch (error) {
    console.error('Error in update-card confirm API:', error);
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 });
  }
}
