import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarize, getDonations, givingSummary, type Donation } from '../../src/tools/giving.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const d = (o: Partial<Donation>): Donation => ({
  id: 'x', date: '2026-01-15', amount: 100, currency: 'USD', convertedAmount: 100, convertedCurrency: 'USD',
  contactId: 'c1', contactName: 'One', designationAccountId: 'da1', designationName: 'Main', appealId: null, appealName: null,
  donorAccountId: 'd1', remoteId: '1:1', paymentMethod: null, memo: null, motivation: null, appealAmount: null, ...o,
});

test('totals use convertedAmount not amount', () => {
  const [row] = summarize([d({ amount: 100, currency: 'CAD', convertedAmount: 73 })], 'contact');
  expect(row.total).toBe(73);
});

test('monthsGiven counts distinct calendar months, first/last gift and average', () => {
  const [row] = summarize([d({ date: '2026-01-01' }), d({ date: '2026-01-20' }), d({ date: '2026-03-05', convertedAmount: 50 })], 'contact');
  expect(row).toMatchObject({ key: 'c1', label: 'One', total: 250, count: 3, firstGift: '2026-01-01', lastGift: '2026-03-05', monthsGiven: 2 });
  expect(row.average).toBeCloseTo(83.33, 2);
});

test('groupBy month sorts by total desc and labels by YYYY-MM', () => {
  const rows = summarize([d({ date: '2026-01-01', convertedAmount: 10 }), d({ date: '2026-02-01', convertedAmount: 90 })], 'month');
  expect(rows.map((r) => r.key)).toEqual(['2026-02', '2026-01']);
});

test('money totals are rounded to cents', () => {
  const [row] = summarize([d({ convertedAmount: 0.1 }), d({ convertedAmount: 0.2 })], 'year');
  expect(row.total).toBe(0.3);
});

const donationsPage = (list: any[]) => () => ({ donations: { nodes: list, totalCount: list.length, pageInfo: { hasNextPage: false, endCursor: null } } });
const raw = (date: string, amt: number) => ({
  id: date, donationDate: date, amount: { amount: amt, currency: 'USD', convertedAmount: amt, convertedCurrency: 'USD' },
  designationAccount: { id: 'da1', name: 'Main' }, appeal: null, donorAccount: { id: 'd1', displayName: 'D', contacts: { nodes: [{ id: 'c1', name: 'One' }] } },
});

test('date range is inclusive of both ends and is sent to the API', async () => {
  const c = fakeClient({ Donations: donationsPage([raw('2026-01-01', 1), raw('2026-01-31', 2), raw('2026-02-01', 4)]) });
  const r = await getDonations(c, { accountListId: 'al', from: '2026-01-01', to: '2026-01-31' });
  expect(c.calls[0].variables.donationDate).toEqual({ min: '2026-01-01', max: '2026-01-31' });
  expect(r.donations.map((x) => x.date)).toEqual(['2026-01-01', '2026-01-31']);
  expect(r.total).toEqual({ amount: 3, currency: 'USD' });
});

test('designationAccountId filter is passed to the query', async () => {
  const c = fakeClient({ Donations: donationsPage([]) });
  await getDonations(c, { accountListId: 'al', from: '2026-01-01', to: '2026-12-31', designationAccountId: 'da9' });
  expect(c.calls[0].variables.designationAccountId).toEqual(['da9']);
});

test('contactId filter looks up donor accounts and filters by them', async () => {
  const c = fakeClient({
    ContactDonorAccountIds: () => ({ contact: { contactDonorAccounts: { nodes: [{ donorAccount: { id: 'd1' } }, { donorAccount: { id: 'd2' } }] } } }),
    Donations: donationsPage([]),
  });
  await getDonations(c, { accountListId: 'al', from: '2026-01-01', to: '2026-12-31', contactId: 'c1' });
  expect(c.calls[1].variables.donorAccountId).toEqual(['d1', 'd2']);
});

test('contact with no donor accounts → one zero row, total 0, no donations query', async () => {
  const c = fakeClient({ ContactDonorAccountIds: () => ({ contact: { contactDonorAccounts: { nodes: [] } } }) });
  const r = await givingSummary(c, { accountListId: 'al', from: '2026-01-01', to: '2026-12-31', groupBy: 'contact', contactId: 'c1' });
  expect(r.rows).toEqual([{ key: 'c1', label: null, total: 0, count: 0, firstGift: null, lastGift: null, average: 0, monthsGiven: 0 }]);
  expect(r.total).toEqual({ amount: 0, currency: null });
  expect(c.calls.map((x) => x.name)).toEqual(['ContactDonorAccountIds']);
});

test('get_donations returns donorAccountId, remoteId and memo', async () => {
  const c = fakeClient({ Donations: donationsPage([{ ...raw('2026-01-05', 10), remoteId: '12:34', memo: 'hi', paymentMethod: 'Check', motivation: null, appealAmount: { amount: 5, currency: 'USD' } }]) });
  const r = await getDonations(c, { accountListId: 'al', from: '2026-01-01', to: '2026-01-31' });
  expect(r.donations[0]).toMatchObject({ donorAccountId: 'd1', remoteId: '12:34', memo: 'hi', paymentMethod: 'Check', motivation: null, appealAmount: 5 });
});
