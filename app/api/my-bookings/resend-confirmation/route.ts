import { NextRequest, NextResponse } from 'next/server';
import { getBookingByRef, logEmailSent } from '@/lib/database';
import { calculateEventTimes } from '@/lib/booking';
import { sendBookingConfirmation } from '@/app/lib/email';

/**
 * Resend a renter's booking confirmation email to the email address stored on
 * the booking. Safe without extra auth because the email only ever goes to the
 * booking's own stored `customer_email`.
 */
export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, message: 'Invalid JSON body' }, { status: 400 });
    }
    const { bookingRef, email } = (body ?? {}) as { bookingRef?: unknown; email?: unknown };
    if (typeof bookingRef !== 'string' || !bookingRef.trim() || typeof email !== 'string' || !email.trim()) {
      return NextResponse.json(
        { success: false, message: 'Booking reference and email are required' },
        { status: 400 }
      );
    }

    const booking = await getBookingByRef(bookingRef.trim());
    if (!booking || booking.customer_email.trim().toLowerCase() !== email.trim().toLowerCase()) {
      return NextResponse.json({ success: false, message: 'Booking not found' }, { status: 404 });
    }

    const bookingType: 'hourly' | 'fullday' =
      booking.booking_type === 'fullday' ? 'fullday' : 'hourly';
    const { startDateTime, endDateTime } = calculateEventTimes({
      selectedDate: booking.selected_date,
      startTime: booking.start_time.slice(0, 5),
      bookingType,
      duration: booking.duration,
      earlyAccessOption: (booking.early_access_option as 'none' | 'standard' | 'extra') ?? 'none',
      lateAccessOption: (booking.late_access_option as 'none' | 'standard' | 'after_midnight') ?? 'none',
    });

    const result = await sendBookingConfirmation({
      bookingRef: booking.booking_ref,
      bookingData: {
        name: booking.customer_name,
        email: booking.customer_email,
        phone: booking.customer_phone,
        organization: booking.organization ?? undefined,
        eventType: booking.event_type,
        guestCount: String(booking.guest_count),
        specialRequirements: booking.special_requirements ?? undefined,
        selectedDate: booking.selected_date,
        startTime: booking.start_time.slice(0, 5),
        bookingType,
        duration: booking.duration,
      },
      calculatedPrice: booking.calculated_price,
      startDateTime: startDateTime.toISOString(),
      endDateTime: endDateTime.toISOString(),
      comped: Boolean(booking.comped),
      damageDepositAmount: booking.damage_deposit_amount ?? null,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, message: 'Failed to send confirmation email. Please contact info@caphillhall.ca.' },
        { status: 502 }
      );
    }

    await logEmailSent(booking.id, 'confirmation', booking.customer_email, 'sent');
    return NextResponse.json({
      success: true,
      message: `Confirmation email resent to ${booking.customer_email}`,
    });
  } catch (error) {
    console.error('Error in resend-confirmation API:', error);
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 });
  }
}
