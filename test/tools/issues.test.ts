import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findContactDuplicates, findPersonDuplicates, findDataIssues, ISSUE_FILTERS } from '../../src/tools/issues.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const contact = (id: string) => ({
  id, name: id, status: 'PARTNER_FINANCIAL', source: 'MPDX', createdAt: '2020-01-01', totalDonations: 120,
  primaryAddress: null, people: { nodes: [{ firstName: 'A', lastName: 'B' }] }, donations: { totalCount: 3 },
});
function pagedPairs(total: number, pageSize: number, key: string, rec: (id: string) => any) {
  return (v: any) => {
    const start = v.after ? Number(v.after) : 0;
    const n = Math.min(pageSize, total - start);
    return { [key]: { nodes: Array.from({ length: n }, (_, i) => ({ id: `dup${start + i}`, reason: 'Similar names', recordOne: rec(`a${start + i}`), recordTwo: rec(`b${start + i}`) })), totalCount: total, pageInfo: { hasNextPage: start + n < total, endCursor: String(start + n) } } };
  };
}

test('contact duplicates are paged through entirely (37 pairs at 10 per page)', async () => {
  const c = fakeClient({ ContactDuplicatePairs: pagedPairs(37, 10, 'contactDuplicates', contact) });
  const r = await findContactDuplicates(c, { accountListId: 'al' });
  expect(r.pairs).toHaveLength(37);
  expect(r.truncated).toBe(false);
  expect(r.totalCount).toBe(37);
  expect(r.pairs[0]).toEqual({
    duplicateId: 'dup0', reason: 'Similar names',
    recordOne: { id: 'a0', name: 'a0', status: 'PARTNER_FINANCIAL', source: 'MPDX', createdAt: '2020-01-01', primaryAddress: null, people: ['A B'], donationCount: 3, donationTotal: 120 },
    recordTwo: expect.objectContaining({ id: 'b0' }),
  });
});

test('person duplicates flatten emails and phones', async () => {
  const person = (id: string) => ({ id, contactId: 'c1', firstName: 'Jo', lastName: 'Lee', emailAddresses: { nodes: [{ email: 'j@x.org' }] }, phoneNumbers: { nodes: [{ number: '555' }] } });
  const c = fakeClient({ PersonDuplicatePairs: pagedPairs(1, 10, 'personDuplicates', person) });
  const r = await findPersonDuplicates(c, { accountListId: 'al' });
  expect(r.pairs[0].recordOne).toEqual({ id: 'a0', contactId: 'c1', name: 'Jo Lee', emails: ['j@x.org'], phones: ['555'] });
});

test('each data issue kind sends the filter MPDX tools use', async () => {
  expect(ISSUE_FILTERS.invalid_emails).toEqual({ op: 'IssuePeople', filter: { emailAddressValid: false, deceased: false, contactStatus: ['ACTIVE'] } });
  expect(ISSUE_FILTERS.invalid_phones).toEqual({ op: 'IssuePeople', filter: { phoneNumberValid: false, deceased: false, contactStatus: ['ACTIVE'] } });
  expect(ISSUE_FILTERS.mailing_addresses).toEqual({ op: 'IssueContacts', filter: { addressValid: false } });
  expect(ISSUE_FILTERS.commitment_info).toEqual({ op: 'IssueContacts', filter: { statusValid: false } });
  expect(ISSUE_FILTERS.send_newsletter).toEqual({ op: 'IssueContacts', filter: { newsletter: 'NO_VALUE', status: ['PARTNER_FINANCIAL', 'PARTNER_SPECIAL', 'PARTNER_PRAY'] } });

  const c = fakeClient({ IssuePeople: () => ({ people: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null } } }) });
  const r = await findDataIssues(c, { accountListId: 'al', kind: 'invalid_emails' });
  expect(c.calls[0].variables.peopleFilter).toEqual(ISSUE_FILTERS.invalid_emails.filter);
  expect(r).toEqual({ kind: 'invalid_emails', items: [], totalCount: 0, truncated: false });
});

test('contact issue lists flatten addresses and people', async () => {
  const c = fakeClient({ IssueContacts: () => ({ contacts: { nodes: [{ id: 'c1', addresses: { nodes: [{ id: 'a1' }] }, people: { nodes: [{ id: 'p1' }] } }], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } } }) });
  const r: any = await findDataIssues(c, { accountListId: 'al', kind: 'mailing_addresses' });
  expect(c.calls[0].variables.contactsFilter).toEqual({ addressValid: false });
  expect(r.items[0]).toEqual({ id: 'c1', addresses: [{ id: 'a1' }], people: [{ id: 'p1' }] });
});
