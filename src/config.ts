import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ApiError, type GqlClient } from './api/client.js';
import { op } from './graphql/ops.js';

export interface Config { defaultAccountListId?: string }

export function stateDir(): string {
  const dir = process.env.MPDX_MCP_HOME ?? join(homedir(), '.mpdx-mcp');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
const configPath = () => join(stateDir(), 'config.json');

export function readConfig(): Config {
  return existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), 'utf8')) : {};
}
export function writeConfig(c: Config): void {
  writeFileSync(configPath(), JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
}

export async function listAccountLists(client: GqlClient): Promise<{ id: string; name: string; currency: string }[]> {
  const d = await client.request(op('AccountLists'), {}, 'AccountLists');
  return d.accountLists.nodes;
}

/** explicit → config default → the only account list → error. */
export async function resolveAccountListId(client: GqlClient, explicit?: string): Promise<string> {
  if (explicit) return explicit;
  const def = readConfig().defaultAccountListId;
  if (def) return def;
  const lists = await listAccountLists(client);
  if (lists.length === 1) return lists[0].id;
  if (lists.length === 0) throw new ApiError('Your MPDX user has no account lists.');
  throw new ApiError(
    `You have ${lists.length} account lists (${lists.map((l) => `${l.name} = ${l.id}`).join(', ')}); pass accountListId or set a default with set_default_account_list.`,
  );
}
