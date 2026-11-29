import { fromZonedTime } from 'date-fns-tz';

const VANCOUVER_TIMEZONE = 'America/Vancouver';
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface CalendarEventLike {
  summary?: string | null;
  start?: { dateTime?: string | null; date?: string | null } | null;
  end?: { dateTime?: string | null; date?: string | null } | null;
}

/**
 * Convert a Google Calendar event's start/end into exact UTC `Date` bounds.
 *
 * All-day events come back with date-only strings (`start.date = "2026-12-25"`,
 * `end.date = "2026-12-26"`). Parsing those with `new Date("2026-12-26")`
 * interprets them as UTC midnight (`2026-12-25 16:00/17:00 America/Vancouver`),
 * which lets evening bookings slip through an all-day holiday closure block!
 * Interpreting date-only bounds in `America/Vancouver` guarantees an all-day
 * event blocks the entire local day (00:00 → 24:00 Vancouver time).
 */
export function getCalendarEventBounds(
  event: CalendarEventLike
): { start: Date; end: Date } | null {
  const startRaw = event.start?.dateTime || event.start?.date;
  const endRaw = event.end?.dateTime || event.end?.date;
  if (!startRaw || !endRaw) return null;

  const start = DATE_ONLY_RE.test(startRaw)
    ? fromZonedTime(`${startRaw} 00:00:00`, VANCOUVER_TIMEZONE)
    : new Date(startRaw);
  const end = DATE_ONLY_RE.test(endRaw)
    ? fromZonedTime(`${endRaw} 00:00:00`, VANCOUVER_TIMEZONE)
    : new Date(endRaw);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return { start, end };
}

export function calendarEventsOverlap(
  events: CalendarEventLike[],
  requestedStart: Date,
  requestedEnd: Date
): boolean {
  return events.some((event) => {
    const bounds = getCalendarEventBounds(event);
    if (!bounds) return false;
    return bounds.start < requestedEnd && bounds.end > requestedStart;
  });
}
