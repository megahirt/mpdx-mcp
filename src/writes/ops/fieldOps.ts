import { z } from 'zod';
import type { GqlClient } from '../../api/client.js';
import { op } from '../../graphql/ops.js';
import { fetchContactSnapshot, type ContactSnapshot } from '../../tools/contacts.js';
import { findContactDuplicates, findPersonDuplicates } from '../../tools/issues.js';
import type { PreviewRow, WriteOp } from '../types.js';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const nothing = () => { throw new Error('Nothing to change: every requested value already matches MPDX.'); };

/** Contact state for edits. Excludes donations, so a new gift does not make an approved edit look stale. */
async function contactState(c: GqlClient, accountListId: string, contactId: string) {
  const { recentDonations, donationCount, totalDonations, ...rest } = await fetchContactSnapshot(c, accountListId, contactId);
  return rest as Omit<ContactSnapshot, 'recentDonations' | 'donationCount' | 'totalDonations'>;
}

// ---------- update_contact ----------
const contactChanges = z.object({
  name: z.string().optional(),
  status: z.string().optional().describe('StatusEnum, e.g. PARTNER_FINANCIAL, ASK_IN_FUTURE, NOT_INTERESTED'),
  sendNewsletter: z.enum(['PHYSICAL', 'EMAIL', 'BOTH', 'NONE']).optional(),
  pledgeAmount: z.number().nullable().optional(),
  pledgeFrequency: z.string().nullable().optional().describe('PledgeFrequencyEnum, e.g. MONTHLY, ANNUAL'),
  pledgeCurrency: z.string().nullable().optional(),
  pledgeReceived: z.boolean().optional(),
  pledgeStartDate: z.string().nullable().optional(),
  likelyToGive: z.string().nullable().optional(),
  nextAsk: z.string().nullable().optional(),
  noAppeals: z.boolean().optional(),
  greeting: z.string().nullable().optional(),
  envelopeGreeting: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  statusValid: z.boolean().optional().describe('Set true to mark the commitment info as checked'),
  tagsAdd: z.array(z.string()).optional(),
  tagsRemove: z.array(z.string()).optional(),
}).strict();
const contactShape = { contactId: z.string(), changes: contactChanges };
type ContactEdit = { contactId: string; changes: z.infer<typeof contactChanges> };

function contactDiff(i: ContactEdit, snap: any): { field: string; before: unknown; after: unknown }[] {
  const { tagsAdd, tagsRemove, ...fields } = i.changes;
  const diff: { field: string; before: unknown; after: unknown }[] = Object.entries(fields)
    .filter(([k, v]) => v !== undefined && !same(snap[k], v))
    .map(([k, v]) => ({ field: k, before: snap[k] ?? null, after: v }));
  if (tagsAdd?.length || tagsRemove?.length) {
    const before: string[] = snap.tagList ?? [];
    const after = [...new Set([...before, ...(tagsAdd ?? [])])].filter((t) => !(tagsRemove ?? []).includes(t)).sort();
    if (!same([...before].sort(), after)) diff.push({ field: 'tagList', before, after });
  }
  return diff;
}

export const updateContactOp: WriteOp<ContactEdit> = {
  kind: 'update_contact', isMerge: false, shape: contactShape,
  description: 'Edit contact fields (status, newsletter, commitment/pledge, greetings, notes, tags add/remove, etc.).',
  parse: (input) => z.object(contactShape).parse(input),
  recordIds: (i) => [i.contactId],
  snapshot: (c, a, i) => contactState(c, a, i.contactId),
  preview(i, snap: any) {
    const diff = contactDiff(i, snap);
    if (!diff.length) nothing();
    return diff.map((d) => ({ recordId: i.contactId, label: snap.name, ...d }));
  },
  async apply(c, accountListId, i, snap) {
    const attributes: Record<string, unknown> = { id: i.contactId };
    for (const d of contactDiff(i, snap)) attributes[d.field] = d.after;
    return c.request(op('UpdateContactFields'), { accountListId, attributes }, 'UpdateContactFields');
  },
};

// ---------- update_person ----------
const subEdit = (valueKey: 'email' | 'number') =>
  z.object({
    id: z.string().optional().describe('Existing id; omit to add a new one'),
    [valueKey]: z.string().optional(),
    location: z.string().optional(),
    primary: z.boolean().optional(),
    historic: z.boolean().optional(),
    validValues: z.boolean().optional().describe('Set true to mark as checked/valid'),
    destroy: z.boolean().optional(),
  }).strict();
const personChanges = z.object({
  title: z.string().nullable().optional(),
  firstName: z.string().optional(),
  lastName: z.string().nullable().optional(),
  suffix: z.string().nullable().optional(),
  deceased: z.boolean().optional(),
  optoutEnewsletter: z.boolean().optional(),
  emails: z.array(subEdit('email')).optional(),
  phones: z.array(subEdit('number')).optional(),
}).strict();
const personShape = { contactId: z.string(), personId: z.string(), changes: personChanges };
type PersonEdit = { contactId: string; personId: string; changes: z.infer<typeof personChanges> };

async function personState(c: GqlClient, accountListId: string, i: PersonEdit) {
  const contact = await contactState(c, accountListId, i.contactId);
  const person = contact.people.find((p: any) => p.id === i.personId);
  if (!person) throw new Error(`Person ${i.personId} is not on contact ${i.contactId}.`);
  return person;
}

function subRows(kind: 'email' | 'phone', valueKey: 'email' | 'number', edits: any[] | undefined, existing: any[]) {
  const rows: { field: string; before: unknown; after: unknown }[] = [];
  for (const e of edits ?? []) {
    if (!e.id) {
      if (!e[valueKey]) throw new Error(`A new ${kind} needs ${valueKey}.`);
      const { id, destroy, ...after } = e;
      rows.push({ field: `new ${kind}`, before: null, after });
      continue;
    }
    const cur = existing.find((x) => x.id === e.id);
    if (!cur) throw new Error(`No ${kind} with id ${e.id} on this person.`);
    if (e.destroy) { rows.push({ field: `${kind} ${cur[valueKey]}`, before: cur[valueKey], after: null }); continue; }
    for (const [k, v] of Object.entries(e)) {
      if (k === 'id' || v === undefined || same(cur[k], v)) continue;
      rows.push({ field: `${kind} ${cur[valueKey]} ${k}`, before: cur[k] ?? null, after: v });
    }
  }
  return rows;
}

function personDiff(i: PersonEdit, person: any) {
  const { emails, phones, ...fields } = i.changes;
  return [
    ...Object.entries(fields).filter(([k, v]) => v !== undefined && !same(person[k], v)).map(([k, v]) => ({ field: k, before: person[k] ?? null, after: v })),
    ...subRows('email', 'email', emails, person.emailAddresses),
    ...subRows('phone', 'number', phones, person.phoneNumbers),
  ];
}

export const updatePersonOp: WriteOp<PersonEdit> = {
  kind: 'update_person', isMerge: false, shape: personShape,
  description: "Edit a person on a contact: names, deceased, newsletter opt-out, and their emails/phones (add without id; edit, set primary/historic/validValues, or destroy with id).",
  parse(input) {
    const i = z.object(personShape).parse(input);
    for (const e of [...(i.changes.emails ?? []), ...(i.changes.phones ?? [])]) {
      if (!e.id && e.destroy) throw new Error('destroy needs the id of an existing email or phone.');
    }
    return i;
  },
  recordIds: (i) => [i.personId],
  snapshot: (c, a, i) => personState(c, a, i),
  preview(i, person: any) {
    const diff = personDiff(i, person);
    if (!diff.length) nothing();
    const label = [person.firstName, person.lastName].filter(Boolean).join(' ');
    return diff.map((d) => ({ recordId: i.personId, label, ...d }));
  },
  async apply(c, accountListId, i, person: any) {
    const { emails, phones, ...fields } = i.changes;
    const attributes: Record<string, unknown> = { id: i.personId };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && !same(person[k], v)) attributes[k] = v;
    if (emails?.length) attributes.emailAddresses = emails;
    if (phones?.length) attributes.phoneNumbers = phones;
    return c.request(op('UpdatePersonFields'), { accountListId, attributes }, 'UpdatePersonFields');
  },
};

// ---------- update_address ----------
const addressChanges = z.object({
  street: z.string().optional(), city: z.string().optional(), state: z.string().optional(),
  postalCode: z.string().optional(), country: z.string().optional(), location: z.string().optional(),
  primaryMailingAddress: z.boolean().optional(), historic: z.boolean().optional(),
  validValues: z.boolean().optional().describe('Set true to mark as checked/valid'),
  destroy: z.boolean().optional(),
}).strict();
const addressShape = { contactId: z.string(), addressId: z.string().optional().describe('Omit to add a new address'), changes: addressChanges };
type AddressEdit = { contactId: string; addressId?: string; changes: z.infer<typeof addressChanges> };

export const updateAddressOp: WriteOp<AddressEdit> = {
  kind: 'update_address', isMerge: false, shape: addressShape,
  description: 'Add, edit, set primary/historic, mark valid, or delete (destroy) a contact mailing address.',
  parse(input) {
    const i = z.object(addressShape).parse(input);
    if (!i.addressId) {
      if (i.changes.destroy) throw new Error('destroy needs addressId.');
      if (!i.changes.street) throw new Error('A new address needs street.');
      const unsupported = (['primaryMailingAddress', 'validValues'] as const).filter((k) => i.changes[k] !== undefined);
      if (unsupported.length) {
        throw new Error(`MPDX cannot set ${unsupported.join(' or ')} when creating an address. Create it first, then make a follow-up edit with its addressId.`);
      }
    }
    if (i.changes.destroy === false) delete i.changes.destroy;
    return i;
  },
  recordIds: (i) => [i.addressId ?? i.contactId],
  async snapshot(c, a, i) {
    const contact = await contactState(c, a, i.contactId);
    if (i.addressId && !contact.addresses.some((x: any) => x.id === i.addressId)) {
      throw new Error(`Address ${i.addressId} is not on contact ${i.contactId}.`);
    }
    return { name: contact.name, addresses: contact.addresses };
  },
  preview(i, snap: any): PreviewRow[] {
    const base = { recordId: i.addressId ?? i.contactId, label: snap.name };
    if (!i.addressId) return [{ ...base, field: 'new address', before: null, after: i.changes }];
    const cur = snap.addresses.find((x: any) => x.id === i.addressId);
    if (i.changes.destroy) return [{ ...base, field: 'address', before: cur, after: null }];
    const diff = Object.entries(i.changes).filter(([k, v]) => v !== undefined && !same(cur[k], v));
    if (!diff.length) nothing();
    return diff.map(([k, v]) => ({ ...base, field: k, before: cur[k] ?? null, after: v }));
  },
  async apply(c, accountListId, i) {
    if (!i.addressId) {
      const { destroy, primaryMailingAddress, validValues, ...attrs } = i.changes;
      return c.request(op('CreateAddressFields'), { accountListId, attributes: { ...attrs, contactId: i.contactId } }, 'CreateAddressFields');
    }
    if (i.changes.destroy) return c.request(op('DeleteAddressRecord'), { accountListId, id: i.addressId }, 'DeleteAddressRecord');
    return c.request(op('UpdateAddressFields'), { accountListId, attributes: { id: i.addressId, ...i.changes } }, 'UpdateAddressFields');
  },
};

// ---------- mark_not_duplicate ----------
const dupShape = { type: z.enum(['contact', 'person']), duplicateId: z.string().describe('duplicateId from find_contact_duplicates / find_person_duplicates') };
type DupEdit = { type: 'contact' | 'person'; duplicateId: string };

export const markNotDuplicateOp: WriteOp<DupEdit> = {
  kind: 'mark_not_duplicate', isMerge: false, shape: dupShape,
  description: 'Tell MPDX a detected duplicate pair is not a duplicate, so it stops suggesting it.',
  parse: (input) => z.object(dupShape).parse(input),
  recordIds: (i) => [i.duplicateId],
  async snapshot(c, a, i) {
    const list = i.type === 'contact' ? await findContactDuplicates(c, { accountListId: a }) : await findPersonDuplicates(c, { accountListId: a });
    const pair = list.pairs.find((p) => p.duplicateId === i.duplicateId);
    if (!pair) throw new Error(`Duplicate pair ${i.duplicateId} is no longer listed by MPDX.`);
    return { reason: pair.reason, one: pair.recordOne.name, two: pair.recordTwo.name };
  },
  preview: (i, s: any) => [{ recordId: i.duplicateId, label: `"${s.one}" and "${s.two}" (${s.reason})`, field: 'not a duplicate', before: false, after: true }],
  apply: (c, _a, i) => c.request(op('IgnoreDuplicate'), { id: i.duplicateId, type: i.type === 'contact' ? 'Contact' : 'Person' }, 'IgnoreDuplicate'),
};

export const fieldOps = [updateContactOp, updatePersonOp, updateAddressOp, markNotDuplicateOp];
