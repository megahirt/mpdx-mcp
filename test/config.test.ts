import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, writeConfig, resolveAccountListId } from '../src/config.js';
import { ApiError } from '../src/api/client.js';
import { fakeClient } from './helpers/fakeClient.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });
const lists = (...ids: string[]) => fakeClient({ AccountLists: () => ({ accountLists: { nodes: ids.map((id) => ({ id, name: id })) } }) });

test('config round-trips', () => {
  expect(readConfig()).toEqual({});
  writeConfig({ defaultAccountListId: 'al1' });
  expect(readConfig()).toEqual({ defaultAccountListId: 'al1' });
});
test('explicit id wins without an API call', async () => {
  const c = lists('a', 'b');
  expect(await resolveAccountListId(c, 'x')).toBe('x');
  expect(c.calls).toHaveLength(0);
});
test('config default used next', async () => {
  writeConfig({ defaultAccountListId: 'b' });
  expect(await resolveAccountListId(lists('a', 'b'))).toBe('b');
});
test('only account list used when there is one', async () => expect(await resolveAccountListId(lists('only'))).toBe('only'));
test('several lists and no default → ApiError naming set_default_account_list', async () => {
  const err = await resolveAccountListId(lists('a', 'b')).catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.message).toContain('set_default_account_list');
});
