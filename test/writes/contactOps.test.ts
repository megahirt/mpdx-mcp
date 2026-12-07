import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContactOp, addPersonOp, deletePersonOp, deleteContactOp } from '../../src/writes/ops/contactOps.js';
import { WriteEngine } from '../../src/writes/engine.js';
import { fakeClient } from '../helpers/fakeClient.js';

let searchHits: Record<string, any[]>;
let failPerson: boolean;
let contact: any;

beforeEach(() => {
  process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-'));
  searchHits = {};
  failPerson = false;
  contact = {
    id: 'c1', name: 'Smith, John and Jane', status: 'PARTNER_FINANCIAL', tagList: ['board'], notes: 'hello', updatedAt: 't0',
    people: { nodes: [{ id: 'p1', firstName: 'John', lastName: 'Smith', updatedAt: 't0',
      emailAddresses: { nodes: [{ id: 'e1', email: 'john@x.org', primary: true }] },
      phoneNumbers: { nodes: [{ id: 'n1', number: '5551234', primary: true }] } }] },
    addresses: { nodes: [{ id: 'a1', street: '1 Main', city: 'Town' }] },
    contactDonorAccounts: { nodes: [] }, donations: { totalCount: 0, nodes: [] },
  };
});

const api = () => fakeClient({
  SearchContacts: (v) => {
    const list = searchHits[v.contactsFilter.wildcardSearch] ?? [];
    return { contacts: { nodes: list, totalCount: list.length, pageInfo: { hasNextPage: false, endCursor: null } } };
  },
  ContactDetail: () => ({ contact }),
  CreateContactRecord: () => ({ createContact: { contact: { id: 'c9' } } }),
  CreatePersonRecord: (v) => { if (failPerson) throw new Error('MPDX said no'); return { createPerson: { person: { id: `p-${v.attributes.firstName}` } } }; },
  CreateAddressFields: () => ({ createAddress: { address: { id: 'a9' } } }),
  DeletePersonRecord: (v) => ({ deletePerson: { id: v.id } }),
  DeleteContactRecord: (v) => ({ deleteContact: { id: v.id } }),
});
const run = async (items: { kind: any; input: any }[], c = api()) => {
  const engine = new WriteEngine({ client: c, ops: [createContactOp, addPersonOp, deletePersonOp, deleteContactOp], log: () => {} });
  const p = await engine.preview('al', items);
  return { c, p, apply: () => engine.apply(p.confirmationId) };
};
const newContact = {
  name: 'Doe, Sam and Pat', status: 'PARTNER_FINANCIAL', pledgeAmount: 100, pledgeFrequency: 'MONTHLY',
  people: [{ firstName: 'Sam', lastName: 'Doe', emails: [{ email: 'sam@doe.org' }] }, { firstName: 'Pat', lastName: 'Doe' }],
  address: { street: '2 Oak', city: 'Ville', postalCode: '12345' },
};

test('create_contact preview lists fields, people and address, and warns on a name match', async () => {
  searchHits['Doe, Sam and Pat'] = [{ id: 'c5', name: 'Doe, Sam' }];
  searchHits['sam@doe.org'] = [{ id: 'c5', name: 'Doe, Sam' }];
  const { p } = await run([{ kind: 'create_contact', input: newContact }]);
  const byField = Object.fromEntries(p.rows.filter((r: any) => r.field !== 'warning').map((r: any) => [r.field, r.after]));
  expect(byField).toMatchObject({ name: 'Doe, Sam and Pat', status: 'PARTNER_FINANCIAL', pledgeAmount: 100, pledgeFrequency: 'MONTHLY', address: '2 Oak, Ville, 12345' });
  expect(p.rows.filter((r: any) => r.field === 'person').map((r: any) => r.after)).toEqual(['Sam Doe (sam@doe.org)', 'Pat Doe']);
  expect(p.rows.filter((r: any) => r.field === 'warning').map((r: any) => r.after)).toEqual(['Possible duplicate: existing contact Doe, Sam (c5)']);
  expect(p.rows.every((r: any) => r.before === null && r.label === 'Doe, Sam and Pat')).toBe(true);
});

test('create_contact apply runs contact, people, then address in order', async () => {
  const { c, apply } = await run([{ kind: 'create_contact', input: newContact }]);
  const r = await apply();
  expect(r.applied).toHaveLength(1);
  const writes = c.calls.filter((x) => /^Create/.test(x.name!));
  expect(writes.map((x) => x.name)).toEqual(['CreateContactRecord', 'CreatePersonRecord', 'CreatePersonRecord', 'CreateAddressFields']);
  expect(writes[0].variables.attributes).toMatchObject({ name: 'Doe, Sam and Pat', pledgeAmount: 100 });
  expect(writes[1].variables.attributes).toEqual({ contactId: 'c9', firstName: 'Sam', lastName: 'Doe', emailAddresses: [{ email: 'sam@doe.org' }] });
  expect(writes[3].variables.attributes).toMatchObject({ contactId: 'c9', street: '2 Oak' });
});

test('create_contact partial failure reports what was created', async () => {
  failPerson = true;
  const { apply } = await run([{ kind: 'create_contact', input: newContact }]);
  const r = await apply();
  expect(r.failed?.error).toMatch(/Created so far: contact c9; failed at person Sam Doe: MPDX said no/);
});

test('create_contact tags are sent as tagList', async () => {
  const { c, apply } = await run([{ kind: 'create_contact', input: { name: 'Test, A', tags: ['x'] } }]);
  await apply();
  expect(c.calls.find((x) => x.name === 'CreateContactRecord')!.variables.attributes).toEqual({ name: 'Test, A', tagList: ['x'] });
});

test('two new contacts with the same name in one batch are refused', async () => {
  await expect(run([{ kind: 'create_contact', input: { name: 'Doe, Sam' } }, { kind: 'create_contact', input: { name: 'doe, sam' } }])).rejects.toThrow(/more than once/);
});

test('add_person warns when the contact already has that person', async () => {
  const { p, c, apply } = await run([{ kind: 'add_person', input: { contactId: 'c1', firstName: 'John', lastName: 'Smith', phones: [{ number: '555' }] } }]);
  expect(p.rows.find((r: any) => r.field === 'warning')?.after).toMatch(/already has a person named John Smith/);
  await apply();
  expect(c.calls.at(-1)!.variables.attributes).toEqual({ contactId: 'c1', firstName: 'John', lastName: 'Smith', phoneNumbers: [{ number: '555' }] });
});

test('delete_person preview shows emails and phones', async () => {
  const { p, c, apply } = await run([{ kind: 'delete_person', input: { contactId: 'c1', personId: 'p1' } }]);
  expect(p.rows.map((r: any) => [r.field, r.before, r.after])).toEqual([
    ['person', 'John Smith', '(deleted)'], ['emails', 'john@x.org', '(deleted)'], ['phones', '5551234', '(deleted)'],
  ]);
  await apply();
  expect(c.calls.at(-1)).toMatchObject({ name: 'DeletePersonRecord', variables: { id: 'p1' } });
});

test('delete_person on a person not on the contact is refused', async () => {
  await expect(run([{ kind: 'delete_person', input: { contactId: 'c1', personId: 'zz' } }])).rejects.toThrow(/Person not found/);
});

test('delete_contact refuses a contact with gifts and points to merge', async () => {
  contact.donations = { totalCount: 3, nodes: [] };
  await expect(run([{ kind: 'delete_contact', input: { contactId: 'c1' } }])).rejects.toThrow(/has 3 gifts.*merge_contacts/);
});

test('delete_contact previews and deletes a contact with no gifts', async () => {
  const { p, c, apply } = await run([{ kind: 'delete_contact', input: { contactId: 'c1' } }]);
  expect(Object.fromEntries(p.rows.map((r: any) => [r.field, r.before]))).toMatchObject({
    contact: 'Smith, John and Jane', people: 'John Smith', addresses: '1 Main, Town', tags: 'board', notes: '5 characters',
  });
  await apply();
  expect(c.calls.at(-1)).toMatchObject({ name: 'DeleteContactRecord', variables: { id: 'c1' } });
});

test('create_contact also searches the family name and each new person', async () => {
  searchHits['Smith'] = [{ id: 'c1', name: 'Smith, John' }];
  searchHits['Jane Smith'] = [{ id: 'c2', name: 'Doe, Jane' }];
  const { p } = await run([{ kind: 'create_contact', input: { name: 'Smith, John and Jane', people: [{ firstName: 'Jane', lastName: 'Smith' }] } }]);
  expect(p.rows.filter((r: any) => r.field === 'warning').map((r: any) => r.after)).toEqual([
    'Possible duplicate: existing contact Smith, John (c1)', 'Possible duplicate: existing contact Doe, Jane (c2)',
  ]);
});
