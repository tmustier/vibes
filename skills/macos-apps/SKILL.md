---
name: macos-apps
description: Turn on macOS privacy permissions (Accessibility, Screen & System Audio Recording, Full Disk Access) for an app or command-line tool, and let newly installed apps open without macOS's "downloaded from the Internet" question. Use after installing an app or tool that you or a script will open, when something needs one of those permissions, or when an app's first launch hangs waiting for a prompt nobody answered.
---

# macOS apps: permissions and first launch

Two scripts in this folder. Both work on the Mac you are running on.

## Opening a new app without the "downloaded" question

The first time a downloaded app or tool opens, macOS asks whether to open it, and whatever opened it (you, a script, an update) waits until someone answers. A command just hangs, with no sign of why.

After installing an app or tool you or a script will open (`brew install --cask`, a downloaded `.dmg`), run:

```bash
<this folder>/trust "/Applications/Some App.app" "$(readlink -f "$(command -v some-tool)")"
```

It runs Apple's notarization check on each path, and clears the download flag from each one that passes, so it opens straight away. One that fails keeps the flag: tell the user, and let macOS ask them when it first opens. Pass the real file of a command-line tool, not its Homebrew link.

## Turning on a permission

```bash
<this folder>/privacy grant accessibility|screen-recording|full-disk-access <app or tool path>
<this folder>/privacy status accessibility|screen-recording|full-disk-access <app or tool path>
```

It drives System Settings through the Accessibility API: it opens the right list, adds the app with the file picker when it isn't there, switches it on, and checks the switch. It exits 0 only when the permission is on.

- It needs Accessibility for the terminal you run in. Only the user can turn that on (System Settings → Privacy & Security → Accessibility); `privacy` exits 3 without it.
- macOS may ask for the Mac password or Touch ID. `privacy` says so and waits up to five minutes for the user to answer it.
- When macOS offers to quit and reopen the app, `privacy` chooses Later, because quitting the terminal would end your session. The permission applies the next time the app opens: ask the user to restart it when convenient.
- It reads English System Settings. If it fails, say so, then do the same steps yourself with UI Harness.
