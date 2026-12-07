import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChange } from '../../src/writes/changeLog.js';
import { isManual, createdDonationIds, listDesignationAccounts, findDonationDuplicates } from '../../src/tools/donations.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const entry = (kind: any, status: any, response: any) =>
  ({ at: 't', kind, accountListId: 'al', recordIds: ['x'], input: {}, before: {}, after: [], response, status });

test('isManual: no remoteId is manual', () => expect(isManual({ id: 'd1', remoteId: null }, new Map())).toBe(true));
test('isManual: synced gift is not manual', () => expect(isManual({ id: 'd1', remoteId: '123:456' }, new Map())).toBe(false));
test('isManual: gift created by this server with that remoteId is manual', () =>
  expect(isManual({ id: 'd1', remoteId: '123:456' }, new Map([['d1', '123:456']]))).toBe(true));
test('isManual: gift created by this server that the sync later took over is not manual', () =>
  expect(isManual({ id: 'd1', remoteId: '5:5' }, new Map([['d1', null]]))).toBe(false));

test('createdDonationIds reads applied add_donation entries only', () => {
  appendChange(entry('add_donation', 'applied', { donation: { id: 'd1', remoteId: '7:7' } }));
  appendChange(entry('add_donation', 'failed', null));
  appendChange(entry('update_contact', 'applied', { donation: { id: 'd3' } }));
  expect([...createdDonationIds()]).toEqual([['d1', '7:7']]);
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

const g = (id: string, date: string, o: any = {}) => ({
  id, donationDate: date, remoteId: '1:1', paymentMethod: null, memo: null, motivation: null, appealAmount: null,
  amount: { amount: 50, currency: 'USD', convertedAmount: 50, convertedCurrency: 'USD' },
  designationAccount: { id: 'des1', name: 'Chris' }, appeal: null,
  donorAccount: { id: 'dn1', accountNumber: '1', displayName: 'S', contacts: { nodes: [{ id: 'c1', name: 'Smith' }] } },
  ...o,
});
const manual = { remoteId: null };
const dupes = async (list: any[]) => {
  const c = fakeClient({ Donations: (v) => ({ donations: { nodes: list, totalCount: list.length, pageInfo: { hasNextPage: false, endCursor: null } } }) });
  const r = await findDonationDuplicates(c, { accountListId: 'al', today: new Date('2026-12-07T12:00:00Z') });
  return { r, c };
};

test('pairs a manual and a synced gift 14 days apart on the same donor account', async () => {
  const { r, c } = await dupes([g('m1', '2026-11-01', manual), g('s1', '2026-11-15')]);
  expect(c.calls[0].variables.donationDate).toEqual({ min: '2024-12-07', max: '2026-12-07' });
  expect(r.pairs).toHaveLength(1);
  expect(r.pairs[0]).toMatchObject({ contactName: 'Smith', daysApart: 14, manual: { id: 'm1', amount: 50, currency: 'USD' }, synced: { id: 's1' } });
  expect(r.truncated).toBe(false);
});

test('ignores 15 days apart, different donor account, different amount or currency', async () => {
  const other = { donorAccount: { id: 'dn2', accountNumber: '2', displayName: 'T', contacts: { nodes: [] } } };
  const { r } = await dupes([
    g('m1', '2026-11-01', manual), g('s1', '2026-11-16'),
    g('s2', '2026-11-02', other),
    g('s3', '2026-11-03', { amount: { amount: 51, currency: 'USD', convertedAmount: 51, convertedCurrency: 'USD' } }),
    g('s4', '2026-11-04', { amount: { amount: 50, currency: 'CAD', convertedAmount: 37, convertedCurrency: 'USD' } }),
  ]);
  expect(r.pairs).toEqual([]);
});

test('never pairs two synced gifts or two manual gifts', async () => {
  const { r } = await dupes([g('s1', '2026-11-01'), g('s2', '2026-11-03'), g('m1', '2026-06-01', manual), g('m2', '2026-06-03', manual)]);
  expect(r.pairs).toEqual([]);
});

test('a manual gift pairs with only its nearest synced gift; pairs sorted newest first', async () => {
  const { r } = await dupes([g('m1', '2026-11-10', manual), g('s1', '2026-11-01'), g('s2', '2026-11-12'), g('m0', '2026-05-01', manual), g('s0', '2026-05-02')]);
  expect(r.pairs.map((p) => [p.manual.id, p.synced.id])).toEqual([['m1', 's2'], ['m0', 's0']]);
});

test('pairs a manual gift on a placeholder donor account with a synced gift on another donor account of the same contact', async () => {
  const placeholder = { remoteId: null, donorAccount: { id: 'dnM', accountNumber: 'MANUAL-Smith-7K2Q', displayName: 'S', contacts: { nodes: [{ id: 'c1', name: 'Smith' }] } } };
  const { r } = await dupes([g('m1', '2026-11-01', placeholder), g('s1', '2026-11-04')]);
  expect(r.pairs.map((p) => [p.manual.id, p.synced.id, p.daysApart])).toEqual([['m1', 's1', 3]]);
});
