import { test, expect } from 'vitest';
import { getToken, setToken, deleteToken, type Runner } from '../../src/auth/keychain.js';

function fakeRun(calls: { args: string[]; input?: string }[], code = 0, stdout = ''): Runner {
  return async (args, input) => { calls.push({ args, input }); return { code, stdout }; };
}

test('setToken passes token via stdin, never argv', async () => {
  const calls: { args: string[]; input?: string }[] = [];
  await setToken('SECRET', fakeRun(calls));
  expect(JSON.stringify(calls.map((c) => c.args))).not.toContain('SECRET');
  expect(calls.some((c) => c.input?.includes('SECRET'))).toBe(true);
  expect(calls.at(-1)!.args).toEqual(expect.arrayContaining(['-s', 'mpdx-mcp', '-a', 'api-token']));
});
test('getToken returns trimmed token', async () =>
  expect(await getToken(fakeRun([], 0, 'abc.def.ghi\n'))).toBe('abc.def.ghi'));
test('getToken returns null when item missing (exit 44)', async () =>
  expect(await getToken(fakeRun([], 44))).toBeNull());
test('getToken throws on other failures', async () =>
  await expect(getToken(fakeRun([], 1))).rejects.toThrow(/Keychain/));
test('deleteToken tolerates missing item', async () =>
  await expect(deleteToken(fakeRun([], 44))).resolves.toBeUndefined());
