import { test, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

// Slow (builds and installs): runs only with PACK_TEST=1, as CI does.
const run = process.env.PACK_TEST === '1' ? test : test.skip;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function listFiles(root: string, dir = root): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? listFiles(root, p) : [relative(root, p).split(sep).join('/')];
  });
}

run('npm run pack builds an extension with only what it needs', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  execFileSync(npm, ['run', 'pack'], { stdio: 'pipe', shell: process.platform === 'win32' });
  const file = `mpdx-for-claude-${pkg.version}.mcpb`;
  expect(existsSync(file)).toBe(true);

  const out = mkdtempSync(join(tmpdir(), 'mcpb-'));
  execFileSync(npx, ['mcpb', 'unpack', file, out], { stdio: 'pipe', shell: process.platform === 'win32' });
  const files = listFiles(out);
  const has = (p: string) => files.some((f) => f === p || f.startsWith(p + '/'));

  for (const p of ['manifest.json', 'icon.png', 'LICENSE', 'package.json', 'server/index.js', 'server/graphql', 'server/schema/schema.graphql',
    'node_modules/@modelcontextprotocol/sdk', 'node_modules/zod', 'node_modules/graphql']) expect(has(p), p).toBe(true);
  const forbidden = files.filter((f) =>
    /^(src|test|docs|scripts)\//.test(f) || /(^|\/)\.env/.test(f) || /changes\.jsonl$/.test(f) ||
    /^node_modules\/(vitest|typescript|tsx|@modelcontextprotocol\/inspector|@anthropic-ai\/mcpb)\//.test(f));
  expect(forbidden).toEqual([]);

  const m = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  expect(m.version).toBe(pkg.version);
  expect(m.display_name).toBe('MPDX for Claude (unofficial)');
  expect(m.author.name).toBe('Chris Hirt');
  expect(m.user_config.mpdx_token.sensitive).toBe(true);
  expect(m.user_config.allow_changes.default).toBe(false);
  expect(m.server.mcp_config.env).toEqual({
    MPDX_TOKEN: '${user_config.mpdx_token}',
    MPDX_ALLOW_CHANGES: '${user_config.allow_changes}',
    MPDX_MCP_EXTENSION: '1',
  });
  expect(m.compatibility.platforms).toEqual(['darwin', 'win32']);
  expect(m.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['whoami', 'lapsed_donors', 'update_contact', 'apply_batch']));
}, 300_000);
