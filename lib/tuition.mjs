export function calculateLedger(student) {
  const defaultRate = Number(student?.profile?.defaultRate ?? 0);
  const sessions = Array.isArray(student?.sessions) ? student.sessions : [];
  const payments = Array.isArray(student?.payments) ? student.payments : [];
  const adjustments = Array.isArray(student?.adjustments) ? student.adjustments : [];

  let totalCharged = 0;
  let totalAdjusted = 0;
  let totalPaid = 0;
  let taughtCount = 0;
  let makeupCount = 0;
  let cancelledCount = 0;
  let billableCount = 0;

  const monthMap = new Map();

  function ensureMonth(monthKey) {
    if (!monthMap.has(monthKey)) {
      monthMap.set(monthKey, {
        month: monthKey,
        taught: 0,
        makeup: 0,
        cancelled: 0,
        billableCount: 0,
        monthlyCharged: 0,
        monthlyAdjusted: 0,
        monthlyPaid: 0,
        monthlyNet: 0,
        cumulativeBalance: 0,
      });
    }
    return monthMap.get(monthKey);
  }

  for (const session of sessions) {
    const monthKey = typeof session.date === 'string' && session.date.length >= 7 ? session.date.slice(0, 7) : 'unknown';
    const entry = ensureMonth(monthKey);

    if (session.status === 'taught') {
      taughtCount += 1;
      entry.taught += 1;
    } else if (session.status === 'makeup') {
      makeupCount += 1;
      entry.makeup += 1;
    } else if (session.status === 'cancelled') {
      cancelledCount += 1;
      entry.cancelled += 1;
    }

    if (session.billable === true) {
      const rate = Number(session.rateApplied ?? 0);
      totalCharged += rate;
      billableCount += 1;
      entry.billableCount += 1;
      entry.monthlyCharged += rate;
    }
  }

  for (const payment of payments) {
    const monthKey = typeof payment.date === 'string' && payment.date.length >= 7 ? payment.date.slice(0, 7) : 'unknown';
    const entry = ensureMonth(monthKey);
    const amount = Number(payment.amount ?? 0);
    totalPaid += amount;
    entry.monthlyPaid += amount;
  }

  for (const adj of adjustments) {
    const monthKey = typeof adj.date === 'string' && adj.date.length >= 7 ? adj.date.slice(0, 7) : 'unknown';
    const entry = ensureMonth(monthKey);
    const amount = Number(adj.amount ?? 0);
    totalAdjusted += amount;
    entry.monthlyAdjusted += amount;
  }

  const months = Array.from(monthMap.values()).sort((a, b) => a.month.localeCompare(b.month));
  let runningBalance = 0;
  for (const entry of months) {
    entry.monthlyNet = entry.monthlyCharged + entry.monthlyAdjusted - entry.monthlyPaid;
    runningBalance += entry.monthlyNet;
    entry.cumulativeBalance = runningBalance;
  }

  const balance = totalCharged + totalAdjusted - totalPaid;
  let status = 'settled';
  let prepaidSessionsEstimated = 0;

  if (balance > 0) {
    status = 'owed';
  } else if (balance < 0) {
    status = 'prepaid';
    if (defaultRate > 0) {
      prepaidSessionsEstimated = Number((Math.abs(balance) / defaultRate).toFixed(2));
    } else {
      prepaidSessionsEstimated = null;
    }
  }

  return {
    totalCharged,
    totalAdjusted,
    totalPaid,
    balance,
    status,
    defaultRate,
    prepaidSessionsEstimated,
    counts: {
      totalSessions: sessions.length,
      taught: taughtCount,
      makeup: makeupCount,
      cancelled: cancelledCount,
      billable: billableCount,
    },
    months,
  };
}
