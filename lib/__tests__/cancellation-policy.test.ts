import { calculateSelfServiceRefund } from '../cancellation-policy';

describe('calculateSelfServiceRefund', () => {
  // 2026-11-29 12:00 Vancouver time (2026-11-29T20:00:00Z)
  const NOW = new Date('2026-11-29T20:00:00Z');

  it('grants a full refund at exactly 21 days notice or more', () => {
    const at21 = calculateSelfServiceRefund({
      selectedDate: '2026-12-20',
      startTime: '17:00:00',
      calculatedPrice: 500,
      now: NOW,
    });
    expect(at21.eligible).toBe(true);
    expect(at21.daysUntilEvent).toBe(21);
    expect(at21.fullRefund).toBe(true);
    expect(at21.refundAmount).toBe(500);
    expect(at21.cancellationFee).toBe(0);

    const at30 = calculateSelfServiceRefund({
      selectedDate: '2026-12-29',
      startTime: '17:00:00',
      calculatedPrice: 400,
      now: NOW,
    });
    expect(at30.eligible).toBe(true);
    expect(at30.fullRefund).toBe(true);
    expect(at30.refundAmount).toBe(400);
    expect(at30.cancellationFee).toBe(0);
  });

  it('applies 50% cancellation fee with less than 21 days notice', () => {
    const at20 = calculateSelfServiceRefund({
      selectedDate: '2026-12-19',
      startTime: '17:00:00',
      calculatedPrice: 400,
      now: NOW,
    });
    expect(at20.eligible).toBe(true);
    expect(at20.daysUntilEvent).toBe(20);
    expect(at20.fullRefund).toBe(false);
    expect(at20.cancellationFee).toBe(200);
    expect(at20.refundAmount).toBe(200);
  });

  it('caps the cancellation fee at $450 for large bookings inside 21 days', () => {
    const big = calculateSelfServiceRefund({
      selectedDate: '2026-12-05',
      startTime: '12:00:00',
      calculatedPrice: 1200,
      now: NOW,
    });
    expect(big.eligible).toBe(true);
    expect(big.fullRefund).toBe(false);
    expect(big.cancellationFee).toBe(450);
    expect(big.refundAmount).toBe(750);
  });

  it('allows same-day cancellation before event start time, rejects once started', () => {
    // 2026-11-29 12:00/13:00 Vancouver — event at 17:00 has NOT started yet
    const beforeStart = calculateSelfServiceRefund({
      selectedDate: '2026-11-29',
      startTime: '17:00:00',
      calculatedPrice: 400,
      now: NOW,
    });
    expect(beforeStart.eligible).toBe(true);
    expect(beforeStart.daysUntilEvent).toBe(0);
    expect(beforeStart.refundAmount).toBe(200);

    // Event at 10:00 has ALREADY started
    const afterStart = calculateSelfServiceRefund({
      selectedDate: '2026-11-29',
      startTime: '10:00:00',
      calculatedPrice: 400,
      now: NOW,
    });
    expect(afterStart.eligible).toBe(false);
    expect(afterStart.refundAmount).toBe(0);
  });

  it('rejects past dates', () => {
    const past = calculateSelfServiceRefund({
      selectedDate: '2026-11-28',
      startTime: '17:00:00',
      calculatedPrice: 400,
      now: NOW,
    });
    expect(past.eligible).toBe(false);
    expect(past.daysUntilEvent).toBe(-1);
  });

  it('returns $0 refund for complimentary bookings', () => {
    const comp = calculateSelfServiceRefund({
      selectedDate: '2026-12-25',
      startTime: '17:00:00',
      calculatedPrice: 0,
      comped: true,
      paymentStatus: 'comped',
      now: NOW,
    });
    expect(comp.eligible).toBe(true);
    expect(comp.refundAmount).toBe(0);
    expect(comp.cancellationFee).toBe(0);
  });
});
