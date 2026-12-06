# MPDX MCP server — design

Date: 2026-12-06 · Status: approved by Chris 2026-12-06

## Intent

A personal MCP server that lets Claude (Claude Desktop and Claude Code) work with Chris's own MPDX data at mpdx.org. Two jobs:

1. **Ask about donors**: who gave, who lapsed, giving by period/appeal/designation, and custom reports MPDX's UI doesn't offer.
2. **Keep the data clean**: find and merge duplicate contacts and people, fix invalid or messy emails/phones/addresses, validate entries (status vs. actual giving, missing commitment info, newsletter settings), tidy fields.

It is for one user (Chris), running locally. It is not a shared or published connector.

## Goals

- Answer donor questions in plain language with accurate numbers from MPDX.
- Surface data problems MPDX already detects (duplicates, invalid emails/phones, mailing address issues, commitment info) and ones it doesn't (custom validation rules Claude can express as queries).
- Make cleanup changes safely: every change is previewed and explicitly approved before it is applied.

## Non-goals

- Multi-user use, OAuth, or hosting. No Okta app registration with Cru.
- A UI of its own. Claude is the UI.
- A local copy/sync of MPDX data (approach C, deferred; revisit only if reports get slow).
- Tasks, appeals management, coaching, HR/MPD-goal tools in v1 (can be added later as tools).

## Anti-goals (failure even if it "works")

- Claude changes MPDX data without Chris seeing exactly what will change and saying yes.
- Any bulk change (edits or merges) that runs without an approved batch preview. Bulk is allowed only through the batch preview/confirm flow in Write tools.
- The API token ends up in logs, chat output, git, or any place other than local secure storage.
- Reports that silently return partial data (e.g. first page of a paginated list presented as the whole).

## Constraints and facts found

- **API**: MPDX's web app (open source, `CruGlobal/mpdx-react`) uses the GraphQL API at `https://api.mpdx.org/graphql` with `Authorization: Bearer <apiToken>`. There is also an older REST API at `/api/v2` (JSON:API); the web app proxies some features to it. Prefer GraphQL; use REST only where GraphQL lacks something.
- **Everything is scoped by `accountListId`**. A user can have several account lists; the server must know which one is current.
- **Auth**: The web app signs in through Okta, then calls the `oktaSignIn` mutation, which returns an MPDX API token (a JWT with an expiry). The web app exposes the session at `https://mpdx.org/api/auth/session`, whose JSON includes `user.apiToken`. Chris can copy that token while logged in. The token expires (lifetime to be confirmed by reading its `exp` claim); when it does, Chris pastes a new one.
- **Existing cleanup operations the web app uses** (reuse these, don't reinvent):
  - Duplicates: `contactDuplicates`, `personDuplicates` queries (each returns pairs with a `reason`); `mergeContacts`, `mergePeopleBulk` mutations; `updateDuplicate` (mark a pair as not a duplicate / ignore).
  - Invalid data: `people(peopleFilter: { emailAddressValid: false, ... })`, the equivalent for phone numbers, plus the queries behind the Fix Mailing Addresses, Fix Commitment Info and Fix Send Newsletter tools.
  - Edits: `updateContact`, `updatePerson`, email/phone/address create/update/delete, set primary address, update tags/status/notes/partnership fields.
- **Merges cannot be undone** in MPDX.
- Lists are paginated (`first`/`after`, `pageInfo`, `totalCount`). Some web-app queries only fetch the first 10 duplicates; the server must page through all of them.

## Approaches considered

- **A. Purpose-built tools + one read-only query tool (chosen).** Named tools for each common read and each kind of change, so every change can be validated and previewed. A `run_query` tool runs any read-only GraphQL query for custom reports. Chris picked this because cleanup work needs controlled, previewable changes, and the query tool still covers arbitrary reports.
- **B. One raw GraphQL tool.** Fastest to build and most flexible, but Claude would hand-write every mutation, making mistakes likelier and previews hard to guarantee. Rejected: poor fit for data cleanup.
- **C. Local database sync.** Best for heavy multi-year analysis, but data goes stale and there's more to maintain; changes still need the API. Deferred.

## Design

### Shape

- TypeScript, Node, the official MCP TypeScript SDK, stdio transport. Runs locally, registered in both Claude Desktop and Claude Code config. *(Builder's call on exact libraries; this is the proposal.)*
- A small GraphQL client (plain `fetch`) with the bearer token, error mapping, and automatic pagination helpers.
- The GraphQL schema is introspected from the live API at build time and checked in, so queries are type-checked and `run_query` can validate against it.

### Authentication

- Token stored in the macOS Keychain (via the `security` CLI), never in config files or the repo.
- A CLI command (e.g. `mpdx-mcp login`) prompts for the token (hidden input) and stores it. Instructions: log in to mpdx.org, open `https://mpdx.org/api/auth/session`, copy `user.apiToken`.
- On startup and on 401, the server decodes the JWT's `exp` without verifying it. If the token is expired or rejected, tools return a clear message telling Chris how to refresh it. A `whoami` tool reports the user, account lists, and when the token expires.

### Account list

- `list_account_lists` tool. If there's one account list, use it by default; if several, a default can be set in a small local config file, and every tool also takes an optional `accountListId`.

### Read tools

- `whoami`, `list_account_lists`
- `search_contacts`: by name, status, tags, giving filters (late, lapsed, never given, etc. — whatever `contactsFilter` supports), paged to completion up to a sane cap with an explicit "truncated" flag.
- `get_contact`: full detail including people, emails, phones, addresses, partnership info (status, commitment amount/frequency), tags, notes, recent donations.
- `get_donations`: donations by date range, optionally by contact, designation, or appeal, with totals.
- `giving_summary`: per-contact or per-period aggregates (totals, first/last gift, average, months given), computed server-side from donations so numbers are reliable.
- *(Claude's call)* Totals use the amount converted to the account list's currency and include every designation account in the account list, matching MPDX's own reports. Original amount and currency are kept in per-donation output, and either tool can filter to one designation account.
- `find_contact_duplicates`, `find_person_duplicates`: all pairs with reasons and side-by-side details (paged through entirely).
- `find_data_issues`: one tool with a `kind` (`invalid_emails`, `invalid_phones`, `mailing_addresses`, `commitment_info`, `send_newsletter`), mirroring MPDX's Fix tools.
- `run_query`: arbitrary **read-only** GraphQL. The server parses the document and rejects anything containing a mutation or subscription. Results capped by size, with a clear note when truncated.
- `describe_schema`: look up a type or field in the schema so Claude can write correct custom queries.

### Write tools and the approval rule

Every write tool works in two steps, enforced by the server:

1. Called without a confirmation token, it **does not change anything**. It fetches the current values and returns a preview: what will change (before → after), which records, and for merges which contact is kept and what is merged in. *(Builder's call, made by Claude: merge previews show both full records side by side — people, emails, phones, addresses, donor accounts, donation count/total, tags, notes, status — plus which one is kept, and state plainly that MPDX's server decides how fields are combined. The server does not try to reproduce MPDX's merge rules.)* It also returns a one-time `confirmationId` tied to exactly that change.
2. Called again with that `confirmationId`, it applies the change, but only if the records haven't changed since the preview. If they have, it refuses and asks for a fresh preview.

Claude must show the preview to Chris and wait for a yes in the chat before step 2. **Chris decided:** approval in the chat is the safeguard. The server does not try to verify a human yes itself (no pop-ups or typed-back codes). As a second check, write tools should be left on "ask" in Claude Desktop/Code's tool permissions rather than always-allow; setup docs say so. Tool descriptions must state plainly that Claude shows the preview and waits for Chris's yes before confirming.

Write tools in v1:

- `merge_contacts` (one winner + one loser per call), `merge_people` (one pair per call); both also batchable (below)
- `mark_not_duplicate` (contact or person pair)
- `update_contact` (status, name, tags add/remove, newsletter, partnership/commitment fields, notes, etc.)
- `update_person` (names, emails, phones: add/update/delete/set primary/mark invalid)
- `update_address` (add/update/delete/set primary)

**Bulk approve (Chris decided):** a `preview_batch` / `apply_batch` pair for field edits (`update_contact`, `update_person`, `update_address`, `mark_not_duplicate`). Claude submits a list of edits; the server returns one combined preview (a table of record → field → before → after) and one `confirmationId` covering exactly that set. Applying it is **all or nothing** *(Claude's call)*: if any record changed since the preview, nothing is applied and a fresh preview is needed. If an API call fails partway, the server stops, reports which edits were applied and which weren't (all logged), and does not retry the rest automatically. Batch size capped *(builder sets the cap, e.g. 100)*.

**Bulk merges (Chris decided):** `merge_contacts` and `merge_people` can also go through the batch flow. The batch preview lists every pair: kept record, merged-in record, the duplicate reason, and a compact side-by-side summary of each (name, people, primary address/email/phone, donation count and total, status). It's longer than the field-edit table on purpose. Rules *(Claude's calls)*:
- Before applying anything, the server re-checks every record in the batch; if any changed or no longer exists, nothing is applied and a fresh preview is needed.
- A record may appear in only one pair per batch (no chains like A←B, B←C); the server rejects such a batch at preview time and says which records collide. Chained duplicates go in a follow-up batch.
- Merges are applied one by one. On the first failure the server stops and reports which pairs were merged, which failed, and which weren't attempted. Merges can't be undone, so "all or nothing" here means "nothing starts unless everything checks out first."
- Each merge is logged with the merged-in record's full prior state.
- Merge batches have their own smaller cap *(builder's call, e.g. 25)*.

### Change log

- Every applied change is appended to a local JSONL file (`~/.mpdx-mcp/changes.jsonl`): timestamp, tool, record IDs, before and after values, the API response. No token. This gives an audit trail and lets field edits be manually reverted. Merges can't be reverted, but the log keeps the loser's full prior record.

### Errors

- GraphQL errors are returned to Claude verbatim (minus anything sensitive) with the operation name, so it can correct a query.
- Network/5xx: one retry, then a clear error.

### Testing

- Unit tests for: mutation rejection in `run_query`, the preview/confirm flow (including stale-record refusal), pagination, JWT expiry decoding, token never appearing in logs/output.
- GraphQL calls tested against recorded responses. A manual smoke-test script runs read tools against the live API with Chris's token.
- No automated tests write to live data.

## Left to the builder

- Exact library choices, project layout, build tooling.
- Exact GraphQL field selections for each tool, from the introspected schema and mpdx-react's `.graphql` files.
- Size caps for `run_query` and list results.
- Wording of tool descriptions (they matter: they're how Claude knows when to use each tool and that it must show previews).
