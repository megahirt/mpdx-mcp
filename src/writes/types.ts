import type { ZodRawShape } from 'zod';
import type { GqlClient } from '../api/client.js';

export type WriteKind =
  | 'update_contact' | 'update_person' | 'update_address' | 'mark_not_duplicate'
  | 'merge_contacts' | 'merge_people'
  | 'add_donation' | 'update_donation' | 'delete_donation'
  | 'create_contact' | 'add_person' | 'delete_person' | 'delete_contact';

export interface WriteItem { kind: WriteKind; input: Record<string, any> }

export interface PreviewRow { recordId: string; label: string; field: string; before: unknown; after: unknown }

export interface WriteOp<I> {
  kind: WriteKind;
  isMerge: boolean;
  /** Input schema, used for the tool's parameters. */
  shape?: ZodRawShape;
  description?: string;
  /** Validates and normalizes input; throws with a readable message on bad input. */
  parse(input: unknown): I;
  /** Record IDs this change touches (merge collision checks). */
  recordIds(i: I): string[];
  /** Current state of everything the change touches; throws if a record no longer exists. */
  snapshot(c: GqlClient, accountListId: string, i: I): Promise<unknown>;
  preview(i: I, snap: unknown): PreviewRow[];
  /** Optional: preview every item of this kind in a batch together (batch order); replaces per-item preview. */
  previewAll?(entries: { i: I; snap: unknown }[]): PreviewRow[][];
  /** `snap` is the snapshot taken at preview time and re-verified unchanged just before applying. */
  apply(c: GqlClient, accountListId: string, i: I, snap: unknown): Promise<unknown>;
}

export interface ApplyResult {
  applied: WriteItem[];
  failed?: { item: WriteItem; error: string };
  notAttempted: WriteItem[];
  /** Change-log write failures; the changes themselves were applied. */
  logErrors?: string[];
}
