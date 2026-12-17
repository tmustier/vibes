# CI checks

The `startup` workflow runs portable checks and Mac integration checks in separate
macOS jobs at the same time. Each test command has its own process and log. `tests/ci.py`
runs up to four commands concurrently and reports every failure before exiting.

The macOS job still installs Pi globally at the pinned version and publication cutoff.
It checks startup and feature selection with production dependencies only, before
adding development dependencies. The remaining checks cover real Pi/tmux startup,
macOS system Python, updater and launchd helpers, parking and cookie-script provisioning.
Homebrew is used only in this job, with one dependency installation.

The portable job installs the locked development environment once. It runs typechecking,
extension and configuration tests, telemetry, local package installation and repository
update tests. Tests with process-global patches remain in separate processes.

CI sends no model request, so a green run does not prove an update: it was green on two broken updates. The nightly update's Mac test (`tests/mac_update_check.sh`, see [the nightly brief](nightly-update.md)) sends a real prompt through the production install.

The final `startup` job preserves the existing required check name. It succeeds only
when both jobs succeed, so a failed, cancelled or skipped job cannot give a green result.
Pull requests, main pushes, manual runs and nightly fresh-install checks keep the same
triggers. Add new independent checks to the appropriate suite in `tests/ci.py`.
