# Command reference

## Default CLI: `gog`

Use `gog` first for routine tasks.

### Gmail
```bash
gog gmail search "newer_than:7d" --max 10 --json
gog gmail get <messageId> --json
gog gmail send --help
```

### Calendar
`calendar events` accepts one positional calendar ID; use repeated `--cal <id>` (or `--calendars id1,id2`) for several. Its `--fields` is a Calendar API list-response mask, e.g. `items(id,summary,start,end),nextPageToken,timeZone`, not bare event fields.

`calendar search` matches words exactly, so a typo in an event title hides it. To check whether something is already booked, list the whole date range with `calendar events --from ... --to ...` and read the titles and descriptions.

Set custom reminders with `--reminder popup:30m` (repeatable) on `calendar create` or `update`, then read the event back with `calendar event`; Superhuman's `create_or_update_event` has kept only the default reminders. Treat a Superhuman calendar query that times out as unknown, not empty, and check with `gog calendar events`.

```bash
gog calendar list --days 7 --json
gog calendar create primary --summary "Intro" --from "2026-03-10 14:00" --to "2026-03-10 14:30"
```

### Drive
`drive ls --query` still lists only the selected folder (My Drive root by default); use `--all --query` to search across accessible folders/shared drives, or `--parent <folder-id>` for a known folder. `drive search --raw-query` does not accept `--parent`; put `'<folder-id>' in parents` in the query instead.

```bash
gog drive ls --max 20 --json
gog drive search "pipeline" --json
gog drive upload ./file.pdf --json
```

### Sheets
```bash
gog sheets get <spreadsheetId> 'Sheet1!A1:C10' --json
gog sheets update <spreadsheetId> 'Sheet1!B2' 'Done' --json
gog sheets append <spreadsheetId> 'Sheet1!A1' 'Alice' '42' --json
```

### Docs
`docs cat` prints plain text and drops person, date and other smart chips, so text that looks continuous may not match in `find-replace`. Read with `gog docs cat <docId> --chips` to see the chips inline (`gog docs raw <docId>` gives their exact positions), and replace only the text around them.

```bash
gog docs cat <docId>
gog docs update <docId> --content-file ./notes.md --format markdown --append --json
```

### Slides
```bash
gog slides read-slide <presentationId> <slideId> --json
gog slides update-notes <presentationId> <slideId> --content "New notes" --json
```

## Advanced CLI: `gws`

Use `gws` for raw API access. `gwsa` remains as a compatibility alias, but new usage should prefer `gws`.

`--upload` and `--output` files must be inside the current directory, even when given as an absolute path, so run `gws` from the file's folder: `(cd "$dir" && gws drive files create ... --upload file.pdf)`.

`--json` takes inline JSON, not `@file`; shell substitution (`--json "$(cat body.json)"`) works but exposes the body in process arguments, so do not use it for secrets on an untrusted host.

`gws-raw auth export` masks secrets by default; only for an intentional credential transfer, use `--unmasked` redirected to a private file (never display it in chat or logs). The `gws` wrapper borrows gog's token; this export concerns gws-raw's separate login.

```bash
# Introspection
gws schema drive.files.list
gws schema sheets.spreadsheets.batchUpdate

# Drive raw API
gws drive files list --params '{"pageSize": 5, "fields": "files(id,name),nextPageToken"}'

# Sheets advanced mutation
gws sheets spreadsheets batchUpdate --params '{"spreadsheetId":"SPREADSHEET_ID"}' --json '{"requests":[...]}'

# Docs advanced mutation
gws docs documents batchUpdate --params '{"documentId":"DOC_ID"}' --json '{"requests":[...]}'

# Slides advanced mutation
gws slides presentations batchUpdate --params '{"presentationId":"PRESENTATION_ID"}' --json '{"requests":[...]}'
```

## Maintenance

```bash
# Rebuild and reinstall command links from the pinned vendor ref
./scripts/sync-googleworkspace-cli.sh

# Run preflight checks
./scripts/doctor.sh

# Run non-destructive smoke tests
./scripts/smoke-test.sh
```
