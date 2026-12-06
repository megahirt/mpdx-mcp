import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeContactsOp, mergePeopleOp } from '../../src/writes/ops/mergeOps.js';
import { WriteEngine } from '../../src/writes/engine.js';
import { changeLogPath } from '../../src/writes/changeLog.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const mk = (id: string, name: string, extra: any = {}) => ({
  id, name, status: 'PARTNER_FINANCIAL', source: 'MPDX', createdAt: '2020-01-01', updatedAt: 't0', tagList: ['a'], notes: 'hello',
  totalDonations: 500, primaryAddress: { street: '1 Main', city: 'Town' },
  people: { nodes: [{ id: `${id}p`, firstName: 'J', lastName: name, updatedAt: 't0', emailAddresses: { nodes: [{ id: 'e', email: `${id}@x.org`, primary: true }] }, phoneNumbers: { nodes: [] } }] },
  addresses: { nodes: [] }, contactDonorAccounts: { nodes: [{ donorAccount: { id: `d${id}`, accountNumber: '1', displayName: name } }] },
  donations: { totalCount: 4, nodes: [] }, ...extra,
});

function api(db: Record<string, any>) {
  return fakeClient({
    ContactDetail: (v) => { if (!db[v.contactId]) throw new Error(`Contact not found: ${v.contactId}`); return { contact: db[v.contactId] }; },
    'POST contacts/merges/bulk': (body) => body.data.map((d: any) => ({ data: { id: d.data.attributes.winner_id } })),
    MergePeoplePair: (v) => ({ mergePeople: { winner: { id: v.winnerId } } }),
  });
}

test('winnerId === loserId rejected at parse', () =>
  expect(() => mergeContactsOp.parse({ winnerId: 'a', loserId: 'a' })).toThrow(/different/));

test('contact merge preview shows both sides and the cannot-undo note', async () => {
  const c = api({ w: mk('w', 'Smith'), l: mk('l', 'Smyth') });
  const i = mergeContactsOp.parse({ winnerId: 'w', loserId: 'l' });
  const rows = mergeContactsOp.preview(i, await mergeContactsOp.snapshot(c, 'al', i));
  expect(rows).toContainEqual({ recordId: 'l', label: 'Merge "Smyth" into "Smith" (kept)', field: 'name', before: { mergedIn: 'Smyth' }, after: { kept: 'Smith' } });
  expect(rows).toContainEqual(expect.objectContaining({ field: 'donations', before: { mergedIn: { count: 4, total: 500 } }, after: { kept: { count: 4, total: 500 } } }));
  expect(rows).toContainEqual(expect.objectContaining({ field: 'emails', before: { mergedIn: ['l@x.org'] }, after: { kept: ['w@x.org'] } }));
  expect(rows.at(-1)).toEqual(expect.objectContaining({ field: 'note', after: 'MPDX decides how fields combine; this cannot be undone.' }));
});

test('contact merge applies via REST bulk endpoint with winner/loser ids', async () => {
  const c = api({ w: mk('w', 'Smith'), l: mk('l', 'Smyth') });
  const i = mergeContactsOp.parse({ winnerId: 'w', loserId: 'l' });
  await mergeContactsOp.apply(c, 'al', i, null);
  const call = c.calls.find((x) => x.kind === 'rest')!;
  expect(call).toMatchObject({ method: 'POST', path: 'contacts/merges/bulk' });
  expect(call.body).toEqual({ data: [{ data: { type: 'contacts', attributes: { winner_id: 'w', loser_id: 'l' } } }] });
});

test('contact merge fails if MPDX does not return the winner id', async () => {
  const c = fakeClient({ 'POST contacts/merges/bulk': () => [] });
  await expect(mergeContactsOp.apply(c, 'al', mergeContactsOp.parse({ winnerId: 'w', loserId: 'l' }), null)).rejects.toThrow(/did not confirm/);
});

test('loser deleted between preview and apply → whole batch refused', async () => {
  const db: any = { w: mk('w', 'Smith'), l: mk('l', 'Smyth'), w2: mk('w2', 'A'), l2: mk('l2', 'B') };
  const c = api(db);
  const eng = new WriteEngine({ client: c, ops: [mergeContactsOp] });
  const p = await eng.preview('al', [
    { kind: 'merge_contacts', input: { winnerId: 'w', loserId: 'l' } },
    { kind: 'merge_contacts', input: { winnerId: 'w2', loserId: 'l2' } },
  ]);
  delete db.l2;
  await expect(eng.apply(p.confirmationId)).rejects.toThrow(/l2/);
  expect(c.calls.some((x) => x.kind === 'rest')).toBe(false);
});

test("change log entry for a merge contains the loser's full snapshot", async () => {
  const c = api({ w: mk('w', 'Smith'), l: mk('l', 'Smyth') });
  const eng = new WriteEngine({ client: c, ops: [mergeContactsOp] });
  const p = await eng.preview('al', [{ kind: 'merge_contacts', input: { winnerId: 'w', loserId: 'l' } }]);
  await eng.apply(p.confirmationId);
  const entry = JSON.parse(readFileSync(changeLogPath(), 'utf8').trim());
  expect(entry.before.loser).toMatchObject({ id: 'l', name: 'Smyth', notes: 'hello', donorAccounts: [{ id: 'dl' }] });
  expect(entry.before.loser.people[0].emailAddresses[0].email).toBe('l@x.org');
});

test('person merge: both people must be on the contact; applies mergePeople with one loser', async () => {
  const contact = mk('c', 'Smith', { people: { nodes: [
    { id: 'p1', firstName: 'Jon', lastName: 'Smith', updatedAt: 't', emailAddresses: { nodes: [{ email: 'a@x' }] }, phoneNumbers: { nodes: [] } },
    { id: 'p2', firstName: 'John', lastName: 'Smith', updatedAt: 't', emailAddresses: { nodes: [{ email: 'b@x' }] }, phoneNumbers: { nodes: [] } },
  ] } });
  const c = api({ c: contact });
  const bad = mergePeopleOp.parse({ contactId: 'c', winnerId: 'p1', loserId: 'p9' });
  await expect(mergePeopleOp.snapshot(c, 'al', bad)).rejects.toThrow(/p9/);
  const i = mergePeopleOp.parse({ contactId: 'c', winnerId: 'p2', loserId: 'p1' });
  const rows = mergePeopleOp.preview(i, await mergePeopleOp.snapshot(c, 'al', i));
  expect(rows[0]).toEqual({ recordId: 'p1', label: 'Merge "Jon Smith" into "John Smith" (kept)', field: 'name', before: { mergedIn: 'Jon Smith' }, after: { kept: 'John Smith' } });
  await mergePeopleOp.apply(c, 'al', i, null);
  expect(c.calls.at(-1)!.variables).toEqual({ accountListId: 'al', winnerId: 'p2', loserIds: ['p1'] });
});

// ---- final review fixes ----
test('merge rows label sides explicitly, include all addresses and the duplicate reason', async () => {
  const w = mk('w', 'Smith', { addresses: { nodes: [{ id: 'a', street: '1 Main', city: 'Town' }, { id: 'b', street: '9 Elm', city: 'Ville' }] } });
  const c = api({ w, l: mk('l', 'Smyth') });
  const i = mergeContactsOp.parse({ winnerId: 'w', loserId: 'l', reason: 'Similar names' });
  const rows = mergeContactsOp.preview(i, await mergeContactsOp.snapshot(c, 'al', i));
  expect(rows[0]).toEqual({ recordId: 'l', label: 'Merge "Smyth" into "Smith" (kept)', field: 'duplicate reason', before: null, after: 'Similar names' });
  expect(rows).toContainEqual(expect.objectContaining({ field: 'name', before: { mergedIn: 'Smyth' }, after: { kept: 'Smith' } }));
  expect(rows).toContainEqual(expect.objectContaining({ field: 'addresses', after: { kept: ['1 Main, Town', '9 Elm, Ville'] } }));
});
