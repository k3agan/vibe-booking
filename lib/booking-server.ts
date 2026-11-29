import { BookingDataInput, calculateEventTimes } from './booking';
import { formatBookingTime, formatCalendarDate } from './date-display';
import { getCalendarEventBounds } from './calendar-overlap';

export async function createCalendarEventForBooking(
  bookingData: BookingDataInput,
  startDateTime: Date,
  endDateTime: Date
): Promise<string | undefined> {
  try {
    if (process.env.NODE_ENV === 'production' && !process.env.GOOGLE_PRIVATE_KEY) {
      console.log('Calendar event creation disabled in production - missing private key');
      console.log('Booking details for manual entry:', {
        eventType: bookingData.eventType,
        name: bookingData.name,
        email: bookingData.email,
        phone: bookingData.phone,
        startTime: startDateTime.toISOString(),
        endTime: endDateTime.toISOString(),
        guestCount: bookingData.guestCount,
      });
      return undefined;
    }

    const { google: googleApi } = await import('googleapis');
    const calendar = googleApi.calendar({ version: 'v3' });

    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');

    if (!privateKey || !process.env.GOOGLE_CLIENT_EMAIL) {
      throw new Error('Missing Google Calendar credentials');
    }

    const auth = new googleApi.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: privateKey,
      },
      scopes: ['https://www.googleapis.com/auth/calendar'],
    });

    const calendarId = process.env.GOOGLE_CALENDAR_ID || 'capitolhillhallrent@gmail.com';
    const authClient = await auth.getClient();

    const { dateOnly, endDateOnly, startTime, endTime } = calculateEventTimes(bookingData);
    // Wall-clock local RFC3339 strings paired with explicit `timeZone: 'America/Vancouver'`
    // let Google Calendar resolve the Vancouver offset directly so Node vs Google tzdata
    // differences (e.g., B.C.'s permanent DST change) can never shift events by 1 hour.
    const calendarStartDateTime = `${dateOnly}T${startTime}:00`;
    const calendarEndDateTime = `${endDateOnly}T${endTime}:00`;

    const eventSummary = `${bookingData.eventType} - ${bookingData.name}`;
    const eventDescription = `
Event Type: ${bookingData.eventType}
Contact: ${bookingData.name} (${bookingData.email}, ${bookingData.phone})
Attendees: ${bookingData.guestCount} people
${bookingData.organization ? `Organization: ${bookingData.organization}` : ''}
${bookingData.specialRequirements ? `Special Requirements: ${bookingData.specialRequirements}` : ''}

Booking Details:
- Duration: ${bookingData.bookingType === 'hourly' ? `${bookingData.duration} hours` : 'Full day'}
- Start Time: ${formatCalendarDate(dateOnly, 'short')}, ${formatBookingTime(startTime)} (Pacific Time)
- End Time: ${formatCalendarDate(endDateOnly, 'short')}, ${formatBookingTime(endTime)} (Pacific Time)
    `.trim();

    const event = await calendar.events.insert({
      auth: authClient as any,
      calendarId,
      requestBody: {
        summary: eventSummary,
        description: eventDescription,
        start: {
          dateTime: calendarStartDateTime,
          timeZone: 'America/Vancouver',
        },
        end: {
          dateTime: calendarEndDateTime,
          timeZone: 'America/Vancouver',
        },
        reminders: {
          useDefault: false,
          overrides: [
            { method: 'email', minutes: 24 * 60 },
            { method: 'popup', minutes: 60 },
          ],
        },
      },
    });

    return event.data?.id || undefined;
  } catch (error) {
    console.error('Calendar error:', error);
    return undefined;
  }
}

export async function updateCalendarEventForBooking(
  eventId: string,
  params: {
    dateOnly: string;
    endDateOnly: string;
    startTime: string;
    endTime: string;
    bookingType: 'hourly' | 'fullday';
    duration: number;
  }
): Promise<boolean> {
  try {
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!privateKey || !process.env.GOOGLE_CLIENT_EMAIL) return false;

    const { google: googleApi } = await import('googleapis');
    const calendar = googleApi.calendar({ version: 'v3' });
    const auth = new googleApi.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: privateKey,
      },
      scopes: ['https://www.googleapis.com/auth/calendar'],
    });
    const calendarId = process.env.GOOGLE_CALENDAR_ID || 'capitolhillhallrent@gmail.com';
    const authClient = await auth.getClient();

    const existing = await calendar.events.get({ auth: authClient as any, calendarId, eventId });
    let desc = existing.data.description || '';
    const startLabel = `${formatCalendarDate(params.dateOnly, 'short')}, ${formatBookingTime(params.startTime)} (Pacific Time)`;
    const endLabel = `${formatCalendarDate(params.endDateOnly, 'short')}, ${formatBookingTime(params.endTime)} (Pacific Time)`;
    const durationLabel = params.bookingType === 'hourly' ? `${params.duration} hours` : 'Full day';

    desc = desc
      .replace(/- Duration: .*/g, `- Duration: ${durationLabel}`)
      .replace(/- Start Time: .*/g, `- Start Time: ${startLabel}`)
      .replace(/- End Time: .*/g, `- End Time: ${endLabel}`);

    await calendar.events.patch({
      auth: authClient as any,
      calendarId,
      eventId,
      requestBody: {
        start: { dateTime: `${params.dateOnly}T${params.startTime.slice(0, 5)}:00`, timeZone: 'America/Vancouver' },
        end: { dateTime: `${params.endDateOnly}T${params.endTime.slice(0, 5)}:00`, timeZone: 'America/Vancouver' },
        description: desc,
      },
    });
    return true;
  } catch (error) {
    console.error('Failed to update calendar event:', error);
    return false;
  }
}

/**
 * Check whether `[startDateTime, endDateTime]` is free on Google Calendar,
 * ignoring `excludeEventId` (so a renter rescheduling their own booking by
 * 30 minutes doesn't collide with their own existing event).
 */
export async function checkCalendarSlotAvailable(
  startDateTime: Date,
  endDateTime: Date,
  excludeEventId?: string | null
): Promise<{ available: boolean; conflictingSummaries: string[] }> {
  const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!privateKey || !process.env.GOOGLE_CLIENT_EMAIL) {
    return { available: false, conflictingSummaries: ['Calendar availability check is not configured'] };
  }

  const { google: googleApi } = await import('googleapis');
  const calendar = googleApi.calendar({ version: 'v3' });
  const auth = new googleApi.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_CLIENT_EMAIL,
      private_key: privateKey,
    },
    scopes: ['https://www.googleapis.com/auth/calendar'],
  });
  const calendarId = process.env.GOOGLE_CALENDAR_ID || 'capitolhillhallrent@gmail.com';
  const authClient = await auth.getClient();

  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const response = await calendar.events.list({
    auth: authClient as any,
    calendarId,
    timeMin: new Date(startDateTime.getTime() - ONE_DAY_MS).toISOString(),
    timeMax: new Date(endDateTime.getTime() + ONE_DAY_MS).toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
  });

  const conflicts = (response.data.items || []).filter((ev) => {
    if (excludeEventId && ev.id === excludeEventId) return false;
    const bounds = getCalendarEventBounds(ev);
    if (!bounds) return false;
    return bounds.start < endDateTime && bounds.end > startDateTime;
  });

  return {
    available: conflicts.length === 0,
    conflictingSummaries: conflicts.map((c) => c.summary || 'Existing event'),
  };
}
