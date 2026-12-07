import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { paginateAll } from '../api/paginate.js';
import { resolveAccountListId } from '../config.js';
import { op } from '../graphql/ops.js';
import type { Registrar } from '../server.js';

export const DONATION_CAP = 10_000;
const PAGE = 200;
const cents = (n: number) => Math.round(n * 100) / 100;

export interface Donation {
  id: string; date: string;
  amount: number; currency: string; convertedAmount: number; convertedCurrency: string;
  contactId: string | null; contactName: string | null;
  designationAccountId: string | null; designationName: string | null;
  appealId: string | null; appealName: string | null;
  donorAccountId: string | null; remoteId: string | null;
  paymentMethod: string | null; memo: string | null; motivation: string | null; appealAmount: number | null;
}
export type GroupBy = 'contact' | 'month' | 'year' | 'appeal' | 'designation';
export interface SummaryRow {
  key: string; label: string | null; total: number; count: number;
  firstGift: string | null; lastGift: string | null; average: number; monthsGiven: number;
}

function groupKey(d: Donation, by: GroupBy): [string, string | null] {
  switch (by) {
    case 'contact': return [d.contactId ?? 'unknown', d.contactName];
    case 'month': return [d.date.slice(0, 7), d.date.slice(0, 7)];
    case 'year': return [d.date.slice(0, 4), d.date.slice(0, 4)];
    case 'appeal': return [d.appealId ?? 'none', d.appealName ?? 'No appeal'];
    case 'designation': return [d.designationAccountId ?? 'unknown', d.designationName];
  }
}

/** Aggregates by converted (account-list currency) amount. Sorted by total, largest first. */
export function summarize(donations: Donation[], by: GroupBy): SummaryRow[] {
  const groups = new Map<string, { label: string | null; list: Donation[] }>();
  for (const d of donations) {
    const [key, label] = groupKey(d, by);
    const g = groups.get(key) ?? { label, list: [] };
    g.list.push(d);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .map(([key, { label, list }]) => {
      const total = cents(list.reduce((s, d) => s + d.convertedAmount, 0));
      const dates = list.map((d) => d.date).sort();
      return {
        key, label, total, count: list.length,
        firstGift: dates[0] ?? null, lastGift: dates.at(-1) ?? null,
        average: list.length ? cents(total / list.length) : 0,
        monthsGiven: new Set(dates.map((x) => x.slice(0, 7))).size,
      };
    })
    .sort((a, b) => b.total - a.total);
}

export interface DonationArgs {
  accountListId?: string; from: string; to: string;
  contactId?: string; designationAccountId?: string; appealId?: string;
  /** Filter to these donor accounts directly (skips the contact lookup). */
  donorAccountIds?: string[];
}

export async function fetchDonations(client: GqlClient, args: DonationArgs) {
  const accountListId = await resolveAccountListId(client, args.accountListId);
  let donorAccountId: string[] | undefined = args.donorAccountIds;
  if (donorAccountId && !donorAccountId.length) return { donations: [] as Donation[], truncated: false };
  if (!donorAccountId && args.contactId) {
    const d = await client.request(op('ContactDonorAccountIds'), { accountListId, contactId: args.contactId }, 'ContactDonorAccountIds');
    donorAccountId = d.contact.contactDonorAccounts.nodes.map((n: any) => n.donorAccount.id);
    if (!donorAccountId!.length) return { donations: [] as Donation[], truncated: false };
  }
  const r = await paginateAll(async (after) => {
    const d = await client.request(op('Donations'), {
      accountListId,
      donationDate: { min: args.from, max: args.to },
      donorAccountId,
      designationAccountId: args.designationAccountId ? [args.designationAccountId] : undefined,
      appealId: args.appealId,
      after, first: PAGE,
    }, 'Donations');
    return d.donations;
  }, DONATION_CAP);
  const donations: Donation[] = r.nodes
    .map((n: any): Donation => {
      const contact = n.donorAccount?.contacts?.nodes?.[0];
      return {
        id: n.id, date: n.donationDate,
        amount: n.amount.amount, currency: n.amount.currency,
        convertedAmount: n.amount.convertedAmount, convertedCurrency: n.amount.convertedCurrency,
        contactId: contact?.id ?? null, contactName: contact?.name ?? n.donorAccount?.displayName ?? null,
        designationAccountId: n.designationAccount?.id ?? null, designationName: n.designationAccount?.name ?? null,
        appealId: n.appeal?.id ?? null, appealName: n.appeal?.name ?? null,
        donorAccountId: n.donorAccount?.id ?? null, remoteId: n.remoteId || null,
        paymentMethod: n.paymentMethod ?? null, memo: n.memo ?? null, motivation: n.motivation ?? null,
        appealAmount: n.appealAmount?.amount ?? null,
      };
    })
    .filter((d) => d.date >= args.from && d.date <= args.to);
  return { donations, truncated: r.truncated };
}

const totalOf = (list: Donation[]) => ({
  amount: cents(list.reduce((s, d) => s + d.convertedAmount, 0)),
  currency: list[0]?.convertedCurrency ?? null,
});

export async function getDonations(client: GqlClient, args: DonationArgs) {
  const { donations, truncated } = await fetchDonations(client, args);
  return { donations, total: totalOf(donations), count: donations.length, truncated };
}

export async function givingSummary(client: GqlClient, args: DonationArgs & { groupBy: GroupBy }) {
  const { donations, truncated } = await fetchDonations(client, args);
  let rows = summarize(donations, args.groupBy);
  if (!rows.length && args.contactId && args.groupBy === 'contact') {
    rows = [{ key: args.contactId, label: null, total: 0, count: 0, firstGift: null, lastGift: null, average: 0, monthsGiven: 0 }];
  }
  return { rows, total: totalOf(donations), count: donations.length, truncated };
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const common = {
  accountListId: z.string().optional(),
  from: date.describe('First day, inclusive (YYYY-MM-DD)'),
  to: date.describe('Last day, inclusive (YYYY-MM-DD)'),
  contactId: z.string().optional(),
  designationAccountId: z.string().optional(),
  appealId: z.string().optional(),
};

export const registerGivingTools: Registrar = (tool, { client }) => {
  tool(
    'get_donations',
    'List donations in a date range (inclusive), optionally for one contact, designation account or appeal. Each donation has the original amount/currency and the amount converted to the account list currency; totals use the converted amount and include all designation accounts unless filtered.',
    common,
    (args) => getDonations(client, args),
  );
  tool(
    'giving_summary',
    'Giving totals grouped by contact, month, year, appeal or designation: total, count, first/last gift, average, distinct months given. Uses converted (account list currency) amounts. If truncated is true, more than 10,000 donations matched and totals are incomplete — say so.',
    { ...common, groupBy: z.enum(['contact', 'month', 'year', 'appeal', 'designation']) },
    (args) => givingSummary(client, args),
  );
};
