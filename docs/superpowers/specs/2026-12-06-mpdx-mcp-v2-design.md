# MPDX MCP server v2: donations, contacts and reports — design

Date: 2026-12-06 · Status: approved by Chris 2026-12-07 · Builds on: `2026-12-06-mpdx-mcp-design.md` (v1, shipped)

## Intent

Chris wants the `mpdx` connector to go beyond cleanup and cover more of what he does in MPDX. His priorities, in order:

1. **Donations**: mostly **adding gifts that didn't come through the organization sync**. A hand-entered gift can later also arrive through the sync, so it **can show up twice**.
2. **Contacts**: creating contacts and people, removing them.
3. **Reports**: mostly **following up on lapsed donors**, and **digging into donations with visualizations**.

Tasks, appeals, account settings and staff HR/payroll are out of scope for v2.

## Goals

- Add one gift, or a stack of gifts, by describing it in plain language, with a preview and one approval.
- Catch double entry: before adding a gift, and afterwards when the sync delivers a copy.
- Create a new partner (contact + people) in one step, typically right before entering their first gift.
- A lapsed-donor list based on each donor's own giving rhythm, ready for follow-up.
- Clean, complete giving data shaped for charts, so Claude can visualize trends.

## Non-goals

- Drawing charts in the server. Claude draws them (Claude Desktop artifacts, Claude Code charts) from the data the tools return.
- A dashboard UI inside the connector (MCP Apps). Rejected as approach C.
- A generic "any mutation" write tool. Approach B, possibly later for the long tail (tasks, appeals).
- Tasks, appeals, pledges, account settings, staff HR/payroll, fund transfers.

## Anti-goals

- Any gift added, edited or deleted without a preview and Chris's yes in chat (the v1 rule applies unchanged).
- Deleting or rewriting a **synced** gift, which would fight the next sync or put MPDX out of step with the organization's records.
- Silently creating a donor account for a contact who already has one.
- A lapsed-donor list that misses irregular givers (e.g. a yearly Christmas giver) or flags donors who are simply between their usual gifts.
- Totals in charts that are quietly incomplete (v1 rule: report `truncated`).

## Constraints and facts found

- **Add a gift**: `createDonation(input: { accountListId, attributes: DonationCreateInput })`. Required: `amount`, `currency`, `donationDate`, `designationAccountId`, `donorAccountId`. Optional: `appealId`, `appealAmount`, `paymentMethod`, `memo`, `motivation`.
- **Edit/delete a gift**: `updateDonation` (single), `updateDonations` (bulk), `deleteDonation(id)`. `Donation.remoteId` is set for synced gifts; a hand-entered gift has no `remoteId`. **Checked live (read-only, 2026-12-06):** of 4,988 gifts since 2021 on Chris's account, 4,985 have a `remoteId` (shape `digits:digits`) and 3 have none (payment method empty, consistent with hand entry). *(Claude's call: the build's first live step adds one test gift via `createDonation`, confirms `remoteId` is empty, then deletes it. If MPDX does set one, fall back to treating gifts this server created — ids recorded in the change log — as manual.)*
- **Designation accounts**: `AccountList.designationAccounts` (`id`, `name`, `accountNumber`).
- **Donor accounts**: MPDX's own Add Donation form requires picking an existing donor ("partner") account; it does not create one. A donor account can be attached to a contact with `updateContact(attributes: { id, donorAccount: { accountNumber, name, organizationId } })`. `organizationId` comes from `userOrganizationAccounts` (`organization { id name }`).
- **Contacts and people**: `createContact` (`name` required, plus status, newsletter, pledge fields, tags, notes, greetings…), `createPerson` (`contactId`, `firstName` required, plus names, birthday/anniversary day/month/year, emails, phones…), `deletePerson(id)`, `deleteContact(id)`, `createAddress` (v1 already uses it).
- **Reports**: GraphQL has `reportsDonationHistories`, `reportsDonorCurrencyDonations`, `partnerGivingAnalysis`, `reportsTagHistories`, `reportsPeopleWithBirthdays`/`Anniversaries`, `financialAccounts`. Contact filters include `stoppedGivingRange`, `pledgeLateBy`, `startedGivingRange`. The existing `run_query` covers ad-hoc use of all of these.
- **Existing machinery to reuse**: v1's `WriteEngine` (preview → confirmationId → re-check → apply → change log), batch caps and same-record rule, `paginateAll`, `fetchContactSnapshot`, `get_donations`/`giving_summary`.

## Approaches considered

- **A. Purpose-built tools on the existing connector (chosen).** ~10 new tools using the v1 write engine and conventions. Clear previews, safe donation handling, ~30 tools in total. Chris chose this.
- **B. One generic write tool for any MPDX mutation.** Broad coverage fast, but previews would be raw input with no before/after, and mistakes are likelier. Poor fit for donations. Possible later for tasks/appeals.
- **C. An MCP App dashboard rendered inside Claude Desktop.** Polished, but much more work, client-dependent, and Claude already charts well from good data.

## Design

### Donations

**`add_donation`** (write engine; batchable as a field-edit-style change, cap 100):
- Input: `contactId`, `amount`, `donationDate` (YYYY-MM-DD), optional `currency` (default: the account list currency), `designationAccountId` (default: the only designation account; required if several), `donorAccountId` (default: the contact's only donor account; required if several), `appealId`, `appealAmount`, `paymentMethod`, `memo`, `motivation`.
- **No donor account on the contact**: the preview says a donor account will be created and attached (name = contact name; organization = Chris's only organization account, else `organizationId` required; **account number = a clearly labeled placeholder, `MANUAL-` + the contact's last name + a short unique suffix, e.g. `MANUAL-Smith-7K2Q`** — Chris decided. The preview notes that if the sync later brings this donor in under their real account number, MPDX may hold two donor accounts for them; `find_donation_duplicates` and a contact merge clean that up), then the gift is added. Both steps are logged; if creating the gift fails after the donor account was created, the result says so.
- **Double-entry warning**: the preview lists any existing gift on the same donor account(s) with the same amount within ±14 days of the date, synced or manual, and flags it plainly. The warning does not block; Chris decides.
- Preview row shows contact, donor account, designation, date, amount + currency, appeal, payment method, memo.
- Snapshot for the stale check: the contact's donor accounts + the nearby-gift list (so a gift arriving between preview and apply triggers a fresh preview).
- **Several gifts for one contact in one batch** *(Claude's call)*: each gift is its own record (record id = `contactId + date + amount`), so a stack of missed monthly gifts from one donor is one batch. The donor account is resolved **at apply time**: if the contact had none at preview and now has exactly one that this batch created, later gifts reuse it, so at most one donor account is created per contact per batch. The preview shows "new donor account" once for that contact. The double-entry warning also compares gifts within the batch (same contact, same amount, within ±14 days).

**`update_donation`** (write engine, batchable):
- Manual gifts (no `remoteId`): any field of `DonationUpdateInput`.
- Synced gifts: only `appealId`, `appealAmount`, `memo`, `motivation`. Other fields are rejected at preview with a message explaining why.
- Preview: before → after per field, with the donor name and date for context.

**`delete_donation`** (write engine, batchable):
- Manual gifts only. Synced gifts are refused with a message (they'd come back or put MPDX out of step).
- Preview shows the full gift; the change log keeps it so it can be re-entered.

**`find_donation_duplicates`** (read):
- Pairs a manual gift (no `remoteId`) with a synced gift on the same donor account **or another donor account of the same contact** (so a `MANUAL-` placeholder pairs with the real one), same amount (original currency) within ±14 days. *(Updated after final review, 2026-12-07.)* Default search window: last 24 months; `from`/`to` optional.
- Each pair: both gifts side by side (date, amount, designation, appeal, memo, ids), days apart, contact name. Fix by `delete_donation` on the manual one (which batch-previews fine).

**`list_designation_accounts`** (read): id, name, account number. Small helper so Claude can pick or default.

### Contacts

**New partner + first gift = two approvals** (Chris decided): Claude previews `create_contact`, gets a yes and applies it, then previews `add_donation` for the new contact. No cross-item references in batches; the engine is unchanged.

**`create_contact`** (write engine, batchable): `name` (MPDX "Last, First and Spouse" style; Claude proposes it), optional status, newsletter, pledge fields, tags, notes, greeting/envelope greeting, plus `people[]` (first/last name, emails, phones, birthday/anniversary day/month/year) and an optional `address`. Applied as createContact → createPerson ×n → createAddress. Preview shows the full new record. If a later step fails, the result reports what was created so far (logged); no automatic rollback.
- Duplicate warning in the preview: existing contacts whose name or any email/phone matches (uses `search_contacts` wildcard search). Does not block.
- Batch: a list of new contacts → one table, one approval. The same-record rule treats each new contact as its own record.

**`add_person`** (write engine): add a person to an existing contact (same person fields as above).

**`delete_person`** (write engine): preview shows the person with emails/phones; the change log keeps them.

**`delete_contact`** (write engine, batchable):
- Preview shows people, addresses, donor accounts, gift count/total, tags, notes length.
- **A contact with any gifts is refused** (Chris decided), with a message pointing to `find_contact_duplicates` / `merge_contacts` instead.
- The change log keeps the full contact snapshot.

### Reports

**`lapsed_donors`** (read):
- For each contact with gifts in the last 36 months (default window): compute the **usual gap** from their gift history; fall back to `pledgeFrequency` when there are fewer than 3 gifts.
- **Missed gifts** = how many usual gaps have passed since the last gift, with a grace of 25% of the gap (so a monthly giver whose gift is a few days late is not flagged).
- **Lapsed** = missed ≥ 2 (Chris's definition). **At risk** = missed exactly 1 (Claude's proposal; returned as a separate list).
- Each row: contact, status, usual frequency (and whether from history or pledge), last gift date + amount, missed count, giving last 12 months and prior 12 months, pledge amount/frequency, primary phone and email, tags.
- **Few gifts** *(Claude's call)*: 2+ gifts → usual gap = median gap between gifts (with exactly 2 gifts, the gap between them); 1 gift with a pledge frequency → the pledge frequency; 1 gift and no pledge → not lapsed, listed separately as **one-time givers** (last 36 months) so they can still get a thank-you or follow-up. `giving_trends` uses the same rule for "lost donors" and never counts one-time givers as lost.
- Sorted by annualized value lost (largest first). Totals use converted amounts (v1 rule).
- Contacts with status that already marks them inactive (e.g. `NOT_INTERESTED`, `NEVER_ASK`) are excluded by default; `includeInactive` flag to include them. *(Builder: confirm StatusEnum values.)*

**`giving_trends`** (read): chart-ready series over a date range, by month (default) or year:
- total given, gift count, distinct donors, new donors (first-ever gift in that period), lost donors (became lapsed in that period by the same rule), and a rolling 12-month average of totals.
- Optional breakdown by designation or appeal.
- Returns plain arrays (`[{ period, total, ... }]`) with currency, plus `truncated`.

**Charts**: tool descriptions tell Claude that results are meant to be charted on request (Claude Desktop artifacts / Claude Code charts). The server draws nothing.

Existing `get_donations`, `giving_summary`, `search_contacts` (with `stoppedGivingRange`, `pledgeLateBy`), and `run_query` (for MPDX's built-in report queries) stay as they are.

### Shared changes

- `WriteKind` gains: `add_donation`, `update_donation`, `delete_donation`, `create_contact`, `add_person`, `delete_person`, `delete_contact`. All go through `WriteEngine` and the existing single-tool / `preview_batch` / `apply_batch` paths. Deletes and creates count as field edits for batch rules (cap 100); merges stay separate (cap 25).
- Snapshot for creates = the duplicate-check results, so the stale check still means something.
- Change log entries for creates record the created ids from MPDX's response.
- Tool descriptions keep the v1 approval sentence.

### Testing

- Same approach as v1: unit tests against fake clients; every new `.graphql` document validates against the checked-in schema; no automated test touches live data.
- Specific tests: synced-gift edit/delete refusal; donor-account creation path; double-entry warning window edges (±14 days); duplicate-pair matching (same donor account, amount, window; manual vs synced only); lapsed rules for monthly, quarterly, yearly and irregular givers including the grace period and the pledge fallback; new/lost donor counting; multi-step create partial-failure reporting.
- Live: extend `npm run smoke` with the new read tools. Before batch use, Chris tries one add/delete of a gift and one create/delete of a contact on test data.

## Decisions by Chris (2026-12-07)

1. Donor accounts created for hand-entered gifts use a placeholder account number (`MANUAL-…`).
2. Deleting a contact that has gifts is refused; merge instead.
3. New partner + first gift is two approvals.

## Left to the builder

- Exact field selections and file layout, following v1 conventions.
- Batch caps for new kinds beyond the 100/25 rule if a kind needs less.
- Exact `StatusEnum` values treated as inactive.
- Wording of tool descriptions.
