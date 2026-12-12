# Surf traps on surf-cli 2.26.0

Checked on 8 December 2026 against the pinned surf-cli 2.26.0, in a dedicated unfocused Surf window. These are upstream behaviours (nicobailon/surf-cli). Vibes' Surf wrapper points agents here on their first Surf result in a session. When the nightly update moves the `surf-cli` pin, recheck each trap and delete the ones that are fixed.

- **`OK` does not prove a click worked.** In a background window Surf clicks inside the page, not with the mouse, so no `pointerdown` or `mousedown` fires. Radix menus, tabs and custom dropdowns often ignore it. After a click, read the state you expected (selected value, `aria-expanded`, URL). If it did not change: bring the Surf window to the front (`surf tab.switch <tab>`) and retry, dispatch the events in `js` (`pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click`), press Enter on the focused control, or use Computer Use.
- **`click --selector` does not scroll.** It clicks the element's centre even when that is off-screen, and still returns `OK`. Run `js "document.querySelector('<css>').scrollIntoView({block: 'center'})"` first, or click a ref from `page.read`, which does scroll.
- **`click --selector` can fail with `Failed to get element coordinates` after the click already worked** (the page navigated). Read the page before retrying so you do not repeat the action.
- **Iframe refs go stale.** Re-read the frame (`frame.switch`, then `page.read`) before acting on its refs, and check the result.
- **`js` results are cut at 50,000 characters with no error.** `--json` then holds an unterminated JSON string. Return a smaller projection, or page through it (`SURF_OPTIONS` with `--options '{"offset": 0}'`).
- **`js` can fail with "restricted URL" while `page.read` works.** A password-manager popup or notification can take over the tab's debugger target. Dismiss it (Computer Use if needed) or use refs and `page.read` instead of `js`.
- **Numbers as text.** `surf type 42` fails with `t is not iterable` and `surf key 5` with `t.includes is not a function` (`key 0` says `No key provided`), because the CLI turns digits into numbers. Use `surf do 'type "42"'` or `surf do 'key "5"'`, or the `surf_type` / `surf_tool` Pi tools with a string.
- **Multiline text in chat editors.** `type --method cdp` presses Enter for each newline, which sends each line as a separate message in Slack and similar editors. Type each line and press `surf key shift+Enter` between them. `type --method js` can report success on a rich editor and leave it empty: check the editor's text afterwards.
- **`select --by label` matches substrings.** "Other" can pick "Pick another". Use `--by value` or `--by index` after reading the options.
- **`locate.role --name` ignores `<label for>`.** A labelled textarea is named by its placeholder. Use `locate.label "<label text>" --action fill --value …`, a ref, or `--into <css>`.
- **`page.read --ref e5` also prints the whole page's text.** Add `--no-text` to keep the read to that element, or use `page.text --ref e5`.
- **Full-page screenshots repeat sticky bars and sections at stitch boundaries.** Use viewport screenshots, scrolling between them, as evidence. The size Surf prints is the saved file's size, after resizing to `--max-size` (1200 by default); use `--full` for device pixels and check the file with `sips -g pixelWidth -g pixelHeight` before cropping.
- **No `reload` command.** Use `surf tab.reload [--hard]`.
- **`tab.list` rejects `--session`.** Run it without the flag.
- **`wait.network` and `readyState` can finish before a single-page app renders new data.** Wait for something only the new state has: `wait.ready --text "<expected text>"` or `--selector`.
- **A reused session can fail with a detached debugger or a missing content script.** Run `surf tab.reload` on the session's own tab, or `session.close` and `session.ensure` a new one. Never fall back to the user's tabs.
- **Deep links that open a native app** leave Surf waiting for a page that will never load. Switch to Computer Use for the app.
