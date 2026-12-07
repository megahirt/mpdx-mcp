import { z } from 'zod';
import type { GqlClient } from '../api/client.js';
import { resolveAccountListId } from '../config.js';
import { op } from '../graphql/ops.js';
import { readChanges } from '../writes/changeLog.js';
import type { Registrar } from '../server.js';

/** Ids of gifts this server added (applied add_donation entries in the change log). */
export function createdDonationIds(): Set<string> {
  const ids = new Set<string>();
  for (const e of readChanges()) {
    const id = (e.response as any)?.donation?.id;
    if (e.kind === 'add_donation' && e.status === 'applied' && id) ids.add(id);
  }
  return ids;
}

/** A gift is manual (hand-entered) when it has no sync id, or when this server created it. */
export const isManual = (d: { id: string; remoteId: string | null }, created: Set<string>) => !d.remoteId || created.has(d.id);

export interface DesignationAccount { id: string; name: string; accountNumber: string }
export interface AccountBasics { currency: string; designationAccounts: DesignationAccount[]; organizations: { id: string; name: string }[] }

export async function fetchAccountBasics(client: GqlClient, accountListId: string): Promise<AccountBasics> {
  const d = await client.request(op('AccountBasics'), { accountListId }, 'AccountBasics');
  return {
    currency: d.accountList.currency,
    designationAccounts: d.accountList.designationAccounts.map(({ id, name, accountNumber }: any) => ({ id, name, accountNumber })),
    organizations: d.userOrganizationAccounts.map((o: any) => o.organization),
  };
}

export async function listDesignationAccounts(client: GqlClient, args: { accountListId?: string }) {
  const { currency, designationAccounts } = await fetchAccountBasics(client, await resolveAccountListId(client, args.accountListId));
  return { currency, designationAccounts };
}

const acct = { accountListId: z.string().optional().describe('Defaults to your default/only account list') };

export const registerDonationTools: Registrar = (tool, { client }) => {
  tool(
    'list_designation_accounts',
    'List designation accounts (id, name, account number) and the account list currency. Use it to pick designationAccountId for add_donation.',
    acct,
    (args) => listDesignationAccounts(client, args),
  );
};
