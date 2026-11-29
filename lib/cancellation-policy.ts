/**
 * Self-service cancellation refund policy. Pure and client-safe so both
 * `/my-bookings` (preview) and the cancellation API (enforcement) evaluate the
 * exact same rule.
 *
 * Stated policy (app/policies/page.tsx, app/data/hall-contract.md, app/faq/page.tsx):
 *   - 21+ days notice: full refund ($0 cancellation fee).
 *   - < 21 days notice (before event start): 50% cancellation fee, capped at $450.
 *   - Event already started or in the past: not eligible for online self-service cancellation.
 */

export const CANCELLATION_FULL_REFUND_DAYS = 21;
export const CANCELLATION_FEE_RATE = 0.5;
export const CANCELLATION_FEE_MAX_CAD = 450;

const VANCOUVER_TIMEZONE = 'America/Vancouver';
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

export interface SelfServiceRefundInput {
  selectedDate: string;
  startTime?: string | null;
  calculatedPrice: number;
  comped?: boolean | null;
  paymentStatus?: string | null;
  now?: Date;
}

export interface SelfServiceRefundQuote {
  eligible: boolean;
  ineligibleReason?: string;
  daysUntilEvent: number;
  calculatedPrice: number;
  refundAmount: number;
  cancellationFee: number;
  fullRefund: boolean;
  policySummary: string;
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

function vancouverNowParts(now: Date): {
  year: number;
  month: number;
  day: number;
  minutesOfDay: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: VANCOUVER_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const hour = get('hour') % 24;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    minutesOfDay: hour * 60 + get('minute'),
  };
}

function parseDateOnlyUtcMs(dateString: string): number | null {
  const match = ISO_DATE_RE.exec(dateString.trim());
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function parseStartMinutes(timeString?: string | null): number | null {
  if (!timeString) return null;
  const match = TIME_RE.exec(timeString.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * Evaluate self-service cancellation eligibility and refund amount per policy.
 */
export function calculateSelfServiceRefund(input: SelfServiceRefundInput): SelfServiceRefundQuote {
  const now = input.now ?? new Date();
  const price = Number.isFinite(input.calculatedPrice) && input.calculatedPrice > 0
    ? roundCurrency(input.calculatedPrice)
    : 0;

  const eventUtcMs = parseDateOnlyUtcMs(input.selectedDate);
  if (eventUtcMs === null) {
    return {
      eligible: false,
      ineligibleReason: 'Unable to determine event date. Please contact info@caphillhall.ca.',
      daysUntilEvent: -1,
      calculatedPrice: price,
      refundAmount: 0,
      cancellationFee: 0,
      fullRefund: false,
      policySummary: 'Invalid event date.',
    };
  }

  const vancouverNow = vancouverNowParts(now);
  const todayUtcMs = Date.UTC(vancouverNow.year, vancouverNow.month - 1, vancouverNow.day);
  const daysUntilEvent = Math.round((eventUtcMs - todayUtcMs) / (24 * 60 * 60 * 1000));

  const startMinutes = parseStartMinutes(input.startTime);
  const startedToday =
    daysUntilEvent === 0 &&
    startMinutes !== null &&
    vancouverNow.minutesOfDay >= startMinutes;

  if (daysUntilEvent < 0 || startedToday) {
    return {
      eligible: false,
      ineligibleReason: 'This event has already started or passed and cannot be cancelled online.',
      daysUntilEvent,
      calculatedPrice: price,
      refundAmount: 0,
      cancellationFee: 0,
      fullRefund: false,
      policySummary: 'Past events cannot be cancelled online.',
    };
  }

  if (input.comped || input.paymentStatus === 'comped' || price === 0) {
    return {
      eligible: true,
      daysUntilEvent,
      calculatedPrice: price,
      refundAmount: 0,
      cancellationFee: 0,
      fullRefund: true,
      policySummary: 'Complimentary booking — no payment to refund.',
    };
  }

  if (daysUntilEvent >= CANCELLATION_FULL_REFUND_DAYS) {
    return {
      eligible: true,
      daysUntilEvent,
      calculatedPrice: price,
      refundAmount: price,
      cancellationFee: 0,
      fullRefund: true,
      policySummary: `Full refund (${daysUntilEvent} days notice — meets the 21-day full-refund window).`,
    };
  }

  const cancellationFee = Math.min(roundCurrency(price * CANCELLATION_FEE_RATE), CANCELLATION_FEE_MAX_CAD);
  const refundAmount = Math.max(0, roundCurrency(price - cancellationFee));

  return {
    eligible: true,
    daysUntilEvent,
    calculatedPrice: price,
    refundAmount,
    cancellationFee,
    fullRefund: false,
    policySummary: `50% cancellation fee (max $${CANCELLATION_FEE_MAX_CAD}) applies with ${daysUntilEvent} day${daysUntilEvent === 1 ? '' : 's'} notice (< 21 days).`,
  };
}
