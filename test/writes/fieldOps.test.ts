import { test, expect } from 'vitest';
import { updateContactOp, updatePersonOp, updateAddressOp, markNotDuplicateOp } from '../../src/writes/ops/fieldOps.js';
import { fakeClient } from '../helpers/fakeClient.js';

const contact = {
  id: 'c1', name: 'Smith, John and Jane', status: 'PARTNER_FINANCIAL', tagList: ['board', 'church'], sendNewsletter: 'EMAIL', updatedAt: 't0',
  pledgeAmount: 50, notes: 'old',
  people: { nodes: [{ id: 'p1', firstName: 'John', lastName: 'Smith', updatedAt: 't0',
    emailAddresses: { nodes: [{ id: 'e1', email: 'john@old.org', primary: true, historic: false }] },
    phoneNumbers: { nodes: [{ id: 'n1', number: '5551234', primary: true, historic: false }] } }] },
  addresses: { nodes: [{ id: 'a1', street: '1 Main', city: 'Town', primaryMailingAddress: true, historic: false }] },
  contactDonorAccounts: { nodes: [] }, donations: { totalCount: 0, nodes: [] },
};
const client = () => fakeClient({
  ContactDetail: () => ({ contact }),
  UpdateContactFields: (v) => ({ updateContact: { contact: { id: v.attributes.id } } }),
  UpdatePersonFields: (v) => ({ updatePerson: { person: { id: v.attributes.id } } }),
  UpdateAddressFields: (v) => ({ updateAddress: { address: { id: v.attributes.id } } }),
  CreateAddressFields: () => ({ createAddress: { address: { id: 'a2' } } }),
  DeleteAddressRecord: (v) => ({ deleteAddress: { id: v.id } }),
  IgnoreDuplicate: (v) => ({ updateDuplicate: { duplicate: { id: v.id } } }),
  ContactDuplicatePairs: () => ({ contactDuplicates: { nodes: [{ id: 'd1', reason: 'Similar names', recordOne: { id: 'x', name: 'X', people: { nodes: [] }, donations: { totalCount: 0 } }, recordTwo: { id: 'y', name: 'Y', people: { nodes: [] }, donations: { totalCount: 0 } } }], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } } }),
  PersonDuplicatePairs: () => ({ personDuplicates: { nodes: [{ id: 'd1', reason: 'Similar names', recordOne: { id: 'p', firstName: 'A', emailAddresses: { nodes: [] }, phoneNumbers: { nodes: [] } }, recordTwo: { id: 'q', firstName: 'B', emailAddresses: { nodes: [] }, phoneNumbers: { nodes: [] } } }], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } } }),
});

async function previewOf(op: any, input: any) {
  const c = client();
  const i = op.parse(input);
  return op.preview(i, await op.snapshot(c, 'al', i));
}

test('update_contact preview shows only changed fields with before/after', async () => {
  const rows = await previewOf(updateContactOp, { contactId: 'c1', changes: { status: 'PARTNER_FINANCIAL', notes: 'new', pledgeAmount: 75 } });
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([
    { recordId: 'c1', label: 'Smith, John and Jane', field: 'notes', before: 'old', after: 'new' },
    { recordId: 'c1', label: 'Smith, John and Jane', field: 'pledgeAmount', before: 50, after: 75 },
  ]));
});

test('tag add/remove computed against current tags', async () => {
  const rows = await previewOf(updateContactOp, { contactId: 'c1', changes: { tagsAdd: ['donor', 'board'], tagsRemove: ['church'] } });
  expect(rows).toEqual([{ recordId: 'c1', label: 'Smith, John and Jane', field: 'tagList', before: ['board', 'church'], after: ['board', 'donor'] }]);
});

test('update_contact apply sends full computed tag list and changed fields only', async () => {
  const c = client();
  const i = updateContactOp.parse({ contactId: 'c1', changes: { tagsRemove: ['church'], status: 'ASK_IN_FUTURE' } });
  await updateContactOp.apply(c, 'al', i, await updateContactOp.snapshot(c, 'al', i));
  const call = c.calls.find((x) => x.name === 'UpdateContactFields')!;
  expect(call.variables).toEqual({ accountListId: 'al', attributes: { id: 'c1', status: 'ASK_IN_FUTURE', tagList: ['board'] } });
});

test('update_contact with no actual change is rejected', async () =>
  await expect(previewOf(updateContactOp, { contactId: 'c1', changes: { status: 'PARTNER_FINANCIAL' } })).rejects.toThrow(/nothing to change/i));

test('update_person: email edit, new phone, destroy shows after null', async () => {
  const rows = await previewOf(updatePersonOp, { contactId: 'c1', personId: 'p1', changes: {
    firstName: 'Jon',
    emails: [{ id: 'e1', destroy: true }],
    phones: [{ number: '5559999', primary: true }],
  } });
  expect(rows).toEqual([
    { recordId: 'p1', label: 'John Smith', field: 'firstName', before: 'John', after: 'Jon' },
    { recordId: 'p1', label: 'John Smith', field: 'email john@old.org', before: 'john@old.org', after: null },
    { recordId: 'p1', label: 'John Smith', field: 'new phone', before: null, after: { number: '5559999', primary: true } },
  ]);
});

test('update_person rejects unknown email id', async () =>
  await expect(previewOf(updatePersonOp, { contactId: 'c1', personId: 'p1', changes: { emails: [{ id: 'nope', primary: true }] } })).rejects.toThrow(/nope/));

test('update_person rejects person not on contact', async () =>
  await expect(previewOf(updatePersonOp, { contactId: 'c1', personId: 'p9', changes: { firstName: 'x' } })).rejects.toThrow(/p9/));

test('update_person apply passes nested email/phone inputs', async () => {
  const c = client();
  const i = updatePersonOp.parse({ contactId: 'c1', personId: 'p1', changes: { emails: [{ id: 'e1', primary: false, historic: true }] } });
  await updatePersonOp.apply(c, 'al', i, await updatePersonOp.snapshot(c, 'al', i));
  expect(c.calls.find((x) => x.name === 'UpdatePersonFields')!.variables.attributes).toEqual({ id: 'p1', emailAddresses: [{ id: 'e1', primary: false, historic: true }] });
});

test('update_address: edit, create and delete', async () => {
  expect(await previewOf(updateAddressOp, { contactId: 'c1', addressId: 'a1', changes: { city: 'City' } }))
    .toEqual([{ recordId: 'a1', label: 'Smith, John and Jane', field: 'city', before: 'Town', after: 'City' }]);
  expect(await previewOf(updateAddressOp, { contactId: 'c1', changes: { street: '2 Oak', city: 'X' } }))
    .toEqual([{ recordId: 'c1', label: 'Smith, John and Jane', field: 'new address', before: null, after: { street: '2 Oak', city: 'X' } }]);
  expect(await previewOf(updateAddressOp, { contactId: 'c1', addressId: 'a1', changes: { destroy: true } }))
    .toEqual([{ recordId: 'a1', label: 'Smith, John and Jane', field: 'address', before: expect.objectContaining({ street: '1 Main' }), after: null }]);
});

test('update_address create requires street', () =>
  expect(() => updateAddressOp.parse({ contactId: 'c1', changes: { city: 'X' } })).toThrow(/street/));

test('mark_not_duplicate sends ignore true with the right type', async () => {
  const c = client();
  const i = markNotDuplicateOp.parse({ type: 'person', duplicateId: 'd1' });
  await markNotDuplicateOp.apply(c, 'al', i, await markNotDuplicateOp.snapshot(c, 'al', i));
  expect(c.calls.at(-1)!.variables).toEqual({ id: 'd1', type: 'Person' });
});

// ---- final review fixes ----
test('new address rejects primaryMailingAddress, validValues and destroy (create cannot set them)', () => {
  for (const extra of [{ primaryMailingAddress: true }, { validValues: true }, { destroy: true }]) {
    expect(() => updateAddressOp.parse({ contactId: 'c1', changes: { street: '2 Oak', ...extra } })).toThrow(/follow-up edit|addressId/);
  }
});

test('new email or phone with destroy is rejected', () => {
  expect(() => updatePersonOp.parse({ contactId: 'c1', personId: 'p1', changes: { emails: [{ email: 'a@b.c', destroy: true }] } })).toThrow(/destroy/);
  expect(() => updatePersonOp.parse({ contactId: 'c1', personId: 'p1', changes: { phones: [{ number: '1', destroy: true }] } })).toThrow(/destroy/);
});

test('address edit with destroy:false does not send destroy', async () => {
  const c = client();
  const i = updateAddressOp.parse({ contactId: 'c1', addressId: 'a1', changes: { city: 'City', destroy: false } });
  await updateAddressOp.apply(c, 'al', i, await updateAddressOp.snapshot(c, 'al', i));
  expect(c.calls.at(-1)!.variables.attributes).toEqual({ id: 'a1', city: 'City' });
});

test('mark_not_duplicate preview names both records and the reason; missing pair fails', async () => {
  const c = fakeClient({
    ContactDuplicatePairs: () => ({ contactDuplicates: { nodes: [{ id: 'd1', reason: 'Similar names', recordOne: { id: 'x', name: 'Smith, J', people: { nodes: [] }, donations: { totalCount: 0 } }, recordTwo: { id: 'y', name: 'Smyth, J', people: { nodes: [] }, donations: { totalCount: 0 } } }], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } } }),
  });
  const i = markNotDuplicateOp.parse({ type: 'contact', duplicateId: 'd1' });
  const rows = markNotDuplicateOp.preview(i, await markNotDuplicateOp.snapshot(c, 'al', i));
  expect(rows).toEqual([{ recordId: 'd1', label: '"Smith, J" and "Smyth, J" (Similar names)', field: 'not a duplicate', before: false, after: true }]);
  const gone = markNotDuplicateOp.parse({ type: 'contact', duplicateId: 'zz' });
  await expect(markNotDuplicateOp.snapshot(c, 'al', gone)).rejects.toThrow(/zz/);
});

test('statusValid and validValues before-values come from MPDX, so unchanged values are rejected', async () => {
  const c = fakeClient({ ContactDetail: () => ({ contact: { ...contact, statusValid: true } }) });
  const i = updateContactOp.parse({ contactId: 'c1', changes: { statusValid: true } });
  expect(() => updateContactOp.preview(i, null as any)).toThrow();
  await expect(updateContactOp.snapshot(c, 'al', i).then((s) => updateContactOp.preview(i, s))).rejects.toThrow(/nothing to change/i);
});
