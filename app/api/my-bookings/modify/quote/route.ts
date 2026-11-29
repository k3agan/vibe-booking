import { NextRequest, NextResponse } from 'next/server';
import { getBookingByRef } from '@/lib/database';
import { calculateEventTimes } from '@/lib/booking';
import { checkCalendarSlotAvailable } from '@/lib/booking-server';
import { calculateModificationQuote } from '@/lib/modification-policy';
import { stripeAccountForObjectId } from '@/lib/stripe-account-id';

/**
 * Preview availability + price difference + 21-day refund-freeze status for a
 * self-service booking modification.
 */
export async function POST(request: NextRequest) {
  try {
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
    if (newBookingType === 'hourly' && (!Number.isInteger(durationNum) || durationNum < 1 || durationNum > 7)) {
      return NextResponse.json({ success: false, message: 'Hourly duration must be between 1 and 7 hours' }, { status: 400 });
    }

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
      return NextResponse.json({ success: false, message: quote.ineligibleReason || 'Modification not eligible', quote }, { status: 400 });
    }

    const { startDateTime, endDateTime } = calculateEventTimes({
      selectedDate: newDate.trim(),
      startTime: newBookingType === 'hourly' ? quote.newStartTime : undefined,
      bookingType: newBookingType,
      duration: durationNum,
    });

    const availability = await checkCalendarSlotAvailable(startDateTime, endDateTime, booking.calendar_event_id);
    const isSecondary = stripeAccountForObjectId(booking.payment_intent_id) === 'secondary';
    const refundRail: 'stripe' | 'etransfer' | 'none' =
      quote.refundAmount <= 0 ? 'none' : isSecondary ? 'etransfer' : 'stripe';

    return NextResponse.json({
      success: true,
      available: availability.available,
      conflictingEvents: availability.conflictingSummaries,
      quote: { ...quote, refundRail },
    });
  } catch (error) {
    console.error('Error in modify quote API:', error);
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 });
  }
}
