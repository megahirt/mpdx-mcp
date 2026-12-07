import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lapsedDonors, givingTrends } from '../../src/tools/reports.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const TODAY = new Date('2026-12-07T15:00:00Z');
let seq = 0;
const g = (contactId: string, date: string, amount = 100, o: any = {}) => ({
  id: `g${++seq}`, donationDate: date, remoteId: '1:1', paymentMethod: null, memo: null, motivation: null, appealAmount: null,
  amount: { amount, currency: 'USD', convertedAmount: amount, convertedCurrency: 'USD' },
  designationAccount: { id: 'des1', name: 'Chris' }, appeal: null,
  donorAccount: { id: `dn-${contactId}`, accountNumber: '1', displayName: contactId, contacts: { nodes: [{ id: contactId, name: `Name ${contactId}` }] } },
  ...o,
});
const monthly = (contactId: string, first: string, count: number, amount = 100) =>
  Array.from({ length: count }, (_, n) => {
    const d = new Date(`${first}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    return g(contactId, d.toISOString().slice(0, 10), amount);
  });
const info = (id: string, o: any = {}) => ({
  id, name: `Name ${id}`, status: 'PARTNER_FINANCIAL', pledgeAmount: 100, pledgeFrequency: 'MONTHLY', pledgeCurrency: 'USD', tagList: ['t'],
  primaryPerson: { primaryEmailAddress: { email: `${id}@x.org` }, primaryPhoneNumber: { number: '555' } }, ...o,
});

function api(gifts: any[], contacts: any[], opts: { truncate?: boolean } = {}) {
  return fakeClient({
    Donations: (v) => {
      const nodes = gifts.filter((x) => x.donationDate >= v.donationDate.min && x.donationDate <= v.donationDate.max);
      return { donations: { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: !!opts.truncate, endCursor: null } } };
    },
    ReportContacts: (v) => {
      const nodes = contacts.filter((c) => v.contactsFilter.ids.includes(c.id));
      return { contacts: { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null } } };
    },
  });
}

test('monthly giver silent 3 months is lapsed; silent 43 days is at risk; on time is neither', async () => {
  const c = api(
    [...monthly('c1', '2026-01-01', 9), ...monthly('c2', '2026-01-25', 10), ...monthly('c3', '2026-01-25', 11)],
    [info('c1'), info('c2'), info('c3')],
  );
  const r = await lapsedDonors(c, { accountListId: 'al', today: TODAY });
  expect(r.lapsed.map((x) => x.contactId)).toEqual(['c1']);
  expect(r.atRisk.map((x) => x.contactId)).toEqual(['c2']);
  expect(r.lapsed[0]).toMatchObject({
    name: 'Name c1', status: 'PARTNER_FINANCIAL', usualGapDays: 31, frequencySource: 'history', lastGiftDate: '2026-09-01', lastGiftAmount: 100,
    missed: 2, last12Months: 900, prior12Months: 0, pledgeAmount: 100, pledgeFrequency: 'MONTHLY', email: 'c1@x.org', phone: '555', tags: ['t'],
  });
  expect(r.lapsed[0].annualizedValueLost).toBeCloseTo(1178.23, 2);
  expect(r.currency).toBe('USD');
  expect(r.truncated).toBe(false);
  expect(c.calls[0].variables.donationDate).toEqual({ min: '2023-12-07', max: '2026-12-07' });
});

test('yearly giver last seen 353 days ago is not flagged', async () => {
  const c = api([g('c4', '2023-12-20'), g('c4', '2024-12-22'), g('c4', '2025-12-19')], [info('c4', { pledgeFrequency: 'ANNUAL' })]);
  const r = await lapsedDonors(c, { accountListId: 'al', today: TODAY });
  expect([...r.lapsed, ...r.atRisk]).toEqual([]);
});

test('one gift without pledge goes to oneTimeGivers, not lapsed', async () => {
  const c = api([g('c5', '2026-03-01', 250)], [info('c5', { pledgeAmount: null, pledgeFrequency: null })]);
  const r = await lapsedDonors(c, { accountListId: 'al', today: TODAY });
  expect(r.lapsed).toEqual([]);
  expect(r.oneTimeGivers).toEqual([{ contactId: 'c5', name: 'Name c5', status: 'PARTNER_FINANCIAL', giftDate: '2026-03-01', amount: 250, email: 'c5@x.org', phone: '555' }]);
});

test('one gift with a monthly pledge uses the pledge rhythm', async () => {
  const c = api([g('c8', '2026-03-01')], [info('c8')]);
  const r = await lapsedDonors(c, { accountListId: 'al', today: TODAY });
  expect(r.lapsed[0]).toMatchObject({ contactId: 'c8', frequencySource: 'pledge', usualGapDays: 30.44 });
});

test('NOT_INTERESTED contacts are excluded unless includeInactive', async () => {
  const gifts = monthly('c6', '2026-01-01', 5);
  const contacts = [info('c6', { status: 'NOT_INTERESTED' })];
  expect((await lapsedDonors(api(gifts, contacts), { accountListId: 'al', today: TODAY })).lapsed).toEqual([]);
  expect((await lapsedDonors(api(gifts, contacts), { accountListId: 'al', today: TODAY, includeInactive: true })).lapsed).toHaveLength(1);
});

test('lapsed list is sorted by annualized value lost', async () => {
  const c = api([...monthly('small', '2026-01-01', 6, 20), ...monthly('big', '2026-01-01', 6, 500)], [info('small'), info('big')]);
  const r = await lapsedDonors(c, { accountListId: 'al', today: TODAY });
  expect(r.lapsed.map((x) => x.contactId)).toEqual(['big', 'small']);
});

test('truncated donations are reported as truncated', async () => {
  const r = await lapsedDonors(api(monthly('c1', '2026-01-01', 3), [info('c1')], { truncate: true }), { accountListId: 'al', today: TODAY });
  expect(r.truncated).toBe(true);
});

test('two gifts a day apart do not make a lapsed donor', async () => {
  const c = api([g('c7', '2025-12-30', 500), g('c7', '2025-12-31', 500)], [info('c7', { pledgeAmount: null, pledgeFrequency: null })]);
  const r = await lapsedDonors(c, { accountListId: 'al', today: TODAY });
  expect(r.lapsed).toEqual([]);
  expect(r.oneTimeGivers).toEqual([expect.objectContaining({ contactId: 'c7', giftDate: '2025-12-31', amount: 1000 })]);
});

// ---------- giving_trends ----------
const trends = (gifts: any[], args: any, contacts: any[] = [], opts: any = {}) =>
  givingTrends(api(gifts, contacts, opts), { accountListId: 'al', today: TODAY, ...args });

test('monthly series includes empty months with zero totals and fetches 36 months of lookback', async () => {
  const c = api([g('c1', '2026-02-10', 50), g('c2', '2026-02-11', 25)], []);
  const r = await givingTrends(c, { accountListId: 'al', from: '2026-01-01', to: '2026-03-31', today: TODAY });
  expect(c.calls[0].variables.donationDate).toEqual({ min: '2023-01-01', max: '2026-03-31' });
  expect(r.series.map((p) => [p.period, p.total, p.count, p.donors])).toEqual([['2026-01', 0, 0, 0], ['2026-02', 75, 2, 2], ['2026-03', 0, 0, 0]]);
  expect(r.currency).toBe('USD');
  expect(r.notes.join(' ')).toMatch(/36 months/);
});

test('new donor counted in the month of their first gift; a returning recent donor is not new', async () => {
  const r = await trends([g('c1', '2026-03-05'), g('c3', '2025-12-01'), g('c3', '2026-03-01')], { from: '2026-01-01', to: '2026-03-31' });
  expect(r.series.map((p) => p.newDonors)).toEqual([0, 0, 1]);
});

test('lost donor counted in the month they became lapsed, one-time givers never', async () => {
  const gifts = [...monthly('c4', '2025-10-01', 4), g('c5', '2026-01-15')];
  const r = await trends(gifts, { from: '2026-01-01', to: '2026-06-30' }, [info('c4'), info('c5', { pledgeFrequency: null })]);
  expect(r.series.map((p) => p.lostDonors)).toEqual([0, 0, 1, 0, 0, 0]);
});

test('rolling12MonthAvg averages the 12 months ending with the period', async () => {
  const r = await trends([g('c1', '2025-07-01', 1200)], { from: '2026-06-01', to: '2026-07-31' });
  expect(r.series.map((p) => p.rolling12MonthAvg)).toEqual([100, 0]);
});

test('breakdown by designation fills byGroup', async () => {
  const r = await trends([g('c1', '2026-01-05', 30), g('c2', '2026-01-06', 20, { designationAccount: { id: 'des2', name: 'Project' } })], { from: '2026-01-01', to: '2026-01-31', breakdown: 'designation' });
  expect(r.series[0].byGroup).toEqual({ Chris: 30, Project: 20 });
});

test('year interval groups by year', async () => {
  const r = await trends([g('c1', '2025-03-01', 10), g('c1', '2026-03-01', 20)], { from: '2025-01-01', to: '2026-12-31', interval: 'year' });
  expect(r.series.map((p) => [p.period, p.total, p.rolling12MonthAvg])).toEqual([['2025', 10, 0.83], ['2026', 20, 1.67]]);
});

test('trends pass truncated through', async () => {
  expect((await trends([g('c1', '2026-01-05')], { from: '2026-01-01', to: '2026-01-31' }, [], { truncate: true })).truncated).toBe(true);
});
