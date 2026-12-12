# Privacy: MPDX for Claude (unofficial)

MPDX for Claude runs entirely on your own computer, inside Claude Desktop. It is not made by, endorsed by or affiliated with Cru or MPDX.

**What it sends, and where.** It talks only to MPDX's API (`api.mpdx.org`), using the MPDX token you paste into its settings. It reads and, if you switch on **Allow changes**, updates your MPDX data there. It sends nothing to the author or to anyone else.

**Claude sees what you ask about.** Like any Claude connector, the answers it returns (donor names, gifts, contact details) become part of your Claude conversation and are handled under Anthropic's own privacy terms.

**Your token.** Claude Desktop stores the token you paste in its extension settings. This extension never writes it anywhere else and never shows it in a conversation.

**Files on your computer.** In a folder named `.mpdx-mcp` in your home folder it keeps:
- `config.json`: which MPDX account list to use by default.
- `changes.jsonl`: a record of every change it made for you, with the record's values before and after, so mistakes can be traced and undone. This includes donor names, contact details and gift amounts. It is readable only by your user account, never leaves your computer, and is safe to delete.

**Questions or problems:** https://github.com/megahirt/mpdx-mcp/issues
