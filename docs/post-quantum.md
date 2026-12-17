# Post-quantum baseline

On 2 December 2026 the NSA told organisations to move to post-quantum cryptography "immediately", after AI labs disclosed attacks on cryptography in use today. Amazon, Anthropic, Apple, Cloudflare, Google, Microsoft, OpenAI and Oracle backed it. The [NSA advisory](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF) flags 256-bit elliptic curves (P-256, X25519, Ed25519) by leaving them out of its approved list; [Filippo Valsorda's reading](https://words.filippo.io/nsa-advisory/) explains why that matters. RSA 3072 and P-384 are its stopgaps. ML-KEM and ML-DSA are the destination.

Two risks matter for a Mac. Traffic recorded today with a classical key exchange could be read later, so key exchange comes first. And whoever can forge your SSH key can push code as you.

## What the inventory checks

`vibes inventory` has a `crypto` section. It sends algorithm names and counts, never keys, fingerprints, hosts or URLs, and makes no network calls.

| Field | Good | Fix |
|---|---|---|
| `ssh.postQuantumKexFirst` | `true` | macOS's `/etc/ssh/crypto.conf` puts `ecdh-sha2-nistp256` first. Add `KexAlgorithms ^mlkem768x25519-sha256,sntrup761x25519-sha512@openssh.com` as the first line of `~/.ssh/config`, above any `Host` or `Include`. |
| `ssh.weakUserKeys` | `0` | Make an ECDSA P-384 key (`ssh-keygen -t ecdsa -b 384`) for GitHub and GitLab, add it to your account, pin it with `IdentityFile` and `IdentitiesOnly yes`, then remove the Ed25519 key from the account. GitHub does not accept post-quantum keys yet, and an `mldsa44-ed25519` key offered to it makes `git push` hang, so keep those for servers you run. |
| `githubRemotes.https` | `0` | GitHub's HTTPS still uses a classical key exchange (X25519); its SSH uses `mlkem768x25519`. Once SSH works, `git remote set-url origin git@github.com:<owner>/<repo>.git`. |
| `ssh.version` | OpenSSH 10.6 or later | Needed only to make `mldsa44-ed25519` keys: `brew install openssh`. |

Check a connection with `ssh -v git@github.com 2>&1 | grep 'kex: algorithm'`. Check a website with Homebrew OpenSSL: `openssl s_client -connect host:443 -groups X25519MLKEM768 </dev/null 2>&1 | grep 'Negotiated TLS1.3 group'`.

## Not covered here

Symmetric encryption (AES, ChaCha20, git-crypt without GPG users) is not affected. Service-side TLS, signing keys and certificates belong in each repository.
