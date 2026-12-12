import { test, expect } from 'vitest';
import { assertReadOnly, runQuery, describeSchema } from '../../src/tools/query.js';
import { loadSchema } from '../../src/schema/index.js';
import { fakeClient } from '../helpers/fakeClient.js';

const schema = loadSchema();
const Q = 'query Me { user { id firstName } }';

test('accepts a plain query', () => expect(() => assertReadOnly(Q, schema)).not.toThrow());
test('rejects a plain mutation', () =>
  expect(() => assertReadOnly('mutation X { deleteContact(input: {accountListId: "a", id: "b"}) { id } }', schema)).toThrow(/read-only/));
test('rejects when a mutation is one of several operations even if operationName names the query', () =>
  expect(() => assertReadOnly(`${Q}\nmutation X { deleteContact(input: {accountListId: "a", id: "b"}) { id } }`, schema)).toThrow(/read-only/));
test('rejects subscription', () => expect(() => assertReadOnly('subscription S { x }', schema)).toThrow(/read-only/));
test('accepts query with fragments', () =>
  expect(() => assertReadOnly('query Me { user { ...U } } fragment U on User { id }', schema)).not.toThrow());
test('returns schema validation errors for unknown field', () =>
  expect(() => assertReadOnly('query Me { user { nope } }', schema)).toThrow(/nope/));
test('rejects unparseable text', () => expect(() => assertReadOnly('query {', schema)).toThrow(/Syntax/));

test('injects resolved accountListId when the query declares it', async () => {
  const c = fakeClient({ C: (v) => ({ echo: v }) });
  process.env.MPDX_MCP_HOME = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'mpdx-q-'));
  const r: any = await runQuery(c, { query: 'query C($accountListId: ID!) { contacts(accountListId: $accountListId) { totalCount } }', accountListId: 'al9' });
  expect(r.data.echo).toEqual({ accountListId: 'al9' });
});

test('mutation never reaches the API', async () => {
  const c = fakeClient({});
  await expect(runQuery(c, { query: 'mutation X { deleteContact(input: {accountListId: "a", id: "b"}) { id } }' })).rejects.toThrow();
  expect(c.calls).toHaveLength(0);
});

test('truncates output over 200 KB and says so', async () => {
  const big = 'x'.repeat(300_000);
  const c = fakeClient({ Me: () => ({ user: { id: big } }) });
  const r: any = await runQuery(c, { query: Q });
  expect(r.truncated).toBe(true);
  expect(JSON.stringify(r).length).toBeLessThan(210_000);
  expect(r.note).toMatch(/200 KB/);
});

test('describe_schema Contact lists name and status fields', () => {
  const d: any = describeSchema('Contact');
  expect(d.kind).toBe('OBJECT');
  expect(d.fields.map((f: any) => f.name)).toEqual(expect.arrayContaining(['name', 'status']));
});
test('describe_schema Query.contacts shows args', () => {
  const d: any = describeSchema('Query.contacts');
  expect(d.args.map((a: any) => a.name)).toEqual(expect.arrayContaining(['accountListId', 'contactsFilter']));
});
test('describe_schema unknown name suggests matches', () => {
  const d: any = describeSchema('Duplicat');
  expect(d.notFound).toBe(true);
  expect(d.suggestions.length).toBeGreaterThan(0);
  expect(d.suggestions.length).toBeLessThanOrEqual(10);
});
