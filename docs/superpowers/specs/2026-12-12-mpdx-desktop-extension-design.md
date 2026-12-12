# MPDX for Claude as a shareable Desktop extension — design

Date: 2026-12-12 · Status: draft, Chris's decisions recorded 2026-12-12 · Builds on: `2026-12-06-mpdx-mcp-design.md` (v1) and `2026-12-06-mpdx-mcp-v2-design.md` (v2), both shipped

## Intent

Chris wants the `mpdx` connector to be **easy to install and shareable**: friends who use MPDX should be able to use it with their own MPDX accounts, in Claude Desktop, **without anyone running an internet server**. Everything keeps running on each person's own computer, calling MPDX directly with that person's own token.

Chris chose:
- A **Claude Desktop extension** (`.mcpb` file: double-click to install), not a remote custom connector.
- A **public download page on GitHub** (GitHub Releases), which means making the repository public.
- **Approach B for releases**: GitHub Actions builds and publishes the `.mcpb` when a version tag is pushed.
- One friend on **Windows** will test a pre-release before the link is shared widely.
- **Every tool ships, read-only by default**: an "Allow changes" checkbox in the extension's settings turns on the tools that change MPDX data.
- Commit email stays as is; license **MIT**; install screen author **"Chris Hirt"**.
- Chris understands it works only in Claude Desktop (Mac/Windows), not on claude.ai web or mobile.

## Goals

- A friend with no developer tools installs it by downloading one file and double-clicking it, then pasting their MPDX token into a settings box.
- Works on macOS and Windows.
- Each user's token and data stay on their own computer; nothing goes anywhere except MPDX's own API.
- Chris's current setup (Claude Code via `claude mcp add`, token in the macOS Keychain via `node dist/index.js login`) keeps working unchanged.
- Releases are reproducible: built by GitHub Actions from a tag, with tests run first.

## Non-goals

- A remote/hosted connector, OAuth, or claude.ai web/mobile support.
- Listing in Anthropic's directory or packaging as a Claude plugin (approach C, possible later).
- Automatic updates. Users download and install new versions themselves.
- Claude Code support via the extension (Claude Code doesn't load `.mcpb`; Claude Code users keep using `claude mcp add`).
- New MPDX features. Tool behavior is unchanged except where noted below.

## Anti-goals

- Any user's MPDX token in the repository, a release artifact, a log, or chat output.
- Shipping anything from Chris's machine in the `.mcpb` beyond what the extension needs (no change log, config, `.env`, tests, docs, dev dependencies).
- Looking like an official Cru/MPDX product.
- Weakening the v1/v2 approval rule: every change still shows a preview and needs the user's yes in chat.
- Personal data of Chris's in the public repository.

## Constraints and facts found

- **MCPB format** (spec v0.3; CLI `@anthropic-ai/mcpb` 2.1.2, commands `mcpb init`, `mcpb pack`): a zip with `manifest.json`, the server entry file and its bundled `node_modules`. Required manifest keys: `manifest_version`, `name`, `version`, `description`, `author.name`, `server` (`type: "node"`, `entry_point`, `mcp_config` with `command`/`args`/`env`). `${__dirname}` expands to the extension folder. Claude Desktop ships Node on macOS and Windows; declare `compatibility.runtimes.node`.
- **Settings box**: `user_config` entries (`type`, `title`, `description`, `required`, `sensitive`). `sensitive: true` masks input and stores it securely. Values reach the server through `${user_config.KEY}` in `mcp_config.env`. **Not documented**: whether a user can edit the value later without reinstalling (needed for token refresh). Verify during the build.
- **Install**: double-click the `.mcpb`, drag it into Claude Desktop, or Settings → Extensions → Advanced settings → Install Extension. Signing and unsigned-install warnings are not documented; observe them during the Windows/Mac tests.
- `privacy_policies` is required in the manifest when an extension talks to external services that process user data (MPDX does).
- **Current code assumptions to change**:
  - The token comes only from the macOS Keychain (`src/auth/keychain.ts`, via the `security` CLI): macOS-only.
  - The approval wording names Chris: `APPROVAL_RULE` in `src/tools/writes.ts`, `FRESH` in `src/writes/engine.ts`, and "when Chris asks" in the `giving_trends` description.
  - Token-refresh messages (`REFRESH_HELP`, `LOGIN_COMMAND` in `src/api/client.ts`) tell the user to run a Terminal command.
  - State lives in `~/.mpdx-mcp` (config, change log), via `os.homedir()`: works on Windows as is.
- **Untested account shapes**: only Chris's account (one account list, one designation account, one organization, USD) has been used. Several account lists or designation accounts already produce "pick one" errors rather than guesses, and the default account list can be set with `set_default_account_list`.
- **Repository**: `github.com/megahirt/mpdx-mcp`, currently private. Commit author email is `chris@hirtfamily.net` on every commit. One design doc line contains a personal figure ("4,988 gifts since 2021 on Chris's account"). No tokens or donor data are in the repository.
- MPDX tokens expire (Chris's: about every few weeks); users get a new one from `https://mpdx.org/api/auth/session` (`user.apiToken`) while logged in to mpdx.org.

## Approaches considered

- **A. Build and publish from Chris's Mac** with one `npm run release` command. Fewest moving parts.
- **B. GitHub Actions builds and publishes on a version tag (chosen by Chris).** Clean, reproducible builds; nothing stray from Chris's machine can end up in the file. More setup to maintain.
- **C. Package as a Claude plugin** for the directory. Requires Anthropic review; overkill for sharing with friends.

## Design

### Token source

- New order for finding the token: the `MPDX_TOKEN` environment variable (set by the extension from its settings box) → the macOS Keychain (Chris's existing setup) → none.
- On Windows/Linux, or when the Keychain isn't available, the Keychain step is skipped without error.
- The Terminal (non-extension) messages stay as they are today.

### Refreshing an expired token (extension)

Chris's requirement: an easy way to update the expired token in the extension's settings dialog. The extension tells the user when the token has expired, links to the MPDX token page and to the settings dialog, and gives simple instructions.

- **Changing the token in Settings is a requirement**, not a nice-to-have: the user opens the extension's settings, replaces the token, saves, and the next tool call uses it. The first build task checks this in Claude Desktop on macOS. If Desktop cannot edit `user_config` after install, or does not restart the server with the new value, **stop and come back to Chris** before building further; no fallback is chosen in advance.
- **Paste anything from the token page.** The token box accepts either the bare token or the whole page copied from `https://mpdx.org/api/auth/session` (Cmd/Ctrl-A, Cmd/Ctrl-C). The server extracts `user.apiToken` when the value is JSON, strips surrounding quotes and whitespace, and otherwise uses the value as is. That way the instructions don't need "find apiToken and copy just that value". The same parsing applies to `login` in the Terminal.
- **Notice when expired or missing.** Every tool call that needs MPDX returns this instead of data (Markdown, so Claude shows the links):

  > **Your MPDX token has expired** (on <date>). To keep going:
  > 1. Make sure you're logged in at [mpdx.org](https://mpdx.org), then open **[the MPDX token page](https://mpdx.org/api/auth/session)**.
  > 2. Select everything on that page and copy it.
  > 3. Open **<settings link or path>**, paste it into **MPDX token**, and save.
  > 4. Ask me again.

  A missing token gets the same steps under "**MPDX isn't connected yet**".
- **Warning before it expires.** When the token expires within 3 days, tool results still return data but add one line at the top: "Your MPDX token expires on <date>. [Get a new one](https://mpdx.org/api/auth/session) and paste it in <settings link or path> to avoid interruption." `whoami` reports the expiry date, as today.
- **The settings link.** If Claude Desktop supports a link that opens the extension's settings directly (a `claude://` URL or similar), use it; the build checks for one. If not, the message gives the exact click path (e.g. "Claude menu → Settings → Extensions → MPDX for Claude → Configure"), confirmed in the current Desktop on Mac and by the Windows tester. Nothing in the message is guessed.
- **What the server can't do:** an MCP server can only speak through tool results. It cannot pop up a notification or open a window on its own, so the notice appears the next time Claude uses an MPDX tool.
- Tests: expired, missing and soon-to-expire tokens produce the three messages with both links; pasting the full session JSON, a quoted token or a bare token all yield the token; a value that is JSON without `user.apiToken` gives a clear "that doesn't look like the token page" message.

### Extension package

- `manifest.json` checked into the repo:
  - `name: "mpdx-for-claude"`, `display_name: "MPDX for Claude (unofficial)"`, `version` taken from `package.json`, `author: { name: "Chris Hirt" }` (Chris confirms the name shown), `repository`, `homepage` = the GitHub repo, `license`.
  - `description` and `long_description` say plainly it is unofficial, not made by or affiliated with Cru/MPDX, and that every change needs the user's yes in chat.
  - `privacy_policies`: a link to a `PRIVACY.md` in the repo stating that the extension runs on the user's computer, sends data only to MPDX's API (`api.mpdx.org`) with the user's own token, and keeps a local change log in `~/.mpdx-mcp/changes.jsonl` that records the before and after of every change it makes, which includes donor names, contact details and gift amounts. The log stays on that computer, readable only by that user; it is safe to delete. No change to what is logged. *(Builder call.)*
  - `server`: `type: "node"`, `entry_point: "server/index.js"`, `mcp_config.command: "node"`, `args: ["${__dirname}/server/index.js", "serve"]`, `env: { "MPDX_TOKEN": "${user_config.mpdx_token}", "MPDX_MCP_EXTENSION": "1" }`.
  - `user_config.allow_changes`: `type: "boolean"`, `title: "Allow changes"`, `description` saying that when off Claude can only read and report, and when on Claude can add, edit, delete and merge records, always after showing a preview and getting your yes in chat. `default: false`, `required: false`. Passed as `env.MPDX_ALLOW_CHANGES: "${user_config.allow_changes}"`.
  - `user_config.mpdx_token`: `type: "string"`, `title: "MPDX token"`, `description` with where to get it, `required: true`, `sensitive: true`.
  - `compatibility`: `platforms: ["darwin", "win32"]`, `runtimes.node: ">=20"`.
  - `tools`: the list of tool names and one-line descriptions (shown on the install screen).
  - `icon`: a simple 512×512 PNG that does not use MPDX's or Cru's logo.
- Package layout: `manifest.json`, `icon.png`, `server/` (the compiled `dist/` contents, including `schema/schema.graphql` and `graphql/*.graphql`), `server/node_modules` with **production dependencies only** (`@modelcontextprotocol/sdk`, `graphql`, `zod`), `package.json`, `LICENSE`.
- `npm run pack` builds that layout in a temporary folder and runs `mcpb pack`, producing `mpdx-for-claude-<version>.mcpb`. It must work the same locally and in CI.
- The `build` and `pack` scripts are cross-platform (Node scripts instead of `mkdir -p`/`cp`/`chmod`). `@anthropic-ai/mcpb` is a pinned devDependency, not `npx`. *(Builder call.)*

### Read-only mode

- When `MPDX_ALLOW_CHANGES` is anything but `true` **and** the server is running as the extension (`MPDX_MCP_EXTENSION=1`), the change tools are **not registered** at all: every tool in `src/tools/writes.ts` (field edits, merges, `apply_batch`, `preview_batch`, `mark_not_duplicate`, donation and contact create/update/delete) and `set_default_account_list` stays available because it only changes local settings. `run_query` keeps refusing mutations as it does today.
- Outside the extension (Chris's Claude Code setup) nothing changes: all tools are registered.
- `whoami` reports `changesAllowed: true|false`, and its text tells Claude that, when false and the user asks for a change, it should say: "Changes are turned off. To allow them, open Claude → Settings → Extensions → MPDX for Claude and switch on Allow changes, then start a new chat." (Exact Settings path confirmed during the build.)
- Turning the checkbox on or off takes effect when Claude Desktop restarts the extension; the README says so.

### Generic wording

- `APPROVAL_RULE` becomes: "Show the preview to the user and wait for their explicit yes in chat before calling again with confirmationId."
- `FRESH` becomes: "Make a fresh preview and ask the user again."
- Every other mention of Chris in tool descriptions or messages becomes "the user".
- Existing tests that assert the wording are updated to the new text.

### Releases (GitHub Actions)

- A workflow on pushing a tag `v*.*.*`:
  1. Checks out, sets up Node, runs `npm ci`, `npm test` and the build, on **both Ubuntu and Windows** runners (the Windows job also runs `npm run pack` to prove packaging works there). Only the Ubuntu job publishes. *(Builder call.)*
  2. Checks that the tag matches `package.json` `version` (fails if not).
  3. Runs `npm run pack`.
  4. Creates a GitHub release for the tag with the `.mcpb` attached and release notes from a `CHANGELOG.md` section (or auto-generated notes).
- A tag with a pre-release suffix (e.g. `v0.3.0-beta.1`) publishes a **pre-release**, for the Windows test.
- The workflow needs only the default `GITHUB_TOKEN` with `contents: write`. No MPDX token or other secrets in CI; tests never touch the live API (v1 rule).

### Making the repository public

Done once, **before the first version tag** (friends can't download from a private repo):
1. Remove the personal figure from the v2 design doc.
2. Add `LICENSE` (MIT, "Chris Hirt"), `PRIVACY.md`, and the user-facing README section.
3. Check that no history contains tokens or personal data (scan for JWT-shaped strings and the known personal figures). History is not rewritten; the commit email stays.
4. **Hard stop:** ask Chris for an explicit yes, then flip the repository to public (`gh repo edit --visibility public`).
5. Only then push the first pre-release tag.

### README for friends

At the top of the README, for non-developers:
1. Download the latest `.mcpb` from the Releases page.
2. Double-click it (or drag it into Claude Desktop) and confirm.
3. Log in at mpdx.org, open `https://mpdx.org/api/auth/session`, select everything on the page and copy it.
4. Paste it into the **MPDX token** box. Start a new chat and ask, e.g., "Who are my lapsed donors?"
5. When Claude says the token expired, follow its links: copy the token page again and paste it into the extension's settings.

Plus:
- **Changing the token**: the exact settings path, with a screenshot.
- **Updating**: install the new `.mcpb` over the old one.
- **Safety**: "Allow once" on change tools, and nothing changes without your yes.
- **Unofficial notice**.
- The developer setup below.

### Testing

- Unit tests (existing approach, fake clients, no live API):
  - The token-source order (env first, Keychain second, Keychain unavailable on non-macOS).
  - The extension-vs-Terminal refresh message.
  - The generic approval wording on every write tool.
- A packaging test: build the package and check the manifest is valid (`mcpb validate`, if the CLI offers it, else a schema check) and that the archive contains only the allowed files (no `test/`, `docs/`, `.env*`, `src/`, dev dependencies).
- Unit tests for read-only mode: change tools absent when the extension runs without Allow changes, present with it, always present outside the extension; `whoami` reports `changesAllowed`.
- Manual, in order:
  1. Chris installs the pre-release on his Mac, enters his token, runs the read-only smoke checks through chat, confirms the change tools are absent, switches on Allow changes and confirms they appear, and checks whether the token can be changed in Settings without reinstalling.
  2. The Windows friend does the same with their own account.
  3. Chris publishes the full release.

## Decisions (Chris, 2026-12-12)

1. Commit email: keep as is, no history rewrite.
2. License: MIT.
3. Install-screen author: "Chris Hirt".
4. Friends get every tool, read-only by default behind "Allow changes".
5. Sharing between the extension and Chris's Claude Code setup on the same Mac (same `~/.mpdx-mcp`, extension's token takes precedence inside the extension only) is fine. *(Builder call.)*

## Left to the builder

- Exact manifest text, icon design, and `tools` descriptions.
- Exact workflow file and actions used.
- How `npm run pack` stages files.
- Version number for the first release (proposal: `0.3.0`, since v1 and v2 were 0.1/0.2 in spirit; `package.json` is `0.1.0` today).
