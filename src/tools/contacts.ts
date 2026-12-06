import { z } from 'zod';
import { ApiError, type GqlClient } from '../api/client.js';
import { paginateAll, DEFAULT_CAP } from '../api/paginate.js';
import { resolveAccountListId } from '../config.js';
import { op } from '../graphql/ops.js';
import type { Registrar } from '../server.js';

const PAGE = 100;
const nodes = (conn: any) => conn?.nodes ?? [];

export interface SearchArgs {
  accountListId?: string;
  nameLike?: string;
  status?: string[];
  tags?: string[];
  filter?: Record<string, unknown>;
  limit?: number;
}

export async function searchContacts(client: GqlClient, args: SearchArgs) {
  const accountListId = await resolveAccountListId(client, args.accountListId);
  const contactsFilter: Record<string, unknown> = { ...(args.filter ?? {}) };
  if (args.nameLike) contactsFilter.wildcardSearch = args.nameLike;
  if (args.status?.length) contactsFilter.status = args.status;
  if (args.tags?.length) contactsFilter.tags = args.tags;
  const r = await paginateAll(async (after) => {
    const d = await client.request(op('SearchContacts'), { accountListId, contactsFilter, after, first: PAGE }, 'SearchContacts');
    return d.contacts;
  }, args.limit ?? DEFAULT_CAP);
  return {
    contacts: r.nodes.map(({ lastDonation, ...c }: any) => ({ ...c, lastDonationDate: lastDonation?.donationDate ?? null })),
    totalCount: r.totalCount,
    truncated: r.truncated,
  };
}

/** Full contact record. Also the "before" snapshot for write previews. */
export async function fetchContactSnapshot(client: GqlClient, accountListId: string, contactId: string) {
  let d: any;
  try {
    d = await client.request(op('ContactDetail'), { accountListId, contactId }, 'ContactDetail');
  } catch (err) {
    if (err instanceof ApiError && /not found|couldn't find/i.test(err.message)) throw new ApiError(`Contact not found: ${contactId}`);
    throw err;
  }
  const { people, addresses, contactDonorAccounts, donations, ...rest } = d.contact;
  return {
    ...rest,
    people: nodes(people).map((p: any) => ({ ...p, emailAddresses: nodes(p.emailAddresses), phoneNumbers: nodes(p.phoneNumbers) })),
    addresses: nodes(addresses),
    donorAccounts: nodes(contactDonorAccounts).map((n: any) => n.donorAccount),
    donationCount: donations?.totalCount ?? 0,
    recentDonations: nodes(donations),
  };
}
export type ContactSnapshot = Awaited<ReturnType<typeof fetchContactSnapshot>>;

export async function getContact(client: GqlClient, args: { accountListId?: string; contactId: string }) {
  return fetchContactSnapshot(client, await resolveAccountListId(client, args.accountListId), args.contactId);
}

const acct = { accountListId: z.string().optional().describe('Defaults to your default/only account list') };

export const registerContactTools: Registrar = (tool, { client }) => {
  tool(
    'search_contacts',
    'Search contacts. nameLike searches names/emails/phones; status takes StatusEnum values (e.g. PARTNER_FINANCIAL); filter accepts any ContactFilterSetInput field (see describe_schema ContactFilterSetInput), e.g. {"pledgeLateBy":"30_60"} or {"stoppedGivingRange":{...}}. Returns totalCount and truncated: if truncated is true, the list is partial — say so.',
    {
      ...acct,
      nameLike: z.string().optional(),
      status: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      filter: z.record(z.string(), z.unknown()).optional(),
      limit: z.number().int().positive().max(2000).optional().describe('Max contacts to return (default 500)'),
    },
    (args) => searchContacts(client, args),
  );
  tool(
    'get_contact',
    'Full detail for one contact: people with all emails and phones, addresses, partnership/commitment fields, tags, notes, donor accounts, donation count and the 24 most recent donations.',
    { ...acct, contactId: z.string() },
    (args) => getContact(client, args),
  );
};
