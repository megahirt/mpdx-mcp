import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChange, changeLogPath } from '../../src/writes/changeLog.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

// Windows has no POSIX file modes; the profile folder's permissions protect the log there.
test.skipIf(process.platform === 'win32')('change log is created owner-only (0600)', () => {
  appendChange({ at: 't', kind: 'update_contact', accountListId: 'al', recordIds: ['c1'], input: {}, before: {}, after: [], response: {}, status: 'applied' });
  expect(statSync(changeLogPath()).mode & 0o777).toBe(0o600);
});

test('readChanges returns [] when no log exists and skips bad lines', async () => {
  const { readChanges } = await import('../../src/writes/changeLog.js');
  expect(readChanges()).toEqual([]);
  appendChange({ at: 't', kind: 'update_contact', accountListId: 'al', recordIds: ['c1'], input: {}, before: {}, after: [], response: {}, status: 'applied' });
  const { appendFileSync } = await import('node:fs');
  appendFileSync(changeLogPath(), 'not json\n');
  expect(readChanges().map((e) => e.recordIds)).toEqual([['c1']]);
});
