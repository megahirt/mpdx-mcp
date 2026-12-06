import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { paginateAll } from '../api/paginate.js';
import { resolveAccountListId } from '../config.js';
import { op } from '../graphql/ops.js';
import type { Registrar } from '../server.js';

const DUP_CAP = 2000;
const PAGE = 50;
const nodes = (c: any) => c?.nodes ?? [];
const fullName = (p: any) => [p.firstName, p.lastName].filter(Boolean).join(' ');

export const contactBrief = (c: any) => ({
  id: c.id, name: c.name, status: c.status, source: c.source, createdAt: c.createdAt,
  primaryAddress: c.primaryAddress ?? null,
  people: nodes(c.people).map(fullName),
  donationCount: c.donations?.totalCount ?? 0,
  donationTotal: c.totalDonations ?? 0,
});
export const personBrief = (p: any) => ({
  id: p.id, contactId: p.contactId, name: fullName(p),
  emails: nodes(p.emailAddresses).map((e: any) => e.email),
  phones: nodes(p.phoneNumbers).map((n: any) => n.number),
});

async function pairs(client: GqlClient, accountListId: string, name: 'ContactDuplicatePairs' | 'PersonDuplicatePairs', brief: (r: any) => any) {
  const key = name === 'ContactDuplicatePairs' ? 'contactDuplicates' : 'personDuplicates';
  const r = await paginateAll(async (after) => (await client.request(op(name), { accountListId, after, first: PAGE }, name))[key], DUP_CAP);
  return {
    pairs: r.nodes.map((n: any) => ({ duplicateId: n.id, reason: n.reason, recordOne: brief(n.recordOne), recordTwo: brief(n.recordTwo) })),
    totalCount: r.totalCount,
    truncated: r.truncated,
  };
}

export async function findContactDuplicates(client: GqlClient, args: { accountListId?: string }) {
  return pairs(client, await resolveAccountListId(client, args.accountListId), 'ContactDuplicatePairs', contactBrief);
}
export async function findPersonDuplicates(client: GqlClient, args: { accountListId?: string }) {
  return pairs(client, await resolveAccountListId(client, args.accountListId), 'PersonDuplicatePairs', personBrief);
}

export type IssueKind = 'invalid_emails' | 'invalid_phones' | 'mailing_addresses' | 'commitment_info' | 'send_newsletter';

/** Mirrors the filters of MPDX's own Fix tools (mpdx-react src/components/Tool/Fix*). */
export const ISSUE_FILTERS: Record<IssueKind, { op: 'IssuePeople' | 'IssueContacts'; filter: Record<string, unknown> }> = {
  invalid_emails: { op: 'IssuePeople', filter: { emailAddressValid: false, deceased: false, contactStatus: ['ACTIVE'] } },
  invalid_phones: { op: 'IssuePeople', filter: { phoneNumberValid: false, deceased: false, contactStatus: ['ACTIVE'] } },
  mailing_addresses: { op: 'IssueContacts', filter: { addressValid: false } },
  commitment_info: { op: 'IssueContacts', filter: { statusValid: false } },
  send_newsletter: { op: 'IssueContacts', filter: { newsletter: 'NO_VALUE', status: ['PARTNER_FINANCIAL', 'PARTNER_SPECIAL', 'PARTNER_PRAY'] } },
};

export async function findDataIssues(client: GqlClient, args: { accountListId?: string; kind: IssueKind }) {
  const accountListId = await resolveAccountListId(client, args.accountListId);
  const { op: name, filter } = ISSUE_FILTERS[args.kind];
  const isPeople = name === 'IssuePeople';
  const r = await paginateAll(async (after) => {
    const vars = { accountListId, after, first: PAGE, ...(isPeople ? { peopleFilter: filter } : { contactsFilter: filter }) };
    return (await client.request(op(name), vars, name))[isPeople ? 'people' : 'contacts'];
  }, DUP_CAP);
  const items = r.nodes.map((n: any) =>
    isPeople
      ? { ...n, emailAddresses: nodes(n.emailAddresses), phoneNumbers: nodes(n.phoneNumbers) }
      : { ...n, addresses: nodes(n.addresses), people: nodes(n.people) },
  );
  return { kind: args.kind, items, totalCount: r.totalCount, truncated: r.truncated };
}

const acct = { accountListId: z.string().optional() };

export const registerIssueTools: Registrar = (tool, { client }) => {
  tool(
    'find_contact_duplicates',
    'All likely-duplicate contact pairs MPDX has detected (not ignored), with the reason and a side-by-side summary of each record (people, address, donation count/total). Use merge_contacts or mark_not_duplicate to resolve.',
    acct,
    (args) => findContactDuplicates(client, args),
  );
  tool(
    'find_person_duplicates',
    'All likely-duplicate people pairs MPDX has detected (not ignored), with the reason, emails and phones. Use merge_people or mark_not_duplicate to resolve.',
    acct,
    (args) => findPersonDuplicates(client, args),
  );
  tool(
    'find_data_issues',
    'Records MPDX flags as needing cleanup, same as its Fix tools: invalid_emails, invalid_phones (people on active contacts), mailing_addresses (contacts with invalid addresses), commitment_info (status does not match giving; includes suggestedChanges), send_newsletter (partners with no newsletter setting).',
    { ...acct, kind: z.enum(['invalid_emails', 'invalid_phones', 'mailing_addresses', 'commitment_info', 'send_newsletter']) },
    (args) => findDataIssues(client, args),
  );
};
