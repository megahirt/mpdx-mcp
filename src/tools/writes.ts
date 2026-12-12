import { z } from 'zod';
import { resolveAccountListId } from '../config.js';
import { WriteEngine } from '../writes/engine.js';
import { fieldOps } from '../writes/ops/fieldOps.js';
import { mergeOps } from '../writes/ops/mergeOps.js';
import { donationOps } from '../writes/ops/donationOps.js';
import { contactOps } from '../writes/ops/contactOps.js';
import type { WriteKind, WriteOp } from '../writes/types.js';
import type { Registrar } from '../server.js';

export const APPROVAL_RULE =
  'Show the preview to the user and wait for their explicit yes in chat before calling again with confirmationId.';

const WRITE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

export function makeWriteRegistrar(ops: WriteOp<any>[]): Registrar {
  return (tool, { client }) => {
    const engine = new WriteEngine({ client, ops });
    const kinds = ops.map((o) => o.kind) as [WriteKind, ...WriteKind[]];

    for (const o of ops) {
      const inputShape = Object.fromEntries(
        Object.entries(o.shape ?? {}).map(([k, v]) => [k, (v as z.ZodType).optional()]),
      );
      tool(
        o.kind,
        `${o.description ?? ''} Two steps: call without confirmationId to get a preview (nothing changes), then call with only the returned confirmationId to apply exactly what was previewed. ${APPROVAL_RULE} Confirmations expire after 30 minutes and are refused if the records changed since the preview.`,
        { accountListId: z.string().optional(), confirmationId: z.string().optional(), ...inputShape },
        async ({ accountListId, confirmationId, ...input }: any) => {
          if (confirmationId) {
            const extra = Object.keys(input).filter((k) => input[k] !== undefined);
            if (extra.length || accountListId) {
              throw new Error(`Send only the confirmationId to apply a preview (also got: ${[...extra, ...(accountListId ? ['accountListId'] : [])].join(', ')}). To change what is applied, make a new preview.`);
            }
            return engine.apply(confirmationId, o.kind);
          }
          return engine.preview(await resolveAccountListId(client, accountListId), [{ kind: o.kind, input }]);
        },
        WRITE,
      );
    }

    tool(
      'preview_batch',
      `Preview many changes at once for a single approval. Items are {kind, input} where kind is one of ${kinds.join(', ')} and input is that tool's arguments (without confirmationId). A batch is all merges (max 25) or all field edits (max 100); each record may appear only once. Returns one table of before/after rows and one confirmationId. Nothing changes. ${APPROVAL_RULE}`,
      {
        accountListId: z.string().optional(),
        items: z.array(z.object({ kind: z.enum(kinds), input: z.record(z.string(), z.unknown()) })).min(1),
      },
      async ({ accountListId, items }) => engine.preview(await resolveAccountListId(client, accountListId), items as any),
      WRITE,
    );
    tool(
      'apply_batch',
      `Apply a change set previewed with preview_batch. Every record is re-checked first; if any changed, nothing is applied. Changes then run in order and stop at the first failure, reporting applied / failed / notAttempted. ${APPROVAL_RULE}`,
      { confirmationId: z.string() },
      ({ confirmationId }) => engine.apply(confirmationId),
      WRITE,
    );
  };
}

export const registerWriteTools: Registrar = makeWriteRegistrar([...fieldOps, ...mergeOps, ...donationOps, ...contactOps]);
