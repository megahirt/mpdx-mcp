/** Giving-rhythm math: each donor's usual gap between gifts, missed gifts, and when they lapse. Pure. */
import { addDays, daysBetween } from '../dates.js';

export const GRACE = 0.25;
export const LAPSED_AFTER_MISSED = 2;

export const PLEDGE_DAYS: Record<string, number> = {
  WEEKLY: 7, EVERY_2_WEEKS: 14, MONTHLY: 30.44, EVERY_2_MONTHS: 60.88, QUARTERLY: 91.31,
  EVERY_4_MONTHS: 121.75, EVERY_6_MONTHS: 182.62, ANNUAL: 365.25, EVERY_2_YEARS: 730.5,
};

export const distinctDates = (dates: string[]) => [...new Set(dates)].sort();

/** Gifts no more than this many days after the previous one belong to the same giving occasion. */
export const OCCASION_DAYS = 5;

/** Distinct gift dates grouped into giving occasions (e.g. a year-end gift posted on Dec 30 and 31). */
export function givingOccasions(dates: string[]): string[][] {
  const out: string[][] = [];
  for (const d of distinctDates(dates)) {
    const cur = out.at(-1);
    if (cur && daysBetween(cur.at(-1)!, d) <= OCCASION_DAYS) cur.push(d);
    else out.push([d]);
  }
  return out;
}
/** One date per giving occasion: its last gift. */
export const occasionDates = (dates: string[]) => givingOccasions(dates).map((o) => o.at(-1)!);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 2+ giving occasions → median gap; 1 occasion + known pledge frequency → pledge; else null (one-time giver). */
export function usualGap(dates: string[], pledgeFrequency: string | null): { days: number; source: 'history' | 'pledge' } | null {
  const d = occasionDates(dates);
  if (d.length >= 2) return { days: median(d.slice(1).map((x, n) => daysBetween(d[n], x))), source: 'history' };
  if (d.length === 1 && pledgeFrequency && PLEDGE_DAYS[pledgeFrequency]) return { days: PLEDGE_DAYS[pledgeFrequency], source: 'pledge' };
  return null;
}

/** How many usual gifts have been missed since the last one, allowing a 25% grace period. */
export const missedGifts = (lastGift: string, gapDays: number, today: string) =>
  Math.max(0, Math.floor((daysBetween(lastGift, today) - GRACE * gapDays) / gapDays));

/** The day a donor whose last gift was `fromGift` becomes lapsed (missed 2 with grace). */
export const lapseDate = (fromGift: string, gapDays: number) => addDays(fromGift, Math.ceil((LAPSED_AFTER_MISSED + GRACE) * gapDays));

/** Every day this donor became lapsed: during a long pause (before giving again) or after their last gift, up to today. */
export function lostDates(dates: string[], gapDays: number, today: string): string[] {
  const d = occasionDates(dates);
  const out: string[] = [];
  d.forEach((x, n) => {
    const lapse = lapseDate(x, gapDays);
    const next = d[n + 1];
    if (next ? next > lapse : lapse <= today) out.push(lapse);
  });
  return out;
}
