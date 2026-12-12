import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { decodeJwtExp } from '../auth/jwt.js';
import { readToken } from '../auth/token.js';
import { changesAllowed } from '../runtime.js';
import { SETTINGS_HINT } from '../auth/notices.js';

export const CHANGES_OFF_HINT = `Changes are turned off. To allow them, open ${SETTINGS_HINT} and switch on Allow changes, then start a new chat.`;
import { listAccountLists, readConfig, writeConfig } from '../config.js';
import { op } from '../graphql/ops.js';
import type { Registrar } from '../server.js';

export async function whoami(client: GqlClient, getToken: () => Promise<string | null> = () => readToken()) {
  const d = await client.request(op('Whoami'), {}, 'Whoami');
  const token = await getToken();
  const exp = token ? decodeJwtExp(token) : null;
  return {
    user: d.user,
    accountLists: d.accountLists.nodes,
    defaultAccountListId: readConfig().defaultAccountListId ?? null,
    tokenExpiresAt: exp ? exp.toISOString() : null,
    changesAllowed: changesAllowed(),
    ...(changesAllowed() ? {} : { changesHint: CHANGES_OFF_HINT }),
  };
}

export async function setDefaultAccountList(client: GqlClient, accountListId: string) {
  const lists = await listAccountLists(client);
  if (!lists.some((l) => l.id === accountListId)) {
    throw new Error(`${accountListId} is not one of your account lists: ${lists.map((l) => l.id).join(', ')}`);
  }
  writeConfig({ ...readConfig(), defaultAccountListId: accountListId });
  return { defaultAccountListId: accountListId };
}

export const registerAccountTools: Registrar = (tool, { client }) => {
  tool('whoami', 'Who is signed in to MPDX, their account lists, the default account list, when the saved token expires, and whether changes are allowed. If changesAllowed is false and the user asks to change something, tell them changesHint.', {}, () => whoami(client));
  tool('list_account_lists', 'List the MPDX account lists you can access (id, name, currency).', {}, () => listAccountLists(client));
  tool(
    'set_default_account_list',
    'Set which account list tools use when accountListId is not given.',
    { accountListId: z.string() },
    ({ accountListId }) => setDefaultAccountList(client, accountListId),
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  );
};
