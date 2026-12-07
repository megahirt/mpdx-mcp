import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { resolveAccountListId } from '../config.js';
import { op } from '../graphql/ops.js';
import { readChanges } from '../writes/changeLog.js';
import type { Registrar } from '../server.js';
import { addMonths, daysBetween, isoDay } from '../dates.js';
import { fetchDonations, type Donation } from './giving.js';

export const DUPLICATE_WINDOW_DAYS = 14;

/** Gifts this server added (applied add_donation entries in the change log) → the remoteId MPDX gave them at creation. */
export function createdDonationIds(): Map<string, string | null> {
  const ids = new Map<string, string | null>();
  for (const e of readChanges()) {
    const d = (e.response as any)?.donation;
    if (e.kind === 'add_donation' && e.status === 'applied' && d?.id) ids.set(d.id, d.remoteId || null);
  }
  return ids;
}

/**
 * A gift is manual (hand-entered) when it has no sync id, or when this server created it and its sync id is
 * still the one it was created with. A created gift whose sync id changed has been taken over by the sync.
 */
export const isManual = (d: { id: string; remoteId: string | null }, created: Map<string, string | null>) =>
  !d.remoteId || (created.has(d.id) && created.get(d.id) === d.remoteId);

export interface DesignationAccount { id: string; name: string; accountNumber: string }
export interface AccountBasics { currency: string; designationAccounts: DesignationAccount[]; organizations: { id: string; name: string }[] }

export async function fetchAccountBasics(client: GqlClient, accountListId: string): Promise<AccountBasics> {
  const d = await client.request(op('AccountBasics'), { accountListId }, 'AccountBasics');
  return {
    currency: d.accountList.currency,
    designationAccounts: d.accountList.designationAccounts.map(({ id, name, accountNumber }: any) => ({ id, name, accountNumber })),
    organizations: d.userOrganizationAccounts.map((o: any) => o.organization),
  };
}

export async function listDesignationAccounts(client: GqlClient, args: { accountListId?: string }) {
  const { currency, designationAccounts } = await fetchAccountBasics(client, await resolveAccountListId(client, args.accountListId));
  return { currency, designationAccounts };
}

export interface Gift { id: string; date: string; amount: number; currency: string; designationName: string | null; appealName: string | null; memo: string | null }
const gift = (d: Donation): Gift => ({ id: d.id, date: d.date, amount: d.amount, currency: d.currency, designationName: d.designationName, appealName: d.appealName, memo: d.memo });

/** Hand-entered gifts paired with the nearest synced gift from the same donor account or contact, same original amount and currency, within 14 days. */
export async function findDonationDuplicates(client: GqlClient, args: { accountListId?: string; from?: string; to?: string; today?: Date }) {
  const accountListId = await resolveAccountListId(client, args.accountListId);
  const to = args.to ?? isoDay(args.today ?? new Date());
  const from = args.from ?? addMonths(to, -24);
  const { donations, truncated } = await fetchDonations(client, { accountListId, from, to });
  const created = createdDonationIds();
  const manual = donations.filter((d) => isManual(d, created));
  const synced = donations.filter((d) => !isManual(d, created));
  const pairs = [];
  for (const m of manual) {
    let best: { d: Donation; days: number } | null = null;
    for (const s of synced) {
      const sameDonor = s.donorAccountId === m.donorAccountId || (!!m.contactId && s.contactId === m.contactId);
      if (!sameDonor || s.amount !== m.amount || s.currency !== m.currency) continue;
      const days = Math.abs(daysBetween(m.date, s.date));
      if (days <= DUPLICATE_WINDOW_DAYS && (!best || days < best.days)) best = { d: s, days };
    }
    if (best) pairs.push({ contactName: m.contactName, daysApart: best.days, manual: gift(m), synced: gift(best.d) });
  }
  pairs.sort((a, b) => b.manual.date.localeCompare(a.manual.date));
  return { pairs, from, to, truncated };
}

const acct = { accountListId: z.string().optional().describe('Defaults to your default/only account list') };

export const registerDonationTools: Registrar = (tool, { client }) => {
  tool(
    'list_designation_accounts',
    'List designation accounts (id, name, account number) and the account list currency. Use it to pick designationAccountId for add_donation.',
    acct,
    (args) => listDesignationAccounts(client, args),
  );
  tool(
    'find_donation_duplicates',
    'Find gifts entered twice: a hand-entered gift paired with a synced gift from the same donor (same donor account, or another donor account of the same contact, e.g. a MANUAL- placeholder), same amount and currency, within 14 days. Default window: the last 24 months. Fix by delete_donation on the manual one (several at once via preview_batch). If truncated is true, more than 10,000 gifts were in the window; narrow it.',
    { ...acct, from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
    (args) => findDonationDuplicates(client, args),
  );
};
