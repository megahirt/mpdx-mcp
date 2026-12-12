import { test, expect, vi } from 'vitest';
import { readToken } from '../../src/auth/token.js';
import { AuthError } from '../../src/api/client.js';
import { jwt } from '../helpers/jwt.js';

const t = jwt({ exp: 1_800_000_000 });
const keychain = (v: string | null = 'kc-token') => vi.fn(async () => v);

test('the settings-box token wins over the Keychain', async () => {
  const kc = keychain();
  expect(await readToken({ env: { MPDX_TOKEN: t }, platform: 'darwin', keychain: kc })).toBe(t);
  expect(kc).not.toHaveBeenCalled();
});
test('the whole token page is accepted from the settings box', async () => {
  expect(await readToken({ env: { MPDX_MCP_EXTENSION: '1', MPDX_TOKEN: JSON.stringify({ user: { apiToken: t } }) }, platform: 'win32', keychain: keychain() })).toBe(t);
});
test('a blank or unexpanded setting counts as no token', async () => {
  for (const v of ['', '  ', '${user_config.mpdx_token}']) {
    expect(await readToken({ env: { MPDX_MCP_EXTENSION: '1', MPDX_TOKEN: v }, platform: 'darwin', keychain: keychain() })).toBeNull();
  }
});
test('a bad paste becomes an AuthError with the reason', async () => {
  await expect(readToken({ env: { MPDX_TOKEN: '{}' }, platform: 'darwin', keychain: keychain() })).rejects.toThrow(AuthError);
  await expect(readToken({ env: { MPDX_TOKEN: '{}' }, platform: 'darwin', keychain: keychain() })).rejects.toThrow(/log in at https:\/\/mpdx\.org/i);
});
test('the Keychain is used only on macOS outside the extension', async () => {
  const kc = keychain();
  expect(await readToken({ env: {}, platform: 'darwin', keychain: kc })).toBe('kc-token');
  const kc2 = keychain();
  expect(await readToken({ env: {}, platform: 'win32', keychain: kc2 })).toBeNull();
  expect(kc2).not.toHaveBeenCalled();
  const kc3 = keychain();
  expect(await readToken({ env: { MPDX_MCP_EXTENSION: '1' }, platform: 'darwin', keychain: kc3 })).toBeNull();
  expect(kc3).not.toHaveBeenCalled();
});
