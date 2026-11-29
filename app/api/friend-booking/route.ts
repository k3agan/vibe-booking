import { NextRequest, NextResponse } from 'next/server';
import { createBooking, logEmailSent } from '../../../lib/database';
import { sendBookingConfirmation } from '../../lib/email';
import {
  calculateBookingPriceWithSurcharges,
  calculateEventTimes,
  validateNewBookingTimes
} from '../../../lib/booking';
import { createCalendarEventForBooking } from '../../../lib/booking-server';
import { validateAndConsumeDiscountCode } from '../../../lib/discount-codes';
import { isValidEmailAddress } from '../../../lib/email-validation';

const FRIEND_CODE_REGEX = /(friend|discount)\s*code\s*[:#]\s*([a-z0-9_-]+)/i;

function extractFriendCode(notes?: string): string | null {
  if (!notes) return null;
  const match = notes.match(FRIEND_CODE_REGEX);
  return match?.[2] ?? null;
}

function stripFriendCode(notes?: string): string | undefined {
  if (!notes) return undefined;
  const stripped = notes.replace(FRIEND_CODE_REGEX, '').trim();
  return stripped.length > 0 ? stripped : undefined;
}

export async function POST(request: NextRequest) {
  try {
    const { bookingData } = await request.json();

    if (!bookingData) {
      return NextResponse.json({ error: 'Booking data is required' }, { status: 400 });
    }

    if (!bookingData.name || !bookingData.email || !bookingData.phone || !bookingData.eventType) {
      return NextResponse.json({ error: 'Missing required booking fields' }, { status: 400 });
    }

    if (!isValidEmailAddress(bookingData.email)) {
      return NextResponse.json({ error: 'Please enter a valid email address (e.g., name@example.com).' }, { status: 400 });
    }

    const timeValidation = validateNewBookingTimes(bookingData);
    if (!timeValidation.valid) {
      return NextResponse.json({ error: timeValidation.error || 'Invalid booking time selection.' }, { status: 400 });
    }

    const friendCode = extractFriendCode(bookingData.specialRequirements);
    if (!friendCode) {
      return NextResponse.json({ error: 'Friend code not found in notes' }, { status: 400 });
    }

    const normalizedCode = friendCode.trim().toUpperCase();
    const discountCode = await validateAndConsumeDiscountCode(normalizedCode);

    if (!discountCode) {
      return NextResponse.json({ error: 'Invalid or expired friend code' }, { status: 400 });
    }

    const pricing = calculateBookingPriceWithSurcharges(bookingData);
    const basePrice = pricing.totalPrice;
    let discountedPrice = basePrice;

    if (discountCode.discount_type === 'full') {
      discountedPrice = 0;
    } else if (discountCode.discount_type === 'percent') {
      discountedPrice = Math.max(0, basePrice * (1 - discountCode.discount_value / 100));
    } else if (discountCode.discount_type === 'fixed') {
      discountedPrice = Math.max(0, basePrice - discountCode.discount_value);
    }

    discountedPrice = Number(discountedPrice.toFixed(2));

    if (discountedPrice > 0) {
      return NextResponse.json(
        { error: 'Friend code does not cover full booking amount' },
        { status: 400 }
      );
    }

    const bookingRef = `CHH-${Date.now()}`;
    const sanitizedBookingData = {
      ...bookingData,
      specialRequirements: stripFriendCode(bookingData.specialRequirements),
    };

    const { dateOnly, startDateTime, endDateTime, startTime, endTime } = calculateEventTimes(sanitizedBookingData);

    const calendarEventId = await createCalendarEventForBooking(
      sanitizedBookingData,
      startDateTime,
      endDateTime
    );

    const savedBooking = await createBooking({
      bookingRef,
      customerName: sanitizedBookingData.name,
      customerEmail: sanitizedBookingData.email,
      customerPhone: sanitizedBookingData.phone,
      organization: sanitizedBookingData.organization,
      eventType: sanitizedBookingData.eventType,
      guestCount: parseInt(sanitizedBookingData.guestCount),
      specialRequirements: sanitizedBookingData.specialRequirements,
      selectedDate: dateOnly,
      startTime,
      endTime,
      bookingType: sanitizedBookingData.bookingType,
      duration: sanitizedBookingData.duration,
      calculatedPrice: discountedPrice,
      paymentIntentId: null,
      paymentStatus: 'comped',
      calendarEventId,
      earlyAccessOption: sanitizedBookingData.earlyAccessOption ?? 'none',
      lateAccessOption: sanitizedBookingData.lateAccessOption ?? 'none',
      surchargeTotal: pricing.surchargeTotal,
      pricingBreakdown: pricing.items,
      discountCode: discountCode.code,
      discountType: discountCode.discount_type,
      discountValue: discountCode.discount_value,
      comped: true,
    });

    try {
      const emailResult = await sendBookingConfirmation({
        bookingRef,
        bookingData: sanitizedBookingData,
        calculatedPrice: discountedPrice,
        startDateTime: startDateTime.toISOString(),
        endDateTime: endDateTime.toISOString(),
        comped: true,
        pricingBreakdown: pricing.items,
        surchargeTotal: pricing.surchargeTotal,
      });

      if (emailResult.success) {
        await logEmailSent(savedBooking.id, 'confirmation', sanitizedBookingData.email, 'sent');
        await logEmailSent(savedBooking.id, 'confirmation', 'info@caphillhall.ca', 'sent');
      } else {
        await logEmailSent(
          savedBooking.id,
          'confirmation',
          sanitizedBookingData.email,
          'failed',
          emailResult.error
        );
      }
    } catch (emailError) {
      console.error('Error sending confirmation emails:', emailError);
      await logEmailSent(
        savedBooking.id,
        'confirmation',
        sanitizedBookingData.email,
        'failed',
        emailError instanceof Error ? emailError.message : 'Unknown error'
      );
    }

    return NextResponse.json({
      success: true,
      bookingRef,
      message: 'Friend booking confirmed successfully!',
    });
  } catch (error) {
    console.error('Error processing friend booking:', error);
    return NextResponse.json(
      { error: 'Failed to process friend booking' },
      { status: 500 }
    );
  }
}
