---
name: imessage
description: Read and search the user's iMessage and SMS history on this Mac, and draft and send iMessages. Use when asked what someone texted or messaged, to find a message, summarise or catch up on a conversation or unread texts, look up who said what in a group chat, find a photo or attachment someone sent, or draft a text or iMessage reply. Reads the local Messages database; sends through the Messages app.
---

# iMessage

`scripts/imessage` reads `~/Library/Messages/chat.db` read-only with the standard library, and names people from the user's local Contacts. Nothing leaves the Mac and nothing is written. Run it from this skill's folder, which Vibes updates every night:

```bash
IMESSAGE="$HOME/.pi/agent/git/github.com/tmustier/vibes/optional-skills/imessage/scripts/imessage"
"$IMESSAGE" doctor
```

## Reading

```bash
"$IMESSAGE" chats                          # recent conversations: #chat number, name, service, handles
"$IMESSAGE" chats --query masha            # find a conversation by name, number, email or group name
"$IMESSAGE" read Masha --limit 30          # latest messages with one person or group, oldest first
"$IMESSAGE" read 368 --since 7d            # by chat number (use it when a name matches several chats)
"$IMESSAGE" search "dinner" --since 30d    # newest first, across all chats; shows each (message N)
"$IMESSAGE" search invoice --chat Alex --from me
"$IMESSAGE" read --around 34356            # the conversation around a search hit
"$IMESSAGE" recent --since 24h             # everything since a time, all chats
"$IMESSAGE" unread                         # unread messages people sent (last 30 days)
"$IMESSAGE" activity --since 7d            # per-chat received/sent/unread counts
```

Add `--json` for structured output, and `--full` to see long messages uncut (default 600 characters). Times are local. `read` with a person's name merges their 1:1 chats across iMessage, SMS and RCS. If a name matches several chats the command lists them; pick the chat number. Tapbacks are hidden. Each attachment is listed with its file path; open images with the `read` tool. Messages from iMessage apps such as Find My show as `[iMessage app: …]`.

## Full Disk Access

macOS protects Messages and Contacts. When `doctor` (or any command) says the database can't be read, tell the user to grant **Full Disk Access** to the app that runs Pi, which is their terminal (Ghostty, iTerm, Terminal, Rex, cmux…), not Pi:

1. System Settings → Privacy & Security → Full Disk Access (`open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"`).
2. Turn that app on, or add it with **+**.
3. Quit and reopen the app completely, start Pi again, and run `doctor`.

If `doctor` reports no Contacts, people appear as phone numbers; the same permission fixes it.

## Sending

1. Find the recipient's exact handle with `chats --query <name>` (one phone number or email; for a group, send from the group in Messages).
2. Open the draft in Messages:

   ```bash
   "$IMESSAGE" draft --to "+447700900123" --text "Running 10 minutes late, sorry!"
   "$IMESSAGE" draft --to "+447700900123" --text "…" --dry-run   # prints the sms: link, opens nothing
   ```

   This fills in the recipient and text and does not send.
3. To send, press Return in Messages with ui-harness (`computer_*` tools through codemode): check the compose field with `computer_get_app_state({"app":"com.apple.MobileSMS"})`, then `computer_press_key` Return.
4. Confirm it went out with `"$IMESSAGE" read <recipient> --limit 3`.
