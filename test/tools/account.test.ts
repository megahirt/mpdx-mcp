import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { whoami, setDefaultAccountList } from '../../src/tools/account.js';
import { ok, fail } from '../../src/tools/result.js';
import { AuthError, REFRESH_HELP } from '../../src/api/client.js';
import { readConfig } from '../../src/config.js';
import { fakeClient } from '../helpers/fakeClient.js';
import { jwt } from '../helpers/jwt.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

test('whoami returns user, account lists and token expiry', async () => {
  const c = fakeClient({ Whoami: () => ({ user: { id: 'u1', firstName: 'A', lastName: 'B' }, accountLists: { nodes: [{ id: 'al1', name: 'Ours', currency: 'USD' }] } }) });
  const r = await whoami(c, async () => jwt({ exp: 1_800_000_000 }));
  expect(r).toEqual({
    user: { id: 'u1', firstName: 'A', lastName: 'B' },
    accountLists: [{ id: 'al1', name: 'Ours', currency: 'USD' }],
    defaultAccountListId: null,
    tokenExpiresAt: new Date(1_800_000_000_000).toISOString(),
    changesAllowed: true,
  });
});

test('setDefaultAccountList rejects ids not in the user lists', async () => {
  const c = fakeClient({ AccountLists: () => ({ accountLists: { nodes: [{ id: 'al1' }] } }) });
  await expect(setDefaultAccountList(c, 'nope')).rejects.toThrow(/not one of your account lists/);
  await setDefaultAccountList(c, 'al1');
  expect(readConfig().defaultAccountListId).toBe('al1');
});

test('fail(AuthError) is an error result whose text is the refresh help, no stack', () => {
  const r = fail(new AuthError());
  expect(r.isError).toBe(true);
  expect(r.content[0].text).toContain(REFRESH_HELP);
  expect(r.content[0].text).not.toMatch(/\n\s+at /);
});

test('ok() returns JSON text', () => expect(JSON.parse(ok({ a: 1 }).content[0].text)).toEqual({ a: 1 }));
