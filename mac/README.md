# Mac app state

`Setup.swift` connects the workflows for one window. Keep each workflow’s transitions in its own file. Use `Setup` for decisions that involve more than one workflow, such as blocking a startup check while feature changes are unsaved.

| File | What it owns |
| --- | --- |
| `Installation.swift` | Reads the installer’s stage and checks whether the installed script exists. Only the `connect` stage offers sign-in. Opening Terminal does not mean installation succeeded. |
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

## Updates

**Maintenance → Update now** runs the same `vibes update` as the nightly job, without opening Terminal. It targets the app you opened. Command line and nightly runs look in `~/Applications`. They skip other apps named Vibes and copies signed with a Developer ID.

If `~/Applications/Vibes.app` is missing, the update builds it there, unless `"mac-app": false` is set in `~/.pi/agent/vibes.json` (Apple's Command Line Tools are needed; the update says so when they are missing). Once the Vibes packages and Pi install successfully and Pi passes its startup check, `mac/build --update` compares the build inputs with the fingerprint in the installed app. It signs and verifies a new bundle before swapping it into place. A failure in another step, such as the commercial workspace update, still appears in the result but does not block the rebuild. If compilation fails, the previous app stays in place. Choose **Show update log** for details and retry after fixing the problem. Quit and reopen Vibes to use the new version.

## Checks

Run `mac/lint` from the repository root. CI runs the same check. It downloads SwiftLint and Periphery on first use and verifies both archives against their pinned checksums. You only need the Xcode Command Line Tools.

SwiftLint runs the rules listed in `mac/.swiftlint.yml`. Periphery checks for unused code across the app, tests and artwork generator. The baseline in `mac/periphery-baseline.json` exempts only these, in the app and test builds:

- three fields in `PreviewInputs`. SwiftUI uses them to decide when to refresh the preview, but Periphery misses the reads in Swift’s generated equality check.
- `search` in `Features`, which is read only through its binding, `$search`. In the macOS 27 SDK, `@State` is a macro, and Periphery 3.8 does not connect the macro’s `$search` to the property. With older SDKs it does, so an ignore comment would fail there as superfluous; a baseline entry works with both.

Run `mac/test` from the repository root. It builds a temporary app and runs the Swift tests, installer checks and, when Pi is installed, the inventory and preview tests. Add shared Swift files to `mac/sources`. The test script also compiles `*Tests.swift` and starts at `Tests.main()`.
