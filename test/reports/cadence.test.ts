import { test, expect } from 'vitest';
import { usualGap, missedGifts, lapseDate, lostDates, PLEDGE_DAYS, givingOccasions } from '../../src/reports/cadence.js';

test('monthly giver: median gap from history', () => {
  expect(usualGap(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15', '2026-05-15', '2026-06-15'], 'ANNUAL')).toEqual({ days: 31, source: 'history' });
});

test('same-day split gifts count as one date', () => {
  expect(usualGap(['2026-01-01', '2026-01-01', '2026-02-01', '2026-03-01'], null)!.days).toBe(29.5);
});

test('dates are sorted before measuring gaps', () => {
  expect(usualGap(['2026-03-01', '2026-01-01', '2026-02-01'], null)!.days).toBe(29.5);
});

test('yearly Christmas giver: gap ~365, 300 days since last gift is not missed', () => {
  const gap = usualGap(['2023-12-20', '2024-12-22', '2025-12-19'], null)!;
  expect(gap.days).toBe(365);
  expect(missedGifts('2025-12-19', gap.days, '2026-10-15')).toBe(0);
});

test('irregular giver uses the median gap', () => {
  expect(usualGap(['2026-01-01', '2026-02-01', '2026-06-01', '2026-07-01', '2026-12-01'], null)!.days).toBe(75.5);
});

test('grace: monthly giver 37 days missed 0; 40 days missed 1; 68 days missed 2', () => {
  expect(missedGifts('2026-10-01', 30, '2026-11-07')).toBe(0);
  expect(missedGifts('2026-10-01', 30, '2026-11-10')).toBe(1);
  expect(missedGifts('2026-10-01', 30, '2026-12-08')).toBe(2);
});

test('one gift with MONTHLY pledge falls back to the pledge; one gift without pledge is null', () => {
  expect(usualGap(['2026-01-01'], 'MONTHLY')).toEqual({ days: PLEDGE_DAYS.MONTHLY, source: 'pledge' });
  expect(PLEDGE_DAYS.MONTHLY).toBe(30.44);
  expect(usualGap(['2026-01-01', '2026-01-01'], null)).toBeNull();
  expect(usualGap(['2026-01-01'], 'SOMETIMES')).toBeNull();
  expect(usualGap([], 'MONTHLY')).toBeNull();
});

test('lapseDate is the last gift plus 2.25 gaps, rounded up', () => {
  expect(lapseDate('2026-01-01', 30)).toBe('2026-03-10');
});

test('lostDates: a donor who stopped yields one lost date', () => {
  expect(lostDates(['2026-01-01', '2026-02-01'], 30, '2026-12-01')).toEqual(['2026-04-10']);
  expect(lostDates(['2026-01-01', '2026-02-01'], 30, '2026-04-09')).toEqual([]);
});

test('lostDates: a donor who paused and returned yields the pause lapse date', () => {
  expect(lostDates(['2026-01-01', '2026-02-01', '2026-06-01', '2026-07-01'], 30, '2026-07-15')).toEqual(['2026-04-10']);
});

test('gifts within 5 days are one giving occasion (dated by its last gift); weekly gifts stay separate', () => {
  expect(givingOccasions(['2025-12-30', '2025-12-31', '2026-03-01'])).toEqual([['2025-12-30', '2025-12-31'], ['2026-03-01']]);
  expect(givingOccasions(['2026-01-01', '2026-01-08', '2026-01-15']).length).toBe(3);
});

test('two gifts a day apart are a one-time giver, not a one-day rhythm', () => {
  expect(usualGap(['2025-12-30', '2025-12-31'], null)).toBeNull();
  expect(usualGap(['2023-12-30', '2023-12-31', '2024-12-30', '2025-12-30', '2025-12-31'], null)!.days).toBe(365.5);
});
