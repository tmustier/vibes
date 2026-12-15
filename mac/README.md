# Personal Vibes for Mac

On macOS 14 or later, run `mac/build` with Apple’s Command Line Tools installed. The app goes in `~/Applications` unless you supply a destination directory. Set `VIBES_UNIVERSAL=1` to build for both Apple silicon and Intel. `mac/dmg --local` builds a universal test image in `~/Downloads`; do not distribute the local image.

The installer uses Git and the Node version in `.node-version` via nvm. It installs the pinned Pi and local package, then offers ChatGPT sign-in and `/onboard`. The installer schedules nightly updates at 04:04 local time by default. Refresh in Extensions, Skills & Prompts or Main agent runs Pi locally and saves a global startup inventory in `~/.pi/agent/vibes-inventory.json`.

## Updates

Choose **Maintenance → Update now** to run `vibes update` inside the app. The button updates the copy you opened, even if you built it in a custom folder. Terminal and nightly updates look in `~/Applications`. If you have an older app, run `vibes update` again after the first update downloads the new updater.

Once the Vibes packages and Pi install successfully and Pi passes its startup check, Vibes compares the build inputs with the fingerprint in the installed app. It builds a replacement only when needed and verifies its signature before swapping the bundles. If a separate task such as updating Amp fails, `vibes status` still reports the failure, but Vibes can rebuild the app. If compilation fails, the previous app stays in place. Choose **Show update log** for the error and retry after fixing it. Quit and reopen Vibes to use the new version.

Automatic rebuilds apply to local builds only. They skip other apps named Vibes and copies signed with a Developer ID.

## App state

`Setup.swift` connects the workflows for one window. Keep each workflow’s transitions in its own file. Use `Setup` for decisions that involve more than one workflow, such as blocking a startup check while feature changes are unsaved.

| File | What it owns |
| --- | --- |
| `Installation.swift` | Reads the installer’s stage and checks whether Pi has registered the personal checkout linked by `~/.local/bin/vibes` or at `~/projects/vibes`. Only the `connect` stage offers sign-in. Opening Terminal does not mean installation succeeded. |
| `FeatureStore.swift` | Shows clicks immediately and writes them in order. The installed bridge decides the final defaults. After a failure, Retry resumes at the failed edit. Returning to the app does not retry writes. Quitting waits for the current save. If changes remain unsaved, you can retry, quit without saving or cancel. |
| `Verification.swift` | Records the startup check result. A settings change during a check invalidates its result, even if the user changes the settings back. |
| `RefreshCoordinator.swift` | Refreshes on return to the app. A scan takes priority over ordinary inventory reads. A failed refresh keeps the previous snapshot and reports the error. |
| `ModelStore.swift` | Queues model edits and ignores older reads. The editor keeps its draft until Pi accepts it or the user cancels. Pi checks the original list before replacing it. |
| `Instructions.swift` | Keeps the full Markdown document, its outline and project file selection together. Only Save writes to disk. |
| `InstructionDiff.swift`, `InstructionComparison.swift`, `InstructionRestore.swift` | Show differences from the installed template inline. Removed text is drawn outside the editable Markdown. Restoring text uses the editor’s undo stack. Project instructions have no Vibes baseline. |
| `AgentRoles.swift` | Edits a local role’s model and instructions for the selected parent provider. |
| `AgentIntegration.swift` | Guards unsaved drafts when changing pages, closing the window or quitting. If a save fails or you cancel at the feature warning, the editor keeps the draft. Opens Pi at the selected instruction file and heading. |
| `BrowserState.swift` | Remembers each page’s selection, filters and navigation. A temporary filter can hide a selection without changing it. |
| `PreviewPlayer.swift` | Controls playback, inspection and comparison. Opening the inspector from the terminal suspends playback. A tick from an earlier playback cannot advance a replay. |

## Checks

Run `mac/lint` from the repository root. It downloads SwiftLint and Periphery on first use and verifies both archives against their pinned checksums. You only need the Xcode Command Line Tools.

SwiftLint runs the rules listed in `mac/.swiftlint.yml`. Periphery checks for unused code across the app, tests and artwork generator. The baseline in `mac/periphery-baseline.json` exempts only three fields in `PreviewInputs` in the app and test builds. SwiftUI uses them to decide when to refresh the preview, but Periphery misses the reads in Swift’s generated equality check.

Run `mac/test` from the repository root after `npm ci --ignore-scripts`. It builds a temporary app and runs the Swift tests, installer checks and, when Pi is installed, the inventory and preview tests. Add shared Swift files to `mac/sources`. The test script also compiles `*Tests.swift` and starts at `Tests.main()`.
