import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { calculateLedger } from '../lib/tuition.mjs';

function makeStudent({ defaultRate = 300000, sessions = [], payments = [] }) {
  return {
    meta: { id: 'test', schemaVersion: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    profile: { alias: 'Test', defaultRate, active: true },
    roadmap: [],
    gaps: [],
    sessions,
    payments,
  };
}

describe('tuition.mjs', () => {
  it('handles taught, makeup, cancelled, and 2 sessions on the same day', () => {
    const student = makeStudent({
      defaultRate: 250000,
      sessions: [
        { id: 's1', date: '2026-10-05', status: 'taught', billable: true, rateApplied: 250000 },
        { id: 's2', date: '2026-10-05', status: 'makeup', billable: true, rateApplied: 250000 },
        { id: 's3', date: '2026-10-08', status: 'cancelled', billable: false, rateApplied: 250000 },
      ],
      payments: [],
    });

    const ledger = calculateLedger(student);
    assert.equal(ledger.totalCharged, 500000);
    assert.equal(ledger.totalPaid, 0);
    assert.equal(ledger.balance, 500000);
    assert.equal(ledger.status, 'owed');
    assert.equal(ledger.counts.taught, 1);
    assert.equal(ledger.counts.makeup, 1);
    assert.equal(ledger.counts.cancelled, 1);
    assert.equal(ledger.counts.billable, 2);
  });

  it('preserves historical rateApplied when defaultRate changes', () => {
    const student = makeStudent({
      defaultRate: 350000,
      sessions: [
        { id: 's1', date: '2026-09-10', status: 'taught', billable: true, rateApplied: 250000 },
        { id: 's2', date: '2026-10-10', status: 'taught', billable: true, rateApplied: 350000 },
      ],
      payments: [{ id: 'p1', date: '2026-10-12', amount: 600000 }],
    });

    const ledger = calculateLedger(student);
    assert.equal(ledger.totalCharged, 600000);
    assert.equal(ledger.totalPaid, 600000);
    assert.equal(ledger.balance, 0);
    assert.equal(ledger.status, 'settled');
  });

  it('computes partial payment, prepaid overpayment, and late payment cumulative balance across months', () => {
    const student = makeStudent({
      defaultRate: 300000,
      sessions: [
        { id: 's1', date: '2026-10-01', status: 'taught', billable: true, rateApplied: 300000 },
        { id: 's2', date: '2026-10-08', status: 'taught', billable: true, rateApplied: 300000 },
        { id: 's3', date: '2026-11-02', status: 'taught', billable: true, rateApplied: 300000 },
      ],
      payments: [
        { id: 'p1', date: '2026-10-15', amount: 400000 }, // partial in Oct -> owed 200k
        { id: 'p2', date: '2026-11-20', amount: 1100000 }, // late + prepaid in Nov -> -600k (2 sessions prepaid)
      ],
    });

    const ledger = calculateLedger(student);
    assert.equal(ledger.totalCharged, 900000);
    assert.equal(ledger.totalPaid, 1500000);
    assert.equal(ledger.balance, -600000);
    assert.equal(ledger.status, 'prepaid');
    assert.equal(ledger.prepaidSessionsEstimated, 2);

    assert.equal(ledger.months.length, 2);
    assert.deepEqual(ledger.months[0], {
      month: '2026-10',
      taught: 2,
      makeup: 0,
      cancelled: 0,
      billableCount: 2,
      monthlyCharged: 600000,
      monthlyAdjusted: 0,
      monthlyPaid: 400000,
      monthlyNet: 200000,
      cumulativeBalance: 200000,
    });
    assert.deepEqual(ledger.months[1], {
      month: '2026-11',
      taught: 1,
      makeup: 0,
      cancelled: 0,
      billableCount: 1,
      monthlyCharged: 300000,
      monthlyAdjusted: 0,
      monthlyPaid: 1100000,
      monthlyNet: -800000,
      cumulativeBalance: -600000,
    });
  });

  it('handles prepaid balance when defaultRate is 0', () => {
    const student = makeStudent({
      defaultRate: 0,
      sessions: [],
      payments: [{ id: 'p1', date: '2026-12-01', amount: 500000 }],
    });
    const ledger = calculateLedger(student);
    assert.equal(ledger.totalAdjusted, 0);
    assert.equal(ledger.status, 'prepaid');
    assert.equal(ledger.prepaidSessionsEstimated, null);
  });

  it('applies positive and negative manual adjustments across months without affecting session counts', () => {
    const student = {
      ...makeStudent({
        defaultRate: 250000,
        sessions: [{ id: 's1', date: '2026-12-05', status: 'taught', billable: true, rateApplied: 250000 }],
        payments: [{ id: 'p1', date: '2026-12-08', amount: 300000 }],
      }),
      adjustments: [
        { id: 'adj_1', date: '2026-11-30', amount: 500000, reason: 'Nợ 2 buổi tồn trước khi dùng app' },
        { id: 'adj_2', date: '2026-12-09', amount: -100000, reason: 'Giảm học phí' },
      ],
    };

    const ledger = calculateLedger(student);
    assert.equal(ledger.totalCharged, 250000);
    assert.equal(ledger.totalAdjusted, 400000);
    assert.equal(ledger.totalPaid, 300000);
    assert.equal(ledger.balance, 350000);
    assert.equal(ledger.status, 'owed');
    assert.equal(ledger.counts.billable, 1);
    assert.equal(ledger.months[0].month, '2026-11');
    assert.equal(ledger.months[0].monthlyAdjusted, 500000);
    assert.equal(ledger.months[0].cumulativeBalance, 500000);
    assert.equal(ledger.months[1].month, '2026-12');
    assert.equal(ledger.months[1].monthlyAdjusted, -100000);
    assert.equal(ledger.months[1].monthlyNet, -150000);
    assert.equal(ledger.months[1].cumulativeBalance, 350000);
  });
});
