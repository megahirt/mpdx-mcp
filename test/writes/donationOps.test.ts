import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addDonationOp, updateDonationOp, deleteDonationOp, placeholderAccountNumber } from '../../src/writes/ops/donationOps.js';
import { WriteEngine } from '../../src/writes/engine.js';
import { appendChange } from '../../src/writes/changeLog.js';
import { fakeClient } from '../helpers/fakeClient.js';

let donorAccounts: any[];
let designations: any[];
let orgs: any[];
let existing: any[];
let failCreate: boolean;

beforeEach(() => {
  process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-'));
  donorAccounts = [{ id: 'dn1', accountNumber: '1234', displayName: 'Smith' }];
  designations = [{ id: 'des1', name: 'Chris', accountNumber: '999' }];
  orgs = [{ id: 'org1', name: 'Org' }];
  existing = [];
  failCreate = false;
});

const gift = (id: string, date: string, amount: number, o: any = {}) => ({
  id, donationDate: date, remoteId: '1:2', paymentMethod: null, memo: null, motivation: null, appealAmount: null,
  amount: { amount, currency: 'USD', convertedAmount: amount, convertedCurrency: 'USD' },
  designationAccount: { id: 'des1', name: 'Chris' }, appeal: null,
  donorAccount: { id: 'dn1', accountNumber: '1234', displayName: 'Smith', contacts: { nodes: [{ id: 'c1', name: 'Smith, John and Jane' }] } },
  ...o,
});

let n = 0;
const api = () => fakeClient({
  AccountBasics: () => ({ accountList: { currency: 'USD', designationAccounts: designations }, userOrganizationAccounts: orgs.map((o) => ({ organization: o })) }),
  DonationTarget: () => ({ contact: { id: 'c1', name: 'Smith, John and Jane', contactDonorAccounts: { nodes: donorAccounts.map((d) => ({ donorAccount: d })) } } }),
  Donations: (v) => ({ donations: { nodes: existing.filter((g) => g.donationDate >= v.donationDate.min && g.donationDate <= v.donationDate.max), totalCount: existing.length, pageInfo: { hasNextPage: false, endCursor: null } } }),
  AttachDonorAccount: (v) => { donorAccounts.push({ id: 'dnNew', accountNumber: v.attributes.donorAccount.accountNumber, displayName: v.attributes.donorAccount.name }); return { updateContact: { contact: { id: 'c1' } } }; },
  CreateDonationRecord: (v) => { if (failCreate) throw new Error('MPDX said no'); return { createDonation: { donation: { id: `g${++n}`, remoteId: null, donationDate: v.attributes.donationDate } } }; },
});

async function preview(input: any, c = api()) {
  return new WriteEngine({ client: c, ops: [addDonationOp], log: () => {} }).preview('al', [{ kind: 'add_donation', input }]);
}
const field = (rows: any[], f: string) => rows.filter((r) => r.field === f).map((r) => r.after);

test('placeholderAccountNumber uses the last name and suffix', () => {
  expect(placeholderAccountNumber('Smith, John and Jane', '7K2Q')).toBe('MANUAL-Smith-7K2Q');
  expect(placeholderAccountNumber("O'Neil-Ray, Pat", 'AB12')).toBe('MANUAL-ONeilRay-AB12');
  expect(placeholderAccountNumber('Grace Church', 'AB12')).toBe('MANUAL-Church-AB12');
});

test('defaults designation, currency and the only donor account', async () => {
  const r = await preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' });
  expect(field(r.rows, 'designation')).toEqual(['Chris']);
  expect(field(r.rows, 'amount')).toEqual(['50 USD']);
  expect(field(r.rows, 'donorAccount')).toEqual(['1234']);
  expect(field(r.rows, 'warning')).toEqual([]);
  expect(r.rows[0].label).toBe('Smith, John and Jane');
});

test('several designation accounts without designationAccountId is refused', async () => {
  designations.push({ id: 'des2', name: 'Other', accountNumber: '888' });
  await expect(preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' })).rejects.toThrow(/designationAccountId/);
});

test('several donor accounts without donorAccountId is refused', async () => {
  donorAccounts.push({ id: 'dn2', accountNumber: '5678', displayName: 'Smith 2' });
  await expect(preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' })).rejects.toThrow(/donorAccountId/);
});

test('warns about an existing gift exactly 14 days away with the same amount', async () => {
  existing = [gift('x1', '2026-11-15', 50)];
  const r = await preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' });
  expect(field(r.rows, 'warning')).toEqual([expect.stringMatching(/double entry.*synced.*50 USD.*2026-11-15/i)]);
});

test('no warning for a gift 15 days away or in a different currency', async () => {
  existing = [gift('x1', '2026-11-16', 50), gift('x2', '2026-11-02', 50, { amount: { amount: 50, currency: 'CAD', convertedAmount: 37, convertedCurrency: 'USD' } })];
  const r = await preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' });
  expect(field(r.rows, 'warning')).toEqual([]);
});

test('contact without a donor account: preview says a MANUAL- account will be created', async () => {
  donorAccounts = [];
  const r = await preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' });
  expect(field(r.rows, 'donorAccount')).toEqual([expect.stringMatching(/^new: MANUAL-Smith-[A-Z0-9]{4} /)]);
  expect(field(r.rows, 'note')).toEqual([expect.stringMatching(/find_donation_duplicates/)]);
});

test('no donor account and several organizations without organizationId is refused', async () => {
  donorAccounts = [];
  orgs.push({ id: 'org2', name: 'Org 2' });
  await expect(preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01' })).rejects.toThrow(/organizationId/);
});

test('batch of three gifts for a contact without a donor account creates exactly one donor account', async () => {
  donorAccounts = [];
  const c = api();
  const engine = new WriteEngine({ client: c, ops: [addDonationOp], log: () => {} });
  const items = ['2026-09-01', '2026-10-01', '2026-11-01'].map((d) => ({ kind: 'add_donation' as const, input: { contactId: 'c1', amount: 50, donationDate: d } }));
  const p = await engine.preview('al', items);
  expect(field(p.rows, 'donorAccount')).toEqual([expect.stringMatching(/^new: MANUAL-/), 'the new donor account above', 'the new donor account above']);
  const r = await engine.apply(p.confirmationId);
  expect(r.applied).toHaveLength(3);
  expect(c.calls.filter((x) => x.name === 'AttachDonorAccount')).toHaveLength(1);
  const creates = c.calls.filter((x) => x.name === 'CreateDonationRecord');
  expect(creates.map((x) => x.variables.attributes.donorAccountId)).toEqual(['dnNew', 'dnNew', 'dnNew']);
  expect(creates[0].variables.attributes).toMatchObject({ amount: 50, currency: 'USD', designationAccountId: 'des1', donationDate: '2026-09-01' });
});

test('batch warns about two gifts of the same amount 10 days apart for one contact', async () => {
  const engine = new WriteEngine({ client: api(), ops: [addDonationOp], log: () => {} });
  const p = await engine.preview('al', [
    { kind: 'add_donation', input: { contactId: 'c1', amount: 50, donationDate: '2026-11-01' } },
    { kind: 'add_donation', input: { contactId: 'c1', amount: 50, donationDate: '2026-11-11' } },
  ]);
  expect(field(p.rows, 'warning')).toHaveLength(2);
  expect(field(p.rows, 'warning')[0]).toMatch(/this batch/i);
});

test('gift creation failing after donor account creation says the account was created', async () => {
  donorAccounts = [];
  failCreate = true;
  const engine = new WriteEngine({ client: api(), ops: [addDonationOp], log: () => {} });
  const p = await engine.preview('al', [{ kind: 'add_donation', input: { contactId: 'c1', amount: 50, donationDate: '2026-11-01' } }]);
  const r = await engine.apply(p.confirmationId);
  expect(r.failed?.error).toMatch(/MANUAL-Smith-[A-Z0-9]{4} was created and attached.*gift was not added: MPDX said no/);
});

test('apply returns the created donation id for the change log', async () => {
  const entries: any[] = [];
  const engine = new WriteEngine({ client: api(), ops: [addDonationOp], log: (e) => entries.push(e) });
  const p = await engine.preview('al', [{ kind: 'add_donation', input: { contactId: 'c1', amount: 50, donationDate: '2026-11-01', memo: 'cash at church' } }]);
  expect(field(p.rows, 'memo')).toEqual(['cash at church']);
  await engine.apply(p.confirmationId);
  expect(entries[0].response.donation.id).toMatch(/^g/);
});

// ---------- update_donation / delete_donation ----------
const gifts: Record<string, any> = {
  synced: gift('synced', '2026-10-01', 50),
  manual: gift('manual', '2026-10-05', 25, { remoteId: null, memo: 'old' }),
  d9: gift('d9', '2026-10-09', 30, { remoteId: '9:9' }),
};
const gapi = () => fakeClient({
  DonationById: (v) => { if (!gifts[v.id]) throw new Error('Gift not found'); return { donation: gifts[v.id] }; },
  UpdateDonationRecord: (v) => ({ updateDonation: { donation: { id: v.attributes.id } } }),
  DeleteDonationRecord: (v) => ({ deleteDonation: { id: v.id } }),
});
async function run(op: any, input: any) {
  const c = gapi();
  const engine = new WriteEngine({ client: c, ops: [op], log: () => {} });
  const p = await engine.preview('al', [{ kind: op.kind, input }]);
  return { c, p, apply: () => engine.apply(p.confirmationId) };
}

test('update_donation on a synced gift allows memo', async () => {
  const { p, c, apply } = await run(updateDonationOp, { donationId: 'synced', changes: { memo: 'thanks' } });
  expect(p.rows).toEqual([{ recordId: 'synced', label: 'Smith, John and Jane, 2026-10-01', field: 'memo', before: null, after: 'thanks' }]);
  await apply();
  expect(c.calls.at(-1)!.variables.attributes).toEqual({ id: 'synced', memo: 'thanks' });
});

test('update_donation on a synced gift refuses amount', async () => {
  await expect(run(updateDonationOp, { donationId: 'synced', changes: { amount: 60 } })).rejects.toThrow(/came through the sync/);
});

test('update_donation on a manual gift allows amount and date', async () => {
  const { p } = await run(updateDonationOp, { donationId: 'manual', changes: { amount: 30, donationDate: '2026-10-06' } });
  expect(p.rows.map((r: any) => [r.field, r.before, r.after])).toEqual([['amount', 25, 30], ['donationDate', '2026-10-05', '2026-10-06']]);
});

test('update_donation with nothing to change is refused', async () => {
  await expect(run(updateDonationOp, { donationId: 'manual', changes: { memo: 'old' } })).rejects.toThrow(/Nothing to change/);
});

test('delete_donation refuses a synced gift', async () => {
  await expect(run(deleteDonationOp, { donationId: 'synced' })).rejects.toThrow(/cannot be deleted/);
});

test('delete_donation previews a manual gift and applies DeleteDonationRecord', async () => {
  const { p, c, apply } = await run(deleteDonationOp, { donationId: 'manual' });
  expect(p.rows.find((r: any) => r.field === 'amount')).toMatchObject({ before: '25 USD', after: '(deleted)' });
  await apply();
  expect(c.calls.at(-1)).toMatchObject({ name: 'DeleteDonationRecord', variables: { accountListId: 'al', id: 'manual' } });
});

test('a gift this server created counts as manual even with a remoteId', async () => {
  appendChange({ at: 't', kind: 'add_donation', accountListId: 'al', recordIds: ['x'], input: {}, before: {}, after: [], response: { donation: { id: 'd9', remoteId: '9:9' } }, status: 'applied' });
  const { p } = await run(deleteDonationOp, { donationId: 'd9' });
  expect(p.rows.length).toBeGreaterThan(0);
});

test('a gift this server created that the sync later took over cannot be deleted', async () => {
  appendChange({ at: 't', kind: 'add_donation', accountListId: 'al', recordIds: ['x'], input: {}, before: {}, after: [], response: { donation: { id: 'd9', remoteId: null } }, status: 'applied' });
  await expect(run(deleteDonationOp, { donationId: 'd9' })).rejects.toThrow(/cannot be deleted/);
});

test('currency is matched case-insensitively for the double-entry warning', async () => {
  existing = [gift('x1', '2026-11-05', 50)];
  const r = await preview({ contactId: 'c1', amount: 50, donationDate: '2026-11-01', currency: 'usd' });
  expect(field(r.rows, 'amount')).toEqual(['50 USD']);
  expect(field(r.rows, 'warning')).toHaveLength(1);
});
