import { test, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../src/server.js';
import { whoami, CHANGES_OFF_HINT } from '../src/tools/account.js';
import { APPROVAL_RULE } from '../src/tools/writes.js';
import { fakeClient } from './helpers/fakeClient.js';

async function toolNames(env: NodeJS.ProcessEnv): Promise<string[]> {
  const server = buildServer({ client: fakeClient({}) }, env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => t.name);
}

const CHANGE_TOOLS = ['update_contact', 'merge_contacts', 'apply_batch', 'preview_batch', 'mark_not_duplicate', 'add_donation', 'delete_contact'];
const READ_TOOLS = ['whoami', 'set_default_account_list', 'lapsed_donors', 'run_query'];

afterEach(() => { delete process.env.MPDX_MCP_EXTENSION; delete process.env.MPDX_ALLOW_CHANGES; });

test('the extension is read-only unless Allow changes is on', async () => {
  const off = await toolNames({ MPDX_MCP_EXTENSION: '1', MPDX_ALLOW_CHANGES: 'false' });
  for (const t of CHANGE_TOOLS) expect(off).not.toContain(t);
  for (const t of READ_TOOLS) expect(off).toContain(t);
  const on = await toolNames({ MPDX_MCP_EXTENSION: '1', MPDX_ALLOW_CHANGES: 'true' });
  for (const t of [...CHANGE_TOOLS, ...READ_TOOLS]) expect(on).toContain(t);
});

test('outside the extension every tool is offered', async () => {
  const all = await toolNames({});
  for (const t of [...CHANGE_TOOLS, ...READ_TOOLS]) expect(all).toContain(t);
});

test('whoami says when changes are off and how to turn them on', async () => {
  const c = fakeClient({ Whoami: () => ({ user: { id: 'u' }, accountLists: { nodes: [] } }) });
  process.env.MPDX_MCP_EXTENSION = '1';
  const r = await whoami(c, async () => null);
  expect(r.changesAllowed).toBe(false);
  expect(r.changesHint).toBe(CHANGES_OFF_HINT);
  expect(CHANGES_OFF_HINT).toMatch(/switch on Allow changes, then start a new chat/);
});

test('approval wording is about the user, and no source file names Chris', () => {
  expect(APPROVAL_RULE).toBe('Show the preview to the user and wait for their explicit yes in chat before calling again with confirmationId.');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
  const named = files('src').filter((f) => !f.endsWith('schema.graphql') && /\bChris\b/.test(readFileSync(f, 'utf8')));
  expect(named).toEqual([]);
});
