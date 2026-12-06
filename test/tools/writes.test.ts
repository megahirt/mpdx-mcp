import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../../src/server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fakeClient } from '../helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

const contact = {
  id: 'c1', name: 'Smith', status: 'PARTNER_FINANCIAL', tagList: [], updatedAt: 't0',
  people: { nodes: [] }, addresses: { nodes: [] }, contactDonorAccounts: { nodes: [] }, donations: { totalCount: 0, nodes: [] },
};

async function connect() {
  const api = fakeClient({
    AccountLists: () => ({ accountLists: { nodes: [{ id: 'al', name: 'Mine' }] } }),
    ContactDetail: () => ({ contact }),
    UpdateContactFields: () => ({ updateContact: { contact: { id: 'c1' } } }),
    IgnoreDuplicate: () => ({ updateDuplicate: { duplicate: { id: 'd1' } } }),
  ContactDuplicatePairs: () => ({ contactDuplicates: { nodes: [{ id: 'd1', reason: 'Similar names', recordOne: { id: 'x', name: 'X', people: { nodes: [] }, donations: { totalCount: 0 } }, recordTwo: { id: 'y', name: 'Y', people: { nodes: [] }, donations: { totalCount: 0 } } }], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } } }),
  PersonDuplicatePairs: () => ({ personDuplicates: { nodes: [{ id: 'd1', reason: 'Similar names', recordOne: { id: 'p', firstName: 'A', emailAddresses: { nodes: [] }, phoneNumbers: { nodes: [] } }, recordTwo: { id: 'q', firstName: 'B', emailAddresses: { nodes: [] }, phoneNumbers: { nodes: [] } } }], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } } }),
  });
  const server = buildServer({ client: api });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: any) => {
    const r: any = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: r.content[0].text as string, json: (() => { try { return JSON.parse(r.content[0].text); } catch { return null; } })() };
  };
  return { api, client, call };
}

test('write tools state the approval rule in their descriptions', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  for (const name of ['update_contact', 'update_person', 'update_address', 'mark_not_duplicate', 'merge_contacts', 'merge_people', 'preview_batch', 'apply_batch']) {
    const t = tools.find((x) => x.name === name)!;
    expect(t, name).toBeTruthy();
    expect(t.description).toContain("wait for Chris's explicit yes");
    expect(t.annotations?.readOnlyHint).toBe(false);
  }
});

test('single tool: preview first, then apply with confirmationId', async () => {
  const { api, call } = await connect();
  const p = await call('update_contact', { contactId: 'c1', changes: { status: 'ASK_IN_FUTURE' } });
  expect(p.isError).toBe(false);
  expect(p.json.rows).toEqual([{ recordId: 'c1', label: 'Smith', field: 'status', before: 'PARTNER_FINANCIAL', after: 'ASK_IN_FUTURE' }]);
  expect(api.calls.some((c) => c.name === 'UpdateContactFields')).toBe(false);
  const a = await call('update_contact', { confirmationId: p.json.confirmationId });
  expect(a.isError).toBe(false);
  expect(a.json.applied).toHaveLength(1);
  expect(api.calls.filter((c) => c.name === 'UpdateContactFields')).toHaveLength(1);
});

test('tool called with confirmationId from a different tool is refused', async () => {
  const { api, call } = await connect();
  const p = await call('mark_not_duplicate', { type: 'contact', duplicateId: 'd1' });
  const a = await call('update_contact', { confirmationId: p.json.confirmationId });
  expect(a.isError).toBe(true);
  expect(a.text).toMatch(/different/);
  expect(api.calls.some((c) => c.name === 'IgnoreDuplicate')).toBe(false);
});

test('preview_batch + apply_batch', async () => {
  const { api, call } = await connect();
  const p = await call('preview_batch', { items: [
    { kind: 'update_contact', input: { contactId: 'c1', changes: { notes: 'x' } } },
    { kind: 'mark_not_duplicate', input: { type: 'person', duplicateId: 'd1' } },
  ] });
  expect(p.isError).toBe(false);
  expect(p.json.summary).toMatch(/2 field edits/);
  const a = await call('apply_batch', { confirmationId: p.json.confirmationId });
  expect(a.json.applied).toHaveLength(2);
  expect(api.calls.map((c) => c.name)).toContain('IgnoreDuplicate');
});

test('apply_batch with unknown id is an error and changes nothing', async () => {
  const { api, call } = await connect();
  const a = await call('apply_batch', { confirmationId: 'nope' });
  expect(a.isError).toBe(true);
  expect(a.text).toMatch(/fresh preview/);
  expect(api.calls).toHaveLength(0);
});

test('confirmationId together with other arguments is refused, nothing applied', async () => {
  const { api, call } = await connect();
  const p = await call('update_contact', { contactId: 'c1', changes: { status: 'ASK_IN_FUTURE' } });
  const a = await call('update_contact', { confirmationId: p.json.confirmationId, changes: { status: 'NOT_INTERESTED' } });
  expect(a.isError).toBe(true);
  expect(a.text).toMatch(/only the confirmationId/);
  expect(api.calls.some((c) => c.name === 'UpdateContactFields')).toBe(false);
});
