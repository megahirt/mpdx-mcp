import type { GqlClient } from '../api/client.js';

export type WriteKind =
  | 'update_contact' | 'update_person' | 'update_address' | 'mark_not_duplicate'
  | 'merge_contacts' | 'merge_people';

export interface WriteItem { kind: WriteKind; input: Record<string, any> }

export interface PreviewRow { recordId: string; label: string; field: string; before: unknown; after: unknown }

export interface WriteOp<I> {
  kind: WriteKind;
  isMerge: boolean;
  /** Validates and normalizes input; throws with a readable message on bad input. */
  parse(input: unknown): I;
  /** Record IDs this change touches (merge collision checks). */
  recordIds(i: I): string[];
  /** Current state of everything the change touches; throws if a record no longer exists. */
  snapshot(c: GqlClient, accountListId: string, i: I): Promise<unknown>;
  preview(i: I, snap: unknown): PreviewRow[];
  apply(c: GqlClient, accountListId: string, i: I): Promise<unknown>;
}

export interface ApplyResult {
  applied: WriteItem[];
  failed?: { item: WriteItem; error: string };
  notAttempted: WriteItem[];
  /** Change-log write failures; the changes themselves were applied. */
  logErrors?: string[];
}
