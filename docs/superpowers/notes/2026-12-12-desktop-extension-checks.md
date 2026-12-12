# Claude Desktop extension checks (2026-12-12, macOS)

Tested with a throwaway `settings-probe` extension (one sensitive string, one boolean), mcpb 2.1.2, manifest_version 0.3.

- **Editing settings after install: works.** Chris changed the string (12 → 27 chars) and toggled the boolean in the extension's settings; the next tool call saw the new values.
- **Server restart: automatic.** The server's start time changed between calls, so Desktop restarts the extension when settings are saved. No reinstall or app restart needed.
- **Boolean format:** arrives as the strings `"true"` / `"false"`.
- **Click path to the extension settings:** _pending Chris._
- **Direct settings link (`claude://claude.ai/settings/extensions`):** _pending Chris._ Until confirmed, messages give the click path only.
