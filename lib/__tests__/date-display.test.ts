import {
  extractVancouverDateAndTime,
  formatBookingTime,
  formatCalendarDate,
  formatLocalDateOnly,
  formatVancouverDateTime,
} from '../date-display';
import { calendarEventsOverlap, getCalendarEventBounds } from '../calendar-overlap';
import { calculateEventTimes } from '../booking';

describe('date-display', () => {
  it('formats YYYY-MM-DD calendar dates without off-by-one Pacific timezone shift', () => {
    // Regression: Carlin Sandor CHH-1792518783908 was 2026-12-01 in DB but
    // displayed as "Monday, November 30, 2026" on /my-bookings.
    expect(formatCalendarDate('2026-12-01')).toBe('Tuesday, December 1, 2026');
    expect(formatCalendarDate('2026-12-01', 'short')).toBe('Dec 1, 2026');
    expect(formatCalendarDate('2026-11-29')).toBe('Sunday, November 29, 2026');
    expect(formatCalendarDate('2026-12-25')).toBe('Friday, December 25, 2026');
    expect(formatCalendarDate('2025-11-27')).toBe('Thursday, November 27, 2025');
    expect(formatCalendarDate('2026-10-20T17:53:05.106798+00:00', 'short')).toBe('Oct 20, 2026');
  });

  it('formats wall-clock HH:mm and HH:mm:ss times accurately', () => {
    expect(formatBookingTime('16:00:00')).toBe('4:00 PM');
    expect(formatBookingTime('22:00:00')).toBe('10:00 PM');
    expect(formatBookingTime('09:30')).toBe('9:30 AM');
    expect(formatBookingTime('00:00:00')).toBe('12:00 AM');
    expect(formatBookingTime('12:00:00')).toBe('12:00 PM');
  });

  it('formats UTC instants in America/Vancouver time', () => {
    const formatted = formatVancouverDateTime('2026-12-02T00:00:00Z');
    // Dec 2 00:00Z is Dec 1 evening in Vancouver (either 4:00 PM PST or 5:00 PM PDT depending on tzdata)
    expect(formatted).toContain('Dec 1, 2026');
    expect(formatted).toMatch(/(4:00|5:00) PM/);
  });

  it('serializes local Date picker values without UTC day-shift', () => {
    // Local Dec 1, 2026 at 11:30 PM local time must still serialize to 2026-12-01
    const lateEvening = new Date(2026, 11, 1, 23, 30, 0);
    expect(formatLocalDateOnly(lateEvening)).toBe('2026-12-01');
    const times = calculateEventTimes({
      selectedDate: lateEvening,
      startTime: '16:00',
      duration: 6,
      bookingType: 'hourly',
    });
    expect(times.dateOnly).toBe('2026-12-01');
    expect(times.endDateOnly).toBe('2026-12-01');
    expect(times.startTime).toBe('16:00');
    expect(times.endTime).toBe('22:00');
  });

  it('extracts America/Vancouver date and wall-clock time from Google Calendar instants', () => {
    const res = extractVancouverDateAndTime('2026-12-01T16:00:00-08:00');
    expect(res).not.toBeNull();
    expect(res!.date).toBe('2026-12-01');
    // Matches Vancouver wall-clock (16:00 in PST or 17:00 if tzdata uses permanent -07:00)
    expect(res!.timeHHMM).toMatch(/^(16|17):00$/);
    expect(res!.timeHHMMSS).toMatch(/^(16|17):00:00$/);
  });
});

describe('calendar-overlap', () => {
  it('blocks evening bookings when an all-day Google Calendar holiday closure exists', () => {
    // Regression: new Date("2026-12-26") is UTC midnight (4-5 PM Vancouver on Dec 25),
    // which previously allowed a 5:00 PM - 10:00 PM Christmas Day booking to slip through!
    const allDayChristmasBlock = {
      summary: 'Closed Christmas',
      start: { date: '2026-12-25' },
      end: { date: '2026-12-26' },
    };

    const { startDateTime, endDateTime } = calculateEventTimes({
      selectedDate: '2026-12-25',
      startTime: '17:00',
      duration: 5,
      bookingType: 'hourly',
    });

    expect(calendarEventsOverlap([allDayChristmasBlock], startDateTime, endDateTime)).toBe(true);
  });

  it('does not falsely block the day after an all-day closure', () => {
    const allDayChristmasBlock = {
      summary: 'Closed Christmas',
      start: { date: '2026-12-25' },
      end: { date: '2026-12-26' },
    };

    const { startDateTime, endDateTime } = calculateEventTimes({
      selectedDate: '2026-12-26',
      startTime: '09:00',
      duration: 3,
      bookingType: 'hourly',
    });

    expect(calendarEventsOverlap([allDayChristmasBlock], startDateTime, endDateTime)).toBe(false);
  });

  it('handles timed events normally', () => {
    const timedEvent = {
      summary: 'Existing booking',
      start: { dateTime: '2026-12-10T17:00:00-08:00' },
      end: { dateTime: '2026-12-10T21:00:00-08:00' },
    };
    const bounds = getCalendarEventBounds(timedEvent);
    expect(bounds).not.toBeNull();
    expect(calendarEventsOverlap([timedEvent], new Date('2026-12-10T18:00:00-08:00'), new Date('2026-12-10T20:00:00-08:00'))).toBe(true);
    expect(calendarEventsOverlap([timedEvent], new Date('2026-12-10T14:00:00-08:00'), new Date('2026-12-10T17:00:00-08:00'))).toBe(false);
  });
});
