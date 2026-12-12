import { test, expect, vi } from 'vitest';
import { createClient, AuthError, ApiError } from '../../src/api/client.js';
import { REFRESH_HELP } from '../../src/api/client.js';
import { jwt } from '../helpers/jwt.js';

const TOKEN = jwt({ exp: 4_000_000_000, sub: 'SECRET' });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(fetchImpl: typeof fetch, token: string | null = TOKEN) {
  return createClient({ getToken: async () => token, fetch: fetchImpl, url: 'https://example.test/graphql' });
}

test('sends bearer token and returns data', async () => {
  const f = vi.fn(async (_u: any, init: any) => {
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    return json({ data: { ok: 1 } });
  });
  expect(await client(f as any).request('{ ok }')).toEqual({ ok: 1 });
});

test('throws AuthError without calling fetch when token missing', async () => {
  const f = vi.fn();
  await expect(client(f as any, null).request('{ ok }')).rejects.toBeInstanceOf(AuthError);
  expect(f).not.toHaveBeenCalled();
});

test('throws AuthError when token expired', async () => {
  const f = vi.fn();
  await expect(client(f as any, jwt({ exp: 1 })).request('{ ok }')).rejects.toBeInstanceOf(AuthError);
  expect(f).not.toHaveBeenCalled();
});

test('AuthError message is the refresh help', () => expect(new AuthError().message).toContain(REFRESH_HELP));

test('401 → AuthError', async () => {
  await expect(client(async () => json({ errors: [] }, 401)).request('{ ok }')).rejects.toBeInstanceOf(AuthError);
});

test('GraphQL errors → ApiError with operationName and messages', async () => {
  const err = await client(async () => json({ errors: [{ message: 'Field x missing', path: ['x'] }] }))
    .request('query Foo { x }', {}, 'Foo')
    .catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.operationName).toBe('Foo');
  expect(err.graphqlErrors[0].message).toBe('Field x missing');
  expect(err.message).toContain('Field x missing');
});

test('retries once on 503 then succeeds', async () => {
  const f = vi.fn().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json({ data: { ok: 2 } }));
  expect(await client(f as any).request('{ ok }')).toEqual({ ok: 2 });
  expect(f).toHaveBeenCalledTimes(2);
});

test('retries once on network error', async () => {
  const f = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(json({ data: { ok: 3 } }));
  expect(await client(f as any).request('{ ok }')).toEqual({ ok: 3 });
});

test('does not retry on 400', async () => {
  const f = vi.fn().mockResolvedValue(json({}, 400));
  await expect(client(f as any).request('{ ok }')).rejects.toBeInstanceOf(ApiError);
  expect(f).toHaveBeenCalledTimes(1);
});

test('no error message or stack ever contains the token', async () => {
  const secretPart = TOKEN.split('.')[1];
  const scenarios: (typeof fetch)[] = [
    async () => json({}, 401),
    async () => json({}, 500),
    async () => { throw new Error(`boom ${TOKEN}`); },
    async () => json({ errors: [{ message: `bad token ${TOKEN}` }] }),
  ];
  for (const s of scenarios) {
    const err = await client(s).request('{ ok }').catch((e) => e);
    const text = String(err) + (err.stack ?? '') + JSON.stringify(err);
    expect(text).not.toContain(secretPart);
  }
});

test('does not retry a mutation on 503', async () => {
  const f = vi.fn().mockResolvedValue(json({}, 503));
  await expect(client(f as any).request('mutation M { x }', {}, 'M')).rejects.toBeInstanceOf(ApiError);
  expect(f).toHaveBeenCalledTimes(1);
});

test('rest() posts JSON:API to /api/v2 with bearer token and returns parsed body', async () => {
  const f = vi.fn(async (url: any, init: any) => {
    expect(String(url)).toBe('https://example.test/api/v2/contacts/merges/bulk');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/vnd.api+json');
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    return json([{ data: { id: 'w1' } }]);
  });
  const r = await client(f as any).rest('POST', 'contacts/merges/bulk', { data: [] });
  expect(r).toEqual([{ data: { id: 'w1' } }]);
});

test('rest() POST is not retried and surfaces JSON:API errors', async () => {
  const f = vi.fn().mockResolvedValue(json({ errors: [{ detail: 'Loser not found' }] }, 400));
  const err = await client(f as any).rest('POST', 'contacts/merges/bulk', {}).catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.message).toContain('Loser not found');
  expect(f).toHaveBeenCalledTimes(1);
});

test('rest() 401 → AuthError', async () => {
  await expect(client(async () => json({}, 401)).rest('GET', 'user')).rejects.toBeInstanceOf(AuthError);
});

test('refresh help points at the local build, never npx', () => {
  expect(REFRESH_HELP).not.toMatch(/npx/);
  expect(REFRESH_HELP).toMatch(/node \S+[\\/]dist[\\/]index\.js login/);
});

test('403 is a permission problem, not a token problem', async () => {
  const err = await client(async () => json({}, 403)).request('query Q { ok }', {}, 'Q').catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err).not.toBeInstanceOf(AuthError);
  expect(err.message).toMatch(/doesn't have permission.*\(Q\).*token is fine/);
  const restErr = await client(async () => json({}, 403)).rest('DELETE', 'contacts/1').catch((e) => e);
  expect(restErr).toBeInstanceOf(ApiError);
  expect(restErr.message).toMatch(/doesn't have permission/);
});
