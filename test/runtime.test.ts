import { test, expect } from 'vitest';
import { isExtension, changesAllowed } from '../src/runtime.js';

const ext = (allow?: string) => ({ MPDX_MCP_EXTENSION: '1', ...(allow === undefined ? {} : { MPDX_ALLOW_CHANGES: allow }) });

test('isExtension', () => {
  expect(isExtension({})).toBe(false);
  expect(isExtension({ MPDX_MCP_EXTENSION: '1' })).toBe(true);
});
test('outside the extension, changes are always allowed', () => expect(changesAllowed({})).toBe(true));
test('in the extension, changes are off unless the switch reads true', () => {
  expect(changesAllowed(ext())).toBe(false);
  for (const v of ['false', '', '${user_config.allow_changes}', '1', 'yes']) expect(changesAllowed(ext(v))).toBe(false);
  for (const v of ['true', 'TRUE', ' true ']) expect(changesAllowed(ext(v))).toBe(true);
});
