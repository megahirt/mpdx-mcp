import { z } from 'zod';
import { ApiError, type GqlClient } from '../../api/client.js';
import { op } from '../../graphql/ops.js';
import { fetchContactSnapshot, searchContacts, type ContactSnapshot } from '../../tools/contacts.js';
import type { PreviewRow, WriteOp } from '../types.js';

const DELETED = '(deleted)';
const day = (max: number) => z.number().int().min(1).max(max).optional();
const newPersonShape = {
  firstName: z.string().min(1),
  lastName: z.string().optional(),
  title: z.string().optional(),
  suffix: z.string().optional(),
  birthdayDay: day(31), birthdayMonth: day(12), birthdayYear: z.number().int().optional(),
  anniversaryDay: day(31), anniversaryMonth: day(12), anniversaryYear: z.number().int().optional(),
  emails: z.array(z.object({ email: z.string(), location: z.string().optional(), primary: z.boolean().optional() }).strict()).optional(),
  phones: z.array(z.object({ number: z.string(), location: z.string().optional(), primary: z.boolean().optional() }).strict()).optional(),
};
const newPerson = z.object(newPersonShape).strict();
type NewPerson = z.infer<typeof newPerson>;

const fullName = (p: { firstName?: string | null; lastName?: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');
function personSummary(p: NewPerson): string {
  const contacts = [...(p.emails ?? []).map((e) => e.email), ...(p.phones ?? []).map((x) => x.number)];
  return contacts.length ? `${fullName(p)} (${contacts.join(', ')})` : fullName(p);
}
function personAttributes(contactId: string, p: NewPerson) {
  const { emails, phones, ...rest } = p;
  return {
    contactId, ...rest,
    ...(emails?.length ? { emailAddresses: emails } : {}),
    ...(phones?.length ? { phoneNumbers: phones } : {}),
  };
}
const createPerson = (c: GqlClient, accountListId: string, contactId: string, p: NewPerson) =>
  c.request(op('CreatePersonRecord'), { accountListId, attributes: personAttributes(contactId, p) }, 'CreatePersonRecord');

// ---------- create_contact ----------
const address = z.object({
  street: z.string().min(1), city: z.string().optional(), state: z.string().optional(),
  postalCode: z.string().optional(), country: z.string().optional(), location: z.string().optional(),
}).strict();
const createShape = {
  name: z.string().min(1).describe("MPDX style: 'Last, First and Spouse'"),
  status: z.string().optional().describe('StatusEnum, e.g. PARTNER_FINANCIAL'),
  sendNewsletter: z.enum(['PHYSICAL', 'EMAIL', 'BOTH', 'NONE']).optional(),
  pledgeAmount: z.number().optional(),
  pledgeFrequency: z.string().optional().describe('PledgeFrequencyEnum, e.g. MONTHLY, ANNUAL'),
  pledgeCurrency: z.string().optional(),
  pledgeStartDate: z.string().optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().optional(),
  greeting: z.string().optional(),
  envelopeGreeting: z.string().optional(),
  people: z.array(newPerson).optional(),
  address: address.optional(),
};
const createSchema = z.object(createShape).strict();
type CreateContact = z.infer<typeof createSchema>;
const addressText = (a: z.infer<typeof address>) => [a.street, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(', ');

async function matchesFor(c: GqlClient, accountListId: string, terms: string[]) {
  const found = new Map<string, string>();
  for (const t of [...new Set(terms.filter(Boolean))]) {
    const r = await searchContacts(c, { accountListId, nameLike: t, limit: 20 });
    for (const x of r.contacts) found.set(x.id, x.name);
  }
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id));
}

export const createContactOp: WriteOp<CreateContact> = {
  kind: 'create_contact', isMerge: false, shape: createShape,
  description:
    "Create a new contact (MPDX name style 'Last, First and Spouse') with its people and an optional address. The preview warns about existing contacts with a matching name, email or phone. To enter a new partner's first gift, create the contact first (one approval), then use add_donation (second approval).",
  parse: (input) => createSchema.parse(input),
  recordIds: (i) => [`new-contact:${i.name.trim().toLowerCase()}`],
  async snapshot(c, accountListId, i) {
    const people = i.people ?? [];
    const family = i.name.includes(',') ? i.name.split(',')[0].trim() : '';
    return {
      matches: await matchesFor(c, accountListId, [
        i.name, family,
        ...people.flatMap((p) => [fullName(p), ...(p.emails ?? []).map((e) => e.email), ...(p.phones ?? []).map((x) => x.number)]),
      ]),
    };
  },
  preview(i, snap: any) {
    const recordId = createContactOp.recordIds(i)[0];
    const rows: PreviewRow[] = [];
    const row = (field: string, after: unknown) => rows.push({ recordId, label: i.name, field, before: null, after });
    const { people, address: addr, tags, ...fields } = i;
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) row(k, v);
    if (tags?.length) row('tags', tags.join(', '));
    for (const p of people ?? []) row('person', personSummary(p));
    if (addr) row('address', addressText(addr));
    for (const m of snap.matches) row('warning', `Possible duplicate: existing contact ${m.name} (${m.id})`);
    return rows;
  },
  async apply(c, accountListId, i) {
    const { people, address: addr, tags, ...fields } = i;
    const attributes = { ...fields, ...(tags?.length ? { tagList: tags } : {}) };
    const d = await c.request(op('CreateContactRecord'), { accountListId, attributes }, 'CreateContactRecord');
    const contactId: string = d.createContact.contact.id;
    const done = [`contact ${contactId}`];
    const personIds: string[] = [];
    let step = '';
    try {
      for (const p of people ?? []) {
        step = `person ${fullName(p)}`;
        const r = await createPerson(c, accountListId, contactId, p);
        personIds.push(r.createPerson.person.id);
        done.push(`person ${fullName(p)} (${r.createPerson.person.id})`);
      }
      let addressId: string | null = null;
      if (addr) {
        step = 'address';
        const r = await c.request(op('CreateAddressFields'), { accountListId, attributes: { ...addr, contactId } }, 'CreateAddressFields');
        addressId = r.createAddress.address.id;
      }
      return { contactId, personIds, addressId };
    } catch (err) {
      throw new Error(`Created so far: ${done.join(', ')}; failed at ${step}: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};

// ---------- add_person ----------
const addPersonShape = { contactId: z.string(), ...newPersonShape };
const addPersonSchema = z.object(addPersonShape).strict();
type AddPerson = z.infer<typeof addPersonSchema>;

export const addPersonOp: WriteOp<AddPerson> = {
  kind: 'add_person', isMerge: false, shape: addPersonShape,
  description: 'Add a person (e.g. a spouse or child) to an existing contact, with emails and phones.',
  parse: (input) => addPersonSchema.parse(input),
  recordIds: (i) => [`new-person:${i.contactId}:${fullName(i).toLowerCase()}`],
  async snapshot(c, accountListId, i) {
    const s = await fetchContactSnapshot(c, accountListId, i.contactId);
    return { name: s.name, people: s.people.map((p: any) => ({ id: p.id, firstName: p.firstName, lastName: p.lastName })) };
  },
  preview(i, snap: any) {
    const { contactId, ...p } = i;
    const recordId = addPersonOp.recordIds(i)[0];
    const rows: PreviewRow[] = [{ recordId, label: snap.name, field: 'person', before: null, after: personSummary(p) }];
    for (const k of ['title', 'suffix', 'birthdayDay', 'birthdayMonth', 'birthdayYear', 'anniversaryDay', 'anniversaryMonth', 'anniversaryYear'] as const) {
      if (p[k] !== undefined) rows.push({ recordId, label: snap.name, field: k, before: null, after: p[k] });
    }
    const same = snap.people.find((x: any) => fullName(x).toLowerCase() === fullName(p).toLowerCase());
    if (same) rows.push({ recordId, label: snap.name, field: 'warning', before: null, after: `This contact already has a person named ${fullName(p)} (${same.id}).` });
    return rows;
  },
  async apply(c, accountListId, i) {
    const { contactId, ...p } = i;
    const r = await createPerson(c, accountListId, contactId, p);
    return { personId: r.createPerson.person.id };
  },
};

// ---------- delete_person ----------
const deletePersonShape = { contactId: z.string(), personId: z.string() };
export const deletePersonOp: WriteOp<{ contactId: string; personId: string }> = {
  kind: 'delete_person', isMerge: false, shape: deletePersonShape,
  description: "Delete a person from a contact. The preview shows the person's emails and phones; the change log keeps them.",
  parse: (input) => z.object(deletePersonShape).strict().parse(input),
  recordIds: (i) => [i.personId],
  async snapshot(c, accountListId, i) {
    const s = await fetchContactSnapshot(c, accountListId, i.contactId);
    const person = s.people.find((p: any) => p.id === i.personId);
    if (!person) throw new ApiError(`Person not found on ${s.name}: ${i.personId}`);
    return { contactName: s.name, person };
  },
  preview(i, snap: any) {
    const p = snap.person;
    const label = snap.contactName;
    const rows: PreviewRow[] = [{ recordId: i.personId, label, field: 'person', before: fullName(p), after: DELETED }];
    if (p.emailAddresses.length) rows.push({ recordId: i.personId, label, field: 'emails', before: p.emailAddresses.map((e: any) => e.email).join(', '), after: DELETED });
    if (p.phoneNumbers.length) rows.push({ recordId: i.personId, label, field: 'phones', before: p.phoneNumbers.map((x: any) => x.number).join(', '), after: DELETED });
    return rows;
  },
  apply: (c, accountListId, i) => c.request(op('DeletePersonRecord'), { accountListId, id: i.personId }, 'DeletePersonRecord'),
};

// ---------- delete_contact ----------
const deleteContactShape = { contactId: z.string() };
export const deleteContactOp: WriteOp<{ contactId: string }> = {
  kind: 'delete_contact', isMerge: false, shape: deleteContactShape,
  description:
    'Delete a contact that has no gifts (e.g. one created by mistake). A contact with gifts is refused: if it is a duplicate, use find_contact_duplicates and merge_contacts instead. The change log keeps the full contact.',
  parse: (input) => z.object(deleteContactShape).strict().parse(input),
  recordIds: (i) => [i.contactId],
  snapshot: (c, accountListId, i) => fetchContactSnapshot(c, accountListId, i.contactId),
  preview(i, snap) {
    const s = snap as ContactSnapshot;
    if (s.donationCount > 0) {
      throw new Error(`${s.name} has ${s.donationCount} gifts, so it can't be deleted. If it's a duplicate, use find_contact_duplicates and merge_contacts instead.`);
    }
    const fields: [string, unknown][] = [
      ['contact', s.name],
      ['people', s.people.map((p: any) => fullName(p)).join('; ') || null],
      ['addresses', s.addresses.map((a: any) => [a.street, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(', ')).join('; ') || null],
      ['donorAccounts', s.donorAccounts.map((d: any) => d.accountNumber).join(', ') || null],
      ['tags', (s.tagList ?? []).join(', ') || null],
      ['notes', s.notes ? `${s.notes.length} characters` : null],
    ];
    return fields.filter(([, v], n) => n === 0 || v != null).map(([field, before]) => ({ recordId: i.contactId, label: s.name, field, before, after: DELETED }));
  },
  apply: (c, accountListId, i) => c.request(op('DeleteContactRecord'), { accountListId, id: i.contactId }, 'DeleteContactRecord'),
};

export const contactOps: WriteOp<any>[] = [createContactOp, addPersonOp, deletePersonOp, deleteContactOp];
