# mpdx-mcp

A personal MCP server that lets Claude (Claude Desktop and Claude Code) read your MPDX data and make cleanup changes you approve.

- **Ask about donors:** contacts, giving totals by contact/month/year/appeal/designation, and custom read-only GraphQL reports.
- **Gifts:** add gifts that didn't come through the sync (one or a stack at once), edit or delete hand-entered gifts, and find gifts entered twice.
- **Contacts:** create a contact with its people and address, add or remove a person, delete a contact that has no gifts.
- **Reports:** lapsed donors by each donor's own giving rhythm, and chart-ready giving trends.
- **Clean up data:** find duplicate contacts and people, invalid emails/phones/addresses, commitment info and newsletter issues, then fix or merge them.
- **Nothing changes without your yes:** every change tool first returns a preview and a one-time `confirmationId`. Claude must show you the preview and wait for your yes before applying it. Batches (up to 100 field edits or 25 merges) get one preview and one approval. Every record is re-checked before applying, and nothing is applied if any record changed.

Design: [docs/superpowers/specs/2026-12-06-mpdx-mcp-design.md](docs/superpowers/specs/2026-12-06-mpdx-mcp-design.md)

## Install

```bash
npm install
npm run build
```

## Sign in

MPDX signs in through Okta, so this server uses the API token from your browser session. Tokens expire; repeat this when a tool tells you to.

1. Log in at https://mpdx.org.
2. Open https://mpdx.org/api/auth/session and copy the value of `user.apiToken`.
3. Run:

```bash
node dist/index.js login
```

Paste the token when asked (it is hidden). It is stored only in the macOS Keychain (service `mpdx-mcp`). Check it with:

```bash
node dist/index.js whoami
```

`node dist/index.js logout` removes it.

## Add to Claude

**Claude Code:**

```bash
claude mcp add mpdx -s user -- node /Users/chris/src/mpdx-api/dist/index.js
```

**Claude Desktop:** add this to `~/Library/Application Support/Claude/claude_desktop_config.json`, then restart Claude Desktop. Use the full path to `node`, since Claude Desktop doesn't load your shell's PATH (find it with `which node`).

```json
{
  "mcpServers": {
    "mpdx": {
      "command": "/Users/chris/.nvm/versions/node/v24.11.1/bin/node",
      "args": ["/Users/chris/src/mpdx-api/dist/index.js"]
    }
  }
}
```

**Keep the change tools on "ask".** When Claude asks to use `update_*`, `merge_*`, `mark_not_duplicate`, `add_*`, `create_contact`, `delete_*`, `preview_batch` or `apply_batch`, choose "Allow once", not "Always allow". This is a second check on top of approving in chat.

If you have more than one account list, ask Claude to set a default (`set_default_account_list`).

## Tools

| Read | Change (preview, then apply with `confirmationId`) |
|---|---|
| `whoami`, `list_account_lists`, `set_default_account_list` | `update_contact` (status, newsletter, commitment, greetings, notes, tags) |
| `search_contacts`, `get_contact` | `update_person` (names, emails, phones) |
| `get_donations`, `giving_summary` | `update_address` (add, edit, set primary, delete) |
| `find_contact_duplicates`, `find_person_duplicates` | `mark_not_duplicate` |
| `find_data_issues` (invalid emails/phones, addresses, commitment info, newsletter) | `merge_contacts`, `merge_people` (cannot be undone) |
| `run_query` (read-only GraphQL), `describe_schema` | `preview_batch` / `apply_batch` |
| `list_designation_accounts`, `find_donation_duplicates` | `add_donation`, `update_donation`, `delete_donation` |
| `lapsed_donors`, `giving_trends` | `create_contact`, `add_person`, `delete_person`, `delete_contact` |

### Gifts

- **Hand-entered vs synced:** a gift is hand-entered when it has no sync id (`remoteId`) or this server added it. Synced gifts can't be deleted, and only their appeal, appeal amount, memo and motivation can be edited, so MPDX stays in step with the organization's records.
- **Adding a gift** defaults to your account list currency, your only designation account and the contact's only donor account. If the contact has no donor account, a placeholder one numbered like `MANUAL-Smith-7K2Q` is created and attached. The preview warns about a gift of the same amount within 14 days, already in MPDX or elsewhere in the batch.
- **Gifts entered twice:** `find_donation_duplicates` pairs a hand-entered gift with a synced gift on the same donor account, same amount, within 14 days; delete the hand-entered one.
- **New partner and first gift** take two approvals: create the contact first, then add the gift.
- **Contacts with gifts can't be deleted;** merge duplicates instead.

### Reports

- `lapsed_donors`: a donor's usual gap is the median time between their gifts (or their pledge frequency if they've given once). Missed 2+ usual gifts = lapsed, 1 = at risk, with a 25% grace period. One-time givers are listed separately. Inactive statuses are left out unless asked.
- `giving_trends`: monthly or yearly totals, gift counts, donors, new donors (first gift in at least 36 months), lost donors and a rolling 12-month average, ready for Claude to chart.

Giving totals use the amount converted to your account list's currency and include every designation account unless you filter to one.

## Change log

Every applied change is appended to `~/.mpdx-mcp/changes.jsonl`: time, change type, record IDs, the full "before" state, the change, and MPDX's response. Merges can't be undone, but the merged-away record's full details are kept there.

## Development

```bash
npm test
```

```bash
npm run smoke
```

`npm test` runs the automated tests; none of them touch the live API. `npm run smoke` runs read-only checks against your real account and prints counts only.

`node dist/index.js fetch-schema` refreshes `src/schema/schema.graphql` from MPDX (no sign-in needed); `npm test` then checks every query in `src/graphql/` against it.
