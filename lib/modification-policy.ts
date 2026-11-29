import {
  BookingTimeInput,
  calculateBookingPrice,
  getBookingWindowTimeStrings,
  validateNewBookingTimes,
} from './booking';
import { CANCELLATION_FULL_REFUND_DAYS } from './cancellation-policy';

/**
 * Self-service booking modification / reschedule policy (client-safe & server-safe).
 *
 * Rules:
 *   - New slot must satisfy normal booking rules + the 10:00 PM cutoff.
 *   - Neither the original event nor the new event may be in the past / already started.
 *   - If new slot costs MORE than current price → renter pays the difference via Stripe.
 *   - If new slot costs LESS than current price:
 *       * Original event >= 21 days away → difference refunded (PRIMARY via Stripe, SECONDARY via e-Transfer).
 *       * Original event <  21 days away → refund freeze (modification allowed, $0 refund for the difference).
 */

const VANCOUVER_TIMEZONE = 'America/Vancouver';
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

export interface ModificationQuoteInput {
  originalDate: string;
  originalStartTime?: string | null;
  originalPrice: number;
  comped?: boolean | null;
  paymentStatus?: string | null;
  newDate: string;
  newStartTime?: string;
  newDuration: number;
  newBookingType: 'hourly' | 'fullday';
  now?: Date;
}

export interface ModificationQuote {
  eligible: boolean;
  ineligibleReason?: string;
  daysUntilOriginalEvent: number;
  daysUntilNewEvent: number;
  oldPrice: number;
  newPrice: number;
  newStartTime: string;
  newEndTime: string;
  /** newPrice - oldPrice (positive = renter pays difference; negative = cheaper slot) */
  priceDifference: number;
  /** Positive CAD amount renter must pay to complete the modification. */
  chargeAmount: number;
  /** Positive CAD amount to refund if >= 21 days before original event; 0 inside freeze window. */
  refundAmount: number;
  /** True when new slot is cheaper but original event is < 21 days away (no refund on downgrade). */
  refundFrozen: boolean;
  summary: string;
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

function vancouverNowParts(now: Date) {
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

function dateOnlyUtcMs(dateStr: string): number | null {
  const m = ISO_DATE_RE.exec(dateStr.trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function timeMinutes(timeStr?: string | null): number | null {
  if (!timeStr) return null;
  const m = TIME_RE.exec(timeStr.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function calculateModificationQuote(input: ModificationQuoteInput): ModificationQuote {
  const now = input.now ?? new Date();
  const oldPrice = Number.isFinite(input.originalPrice) && input.originalPrice > 0
    ? roundCurrency(input.originalPrice)
    : 0;

  const baseFail = (reason: string, daysOrig = -1, daysNew = -1): ModificationQuote => ({
    eligible: false,
    ineligibleReason: reason,
    daysUntilOriginalEvent: daysOrig,
    daysUntilNewEvent: daysNew,
    oldPrice,
    newPrice: oldPrice,
    newStartTime: input.newStartTime ?? '08:00',
    newEndTime: '22:00',
    priceDifference: 0,
    chargeAmount: 0,
    refundAmount: 0,
    refundFrozen: false,
    summary: reason,
  });

  const origMs = dateOnlyUtcMs(input.originalDate);
  const newMs = dateOnlyUtcMs(input.newDate);
  if (origMs === null || newMs === null) {
    return baseFail('Invalid booking date.');
  }

  const vNow = vancouverNowParts(now);
  const todayMs = Date.UTC(vNow.year, vNow.month - 1, vNow.day);
  const daysUntilOriginalEvent = Math.round((origMs - todayMs) / (24 * 60 * 60 * 1000));
  const daysUntilNewEvent = Math.round((newMs - todayMs) / (24 * 60 * 60 * 1000));

  const origStartMin = timeMinutes(input.originalStartTime);
  if (daysUntilOriginalEvent < 0 || (daysUntilOriginalEvent === 0 && origStartMin !== null && vNow.minutesOfDay >= origStartMin)) {
    return baseFail('This booking has already started or passed and cannot be modified.', daysUntilOriginalEvent, daysUntilNewEvent);
  }

  const timeInput: BookingTimeInput = {
    selectedDate: input.newDate,
    startTime: input.newBookingType === 'hourly' ? input.newStartTime : undefined,
    bookingType: input.newBookingType,
    duration: input.newBookingType === 'hourly' ? input.newDuration : 14,
    earlyAccessOption: 'none',
    lateAccessOption: 'none',
  };

  const validation = validateNewBookingTimes(timeInput);
  if (!validation.valid) {
    return baseFail(validation.error || 'Selected time is not valid.', daysUntilOriginalEvent, daysUntilNewEvent);
  }

  const { startTime: newStartTime, endTime: newEndTime } = getBookingWindowTimeStrings(timeInput);
  const newStartMin = timeMinutes(newStartTime);
  if (daysUntilNewEvent < 0 || (daysUntilNewEvent === 0 && newStartMin !== null && vNow.minutesOfDay >= newStartMin)) {
    return baseFail('Please choose a future date and start time.', daysUntilOriginalEvent, daysUntilNewEvent);
  }

  const isComped = Boolean(input.comped) || input.paymentStatus === 'comped';
  const newPrice = isComped ? 0 : roundCurrency(calculateBookingPrice(timeInput));
  const priceDifference = roundCurrency(newPrice - oldPrice);

  if (priceDifference > 0) {
    return {
      eligible: true,
      daysUntilOriginalEvent,
      daysUntilNewEvent,
      oldPrice,
      newPrice,
      newStartTime,
      newEndTime,
      priceDifference,
      chargeAmount: priceDifference,
      refundAmount: 0,
      refundFrozen: false,
      summary: `Additional payment of $${priceDifference.toFixed(2)} CAD required to upgrade from $${oldPrice.toFixed(2)} to $${newPrice.toFixed(2)} CAD.`,
    };
  }

  if (priceDifference < 0) {
    const absDiff = roundCurrency(Math.abs(priceDifference));
    if (daysUntilOriginalEvent >= CANCELLATION_FULL_REFUND_DAYS) {
      return {
        eligible: true,
        daysUntilOriginalEvent,
        daysUntilNewEvent,
        oldPrice,
        newPrice,
        newStartTime,
        newEndTime,
        priceDifference,
        chargeAmount: 0,
        refundAmount: absDiff,
        refundFrozen: false,
        summary: `Price decreased by $${absDiff.toFixed(2)} CAD — eligible for a $${absDiff.toFixed(2)} CAD refund (${daysUntilOriginalEvent} days before original event).`,
      };
    }

    return {
      eligible: true,
      daysUntilOriginalEvent,
      daysUntilNewEvent,
      oldPrice,
      newPrice,
      newStartTime,
      newEndTime,
      priceDifference,
      chargeAmount: 0,
      refundAmount: 0,
      refundFrozen: true,
      summary: `Modification allowed with no additional charge. Because your original booking is within ${CANCELLATION_FULL_REFUND_DAYS} days (${daysUntilOriginalEvent} days away), price-reduction refunds are frozen.`,
    };
  }

  return {
    eligible: true,
    daysUntilOriginalEvent,
    daysUntilNewEvent,
    oldPrice,
    newPrice,
    newStartTime,
    newEndTime,
    priceDifference: 0,
    chargeAmount: 0,
    refundAmount: 0,
    refundFrozen: false,
    summary: 'No price difference — free to reschedule.',
  };
}
