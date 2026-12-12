import { createHash, randomUUID } from 'node:crypto';
import { AuthError, ApiError, type GqlClient } from '../api/client.js';
import { appendChange, type ChangeLog } from './changeLog.js';
import type { ApplyResult, PreviewRow, WriteItem, WriteKind, WriteOp } from './types.js';

export const FIELD_BATCH_CAP = 100;
export const MERGE_BATCH_CAP = 25;
export const CONFIRMATION_TTL_MS = 30 * 60 * 1000;

const FRESH = 'Make a fresh preview and ask the user again.';

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as any)[k])]));
  }
  return v;
}
export const fingerprint = (snap: unknown) => createHash('sha256').update(JSON.stringify(stable(snap))).digest('hex');

interface Prepared { item: WriteItem; op: WriteOp<any>; parsed: any; snapshot: unknown; fp: string; rows: PreviewRow[] }
interface Pending { accountListId: string; prepared: Prepared[]; expiresAt: Date }

export class WriteEngine {
  private client: GqlClient;
  private ops: Map<WriteKind, WriteOp<any>>;
  private now: () => Date;
  private log: ChangeLog;
  private pending = new Map<string, Pending>();

  constructor(deps: { client: GqlClient; ops: WriteOp<any>[]; now?: () => Date; log?: ChangeLog }) {
    this.client = deps.client;
    this.ops = new Map(deps.ops.map((o) => [o.kind, o]));
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? appendChange;
  }

  async preview(accountListId: string, items: WriteItem[]) {
    if (!items.length) throw new Error('A change set needs at least one change.');
    const parsed = items.map((item) => {
      const op = this.ops.get(item.kind);
      if (!op) throw new Error(`Unknown change type "${item.kind}".`);
      return { item, op, parsed: op.parse(item.input) };
    });

    const merges = parsed.filter((p) => p.op.isMerge).length;
    if (merges && merges !== parsed.length) {
      throw new Error('A batch must be either all merges or all field edits. Split it into two batches.');
    }
    const isMerge = merges > 0;
    const cap = isMerge ? MERGE_BATCH_CAP : FIELD_BATCH_CAP;
    if (parsed.length > cap) {
      throw new Error(`Too many changes in one batch: ${parsed.length}. The limit is ${cap} ${isMerge ? 'merges' : 'field edits'}; split it up.`);
    }
    const seen = new Map<string, number>();
    for (const p of parsed) for (const id of p.op.recordIds(p.parsed)) seen.set(id, (seen.get(id) ?? 0) + 1);
    const dupes = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
    if (dupes.length) {
      throw new Error(
        isMerge
          ? `These records appear in more than one merge pair: ${dupes.join(', ')}. Put chained merges in a follow-up batch.`
          : `These records are edited more than once: ${dupes.join(', ')}. Combine the changes for each record into one edit.`,
      );
    }

    const prepared: Prepared[] = [];
    for (const p of parsed) {
      const snapshot = await p.op.snapshot(this.client, accountListId, p.parsed);
      prepared.push({ ...p, snapshot, fp: fingerprint(snapshot), rows: [] });
    }
    for (const op of new Set(prepared.map((p) => p.op))) {
      const mine = prepared.filter((p) => p.op === op);
      if (op.previewAll) {
        const rows = op.previewAll(mine.map((p) => ({ i: p.parsed, snap: p.snapshot })));
        mine.forEach((p, n) => { p.rows = rows[n] ?? []; });
      } else {
        for (const p of mine) p.rows = op.preview(p.parsed, p.snapshot);
      }
    }

    const confirmationId = randomUUID();
    const expiresAt = new Date(this.now().getTime() + CONFIRMATION_TTL_MS);
    this.pending.set(confirmationId, { accountListId, prepared, expiresAt });
    const records = new Set(prepared.flatMap((p) => p.op.recordIds(p.parsed))).size;
    const summary = isMerge
      ? `${prepared.length} merge${prepared.length === 1 ? '' : 's'}. MPDX decides how fields combine, and merges cannot be undone.`
      : `${prepared.length} field edit${prepared.length === 1 ? '' : 's'} on ${records} record${records === 1 ? '' : 's'}.`;
    return { confirmationId, rows: prepared.flatMap((p) => p.rows), summary, expiresAt: expiresAt.toISOString() };
  }

  /** Applies a previewed change set. `kind`, when given, must match every change in it. */
  async apply(confirmationId: string, kind?: WriteKind): Promise<ApplyResult> {
    const pending = this.pending.get(confirmationId);
    if (!pending) throw new Error(`Unknown or already-used confirmationId. ${FRESH}`);
    if (kind && pending.prepared.some((p) => p.item.kind !== kind)) {
      throw new Error(`That confirmationId is for a different change (${pending.prepared[0].item.kind}), not ${kind}. Use apply_batch or the matching tool.`);
    }
    this.pending.delete(confirmationId);
    if (this.now() > pending.expiresAt) throw new Error(`That confirmation expired (30 minutes). ${FRESH}`);

    const changed: string[] = [];
    for (const p of pending.prepared) {
      const ids = p.op.recordIds(p.parsed).join(' + ');
      let now: unknown;
      try {
        now = await p.op.snapshot(this.client, pending.accountListId, p.parsed);
      } catch (err) {
        // Sign-in and connection problems are not "the record changed": report them as they are and
        // keep the confirmation so it can be applied after fixing the problem.
        if (err instanceof AuthError || (err instanceof ApiError && !/not found/i.test(err.message))) {
          this.pending.set(confirmationId, pending);
          throw err;
        }
        changed.push(`${ids} (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      if (fingerprint(now) !== p.fp) changed.push(ids);
    }
    if (changed.length) {
      throw new Error(`Nothing was applied: these records changed or disappeared since the preview: ${changed.join('; ')}. ${FRESH}`);
    }

    const result: ApplyResult = { applied: [], notAttempted: [] };
    const record = (p: Prepared, status: 'applied' | 'failed' | 'not_attempted', response: unknown, error?: string) => {
      try {
        this.log({
          at: this.now().toISOString(), kind: p.item.kind, accountListId: pending.accountListId,
          recordIds: p.op.recordIds(p.parsed), input: p.parsed, before: p.snapshot, after: p.rows, response, status,
          ...(error ? { error } : {}),
        });
      } catch (err) {
        (result.logErrors ??= []).push(err instanceof Error ? err.message : String(err));
      }
    };
    for (let i = 0; i < pending.prepared.length; i++) {
      const p = pending.prepared[i];
      let response: unknown;
      try {
        response = await p.op.apply(this.client, pending.accountListId, p.parsed, p.snapshot);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        result.failed = { item: p.item, error };
        record(p, 'failed', null, error);
        const rest = pending.prepared.slice(i + 1);
        result.notAttempted = rest.map((x) => x.item);
        for (const x of rest) record(x, 'not_attempted', null);
        break;
      }
      result.applied.push(p.item);
      record(p, 'applied', response);
    }
    return result;
  }
}
