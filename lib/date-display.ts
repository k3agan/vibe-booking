/**
 * Timezone-safe display formatting for calendar dates (`YYYY-MM-DD`) and
 * wall-clock booking times (`HH:mm` / `HH:mm:ss`).
 *
 * Never pass a bare `YYYY-MM-DD` string to `new Date(str)` and format in a
 * negative-offset timezone like `America/Vancouver`: JavaScript parses bare
 * ISO dates as UTC midnight (`00:00Z`), which renders as 4:00 PM / 5:00 PM on
 * the PREVIOUS calendar day in Pacific time.
 *
 * Pure and dependency-free so it can be imported in client components,
 * server routes, and email templates alike.
 */

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

const FULL_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

const VANCOUVER_DATETIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'America/Vancouver',
});

/**
 * Format a calendar date (`YYYY-MM-DD`, or an ISO string starting with
 * `YYYY-MM-DD`) without timezone shift.
 */
export function formatCalendarDate(
  dateString: string,
  style: 'full' | 'short' = 'full'
): string {
  const match = ISO_DATE_RE.exec(dateString.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    // UTC noon avoids every possible boundary edge case when formatting in UTC.
    const utcNoon = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return style === 'short'
      ? SHORT_DATE_FORMATTER.format(utcNoon)
      : FULL_DATE_FORMATTER.format(utcNoon);
  }

  const parsed = new Date(dateString);
  if (Number.isNaN(parsed.getTime())) return dateString;
  return style === 'short'
    ? SHORT_DATE_FORMATTER.format(parsed)
    : FULL_DATE_FORMATTER.format(parsed);
}

/**
 * Format a wall-clock booking time (`HH:mm` or `HH:mm:ss`) like `16:00:00` → `4:00 PM`
 * without going through `Date` or browser/server timezone conversions.
 */
export function formatBookingTime(timeString: string): string {
  const match = TIME_RE.exec(timeString.trim());
  if (!match) return timeString;
  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  if (hour24 < 0 || hour24 > 24 || minute < 0 || minute > 59) return timeString;
  const normalizedHour = hour24 % 24;
  const suffix = normalizedHour >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedHour % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

/**
 * Format an instant (`Date` or ISO timestamp) in `America/Vancouver` time,
 * e.g. `Dec 1, 2026, 4:00 PM`.
 */
export function formatVancouverDateTime(value: Date | string): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return String(value);
  return VANCOUVER_DATETIME_FORMATTER.format(d);
}

/**
 * Serialize a browser/local `Date` picker value to a calendar `YYYY-MM-DD`
 * string using its local year/month/day (never `toISOString().split('T')[0]`,
 * which shifts ±1 day in non-UTC timezones when the time component crosses
 * UTC midnight).
 */
export function formatLocalDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Extract `America/Vancouver` calendar date (`YYYY-MM-DD`) and wall-clock time
 * (`HH:mm:ss` and `HH:mm`) from an ISO instant (e.g. a Google Calendar webhook
 * event's `start.dateTime`). Independent of the host server's timezone.
 */
export function extractVancouverDateAndTime(isoString: string): {
  date: string;
  timeHHMMSS: string;
  timeHHMM: string;
} | null {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = String(Number(get('hour')) % 24).padStart(2, '0');
  const minute = get('minute').padStart(2, '0');
  const second = get('second').padStart(2, '0');

  return {
    date: `${get('year')}-${get('month').padStart(2, '0')}-${get('day').padStart(2, '0')}`,
    timeHHMMSS: `${hour}:${minute}:${second}`,
    timeHHMM: `${hour}:${minute}`,
  };
}
