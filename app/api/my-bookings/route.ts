import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '../../../lib/supabase';

/**
 * Public renter booking fields returned by `/api/my-bookings`.
 * Deliberately excludes internal Stripe object IDs (`payment_intent_id`,
 * `payment_method_id`, `damage_deposit_authorization_id`), phone numbers,
 * and Google Calendar event IDs.
 */
const PUBLIC_BOOKING_COLUMNS = [
  'id',
  'booking_ref',
  'customer_name',
  'customer_email',
  'event_type',
  'selected_date',
  'start_time',
  'end_time',
  'guest_count',
  'calculated_price',
  'booking_type',
  'duration',
  'status',
  'payment_status',
  'comped',
  'created_at',
  'cancelled_at',
  'refund_amount',
  'damage_deposit_amount',
  'damage_deposit_authorization_status',
].join(',');

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const email = searchParams.get('email')?.trim();

    if (!email) {
      return NextResponse.json(
        { success: false, message: 'Email address is required' },
        { status: 400 }
      );
    }

    // Escape LIKE wildcards so `ilike` matches the exact email case-insensitively.
    const escapedEmail = email.replace(/[\\%_]/g, (c) => `\\${c}`);

    const { data: bookings, error } = await supabase
      .from('bookings')
      .select(PUBLIC_BOOKING_COLUMNS)
      .ilike('customer_email', escapedEmail)
      .order('selected_date', { ascending: false });

    if (error) {
      console.error('Error fetching bookings:', error);
      return NextResponse.json(
        { success: false, message: 'Failed to fetch bookings' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      bookings: bookings || [],
      count: bookings?.length || 0,
    });
  } catch (error) {
    console.error('Error in my-bookings API:', error);
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
