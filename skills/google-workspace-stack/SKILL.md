---
name: google-workspace-stack
description: Route Google Workspace work across Gmail, Calendar, Drive, Sheets, Docs, and Slides. Use when the user asks to work with a live Google Workspace object, a Google link or file ID, or any Gmail/Calendar/Drive/Sheets/Docs/Slides task. Prefer gog for routine work and gws for advanced raw API operations.
---

# Google Workspace Stack

Use a simple two-layer stack:

1. **Default to `gog`** for routine Gmail, Calendar, Drive, Sheets, Docs, and Slides work.
2. **Escalate to `gws`** when the task needs raw Google Workspace API surface that `gog` does not expose cleanly.

`gws` here is a local authenticated wrapper around the vendored Google Workspace CLI. It reuses the user's existing `gog` credentials, so it should work without a separate `gws auth login` flow.

Before the first Google call in a session, check which CLI is signed in: `gog auth list --check --json`, and if gog has no working account, `gws-raw auth status`. Use whichever works (`gws-raw` takes the same commands as `gws`, with its own login). Start a browser sign-in only when neither does.

## Core rules

### 1) Edit live Google objects in place
Prefer direct API edits to the existing Google object.

- **Do not export and re-import by default.**
- Export only when the user explicitly wants an offline file (`.xlsx`, `.docx`, `.pptx`, `.pdf`, `.csv`) or when a local-only tool is genuinely required.

### 2) Prefer `gog` unless you need a specific advanced capability
Reach for `gws` when you need things like:
- Sheets, Docs, or Slides `batchUpdate`
- Calendar `calendarList`, `settings`, `watch`, recurring `instances`, `quickAdd`
- Drive `changes`, `revisions`, `replies`, `file labels`, `permissions.*`, `watch`
- Gmail IMAP/POP/language settings, CSE/S-MIME, `import`/`insert`

### 3) Verify after writes
After modifying a live Google object:
- re-read the affected range or object
- confirm the expected state
- report what changed

### 4) Keep company files in shared drives
Customer, account and other work files go in the matching shared-drive folder so everyone who needs them can open them, never in a folder in someone's My Drive. For commercial work that is the account's folder in the GTM shared drive (`01 Live Customers`, `02 Prospects` or `03 Target Companies`), the event's folder under `05 Marketing/Events`, or the closest matching GTM folder; ask if none fits. This includes internal working sheets, docs and analysis, not only final customer files. `gog` puts new files in My Drive unless told otherwise, so always pass `--parent <folder id>` to `drive upload`, `drive copy`, `sheets create`, `docs create` and `slides create`, then check that `gog drive get` shows a `driveId`. Before uploading into an existing folder, check where it is and who can open it (`gog drive get`, `gog drive permissions`). Drive cannot move a folder into a shared drive: create the folder there and move the files, which keeps their links.

### 5) When a call fails
- `no TTY available for keyring file backend`: Pi was started without `GOG_KEYRING_PASSWORD`. Do not switch gog to the Keychain backend; tell the user and follow `$VIBES/docs/gog-credentials.md` so the shell or launcher that starts Pi has it.
- `accessNotConfigured`, `SERVICE_DISABLED` or "API has not been used in project": that Google API is off in the user's own OAuth project, so `gws` fails the same way. The error names the API and links to the page to enable it; ask the user to enable it there, or do it with them in the browser, then retry. Calendar `users` needs the People API; free/busy works without it when you know the email addresses.

## Service routing

- **Gmail:** `gog` for search/read/send/drafts/labels/settings; `gws` for IMAP/POP/language, CSE/S-MIME, raw import/insert.
- **Calendar:** `gog` for meetings and schedule work; `gws` for `calendarList`, `settings`, watches, recurring instances, quickAdd, raw patch/import/move.
- **Drive:** `gog` for file-manager tasks; `gws` for revisions, replies, changes/watch, labels, advanced permissions, approvals/access proposals.
- **Sheets:** `gog` for simple range reads/writes; `gws` for `spreadsheets.batchUpdate`, multi-range edits, developer metadata, and DataFilter endpoints.
- **Docs:** `gog` for document editing; `gws` for raw `documents.batchUpdate`.
- **Slides:** `gog` for authoring flows; `gws` for raw `presentations.batchUpdate` and thumbnails.

## Quick references

Read these when you need more detail:
- `references/routing-matrix.md`
- `references/live-edit-patterns.md`
- `references/commands.md`

## Maintenance

Useful commands:

```bash
# Rebuild from the pinned upstream ref and refresh PATH links
./scripts/sync-googleworkspace-cli.sh

# Preflight checks
./scripts/doctor.sh

# Non-destructive smoke tests
./scripts/smoke-test.sh
```

## Vendored upstream reference

The upstream Google Workspace CLI repo is vendored outside this repo at:
`~/.pi/vendor/googleworkspace-cli`

Use its README, docs, and bundled skills as reference material when you need raw API examples or upstream helper behavior.
