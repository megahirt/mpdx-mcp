import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { paginateAll } from '../api/paginate.js';
import { resolveAccountListId } from '../config.js';
import { addMonths, isoDay } from '../dates.js';
import { op } from '../graphql/ops.js';
import { distinctDates, givingOccasions, lostDates, missedGifts, usualGap } from '../reports/cadence.js';
import type { Registrar } from '../server.js';
import { fetchDonations, type Donation } from './giving.js';

export const INACTIVE_STATUSES = ['NOT_INTERESTED', 'NEVER_ASK', 'UNRESPONSIVE', 'RESEARCH_ABANDONED', 'EXPIRED_REFERRAL'];
const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: Donation[]) => round2(xs.reduce((s, d) => s + d.convertedAmount, 0));
function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface ContactInfo {
  id: string; name: string; status: string | null; pledgeAmount: number | null; pledgeFrequency: string | null;
  tags: string[]; email: string | null; phone: string | null;
}

export async function fetchContactInfo(client: GqlClient, accountListId: string, ids: string[]): Promise<Map<string, ContactInfo>> {
  const out = new Map<string, ContactInfo>();
  for (let n = 0; n < ids.length; n += 100) {
    const chunk = ids.slice(n, n + 100);
    const r = await paginateAll(async (after) => {
      const d = await client.request(op('ReportContacts'), {
        accountListId, contactsFilter: { ids: chunk, status: ['ACTIVE', 'HIDDEN', 'NULL'] }, after, first: 100,
      }, 'ReportContacts');
      return d.contacts;
    }, chunk.length);
    for (const c of r.nodes as any[]) {
      out.set(c.id, {
        id: c.id, name: c.name, status: c.status ?? null, pledgeAmount: c.pledgeAmount ?? null, pledgeFrequency: c.pledgeFrequency ?? null,
        tags: c.tagList ?? [], email: c.primaryPerson?.primaryEmailAddress?.email ?? null, phone: c.primaryPerson?.primaryPhoneNumber?.number ?? null,
      });
    }
  }
  return out;
}

/** Gifts grouped by contact (gifts with no contact are skipped). */
export function byContact(donations: Donation[]): Map<string, Donation[]> {
  const m = new Map<string, Donation[]>();
  for (const d of donations) {
    if (!d.contactId) continue;
    m.set(d.contactId, [...(m.get(d.contactId) ?? []), d]);
  }
  return m;
}

/** Converted total per giving occasion (gifts within a few days of each other count as one gift). */
const occasionTotals = (gifts: Donation[]) =>
  givingOccasions(gifts.map((g) => g.date)).map((days) => sum(gifts.filter((g) => days.includes(g.date))));

export interface LapsedRow {
  contactId: string; name: string; status: string | null;
  usualGapDays: number; frequencySource: 'history' | 'pledge';
  lastGiftDate: string; lastGiftAmount: number; missed: number;
  last12Months: number; prior12Months: number;
  pledgeAmount: number | null; pledgeFrequency: string | null;
  email: string | null; phone: string | null; tags: string[];
  annualizedValueLost: number;
}

export async function lapsedDonors(client: GqlClient, args: { accountListId?: string; months?: number; includeInactive?: boolean; today?: Date }) {
  const accountListId = await resolveAccountListId(client, args.accountListId);
  const today = isoDay(args.today ?? new Date());
  const from = addMonths(today, -(args.months ?? 36));
  const { donations, truncated } = await fetchDonations(client, { accountListId, from, to: today });
  const groups = byContact(donations);
  const info = await fetchContactInfo(client, accountListId, [...groups.keys()]);
  const yearAgo = addMonths(today, -12);
  const twoYearsAgo = addMonths(today, -24);

  const lapsed: LapsedRow[] = [];
  const atRisk: LapsedRow[] = [];
  const oneTimeGivers = [];
  for (const [contactId, gifts] of groups) {
    const c = info.get(contactId);
    const name = c?.name ?? gifts[0].contactName ?? contactId;
    const status = c?.status ?? null;
    if (!args.includeInactive && status && INACTIVE_STATUSES.includes(status)) continue;
    const dates = distinctDates(gifts.map((g) => g.date));
    const last = dates.at(-1)!;
    const totals = occasionTotals(gifts);
    const lastAmount = totals.at(-1)!;
    const gap = usualGap(dates, c?.pledgeFrequency ?? null);
    if (!gap) {
      oneTimeGivers.push({ contactId, name, status, giftDate: last, amount: lastAmount, email: c?.email ?? null, phone: c?.phone ?? null });
      continue;
    }
    const missed = missedGifts(last, gap.days, today);
    if (missed < 1) continue;
    const row: LapsedRow = {
      contactId, name, status, usualGapDays: gap.days, frequencySource: gap.source,
      lastGiftDate: last, lastGiftAmount: lastAmount, missed,
      last12Months: sum(gifts.filter((g) => g.date > yearAgo)),
      prior12Months: sum(gifts.filter((g) => g.date > twoYearsAgo && g.date <= yearAgo)),
      pledgeAmount: c?.pledgeAmount ?? null, pledgeFrequency: c?.pledgeFrequency ?? null,
      email: c?.email ?? null, phone: c?.phone ?? null, tags: c?.tags ?? [],
      annualizedValueLost: round2((median(totals) * 365.25) / gap.days),
    };
    (missed >= 2 ? lapsed : atRisk).push(row);
  }
  const byValue = (a: LapsedRow, b: LapsedRow) => b.annualizedValueLost - a.annualizedValueLost;
  oneTimeGivers.sort((a, b) => b.giftDate.localeCompare(a.giftDate));
  return {
    lapsed: lapsed.sort(byValue), atRisk: atRisk.sort(byValue), oneTimeGivers,
    currency: donations[0]?.convertedCurrency ?? null, from, to: today, truncated,
  };
}

export const NEW_DONOR_LOOKBACK_MONTHS = 36;

export interface TrendPoint {
  period: string; total: number; count: number; donors: number; newDonors: number; lostDonors: number;
  rolling12MonthAvg: number; byGroup?: Record<string, number>;
}

function periodsBetween(from: string, to: string, interval: 'month' | 'year'): string[] {
  const out: string[] = [];
  if (interval === 'year') {
    for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) out.push(String(y));
    return out;
  }
  for (let m = `${from.slice(0, 7)}-01`; m.slice(0, 7) <= to.slice(0, 7); m = addMonths(m, 1)) out.push(m.slice(0, 7));
  return out;
}

/** Chart-ready giving series. Fetches 36 months before `from` so new/lost donors and rolling averages are right at the start. */
export async function givingTrends(client: GqlClient, args: {
  accountListId?: string; from: string; to: string; interval?: 'month' | 'year'; breakdown?: 'designation' | 'appeal'; today?: Date;
}) {
  const accountListId = await resolveAccountListId(client, args.accountListId);
  const interval = args.interval ?? 'month';
  const today = isoDay(args.today ?? new Date());
  const asOf = args.to < today ? args.to : today;
  const lookback = addMonths(args.from, -NEW_DONOR_LOOKBACK_MONTHS);
  const { donations, truncated } = await fetchDonations(client, { accountListId, from: lookback, to: args.to });
  const groups = byContact(donations);
  const info = await fetchContactInfo(client, accountListId, [...groups.keys()]);

  const periodOf = (d: string) => (interval === 'month' ? d.slice(0, 7) : d.slice(0, 4));
  const periods = periodsBetween(args.from, args.to, interval);
  const inRange = (d: string) => d >= args.from && d <= args.to;

  const newBy = new Map<string, Set<string>>();
  const lostBy = new Map<string, number>();
  for (const [contactId, gifts] of groups) {
    const dates = distinctDates(gifts.map((g) => g.date));
    dates.forEach((d, n) => {
      const prev = dates[n - 1];
      if (inRange(d) && (!prev || prev < addMonths(d, -NEW_DONOR_LOOKBACK_MONTHS))) {
        const p = periodOf(d);
        newBy.set(p, (newBy.get(p) ?? new Set()).add(contactId));
      }
    });
    const gap = usualGap(dates, info.get(contactId)?.pledgeFrequency ?? null);
    if (!gap) continue;
    for (const lost of lostDates(dates, gap.days, asOf)) {
      if (inRange(lost)) lostBy.set(periodOf(lost), (lostBy.get(periodOf(lost)) ?? 0) + 1);
    }
  }

  const monthTotals = new Map<string, number>();
  for (const d of donations) monthTotals.set(d.date.slice(0, 7), (monthTotals.get(d.date.slice(0, 7)) ?? 0) + d.convertedAmount);
  const rolling = (month: string) => {
    let t = 0;
    for (let n = 0; n < 12; n++) t += monthTotals.get(addMonths(`${month}-01`, -n).slice(0, 7)) ?? 0;
    return round2(t / 12);
  };
  const groupLabel = (d: Donation) => (args.breakdown === 'designation' ? d.designationName ?? 'Unknown designation' : d.appealName ?? 'No appeal');

  const series: TrendPoint[] = periods.map((period) => {
    const list = donations.filter((d) => inRange(d.date) && periodOf(d.date) === period);
    const total = sum(list);
    const point: TrendPoint = {
      period, total, count: list.length,
      donors: new Set(list.map((d) => d.contactId ?? d.donorAccountId)).size,
      newDonors: newBy.get(period)?.size ?? 0,
      lostDonors: lostBy.get(period) ?? 0,
      rolling12MonthAvg: interval === 'month' ? rolling(period) : round2(total / 12),
    };
    if (args.breakdown) {
      const byGroup: Record<string, number> = {};
      for (const d of list) byGroup[groupLabel(d)] = round2((byGroup[groupLabel(d)] ?? 0) + d.convertedAmount);
      point.byGroup = byGroup;
    }
    return point;
  });
  return {
    series, interval, currency: donations[0]?.convertedCurrency ?? null, truncated,
    notes: [
      'New donors = first gift in at least 36 months.',
      'Lost donors = became lapsed (missed 2 of their usual gifts) in that period; one-time givers are never counted as lost.',
      'Totals use amounts converted to the account list currency.',
    ],
  };
}

const acct = { accountListId: z.string().optional().describe('Defaults to your default/only account list') };

export const registerReportTools: Registrar = (tool, { client }) => {
  tool(
    'lapsed_donors',
    "Donors who have missed 2+ of their usual gifts (lapsed) or 1 (at risk), based on each donor's own rhythm (median gap between gifts, or pledge frequency for a single gift), with a 25% grace period; plus one-time givers (one gift, no pledge). Looks at gifts in the last 36 months by default. Sorted by yearly giving at stake. Inactive statuses (Not Interested, Never Ask, Unresponsive, Research Abandoned, Expired Referral) are left out unless includeInactive. Good for follow-up lists; chart on request. If truncated is true, the list may be incomplete: say so.",
    { ...acct, months: z.number().int().min(6).max(120).optional(), includeInactive: z.boolean().optional() },
    (args) => lapsedDonors(client, args),
  );
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
  tool(
    'giving_trends',
    'Chart-ready giving series by month (default) or year: total, gift count, donors, new donors, lost donors and a rolling 12-month average, optionally broken down by designation or appeal. Meant for charts: when the user asks to see trends, draw a chart from this data. If truncated is true, totals are incomplete: say so.',
    { ...acct, from: day, to: day, interval: z.enum(['month', 'year']).optional(), breakdown: z.enum(['designation', 'appeal']).optional() },
    (args) => givingTrends(client, args),
  );
};
