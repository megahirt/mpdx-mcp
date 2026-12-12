# MPDX for Claude Desktop Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the existing `mpdx` MCP server as a shareable Claude Desktop extension (`mpdx-for-claude-<version>.mcpb`), published on GitHub Releases by GitHub Actions, usable by friends with their own MPDX tokens, read-only by default.

**Architecture:** The server stays a stdio MCP server. A small runtime module tells "extension" from "Chris's Terminal/Claude Code" mode via env vars the manifest sets. In extension mode the token comes from `MPDX_TOKEN` (the settings box), expiry/missing-token messages link to the MPDX token page and the extension settings, and change tools are registered only when "Allow changes" is on. Packaging stages `dist/` + production `node_modules` + `manifest.json` and runs `mcpb pack`; a tag-triggered workflow tests on Ubuntu and Windows and publishes the release.

**Tech Stack:** TypeScript (ESM, NodeNext), `@modelcontextprotocol/sdk` 1.32.2, zod 4, vitest, `@anthropic-ai/mcpb` 2.1.2 (devDependency), GitHub Actions, `gh`.

**Spec:** `docs/superpowers/specs/2026-12-12-mpdx-desktop-extension-design.md`

## Global Constraints

- Never print, log, commit or package any MPDX token; tests use `test/helpers/jwt.ts` fakes only. No test touches the live API.
- Extension display name: `MPDX for Claude (unofficial)`; package `name`: `mpdx-for-claude`; author `Chris Hirt`; license MIT.
- Token page URL: `https://mpdx.org/api/auth/session`. MPDX login: `https://mpdx.org`.
- Env vars set by the manifest: `MPDX_TOKEN=${user_config.mpdx_token}`, `MPDX_ALLOW_CHANGES=${user_config.allow_changes}`, `MPDX_MCP_EXTENSION=1`.
- `allow_changes` defaults to `false`. Outside extension mode, all tools are registered as today.
- Expiry warning window: 3 days.
- Approval wording: "Show the preview to the user and wait for their explicit yes in chat before calling again with confirmationId." / "Make a fresh preview and ask the user again."
- `compatibility.platforms: ["darwin", "win32"]`, `runtimes.node: ">=20"`.
- First release version: `0.3.0` (pre-release tag `v0.3.0-beta.1`).
- Making the repository public is a hard stop: Chris's explicit yes, at that moment, before `gh repo edit --visibility public`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A token pasted with a trailing newline, surrounding quotes, or as the whole session JSON (possibly pretty-printed, possibly with `user.apiToken` null because the user is logged out) — must yield the token or a clear "log in at mpdx.org first" message, never a cryptic GraphQL 401. Tests in Task 2.
2. `MPDX_ALLOW_CHANGES` values Desktop actually sends for a boolean (`"true"`, `"false"`, `""`, or unexpanded `"${user_config.allow_changes}"` when unset) — only exactly `"true"` (case-insensitive) enables changes. Tests in Task 3.
3. Unexpanded `MPDX_TOKEN="${user_config.mpdx_token}"` or an empty string (setting left blank) is treated as "missing", producing the "MPDX isn't connected yet" notice. Tests in Task 3.
4. Windows: Keychain lookup must not be attempted (no `/usr/bin/security`), `~/.mpdx-mcp` resolves under the user profile, and build/pack scripts use no POSIX commands. Tests in Tasks 3 and 7; Windows CI in Task 7.
5. A token that MPDX rejects (401) while not expired (revoked by logging out) gets the same refresh steps as an expired one. Test in Task 4.

---

### Task 1: Check what Claude Desktop allows (settings editing, settings link)

This is an investigation with a possible stop, not code.

**Files:**
- Create: `docs/superpowers/notes/2026-12-12-desktop-extension-checks.md` (findings)
- Scratch only (not committed): a throwaway extension under the session scratchpad.

- [ ] **Step 1:** Build a throwaway extension in the scratchpad: `manifest.json` (manifest_version per `mcpb init` 2.1.2, `server.type: "node"`, one `user_config` string `probe` with `sensitive: true`, one boolean `flag`) and a 30-line stdio server with one tool `probe` returning `{ probe: process.env.PROBE?.length, flag: process.env.FLAG }` (length only, never the value). `npx -y @anthropic-ai/mcpb@2.1.2 pack`.
- [ ] **Step 2:** Ask Chris to install it (double-click), set `probe` to any text, toggle `flag`, and then: (a) find where to edit those settings afterwards, (b) change `probe`, (c) ask Claude to run the `probe` tool. Record: the exact click path to the settings; whether the change took effect without reinstall; whether a restart of the extension/chat was needed; the exact string the boolean arrives as (on and off).
- [ ] **Step 3:** Look for a link that opens extension settings directly: `claude://` routes found in the app bundle (`strings app.asar | grep claude://`) include `claude://claude.ai/...`; try `open "claude://claude.ai/settings/extensions"` (and variants found in the bundle) with Chris watching, and record which works. A link is used in messages only if Chris saw it open the right screen.
- [ ] **Step 4:** Write findings to the notes file and commit. **STOP if (b) failed:** report to Chris and wait; the spec chose no fallback. Otherwise continue; Tasks 3–4 use the recorded click path, link and boolean strings.

```bash
git add docs/superpowers/notes && git commit -m "docs: Claude Desktop extension settings checks"
```

### Task 2: Token input parsing

**Files:**
- Create: `src/auth/tokenInput.ts`
- Modify: `src/cli.ts` (`login` uses it; prompt text says "paste the whole token page or just the token")
- Test: `test/auth/tokenInput.test.ts`

**Interfaces:**
- Produces: `parseTokenInput(raw: string): string` — throws `TokenInputError` (exported, `name = 'TokenInputError'`) with a user-facing message.

- [ ] **Step 1: Write the failing tests**

```ts
const t = jwt({ exp: 1_800_000_000 });
test('bare token', () => expect(parseTokenInput(t)).toBe(t));
test('quotes and whitespace', () => expect(parseTokenInput(` "${t}"\n`)).toBe(t));
test('whole session JSON', () => expect(parseTokenInput(JSON.stringify({ user: { apiToken: t, name: 'x' }, expires: 'y' }, null, 2))).toBe(t));
test('session JSON without a token (logged out)', () => expect(() => parseTokenInput('{}')).toThrow(/log in at https:\/\/mpdx\.org/i));
test('session JSON with null apiToken', () => expect(() => parseTokenInput('{"user":{"apiToken":null}}')).toThrow(/log in/i));
test('other JSON', () => expect(() => parseTokenInput('[1,2]')).toThrow(/doesn't look like the MPDX token page/));
test('garbage text', () => expect(() => parseTokenInput('hello there')).toThrow(/doesn't look like an MPDX token/));
test('empty', () => expect(() => parseTokenInput('  ')).toThrow(/empty/i));
```

- [ ] **Step 2:** `npx vitest run test/auth/tokenInput.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3:** Implement. Trim; if it starts with `{` or `[`, `JSON.parse` and read `user.apiToken` (string → continue with it; missing/null on an object → "log in" error; non-object → "token page" error). Strip one pair of surrounding quotes. Accept only `/^[A-Za-z0-9._-]+$/` (same charset `setToken` checks). Messages: "The MPDX token box is empty.", "That page has no token — log in at https://mpdx.org first, then open https://mpdx.org/api/auth/session again and copy everything.", "That doesn't look like the MPDX token page.", "That doesn't look like an MPDX token."
- [ ] **Step 4:** Use it in `login` (replace the ad-hoc `.trim().replace(/^"|"$/g, '')`). Run `npm test` — Expected: all pass.
- [ ] **Step 5:** Commit `feat: accept the whole token page as token input`.

### Task 3: Runtime mode and token source

**Files:**
- Create: `src/runtime.ts`, `src/auth/token.ts`
- Modify: `src/api/client.ts` (default `getToken` → `readToken`), `src/tools/account.ts` (`whoami` default reader → `readToken`; add `changesAllowed`)
- Test: `test/runtime.test.ts`, `test/auth/token.test.ts`, update `test/tools/account.test.ts`

**Interfaces:**
- Produces:
  - `isExtension(env = process.env): boolean` — `env.MPDX_MCP_EXTENSION === '1'`.
  - `changesAllowed(env = process.env): boolean` — false in extension mode unless `MPDX_ALLOW_CHANGES` trimmed lowercased is `'true'`; always true outside extension mode.
  - `readToken(opts?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; keychain?: () => Promise<string|null> }): Promise<string|null>` — order: `env.MPDX_TOKEN` (ignored if empty or contains `${`), parsed with `parseTokenInput` (a parse error rethrown as `AuthError` with the parse message); else, only when `platform === 'darwin'` and not extension mode, the Keychain; else `null`.
  - `whoami` result gains `changesAllowed: boolean`.

- [ ] **Step 1: Write the failing tests** — `changesAllowed`: `{}`→true; `{MPDX_MCP_EXTENSION:'1'}`→false; with `MPDX_ALLOW_CHANGES` `'true'`/`'TRUE'`→true; `'false'`, `''`, `'${user_config.allow_changes}'`, `'1'`→false (adjust `'1'` per Task 1's recorded boolean string, and ledger it). `readToken`: env token wins over keychain (keychain spy not called); session-JSON env value parsed; `''` and `'${user_config.mpdx_token}'` → falls through; `platform:'win32'` with no env → `null` and keychain not called; extension mode with no env token → `null` and keychain not called; `platform:'darwin'` → keychain value. `whoami` expected object gains `changesAllowed: true`.
- [ ] **Step 2:** Run those test files — Expected: FAIL.
- [ ] **Step 3:** Implement; switch `createClient` default and `whoami` default to `readToken`.
- [ ] **Step 4:** `npm test` — Expected: all pass.
- [ ] **Step 5:** Commit `feat: token from extension settings, runtime mode`.

### Task 4: Token notices with links

**Files:**
- Create: `src/auth/notices.ts`
- Modify: `src/api/client.ts` (`AuthError` gets a `kind: 'missing' | 'expired' | 'rejected'` and, in extension mode, the extension message), `src/server.ts` (tool wrapper prepends the expiry warning), `src/cli.ts` only if `REFRESH_HELP` import changes
- Test: `test/auth/notices.test.ts`, update `test/api/client.test.ts`, `test/tools/account.test.ts`

**Interfaces:**
- Consumes: `isExtension`, `readToken` (Task 3); click path / link from Task 1 notes.
- Produces:
  - `SETTINGS_HINT: string` — Markdown link `[MPDX for Claude settings](<link>)` if Task 1 found a working link, else the recorded click path in bold.
  - `refreshSteps(kind: 'missing'|'expired'|'rejected', expiredOn?: Date): string` — the spec's Markdown block: heading line ("**Your MPDX token has expired** (on <date>)." / "**MPDX isn't connected yet.**" / "**MPDX didn't accept your token.**"), then the four numbered steps with `[mpdx.org](https://mpdx.org)`, `**[the MPDX token page](https://mpdx.org/api/auth/session)**`, `SETTINGS_HINT`, "Ask me again." Dates formatted `toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })`.
  - `expiryWarning(token: string|null, now?: Date): string|null` — non-null when `exp` is within 3 days and in the future: "Your MPDX token expires on <date>. [Get a new one](https://mpdx.org/api/auth/session) and paste it in <SETTINGS_HINT> to avoid interruption."
  - `AuthError` message: extension mode → `refreshSteps(kind, exp)`; otherwise current text + `REFRESH_HELP` (unchanged for Chris).

- [ ] **Step 1: Write the failing tests** — `refreshSteps` for each kind contains both URLs and the settings hint; expired includes the date; `expiryWarning` null at 4 days, text at 2 days, null when already expired and when no exp; in extension mode a client with an expired env token rejects with a message containing `https://mpdx.org/api/auth/session` and "has expired"; a 401 from fake fetch with a valid token → "didn't accept"; missing → "isn't connected yet"; outside extension mode messages still contain `REFRESH_HELP` (existing tests keep passing); server wrapper: with `MPDX_MCP_EXTENSION=1` and an env token expiring in 1 day, a `whoami` call's result `content[0].text` is the warning and `content[1]` the JSON (call through `buildServer` with a fake client via the SDK's in-memory transport, or by exporting the wrapper as `wrapHandler` and testing it directly — choose the latter if the in-memory route needs more than ~15 lines).
- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement. The wrapper reads the token once per call via `readToken` only in extension mode; errors reading it are ignored for the warning.
- [ ] **Step 4:** `npm test` — Expected: all pass.
- [ ] **Step 5:** Commit `feat: token expiry notices with links in the extension`.

### Task 5: Read-only mode and generic wording

**Files:**
- Modify: `src/server.ts` (`buildServer(deps, env = process.env)` skips `registerWriteTools` when `!changesAllowed(env)`; server `version` read from `package.json`), `src/tools/account.ts` (whoami description mentions changesAllowed and the turn-on instruction), `src/tools/writes.ts` (`APPROVAL_RULE`), `src/writes/engine.ts` (`FRESH`), `src/tools/reports.ts:217` ("when the user asks")
- Test: `test/server.test.ts` (new), update tests asserting old wording

**Interfaces:**
- Consumes: `changesAllowed` (Task 3).
- Produces: `CHANGES_OFF_HINT` exported from `src/tools/account.ts`: "Changes are turned off. To allow them, open <SETTINGS_HINT> and switch on Allow changes, then start a new chat." — `whoami` includes it as `changesHint` when `changesAllowed` is false.

- [ ] **Step 1: Write the failing tests** — list registered tool names (via `server.server` request handler or an in-memory client): extension env without allow → no `update_contact`, `merge_contacts`, `apply_batch`, `preview_batch`, `mark_not_duplicate`, `add_donation`, `delete_contact`; still has `whoami`, `set_default_account_list`, `lapsed_donors`, `run_query`. With allow `'true'` → has them. No extension env → has them. `grep -rn "Chris" src` returns nothing (as a test reading the files under `src/`). `APPROVAL_RULE` equals the Global Constraints text.
- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` — Expected: all pass.
- [ ] **Step 5:** Commit `feat: read-only by default in the extension; generic approval wording`.

### Task 6: Cross-platform build, manifest, packaging

**Files:**
- Create: `scripts/build-assets.mjs` (copies `src/schema/schema.graphql` and `src/graphql/*.graphql` into `dist/`, sets the executable bit only on non-Windows), `scripts/pack.mjs`, `manifest.json`, `icon.png` (512×512, a simple generated glyph — not MPDX/Cru branding), `LICENSE` (MIT, 2026, Chris Hirt), `PRIVACY.md`
- Modify: `package.json` (`version: "0.3.0"`, `build: "tsc -p tsconfig.json && node scripts/build-assets.mjs"`, `pack: "npm run build && node scripts/pack.mjs"`, devDependency `@anthropic-ai/mcpb: 2.1.2`, `license: "MIT"`, `author`, `repository`), `.gitignore` (`*.mcpb`, `.pack/`)
- Test: `test/pack.test.ts` (runs only when `PACK_TEST=1`; CI sets it)

**Interfaces:**
- Produces: `npm run pack` → `mpdx-for-claude-<version>.mcpb` in the repo root; manifest `version` is written from `package.json` at pack time (the checked-in manifest's version is a placeholder the script overwrites in the staged copy).

- [ ] **Step 1: Write the failing test** — with `PACK_TEST=1`: run `npm run pack`; unzip-list the `.mcpb` (use `mcpb info`/`unpack` if 2.1.2 offers it, else `unzip -l` via Node's zip reading in a small helper); assert it contains `manifest.json`, `icon.png`, `server/index.js`, `server/graphql/`, `server/schema/schema.graphql`, `server/node_modules/@modelcontextprotocol/sdk`, `server/node_modules/zod`, `server/node_modules/graphql`; and contains nothing matching `^(src|test|docs|scripts)/`, `\.env`, `node_modules/(vitest|typescript|tsx|@modelcontextprotocol/inspector)/`, `changes.jsonl`. Assert manifest: `user_config.mpdx_token.sensitive === true`, `user_config.allow_changes.default === false`, `server.mcp_config.env` has the three Global-Constraints vars, `version` equals package.json version, `display_name` is `MPDX for Claude (unofficial)`. Also run `mcpb validate` on the staged manifest if the CLI has it.
- [ ] **Step 2:** `PACK_TEST=1 npx vitest run test/pack.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement. `pack.mjs`: remove and recreate `.pack/`; copy `dist/` → `.pack/server/`; copy `manifest.json` (version injected), `icon.png`, `LICENSE`, a minimal `package.json`; run `npm install --omit=dev --prefix .pack/server` with a generated `package.json` listing only the three production deps at the lockfile's versions (or `npm ci --omit=dev` against a copied lockfile); run `mcpb pack .pack mpdx-for-claude-<version>.mcpb` via the local devDependency binary. Manifest content per spec "Extension package": `long_description` says unofficial / not affiliated with Cru or MPDX, read-only unless Allow changes is on, every change previewed and needs your yes in chat; `tools` lists every tool name with its one-line purpose; `privacy_policies: ["https://github.com/megahirt/mpdx-mcp/blob/main/PRIVACY.md"]`. `PRIVACY.md` per spec (runs locally; talks only to `api.mpdx.org` with your token; change log in `~/.mpdx-mcp/changes.jsonl` records before/after including donor names, contact details and gift amounts, stays on your computer, safe to delete; the author receives nothing).
- [ ] **Step 4:** `PACK_TEST=1 npx vitest run test/pack.test.ts` and `npm test` — Expected: PASS.
- [ ] **Step 5:** Commit `feat: package as a Claude Desktop extension`.

### Task 7: Release workflow

**Files:**
- Create: `.github/workflows/release.yml`, `.github/workflows/ci.yml`

- [ ] **Step 1:** `ci.yml`: on push to `main` and pull requests; matrix `ubuntu-latest`, `windows-latest`; Node 24; `npm ci`, `npm run typecheck`, `npm test`, `PACK_TEST=1 npx vitest run test/pack.test.ts`.
- [ ] **Step 2:** `release.yml`: on push of tags `v*`; job `test` = same matrix as CI; job `publish` (ubuntu, `needs: test`, `permissions: contents: write`): `npm ci`, check `"v$(node -p "require('./package.json').version")"` equals `${GITHUB_REF_NAME%%-*}`-stripped base (tag `v0.3.0-beta.1` must match version `0.3.0`; fail with a clear message otherwise), `npm run pack`, then `gh release create "$GITHUB_REF_NAME" mpdx-for-claude-*.mcpb --title "MPDX for Claude $GITHUB_REF_NAME" --generate-notes` plus `--prerelease` when the tag contains `-`. Uses only `GITHUB_TOKEN`.
- [ ] **Step 3:** Validate syntax locally with `npx --yes @action-validator/cli` if available, otherwise `node -e "require('yaml')"`-style parse via `npx --yes yaml-lint`. Expected: no errors. (Real run happens in Task 9.)
- [ ] **Step 4:** Commit `ci: test on Ubuntu and Windows; publish releases from tags`.

### Task 8: README for friends, repo tidy

**Files:**
- Modify: `README.md` (new top section per spec "README for friends", with Task 1's click path; developer section below keeps the current content), `docs/superpowers/specs/2026-12-06-mpdx-mcp-v2-design.md:41` (remove the personal gift count), `docs/superpowers/plans/2026-12-06-mpdx-mcp.md:32` (check the contact-count line; remove if it's Chris's real figure)
- Test: none beyond `npm test`; a scripted check instead (Step 2).

- [ ] **Step 1:** Write the README section: install (download from Releases, double-click, paste the token page, leave Allow changes off unless you want edits), first questions to try, changing the token (click path + what Claude's notice looks like), allowing changes ("Allow once" recommended for change tools; restart a chat after toggling), updating (install the new file over the old), unofficial notice, privacy link, Claude Desktop only (not claude.ai web/mobile, not Claude Code — Claude Code users follow the developer section). Placeholder `docs/images/token-page.png` reference only if Chris supplies a screenshot; otherwise no image.
- [ ] **Step 2:** Scan history for secrets/personal data: `git log -p --all | grep -nE "eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"` — Expected: only test-helper fakes (no real tokens; real JWTs start `eyJhbGciOi` and have long signatures — inspect each hit's file); `git log -p --all | grep -n "4,988"` — Expected: present only in history (acceptable per Chris's no-rewrite decision; ledger it).
- [ ] **Step 3:** `npm test` — Expected: all pass. Commit `docs: install guide for friends; remove personal figures`.

### Task 9: Go public, pre-release, manual tests, release (Chris in the loop)

- [ ] **Step 1:** Final whole-branch review per the execution skill; fix pass; merge to `main` and push (Chris's yes for the merge/push, as before).
- [ ] **Step 2: HARD STOP.** Ask Chris: "Make github.com/megahirt/mpdx-mcp public now?" Only on his explicit yes: `gh repo edit megahirt/mpdx-mcp --visibility public --accept-visibility-change-consequences`.
- [ ] **Step 3:** With Chris's yes: `git tag v0.3.0-beta.1 && git push origin v0.3.0-beta.1`. Watch the workflow once (`gh run watch`), Expected: both test jobs and publish succeed; the release is marked pre-release with the `.mcpb` attached.
- [ ] **Step 4:** Chris installs the pre-release on his Mac: token by pasting the whole page; read-only checks through chat (counts only); change tools absent; Allow changes on → present; edit the token in settings (paste again) and confirm it takes effect; verify the notice text and links by temporarily pasting an expired token (any old one, or none for the "not connected" notice).
- [ ] **Step 5:** Windows friend repeats Step 4 with their own account and reports the click path and any install warnings. Fix anything found as a new beta (`v0.3.0-beta.2`).
- [ ] **Step 6:** With Chris's yes: `git tag v0.3.0 && git push origin v0.3.0`. Share the Releases link.
