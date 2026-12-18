<p align="center"><img src="docs/images/banner.png" alt="MPDX for Claude (unofficial): ask about your donors in plain English. Works with MPDX." width="100%"></p>

# MPDX for Claude (unofficial)

Ask Claude about your MPDX donors and gifts in plain English: who has stopped giving, how giving is trending, which contacts are duplicates, what data needs cleaning up. If you allow it, Claude can also make the fixes for you, always showing you exactly what will change and waiting for your yes.

It is **not** made by, endorsed by or affiliated with Cru or MPDX. It runs on your own computer and talks only to MPDX, using your own MPDX login. See [PRIVACY.md](PRIVACY.md).

It works in the **Claude Desktop app** on Mac and Windows. It does not work on claude.ai in a browser or in the Claude phone app.

## Install it in Claude Desktop

1. Download the latest `mpdx-for-claude-….mcpb` from the [Releases page](https://github.com/megahirt/mpdx-mcp/releases/latest).
2. Double-click it (or drag it into the Claude Desktop window) and click **Install**.
3. In a browser, log in at [mpdx.org](https://mpdx.org), then open **[mpdx.org/api/auth/session](https://mpdx.org/api/auth/session)**. Select everything on that page and copy it.
4. Back in Claude Desktop, paste it into the **MPDX token** box and save. Leave **Allow changes** off for now.
5. Start a new chat and try:
   - "Who are my lapsed donors?"
   - "Show me my giving trends for the last two years as a chart."
   - "Find duplicate contacts in MPDX."

## When your token expires

MPDX tokens expire every few weeks. Claude warns you a few days before, and when it has expired it shows you the steps with links. In short: log in at mpdx.org, open [mpdx.org/api/auth/session](https://mpdx.org/api/auth/session), copy everything, then open **Settings → Plugins** in Claude Desktop, then **MPDX for Claude** under Connectors, paste it into **MPDX token**, and save. No reinstall needed.

## Letting Claude make changes

Out of the box Claude can only read your MPDX data. To let it fix things (edit contacts and gifts, merge duplicates, add gifts that didn't come through the sync), open **Settings → Plugins** in Claude Desktop, then **MPDX for Claude** under Connectors, switch on **Allow changes**, and start a new chat.

Even then, nothing changes without you: Claude first shows a preview of exactly what will change, and applies it only after you say yes in the chat. When Claude Desktop asks whether to allow a change tool, choose **Allow once** so you approve each one. A record of every change is kept on your computer (see [PRIVACY.md](PRIVACY.md)).

## Updating

Download the newer `.mcpb` from the [Releases page](https://github.com/megahirt/mpdx-mcp/releases) and install it over the old one. Your settings are kept.

## Problems or ideas

[Open an issue](https://github.com/megahirt/mpdx-mcp/issues).

---

# For developers (Claude Code, or running from source)

The same server runs from source for Claude Code (or Claude Desktop without the extension). From source, every tool is available and the token is kept in the macOS Keychain.

- **Ask about donors:** contacts, giving totals by contact/month/year/appeal/designation, and custom read-only GraphQL reports.
- **Gifts:** add gifts that didn't come through the sync (one or a stack at once), edit or delete hand-entered gifts, and find gifts entered twice.
- **Contacts:** create a contact with its people and address, add or remove a person, delete a contact that has no gifts.
- **Reports:** lapsed donors by each donor's own giving rhythm, and chart-ready giving trends.
- **Clean up data:** find duplicate contacts and people, invalid emails/phones/addresses, commitment info and newsletter issues, then fix or merge them.
- **Nothing changes without your yes:** every change tool first returns a preview and a one-time `confirmationId`. Claude must show you the preview and wait for your yes before applying it. Batches (up to 100 field edits or 25 merges) get one preview and one approval. Every record is re-checked before applying, and nothing is applied if any record changed.

Design: [docs/superpowers/specs/2026-12-06-mpdx-mcp-design.md](docs/superpowers/specs/2026-12-06-mpdx-mcp-design.md)

### Install

```bash
npm install
npm run build
```

### Sign in

MPDX signs in through Okta, so this server uses the API token from your browser session. Tokens expire; repeat this when a tool tells you to.

1. Log in at https://mpdx.org.
2. Open https://mpdx.org/api/auth/session and copy the whole page (or just the value of `user.apiToken`).
3. Run:

```bash
node dist/index.js login
```

Paste the token when asked (it is hidden). It is stored only in the macOS Keychain (service `mpdx-mcp`). Check it with:

```bash
node dist/index.js whoami
```

`node dist/index.js logout` removes it.

### Add to Claude

**Claude Code:**

```bash
claude mcp add mpdx -s user -- node /path/to/mpdx-mcp/dist/index.js
```

**Claude Desktop:** add this to `~/Library/Application Support/Claude/claude_desktop_config.json`, then restart Claude Desktop. Use the full path to `node`, since Claude Desktop doesn't load your shell's PATH (find it with `which node`). Replace `/path/to/mpdx-mcp` with where you cloned this repository.

```json
{
  "mcpServers": {
    "mpdx": {
      "command": "/full/path/to/node",
      "args": ["/path/to/mpdx-mcp/dist/index.js"]
    }
  }
}
```

**Keep the change tools on "ask".** When Claude asks to use `update_*`, `merge_*`, `mark_not_duplicate`, `add_*`, `create_contact`, `delete_*`, `preview_batch` or `apply_batch`, choose "Allow once", not "Always allow". This is a second check on top of approving in chat.

If you have more than one account list, ask Claude to set a default (`set_default_account_list`).

### Tools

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

#### Gifts

- **Hand-entered vs synced:** a gift is hand-entered when it has no sync id (`remoteId`) or this server added it. Synced gifts can't be deleted, and only their appeal, appeal amount, memo and motivation can be edited, so MPDX stays in step with the organization's records.
- **Adding a gift** defaults to your account list currency, your only designation account and the contact's only donor account. If the contact has no donor account, a placeholder one numbered like `MANUAL-Smith-7K2Q` is created and attached. The preview warns about a gift of the same amount within 14 days, already in MPDX or elsewhere in the batch.
- **Gifts entered twice:** `find_donation_duplicates` pairs a hand-entered gift with a synced gift on the same donor account, same amount, within 14 days; delete the hand-entered one.
- **New partner and first gift** take two approvals: create the contact first, then add the gift.
- **Contacts with gifts can't be deleted;** merge duplicates instead.

#### Reports

- `lapsed_donors`: a donor's usual gap is the median time between their gifts (or their pledge frequency if they've given once). Missed 2+ usual gifts = lapsed, 1 = at risk, with a 25% grace period. One-time givers are listed separately. Inactive statuses are left out unless asked.
- `giving_trends`: monthly or yearly totals, gift counts, donors, new donors (first gift in at least 36 months), lost donors and a rolling 12-month average, ready for Claude to chart.

Giving totals use the amount converted to your account list's currency and include every designation account unless you filter to one.

### Change log

Every applied change is appended to `~/.mpdx-mcp/changes.jsonl`: time, change type, record IDs, the full "before" state, the change, and MPDX's response. Merges can't be undone, but the merged-away record's full details are kept there.

### Development

Build the extension package locally with `npm run pack` (writes `mpdx-for-claude-<version>.mcpb`). To publish a release, set the version in `package.json`, merge to `main`, and push a tag `v<version>` (or `v<version>-beta.N` for a pre-release); GitHub Actions tests on Ubuntu and Windows, builds the package and publishes it on the Releases page.


```bash
npm test
```

```bash
npm run smoke
```

`npm test` runs the automated tests; none of them touch the live API. `npm run smoke` runs read-only checks against your real account and prints counts only.

`node dist/index.js fetch-schema` refreshes `src/schema/schema.graphql` from MPDX (no sign-in needed); `npm test` then checks every query in `src/graphql/` against it.
