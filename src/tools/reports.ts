import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { paginateAll } from '../api/paginate.js';
import { resolveAccountListId } from '../config.js';
import { addMonths, isoDay } from '../dates.js';
import { op } from '../graphql/ops.js';
import { distinctDates, missedGifts, usualGap } from '../reports/cadence.js';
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

/** Converted total per distinct giving date (split gifts on one day count as one gift). */
const perDateTotals = (gifts: Donation[]) => distinctDates(gifts.map((g) => g.date)).map((day) => sum(gifts.filter((g) => g.date === day)));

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
    const lastAmount = sum(gifts.filter((g) => g.date === last));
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
      annualizedValueLost: round2((median(perDateTotals(gifts)) * 365.25) / gap.days),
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

const acct = { accountListId: z.string().optional().describe('Defaults to your default/only account list') };

export const registerReportTools: Registrar = (tool, { client }) => {
  tool(
    'lapsed_donors',
    "Donors who have missed 2+ of their usual gifts (lapsed) or 1 (at risk), based on each donor's own rhythm (median gap between gifts, or pledge frequency for a single gift), with a 25% grace period; plus one-time givers (one gift, no pledge). Looks at gifts in the last 36 months by default. Sorted by yearly giving at stake. Inactive statuses (Not Interested, Never Ask, Unresponsive, Research Abandoned, Expired Referral) are left out unless includeInactive. Good for follow-up lists; chart on request. If truncated is true, the list may be incomplete: say so.",
    { ...acct, months: z.number().int().min(6).max(120).optional(), includeInactive: z.boolean().optional() },
    (args) => lapsedDonors(client, args),
  );
};
