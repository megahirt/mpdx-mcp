import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChange } from '../../src/writes/changeLog.js';
import { isManual, createdDonationIds, listDesignationAccounts } from '../../src/tools/donations.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const entry = (kind: any, status: any, response: any) =>
  ({ at: 't', kind, accountListId: 'al', recordIds: ['x'], input: {}, before: {}, after: [], response, status });

test('isManual: no remoteId is manual', () => expect(isManual({ id: 'd1', remoteId: null }, new Set())).toBe(true));
test('isManual: synced gift is not manual', () => expect(isManual({ id: 'd1', remoteId: '123:456' }, new Set())).toBe(false));
test('isManual: gift created by this server is manual even with a remoteId', () =>
  expect(isManual({ id: 'd1', remoteId: '123:456' }, new Set(['d1']))).toBe(true));

test('createdDonationIds reads applied add_donation entries only', () => {
  appendChange(entry('add_donation', 'applied', { donation: { id: 'd1' } }));
  appendChange(entry('add_donation', 'failed', null));
  appendChange(entry('update_contact', 'applied', { donation: { id: 'd3' } }));
  expect([...createdDonationIds()]).toEqual(['d1']);
});

test('list_designation_accounts returns currency and accounts', async () => {
  const c = fakeClient({
    AccountBasics: () => ({
      accountList: { currency: 'USD', designationAccounts: [{ id: 'da1', name: 'Chris', accountNumber: '123' }] },
      userOrganizationAccounts: [{ organization: { id: 'o1', name: 'Org' } }],
    }),
  });
  expect(await listDesignationAccounts(c, { accountListId: 'al' })).toEqual({
    currency: 'USD', designationAccounts: [{ id: 'da1', name: 'Chris', accountNumber: '123' }],
  });
});
