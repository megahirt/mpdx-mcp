import { test, expect, afterEach } from 'vitest';
import { refreshSteps, expiryWarning, SETTINGS_HINT, TOKEN_PAGE } from '../../src/auth/notices.js';
import { createClient, AuthError, REFRESH_HELP } from '../../src/api/client.js';
import { wrapHandler } from '../../src/server.js';
import { jwt } from '../helpers/jwt.js';

const DAY = 86_400_000;
const now = new Date('2026-12-20T12:00:00Z');
const tokenExpiringIn = (ms: number, from = Date.now()) => jwt({ exp: Math.floor((from + ms) / 1000) });

afterEach(() => { delete process.env.MPDX_MCP_EXTENSION; delete process.env.MPDX_TOKEN; });

test('each notice has both links, the settings hint and the steps', () => {
  for (const kind of ['missing', 'expired', 'rejected'] as const) {
    const s = refreshSteps(kind, new Date('2026-12-23T00:00:00Z'));
    expect(s).toContain('https://mpdx.org/api/auth/session');
    expect(s).toContain('(https://mpdx.org)');
    expect(s).toContain(SETTINGS_HINT);
    expect(s).toMatch(/1\. .*\n2\. .*\n3\. .*\n4\. Ask me again\./);
  }
  expect(TOKEN_PAGE).toBe('https://mpdx.org/api/auth/session');
  expect(refreshSteps('expired', new Date('2026-12-23T12:00:00Z'))).toMatch(/^\*\*Your MPDX token has expired\*\* \(on Dec 23, 2026\)/);
  expect(refreshSteps('missing')).toMatch(/^\*\*MPDX isn't connected yet\.\*\*/);
  expect(refreshSteps('rejected')).toMatch(/^\*\*MPDX didn't accept your token\.\*\*/);
});

test('expiry warning only within 3 days and before expiry', () => {
  expect(expiryWarning(tokenExpiringIn(4 * DAY, now.getTime()), now)).toBeNull();
  expect(expiryWarning(tokenExpiringIn(2 * DAY, now.getTime()), now)).toMatch(/^Your MPDX token expires on Dec 22, 2026\. \[Get a new one\]\(https:\/\/mpdx\.org\/api\/auth\/session\)/);
  expect(expiryWarning(tokenExpiringIn(-DAY, now.getTime()), now)).toBeNull();
  expect(expiryWarning(jwt({}), now)).toBeNull();
  expect(expiryWarning(null, now)).toBeNull();
});

const okFetch = (async () => new Response(JSON.stringify({ data: { x: 1 } }), { status: 200 })) as typeof fetch;
const unauthorized = (async () => new Response('', { status: 401 })) as typeof fetch;

test('in the extension, auth failures carry the refresh steps', async () => {
  process.env.MPDX_MCP_EXTENSION = '1';
  const expired = createClient({ getToken: async () => tokenExpiringIn(-DAY), fetch: okFetch });
  await expect(expired.request('query Q { x }')).rejects.toThrow(/has expired.*\n[\s\S]*mpdx\.org\/api\/auth\/session/);
  const missing = createClient({ getToken: async () => null, fetch: okFetch });
  await expect(missing.request('query Q { x }')).rejects.toThrow(/isn't connected yet/);
  const rejected = createClient({ getToken: async () => tokenExpiringIn(10 * DAY), fetch: unauthorized });
  await expect(rejected.request('query Q { x }')).rejects.toThrow(/didn't accept your token/);
});

test('outside the extension, auth failures keep the Terminal instructions', async () => {
  const missing = createClient({ getToken: async () => null, fetch: okFetch });
  const err = await missing.request('query Q { x }').catch((e) => e);
  expect(err).toBeInstanceOf(AuthError);
  expect(err.message).toContain(REFRESH_HELP);
});

test('the tool wrapper puts the expiry warning before the data in the extension', async () => {
  const env = { MPDX_MCP_EXTENSION: '1', MPDX_TOKEN: tokenExpiringIn(DAY) };
  const r = await wrapHandler(async () => ({ a: 1 }), env)({});
  expect(r.content[0].text).toMatch(/^Your MPDX token expires on/);
  expect(JSON.parse(r.content[1].text)).toEqual({ a: 1 });
  const plain = await wrapHandler(async () => ({ a: 1 }), { MPDX_TOKEN: tokenExpiringIn(DAY) })({});
  expect(plain.content).toHaveLength(1);
});

test('in the extension, a bad paste says what was wrong, then the steps', async () => {
  process.env.MPDX_MCP_EXTENSION = '1';
  process.env.MPDX_TOKEN = '{}';
  const c = createClient({ fetch: okFetch });
  await expect(c.request('query Q { x }')).rejects.toThrow(/^That page has no token\.[\s\S]*isn't connected yet[\s\S]*4\. Ask me again\./);
});

test('the settings hint links to Claude Settings and spells out the rest of the path', () => {
  expect(SETTINGS_HINT).toBe('[Claude Settings](claude://claude.ai/settings/extensions) → **Plugins** → **MPDX for Claude** (under Connectors)');
});
