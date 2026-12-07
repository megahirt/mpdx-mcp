import { appendFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from '../config.js';
import type { PreviewRow, WriteKind } from './types.js';

export interface ChangeEntry {
  at: string;
  kind: WriteKind;
  accountListId: string;
  recordIds: string[];
  input: unknown;
  before: unknown;
  after: PreviewRow[];
  response: unknown;
  status: 'applied' | 'failed' | 'not_attempted';
  error?: string;
}
export type ChangeLog = (e: ChangeEntry) => void;

export const changeLogPath = () => join(stateDir(), 'changes.jsonl');

/** Appends one JSON line per applied change to ~/.mpdx-mcp/changes.jsonl (owner-only permissions). */
export const appendChange: ChangeLog = (e) => {
  appendFileSync(changeLogPath(), JSON.stringify(e) + '\n', { mode: 0o600 });
  chmodSync(changeLogPath(), 0o600);
};

/** Every entry in the change log, oldest first. Unreadable lines are skipped; no log → []. */
export function readChanges(): ChangeEntry[] {
  if (!existsSync(changeLogPath())) return [];
  const out: ChangeEntry[] = [];
  for (const line of readFileSync(changeLogPath(), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip */ }
  }
  return out;
}
