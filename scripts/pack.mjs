// Builds mpdx-for-claude-<version>.mcpb from dist/ (run `npm run build` first; `npm run pack` does both).
// Layout: manifest.json, icon.png, LICENSE, package.json, package-lock.json, server/ (= dist), node_modules/ (production only).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { packVersion } from './pack-version.mjs';

const STAGE = '.pack';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
// MPDX_PACK_VERSION: the release tag, e.g. v0.3.0-beta.1 (set by the release workflow).
const version = packVersion(pkg.version, process.env.MPDX_PACK_VERSION?.replace(/^v/, ''));
const out = `mpdx-for-claude-${version}.mcpb`;

/** Every tool the server can offer (changes allowed), with the first sentence of its description. */
async function toolList() {
  const { buildServer } = await import(pathToFileURL(resolve('dist/server.js')).href);
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const unused = async () => { throw new Error('not used while packing'); };
  const server = buildServer({ client: { request: unused, rest: unused } }, {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'pack', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => ({ name: t.name, description: (t.description ?? '').split(/(?<=\.)\s/)[0] }));
}

rmSync(STAGE, { recursive: true, force: true });
rmSync(out, { force: true });
mkdirSync(STAGE);
cpSync('dist', `${STAGE}/server`, { recursive: true });
for (const f of ['icon.png', 'LICENSE', 'package-lock.json']) cpSync(f, `${STAGE}/${f}`);
const { devDependencies, scripts, bin, directories, ...rest } = pkg;
const runtimePkg = { ...rest, version };
writeFileSync(`${STAGE}/package.json`, JSON.stringify(runtimePkg, null, 2) + '\n');

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
manifest.version = version;
manifest.tools = await toolList();
writeFileSync(`${STAGE}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n');

const shell = process.platform === 'win32';
execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: STAGE, stdio: 'inherit', shell });
const mcpb = resolve('node_modules/@anthropic-ai/mcpb/dist/cli/cli.js');
execFileSync(process.execPath, [mcpb, 'validate', `${STAGE}/manifest.json`], { stdio: 'inherit' });
execFileSync(process.execPath, [mcpb, 'pack', STAGE, out], { stdio: 'inherit' });
console.log(`Built ${out}`);
