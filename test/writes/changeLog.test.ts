import { test, expect, beforeEach } from 'vitest';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendChange, changeLogPath } from '../../src/writes/changeLog.js';

beforeEach(() => { process.env.MPDX_MCP_HOME = mkdtempSync(join(tmpdir(), 'mpdx-mcp-')); });

test('change log is created owner-only (0600)', () => {
  appendChange({ at: 't', kind: 'update_contact', accountListId: 'al', recordIds: ['c1'], input: {}, before: {}, after: [], response: {}, status: 'applied' });
  expect(statSync(changeLogPath()).mode & 0o777).toBe(0o600);
});
