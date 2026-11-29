import { NextRequest, NextResponse } from 'next/server';
import { getBookingById } from '@/lib/database';
import { getSelfCancelSecret, verifyCardUpdateToken } from '@/lib/self-cancel-token';
import { createStripeClient, stripeSecretKeyFor } from '@/lib/stripe-accounts';
import { resolveBookingStripeAccount, StripeAccountLabel } from '@/lib/stripe-account-id';

function publishableKeyFor(account: StripeAccountLabel): string {
  return account === 'secondary'
    ? process.env.STRIPE_PUBLISHABLE_KEY_SECONDARY || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || ''
    : process.env.STRIPE_PUBLISHABLE_KEY_PRIMARY || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '';
}

/**
 * Step 1 of 24-hour self-service card update for a declined damage deposit hold.
 * Validates the signed 24h link token, creates a Stripe SetupIntent attached to
 * a Customer on the booking's owning Stripe account, and returns the clientSecret
 * + matching publishable key so the browser can collect a replacement card.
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
    const { token } = (body ?? {}) as { token?: unknown };
    if (typeof token !== 'string' || !token.trim()) {
      return NextResponse.json({ success: false, message: 'Missing card update token' }, { status: 400 });
    }

    const verified = verifyCardUpdateToken(token.trim(), secret);
    if (!verified.valid) {
      return NextResponse.json(
        {
          success: false,
          message:
            verified.reason === 'expired'
              ? 'This 24-hour card update link has expired. Please contact info@caphillhall.ca.'
              : 'Invalid card update link.',
        },
        { status: 401 }
      );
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
      return NextResponse.json(
        { success: false, message: 'This booking is no longer active.' },
        { status: 400 }
      );
    }

    if (booking.damage_deposit_authorization_status === 'authorized') {
      return NextResponse.json({
        success: true,
        alreadyAuthorized: true,
        message: 'Your damage deposit hold is already authorized — no action needed!',
      });
    }

    const account: StripeAccountLabel = resolveBookingStripeAccount(booking) ?? 'primary';
    const secretKey = stripeSecretKeyFor(account);
    const publishableKey = publishableKeyFor(account);
    if (!secretKey || !publishableKey) {
      return NextResponse.json({ success: false, message: 'Stripe is not configured for this account.' }, { status: 503 });
    }

    const stripe = createStripeClient(secretKey);
    const existingCustomers = await stripe.customers.list({ email: booking.customer_email, limit: 1 });
    const customer =
      existingCustomers.data[0] ??
      (await stripe.customers.create({
        email: booking.customer_email,
        name: booking.customer_name,
        phone: booking.customer_phone,
      }));

    const setupIntent = await stripe.setupIntents.create({
      customer: customer.id,
      payment_method_types: ['card'],
      usage: 'off_session',
      metadata: {
        booking_id: booking.id,
        booking_ref: booking.booking_ref,
        purpose: 'damage_deposit_card_update',
      },
    });

    return NextResponse.json({
      success: true,
      clientSecret: setupIntent.client_secret,
      publishableKey,
      booking: {
        bookingRef: booking.booking_ref,
        customerName: booking.customer_name,
        selectedDate: booking.selected_date,
        startTime: booking.start_time,
        endTime: booking.end_time,
        damageDepositAmount: Number(booking.damage_deposit_amount ?? 0),
      },
    });
  } catch (error) {
    console.error('Error in update-card setup API:', error);
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 });
  }
}
