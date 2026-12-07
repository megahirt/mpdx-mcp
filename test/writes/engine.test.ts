import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WriteEngine } from '../../src/writes/engine.js';
import type { WriteOp, WriteItem } from '../../src/writes/types.js';
import { stateDir } from '../../src/config.js';
import { fakeClient } from '../helpers/fakeClient.js';

let db: Record<string, any>;
let applied: string[];
let failOn: string | null;

beforeEach(() => {
  process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-'));
  db = { r1: { v: 1 }, r2: { v: 2 }, r3: { v: 3 }, w1: { v: 'w' } };
  applied = [];
  failOn = null;
});

const edit: WriteOp<{ id: string; v: number }> = {
  kind: 'update_contact', isMerge: false,
  parse: (i: any) => { if (!i?.id) throw new Error('id required'); return i; },
  recordIds: (i) => [i.id],
  snapshot: async (_c, _a, i) => { if (!db[i.id]) throw new Error(`Contact not found: ${i.id}`); return { ...db[i.id] }; },
  preview: (i, s: any) => [{ recordId: i.id, label: i.id, field: 'v', before: s.v, after: i.v }],
  apply: async (_c, _a, i) => { if (failOn === i.id) throw new Error('MPDX said no'); applied.push(i.id); db[i.id] = { v: i.v }; return { ok: true }; },
};
const merge: WriteOp<{ winnerId: string; loserId: string }> = {
  kind: 'merge_contacts', isMerge: true,
  parse: (i: any) => i,
  recordIds: (i) => [i.winnerId, i.loserId],
  snapshot: async (_c, _a, i) => ({ winner: db[i.winnerId], loser: db[i.loserId] }),
  preview: (i) => [{ recordId: i.loserId, label: 'merge', field: 'into', before: i.loserId, after: i.winnerId }],
  apply: async (_c, _a, i) => { applied.push(`${i.loserId}->${i.winnerId}`); return {}; },
};

let clock = new Date('2026-12-06T12:00:00Z');
const engine = () => new WriteEngine({ client: fakeClient({}), ops: [edit, merge], now: () => clock });
const e1 = (id: string, v = 9): WriteItem => ({ kind: 'update_contact', input: { id, v } });
const m = (w: string, l: string): WriteItem => ({ kind: 'merge_contacts', input: { winnerId: w, loserId: l } });

test('preview makes no apply calls and returns rows, summary, expiry', async () => {
  clock = new Date('2026-12-06T12:00:00Z');
  const p = await engine().preview('al', [e1('r1'), e1('r2')]);
  expect(applied).toEqual([]);
  expect(p.rows).toHaveLength(2);
  expect(p.rows[0]).toMatchObject({ recordId: 'r1', before: 1, after: 9 });
  expect(p.expiresAt).toBe('2026-12-06T12:30:00.000Z');
  expect(p.confirmationId).toMatch(/^[a-f0-9-]{20,}$/);
});

test('rejects empty batch', async () => await expect(engine().preview('al', [])).rejects.toThrow(/at least one/));
test('rejects unknown kind', async () => await expect(engine().preview('al', [{ kind: 'nope' as any, input: {} }])).rejects.toThrow(/Unknown change/));
test('rejects bad input via parse', async () => await expect(engine().preview('al', [{ kind: 'update_contact', input: {} }])).rejects.toThrow(/id required/));
test('rejects mixed merge and field batch', async () =>
  await expect(engine().preview('al', [e1('r1'), m('w1', 'r2')])).rejects.toThrow(/either all merges or all field edits/));
test('rejects >100 field items', async () =>
  await expect(engine().preview('al', Array.from({ length: 101 }, () => e1('r1')))).rejects.toThrow(/100/));
test('rejects >25 merge items', async () =>
  await expect(engine().preview('al', Array.from({ length: 26 }, (_, i) => m(`w${i}`, `l${i}`)))).rejects.toThrow(/25/));
test('rejects merge batch where a record id appears in two pairs, naming the id', async () =>
  await expect(engine().preview('al', [m('w1', 'r1'), m('r1', 'r2')])).rejects.toThrow(/r1/));

test('apply with unknown id → "make a fresh preview", no apply calls', async () => {
  await expect(engine().apply('bogus')).rejects.toThrow(/fresh preview/);
  expect(applied).toEqual([]);
});

test('apply twice with same id → second refused', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1')]);
  await eng.apply(p.confirmationId);
  await expect(eng.apply(p.confirmationId)).rejects.toThrow(/fresh preview/);
  expect(applied).toEqual(['r1']);
});

test('apply after 30 minutes → refused', async () => {
  clock = new Date('2026-12-06T12:00:00Z');
  const eng = engine();
  const p = await eng.preview('al', [e1('r1')]);
  clock = new Date('2026-12-06T12:30:01Z');
  await expect(eng.apply(p.confirmationId)).rejects.toThrow(/expired/);
  expect(applied).toEqual([]);
  clock = new Date('2026-12-06T12:00:00Z');
});

test('apply with a kind restriction refuses a confirmation for another kind', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1')]);
  await expect(eng.apply(p.confirmationId, 'merge_contacts')).rejects.toThrow(/different/);
  expect(applied).toEqual([]);
});

test('if any snapshot changed since preview → nothing applied, error lists changed records', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1'), e1('r2'), e1('r3')]);
  db.r2 = { v: 222 };
  await expect(eng.apply(p.confirmationId)).rejects.toThrow(/changed.*r2/s);
  expect(applied).toEqual([]);
});

test('if a record vanished since preview → nothing applied', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1'), e1('r2')]);
  delete db.r1;
  await expect(eng.apply(p.confirmationId)).rejects.toThrow(/r1/);
  expect(applied).toEqual([]);
});

test('stops at first failure: applied / failed / notAttempted reported', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1'), e1('r2'), e1('r3')]);
  failOn = 'r2';
  const r = await eng.apply(p.confirmationId);
  expect(r.applied.map((i) => i.input.id)).toEqual(['r1']);
  expect(r.failed).toEqual({ item: e1('r2'), error: 'MPDX said no' });
  expect(r.notAttempted.map((i) => i.input.id)).toEqual(['r3']);
  expect(applied).toEqual(['r1']);
});

test('each applied item appended to changes.jsonl with before snapshot', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1', 5), e1('r2', 6)]);
  await eng.apply(p.confirmationId);
  const file = join(stateDir(), 'changes.jsonl');
  expect(existsSync(file)).toBe(true);
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({ kind: 'update_contact', accountListId: 'al', recordIds: ['r1'], before: { v: 1 }, response: { ok: true } });
  expect(lines[0].after).toEqual([{ recordId: 'r1', label: 'r1', field: 'v', before: 1, after: 5 }]);
  expect(Object.keys(lines[0]).sort()).toEqual(['accountListId', 'after', 'at', 'before', 'input', 'kind', 'recordIds', 'response', 'status']);
});

test('merge batch applies each pair in order', async () => {
  const eng = engine();
  const p = await eng.preview('al', [m('w1', 'r1'), m('r2', 'r3')]);
  const r = await eng.apply(p.confirmationId);
  expect(applied).toEqual(['r1->w1', 'r3->r2']);
  expect(r.notAttempted).toEqual([]);
  expect(p.summary).toMatch(/2 merges.*cannot be undone/);
});

test('a change-log write failure does not mark an applied change as failed', async () => {
  const eng = new WriteEngine({ client: fakeClient({}), ops: [edit], log: () => { throw new Error('disk full'); } });
  const p = await eng.preview('al', [e1('r1'), e1('r2')]);
  const r = await eng.apply(p.confirmationId);
  expect(r.applied).toHaveLength(2);
  expect(r.failed).toBeUndefined();
  expect(r.logErrors).toEqual(['disk full', 'disk full']);
});

test('rejects field batch editing the same record twice, naming it', async () =>
  await expect(engine().preview('al', [e1('r1', 5), e1('r1', 6)])).rejects.toThrow(/r1.*combine/is));

// ---- final review fixes ----
import { AuthError, ApiError } from '../../src/api/client.js';

test('expired token during apply is an AuthError, not "records changed", and the confirmation survives', async () => {
  let authOk = true;
  const authEdit = { ...edit, snapshot: async (c: any, a: any, i: any) => { if (!authOk) throw new AuthError(); return edit.snapshot(c, a, i); } };
  const eng = new WriteEngine({ client: fakeClient({}), ops: [authEdit] });
  const p = await eng.preview('al', [e1('r1')]);
  authOk = false;
  const err = await eng.apply(p.confirmationId).catch((e) => e);
  expect(err).toBeInstanceOf(AuthError);
  expect(err.message).not.toMatch(/changed/);
  authOk = true;
  const r = await eng.apply(p.confirmationId);
  expect(r.applied).toHaveLength(1);
});

test('a network/API error during the re-check is reported as-is, not as "records changed"', async () => {
  const netEdit = { ...edit, snapshot: async () => { throw new ApiError('MPDX returned HTTP 502.'); } };
  let first = true;
  const flaky = { ...edit, snapshot: async (c: any, a: any, i: any) => { if (first) { first = false; return edit.snapshot(c, a, i); } return netEdit.snapshot(); } };
  const eng = new WriteEngine({ client: fakeClient({}), ops: [flaky] });
  const p = await eng.preview('al', [e1('r1')]);
  const err = await eng.apply(p.confirmationId).catch((e) => e);
  expect(err.message).toMatch(/502/);
  expect(err.message).not.toMatch(/changed/);
});

test('failed and not-attempted items are logged with a status', async () => {
  const eng = engine();
  const p = await eng.preview('al', [e1('r1'), e1('r2'), e1('r3')]);
  failOn = 'r2';
  await eng.apply(p.confirmationId);
  const lines = readFileSync(join(stateDir(), 'changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(lines.map((l) => [l.recordIds[0], l.status])).toEqual([['r1', 'applied'], ['r2', 'failed'], ['r3', 'not_attempted']]);
  expect(lines[1].error).toBe('MPDX said no');
});

test('previewAll sees every item of its kind together, in batch order', async () => {
  const seen: number[] = [];
  const op: WriteOp<{ id: string }> = {
    ...(edit as any), kind: 'add_donation',
    previewAll: (es) => { seen.push(es.length); return es.map((e, n) => [{ recordId: e.i.id, label: 'x', field: 'n', before: null, after: n }]); },
  };
  const r = await new WriteEngine({ client: fakeClient({}), ops: [op, edit] }).preview('al', [
    { kind: 'add_donation', input: { id: 'r1' } }, e1('r3'), { kind: 'add_donation', input: { id: 'r2' } },
  ]);
  expect(seen).toEqual([2]);
  expect(r.rows.map((x) => [x.recordId, x.after])).toEqual([['r1', 0], ['r3', 9], ['r2', 1]]);
});
