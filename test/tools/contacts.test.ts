import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchContacts, getContact } from '../../src/tools/contacts.js';
import { ApiError } from '../../src/api/client.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const contact = (i: number) => ({
  id: `c${i}`, name: `Donor ${i}`, status: 'PARTNER_FINANCIAL', pledgeAmount: 50, pledgeFrequency: 'MONTHLY',
  pledgeCurrency: 'USD', tagList: ['t'], lastDonation: { donationDate: '2026-11-01' }, primaryAddress: null,
});
function pagedContacts(total: number) {
  return (v: any) => {
    const start = v.after ? Number(v.after) : 0;
    const n = Math.min(v.first, total - start);
    return { contacts: { nodes: Array.from({ length: n }, (_, i) => contact(start + i)), totalCount: total, pageInfo: { hasNextPage: start + n < total, endCursor: String(start + n) } } };
  };
}

test('search_contacts maps nodes and reports totals', async () => {
  const c = fakeClient({ SearchContacts: pagedContacts(3) });
  const r = await searchContacts(c, { accountListId: 'al' });
  expect(r.totalCount).toBe(3);
  expect(r.truncated).toBe(false);
  expect(r.contacts[0]).toEqual({ id: 'c0', name: 'Donor 0', status: 'PARTNER_FINANCIAL', pledgeAmount: 50, pledgeFrequency: 'MONTHLY', pledgeCurrency: 'USD', tagList: ['t'], lastDonationDate: '2026-11-01', primaryAddress: null });
});

test('search_contacts passes filter, nameLike as wildcardSearch, status and tags', async () => {
  const c = fakeClient({ SearchContacts: pagedContacts(1) });
  await searchContacts(c, { accountListId: 'al', nameLike: 'Smi', status: ['PARTNER_FINANCIAL'], tags: ['board'], filter: { pledgeLateBy: '30_60' } });
  expect(c.calls[0].variables.contactsFilter).toEqual({ pledgeLateBy: '30_60', wildcardSearch: 'Smi', status: ['PARTNER_FINANCIAL'], tags: ['board'] });
});

test('limit caps results and sets truncated', async () => {
  const c = fakeClient({ SearchContacts: pagedContacts(1200) });
  const r = await searchContacts(c, { accountListId: 'al', limit: 120 });
  expect(r.contacts).toHaveLength(120);
  expect(r.truncated).toBe(true);
  expect(r.totalCount).toBe(1200);
});

test('get_contact flattens connections', async () => {
  const c = fakeClient({ ContactDetail: () => ({ contact: {
    id: 'c1', name: 'X', tagList: [], people: { nodes: [{ id: 'p1', emailAddresses: { nodes: [{ id: 'e1' }] }, phoneNumbers: { nodes: [] } }] },
    addresses: { nodes: [{ id: 'a1' }] }, contactDonorAccounts: { nodes: [{ donorAccount: { id: 'd1' } }] },
    donations: { totalCount: 40, nodes: [{ id: 'g1' }] },
  } }) });
  const r: any = await getContact(c, { accountListId: 'al', contactId: 'c1' });
  expect(r.people[0].emailAddresses).toEqual([{ id: 'e1' }]);
  expect(r.addresses).toEqual([{ id: 'a1' }]);
  expect(r.donorAccounts).toEqual([{ id: 'd1' }]);
  expect(r.donationCount).toBe(40);
  expect(r.recentDonations).toEqual([{ id: 'g1' }]);
});

test('get_contact on unknown ID → "Contact not found"', async () => {
  const c = fakeClient({ ContactDetail: () => { throw new ApiError("MPDX error (ContactDetail): Couldn't find Contact with 'id'=zz"); } });
  await expect(getContact(c, { accountListId: 'al', contactId: 'zz' })).rejects.toThrow(/Contact not found: zz/);
});
