import { z } from 'zod';
import { ApiError } from '../../api/client.js';
import { op } from '../../graphql/ops.js';
import { fetchContactSnapshot } from '../../tools/contacts.js';
import type { PreviewRow, WriteOp } from '../types.js';

export const MERGE_NOTE = 'MPDX decides how fields combine; this cannot be undone.';
const fullName = (p: any) => [p.firstName, p.lastName].filter(Boolean).join(' ');
const addr = (a: any) => (a ? [a.street, a.city, a.state, a.postalCode].filter(Boolean).join(', ') : null);

/** Side-by-side rows: `before` holds the merged-in record's value, `after` the kept record's. Not the merge result. */
function pairRows(loserId: string, label: string, reason: string | undefined, fields: [string, unknown, unknown][]): PreviewRow[] {
  return [
    ...(reason ? [{ recordId: loserId, label, field: 'duplicate reason', before: null, after: reason }] : []),
    ...fields.map(([field, mergedIn, kept]) => ({ recordId: loserId, label, field, before: { mergedIn }, after: { kept } })),
    { recordId: loserId, label, field: 'note', before: null, after: MERGE_NOTE },
  ];
}
const reasonField = z.string().optional().describe('The duplicate reason from find_*_duplicates, shown in the preview');
const differ = (v: { winnerId: string; loserId: string }) => v.winnerId !== v.loserId;
const sameMsg = { message: 'winnerId and loserId must be different records' };

// ---------- merge_contacts ----------
const contactShape = {
  winnerId: z.string().describe('Contact to keep'),
  loserId: z.string().describe('Contact merged into the winner and removed'),
  reason: reasonField,
};
type ContactPair = { winnerId: string; loserId: string; reason?: string };

const contactSide = (c: any): [string, unknown][] => [
  ['name', c.name],
  ['status', c.status],
  ['people', c.people.map(fullName)],
  ['primary address', addr(c.primaryAddress)],
  ['addresses', c.addresses.map(addr)],
  ['emails', c.people.flatMap((p: any) => p.emailAddresses.map((e: any) => e.email))],
  ['phones', c.people.flatMap((p: any) => p.phoneNumbers.map((n: any) => n.number))],
  ['donor accounts', c.donorAccounts.map((d: any) => d.accountNumber ?? d.id)],
  ['donations', { count: c.donationCount, total: c.totalDonations ?? 0 }],
  ['tags', c.tagList],
  ['notes length', (c.notes ?? '').length],
  ['source', c.source],
  ['created', c.createdAt],
];

export const mergeContactsOp: WriteOp<ContactPair> = {
  kind: 'merge_contacts', isMerge: true, shape: contactShape,
  description: 'Merge one contact (loserId) into another (winnerId, kept). Cannot be undone. The preview shows both records side by side.',
  parse: (input) => z.object(contactShape).refine(differ, sameMsg).parse(input),
  recordIds: (i) => [i.winnerId, i.loserId],
  async snapshot(c, a, i) {
    return { winner: await fetchContactSnapshot(c, a, i.winnerId), loser: await fetchContactSnapshot(c, a, i.loserId) };
  },
  preview(i, snap: any) {
    const w = contactSide(snap.winner);
    const l = contactSide(snap.loser);
    return pairRows(i.loserId, `Merge "${snap.loser.name}" into "${snap.winner.name}" (kept)`, i.reason, w.map(([f, kept], n) => [f, l[n][1], kept]));
  },
  async apply(c, _a, i) {
    // Not in MPDX GraphQL; mpdx-react's server calls this REST endpoint.
    const res = await c.rest('POST', 'contacts/merges/bulk', {
      data: [{ data: { type: 'contacts', attributes: { winner_id: i.winnerId, loser_id: i.loserId } } }],
    });
    const ids = Array.isArray(res) ? res.map((r: any) => r?.data?.id) : [];
    if (!ids.includes(i.winnerId)) throw new ApiError(`MPDX did not confirm merging ${i.loserId} into ${i.winnerId}. Check both contacts in MPDX.`);
    return res;
  },
};

// ---------- merge_people ----------
const personShape = {
  contactId: z.string().describe('Contact both people belong to'),
  winnerId: z.string().describe('Person to keep'),
  loserId: z.string().describe('Person merged into the winner and removed'),
  reason: reasonField,
};
type PersonPair = { contactId: string; winnerId: string; loserId: string; reason?: string };

const personSide = (p: any): [string, unknown][] => [
  ['name', fullName(p)],
  ['emails', p.emailAddresses.map((e: any) => e.email)],
  ['phones', p.phoneNumbers.map((n: any) => n.number)],
  ['deceased', p.deceased ?? false],
];

export const mergePeopleOp: WriteOp<PersonPair> = {
  kind: 'merge_people', isMerge: true, shape: personShape,
  description: 'Merge one person (loserId) into another (winnerId, kept) on the same contact. Cannot be undone.',
  parse: (input) => z.object(personShape).refine(differ, sameMsg).parse(input),
  recordIds: (i) => [i.winnerId, i.loserId],
  async snapshot(c, a, i) {
    const contact = await fetchContactSnapshot(c, a, i.contactId);
    const find = (id: string) => {
      const p = contact.people.find((x: any) => x.id === id);
      if (!p) throw new Error(`Person ${id} is not on contact ${i.contactId}.`);
      return p;
    };
    return { winner: find(i.winnerId), loser: find(i.loserId) };
  },
  preview(i, snap: any) {
    const w = personSide(snap.winner);
    const l = personSide(snap.loser);
    return pairRows(i.loserId, `Merge "${fullName(snap.loser)}" into "${fullName(snap.winner)}" (kept)`, i.reason, w.map(([f, kept], n) => [f, l[n][1], kept]));
  },
  async apply(c, accountListId, i) {
    const d = await c.request(op('MergePeoplePair'), { accountListId, winnerId: i.winnerId, loserIds: [i.loserId] }, 'MergePeoplePair');
    if (d?.mergePeople?.winner?.id !== i.winnerId) throw new ApiError(`MPDX did not confirm merging person ${i.loserId} into ${i.winnerId}.`);
    return d;
  },
};

export const mergeOps = [mergeContactsOp, mergePeopleOp];
