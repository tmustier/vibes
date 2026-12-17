# Pi sign-in for the nightly job

The [nightly update](nightly-update.md) proves each update with a real prompt on a clean Mac, which needs an `openai-codex` sign-in. This page sets one up for the job's owner. Last verified: 2026-12-01.

## The nightly login lives encrypted in Git

The nightly keeps fresh-schedule orbs and external Claude Code (Opus 5.5, high effort). With `VIBES_NIGHTLY_AUTH_MODE=git`, `scripts/pi-auth-git.mjs` reads one file, `pi-auth.enc.json`, on the `vibes-nightly-state` branch of the repository named by `VIBES_NIGHTLY_AUTH_REPO` (a Git URL the orb can push to, such as the repository that holds the job's launcher). This branch never merges. The login uses AES-256-GCM with the owner's fixed user secret `VIBES_NIGHTLY_AUTH_KEY`; only its expiry is readable without the key. Keep the key: losing it makes the stored login unreadable.

Only the nightly refreshes. It checks even on a nothing-new night, refreshes below one day remaining (agent-default, 2026-12-01), including after expiry, and immediately encrypts and saves with a plain fast-forward push. Only then does it write an access-only loan for the relay. There are no credential locks, leases or refresh retries. The job's launcher must run one nightly at a time and keep its own run bookkeeping off the state branch, so it cannot overwrite the encrypted state. Do not launch a second credential writer manually.

A watchdog, if you run one (the original checks at 09:30), reads the expiry header only. It neither decrypts nor refreshes, and alerts for expired, missing or unreadable state. It cannot detect revocation while the recorded expiry is still in the future, or report an Amp-wide outage.

`VIBES_NIGHTLY_PI_AUTH_SEED` is a dedicated user-level seed, used only by the explicit `seed` command on a missing branch. Never reuse it after refresh. Ordinary runs never read it or `PI_AUTH_JSON`; other orbs keep their separate credentials.

## Recovery needs a click, not a command

Run `node scripts/pi-auth-git.mjs check`. Exit 0 means the loan is ready. A rejected refresh or failed save-back starts device login and returns exit 2 with a link and code. The nightly agent sends these through `notify_user`, then runs `node scripts/pi-auth-git.mjs login-wait`; after approval it encrypts and pushes the fresh login and continues. Approval expires after 15 minutes. A network failure before a response holds the night; the next night tries again. A lost refresh response can leave an old token in Git; its later rejection takes the same device-login path. Failed storage of the new login holds the night rather than lending an unsaved credential.

There is no promise of a permanent session: account removal, provider revocation and refresh-token expiry still need device approval. Anyone with both repository access and the encryption key can decrypt the login, including encrypted versions in Git history. Keep the key out of Git, logs and the Mac.

## Setting up Git mode for an owner

Run these one-time setup commands as the job's owner, on their own Mac. Use a fresh dedicated login, never a test login. Subsequent re-sign-ins need only device approval, not commands.

From a current checkout of this repository:

```bash
set -eu
git pull --ff-only origin main
export VIBES_NIGHTLY_AUTH_REPO=https://github.com/<owner>/<repository>.git
printf %s "$VIBES_NIGHTLY_AUTH_REPO" | amp secrets set VIBES_NIGHTLY_AUTH_REPO --user --env --data-file -
umask 077
login_dir="$(mktemp -d)"
node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64"))' > "$login_dir/key"
amp secrets set VIBES_NIGHTLY_AUTH_KEY --user --secret --data-file "$login_dir/key"
export VIBES_NIGHTLY_AUTH_KEY="$(cat "$login_dir/key")"
(cd "$login_dir" && npx --yes @earendil-works/pi-ai@1.7.0 login openai-codex)
# Choose 2, Device code login. Approve at https://auth.openai.com/codex/device.
amp secrets set VIBES_NIGHTLY_PI_AUTH_SEED --user --secret --data-file "$login_dir/auth.json"
VIBES_NIGHTLY_PI_AUTH_SEED="$(cat "$login_dir/auth.json")" node scripts/pi-auth-git.mjs seed
node scripts/pi-auth-git.mjs check
rm -rf "$login_dir"
unset VIBES_NIGHTLY_AUTH_KEY
printf git | amp secrets set VIBES_NIGHTLY_AUTH_MODE --user --env --data-file -
```

Wait for any existing nightly to finish before enabling the flag. No schedule, model, owner-thread or deployment change is needed. Tests use `VIBES_NIGHTLY_AUTH_BRANCH=vibes-nightly-test-<id>` and a disposable key. Do not run `job.py backup` against the credential branch or merge it into main.

## Legacy `PI_AUTH_JSON` mode

`PI_AUTH_JSON` is a personal Amp secret holding a Pi `auth.json` object with one `openai-codex` OAuth sign-in (a ChatGPT login). Orbs started by its owner receive it in their environment. Two kinds of orb use it:

- the Vibes nightly update before Git mode is enabled ([brief](nightly-update.md)), whose Mac test borrows it through `scripts/pi-auth-relay.mjs`. The update uses the job owner's secret;
- any other orb of theirs that needs a Pi sign-in.

OpenAI issues a new refresh token on every refresh and rejects the old one, and code in an orb cannot write Amp secrets. So nothing can renew the secret unattended. A stored sign-in lasts one access-token lifetime, about ten days, and then someone has to store a fresh one by hand. For the nightly update, that is the job owner.

## Symptoms

- The nightly update is held, and its report says the relay refused the sign-in (less than 3 hours left), or the Mac test printed `NO SIGN-IN from the orb relay` or `SIGN-IN ROTATED` (a refresh spent the secret's refresh token). The nightly thread sends the job owner a push notification when the sign-in expires within two days or has failed.
- The relay exits at once with `PI_AUTH_JSON is missing or has no openai-codex OAuth sign-in`: the secret is missing or is not an `auth.json` object.

## See when it expires

In any orb you own, without printing the secret:

```bash
jq -r '.["openai-codex"].expires / 1000 | todate' <<<"$PI_AUTH_JSON"
```

`amp orb service logs pi-auth-relay` shows the same date during a nightly run. Amp never shows the value, but `amp secrets list --user --json | jq '.[] | select(.name == "PI_AUTH_JSON")'` shows when it was last stored: it expires about ten days after that. A nightly run starts at 01:00 Europe/London and needs 3 hours left, so renew at least a day before the expiry.

## Renew it

Use a separate login made only for this. Never store a copy of your own Mac's `~/.pi/agent/auth.json`: the first copy to refresh spends the other's refresh token. Sign in with a ChatGPT account that will stay with the organisation; when an account is removed, every sign-in made from it stops.

### On a Mac

Needs Node, `jq` and the Amp CLI signed in as you (`amp login`).

```bash
login_dir="$(mktemp -d)"
cd "$login_dir"
umask 077
npx --yes @earendil-works/pi-ai login openai-codex
```

Choose **2. Device code login (headless)**, open <https://auth.openai.com/codex/device>, enter the code it prints (valid for about 15 minutes) and sign in. `pi-ai` writes `auth.json` in the current directory. Store only the `openai-codex` entry, check it, and delete the files:

```bash
jq -c '{"openai-codex": .["openai-codex"]}' auth.json | tr -d '\n' > pi-auth.json
jq -e '.["openai-codex"].type == "oauth"' pi-auth.json >/dev/null \
  && amp secrets set PI_AUTH_JSON --user --secret --data-file pi-auth.json
amp secrets list --user --json | jq '.[] | select(.name == "PI_AUTH_JSON") | {kind, updatedAt}'
cd ~ && rm -rf "$login_dir"
```

The list should show `"kind": "secret"` and an `updatedAt` of a moment ago.

### Entirely in an orb

Orbs cannot set secrets, so the last step happens in the browser. In one of your orbs, from its Terminal tab (an agent in the thread can run the login and hand you the code):

```bash
login_dir="$(mktemp -d)"
cd "$login_dir"
umask 077
npx --yes @earendil-works/pi-ai login openai-codex
```

Sign in with the device code as above, then print the line to store:

```bash
jq -c '{"openai-codex": .["openai-codex"]}' auth.json
```

Copy that line in the Terminal tab and paste it as the value of `PI_AUTH_JSON` under your personal secrets in Amp Settings (<https://ampcode.com/settings/environment-variables>), marked as a secret. Never paste it into a thread. Then delete the files: `cd ~ && rm -rf "$login_dir"`.

## After renewing

- New orbs, including the next scheduled nightly update, receive the new secret automatically.
- An orb that is already running keeps the value it started with. Run `amp orb restart-processes` in it to reload secrets and restart its services.

## Confirm it worked

In a new orb, or after `amp orb restart-processes`, the `jq` command under "See when it expires" prints a date about ten days ahead. In this repository, `node scripts/pi-auth-relay.mjs` prints the same expiry and keeps running (stop it with Ctrl-C); it exits at once if the secret is not a usable sign-in.

## When the job owner changes

For Git mode, transfer the encryption key securely to the new owner's user secret and enable their mode flag after the old nightly stops. Replace the dedicated login through device approval if its ChatGPT account is leaving. Never restore the spent seed. Other orbs keep their own separate `PI_AUTH_JSON`.
