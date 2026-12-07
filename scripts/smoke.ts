/**
 * Live, read-only check against MPDX with the saved token. Prints counts only, never names.
 * Run: npx tsx scripts/smoke.ts
 */
import { createClient } from '../src/api/client.js';
import { whoami } from '../src/tools/account.js';
import { searchContacts, getContact } from '../src/tools/contacts.js';
import { givingSummary } from '../src/tools/giving.js';
import { findContactDuplicates, findPersonDuplicates, findDataIssues, type IssueKind } from '../src/tools/issues.js';
import { runQuery } from '../src/tools/query.js';
import { listDesignationAccounts, findDonationDuplicates } from '../src/tools/donations.js';
import { lapsedDonors, givingTrends } from '../src/tools/reports.js';

const client = createClient();
let failures = 0;
async function check(name: string, fn: () => Promise<string>) {
  try {
    console.log(`ok    ${name}: ${await fn()}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const me = await whoami(client);
console.log(`ok    whoami: ${me.accountLists.length} account list(s), token expires ${me.tokenExpiresAt}`);
const accountListId = me.defaultAccountListId ?? me.accountLists[0].id;

let firstId: string | undefined;
await check('search_contacts', async () => {
  const r = await searchContacts(client, { accountListId, limit: 5 });
  firstId = r.contacts[0]?.id;
  return `${r.contacts.length} of ${r.totalCount}`;
});
await check('get_contact', async () => {
  if (!firstId) return 'skipped (no contacts)';
  const c = await getContact(client, { accountListId, contactId: firstId });
  return `${c.people.length} people, ${c.addresses.length} addresses, ${c.donationCount} donations`;
});
const to = new Date().toISOString().slice(0, 10);
const from = new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10);
await check('giving_summary (12 months by month)', async () => {
  const r = await givingSummary(client, { accountListId, from, to, groupBy: 'month' });
  return `${r.rows.length} months, ${r.count} gifts, total ${r.total.amount} ${r.total.currency ?? ''}, truncated ${r.truncated}`;
});
await check('find_contact_duplicates', async () => `${(await findContactDuplicates(client, { accountListId })).pairs.length} pairs`);
await check('find_person_duplicates', async () => `${(await findPersonDuplicates(client, { accountListId })).pairs.length} pairs`);
for (const kind of ['invalid_emails', 'invalid_phones', 'mailing_addresses', 'commitment_info', 'send_newsletter'] as IssueKind[]) {
  await check(`find_data_issues ${kind}`, async () => `${(await findDataIssues(client, { accountListId, kind })).items.length} items`);
}
await check('run_query', async () => {
  const r: any = await runQuery(client, { query: 'query C($accountListId: ID!) { contacts(accountListId: $accountListId, first: 1) { totalCount } }', accountListId });
  return `totalCount ${r.data.contacts.totalCount}`;
});

await check('list_designation_accounts', async () => `${(await listDesignationAccounts(client, { accountListId })).designationAccounts.length} accounts`);
await check('find_donation_duplicates (24 months)', async () => {
  const r = await findDonationDuplicates(client, { accountListId });
  return `${r.pairs.length} pairs, truncated ${r.truncated}`;
});
await check('lapsed_donors (36 months)', async () => {
  const r = await lapsedDonors(client, { accountListId });
  return `${r.lapsed.length} lapsed, ${r.atRisk.length} at risk, ${r.oneTimeGivers.length} one-time, truncated ${r.truncated}`;
});
await check('giving_trends (12 months)', async () => {
  const r = await givingTrends(client, { accountListId, from, to });
  const s = r.series.reduce((a, p) => ({ n: a.n + p.newDonors, l: a.l + p.lostDonors }), { n: 0, l: 0 });
  return `${r.series.length} periods, ${s.n} new, ${s.l} lost, truncated ${r.truncated}`;
});

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
