#!/usr/bin/env node
// One nightly writer. Only ciphertext enters Git; the watchdog reads the expiry header.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export const REFRESH_BEFORE = 86400_000; // agent-default (not a user rule): 2026-12-01; one day.
export const BORROWED_REFRESH = 'orb-owned-do-not-refresh';
const CLIENT = 'app_EMoamEEZ73f0CkXaXp7hrann'; // Pi 1.7 Codex public OAuth client.
const AUTH = 'https://auth.openai.com';
const HOME = join(homedir(), 'vibes-nightly');
export const LOAN = join(HOME, 'auth-loan.json');
const DEVICE = join(HOME, 'device.json');

function privateFile(path, data) {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
  chmodSync(path, 0o600);
}

function valid(login) {
  if (login?.type !== 'oauth' || !login.access || !login.refresh ||
      login.refresh === BORROWED_REFRESH || !Number.isFinite(login.expires)) {
    throw new Error('Invalid dedicated nightly login.');
  }
  return login;
}

export function seal(login, key) {
  valid(login);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(login.expires)));
  const data = Buffer.concat([cipher.update(JSON.stringify(login)), cipher.final()]);
  return { expires: login.expires, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function open(envelope, key) {
  const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  cipher.setAAD(Buffer.from(String(envelope.expires)));
  cipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return valid(JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.data, 'base64')), cipher.final()])));
}

export class GitStore {
  constructor(remote, branch, key) {
    this.dir = mkdtempSync(join(tmpdir(), 'nightly-auth-'));
    this.branch = branch;
    this.key = key;
    this.git(['init', '-q']);
    this.git(['remote', 'add', 'origin', remote]);
  }
  git(args, input) {
    try {
      return execFileSync('git', ['-C', this.dir, ...args], { input, encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000,
        env: { ...process.env, GIT_AUTHOR_NAME: 'vibes-nightly', GIT_AUTHOR_EMAIL: 'orb-jobs@users.noreply.github.com',
          GIT_COMMITTER_NAME: 'vibes-nightly', GIT_COMMITTER_EMAIL: 'orb-jobs@users.noreply.github.com' } }).trim();
    } catch { throw new Error('Git state unavailable or push rejected; hold the night.'); }
  }
  read() {
    const ref = `refs/heads/${this.branch}`;
    if (!this.git(['ls-remote', '--heads', 'origin', ref])) { this.head = null; return null; }
    this.git(['fetch', '-q', 'origin', ref]);
    this.head = this.git(['rev-parse', 'FETCH_HEAD']);
    return open(JSON.parse(this.git(['show', `${this.head}:pi-auth.enc.json`])), this.key);
  }
  save(login) {
    const blob = this.git(['hash-object', '-w', '--stdin'], JSON.stringify(seal(login, this.key)));
    const tree = this.git(['mktree'], `100644 blob ${blob}\tpi-auth.enc.json\n`);
    const commit = this.git(['commit-tree', tree, ...(this.head ? ['-p', this.head] : []), '-m', 'Save encrypted nightly login']);
    // Plain fast-forward push: never overwrite another writer or force-push this branch.
    this.git(['push', '-q', 'origin', `${commit}:refs/heads/${this.branch}`]);
    this.head = commit;
  }
  close() { rmSync(this.dir, { recursive: true, force: true }); }
}

export class Offline extends Error {}
async function post(path, data, form = false) {
  try {
    return await fetch(AUTH + path, { method: 'POST', signal: AbortSignal.timeout(45_000),
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(data) : JSON.stringify(data) });
  } catch { throw new Offline('OpenAI unreachable; hold tonight and try next night.'); }
}

async function token(data) {
  const response = await post('/oauth/token', { client_id: CLIENT, ...data }, true);
  if (!response.ok) throw new Error(`OpenAI rejected the login (HTTP ${response.status}).`);
  const value = await response.json();
  const accountId = JSON.parse(Buffer.from(value.access_token.split('.')[1], 'base64url'))['https://api.openai.com/auth']?.chatgpt_account_id;
  if (!Number.isFinite(value.expires_in) || value.expires_in <= 0 || !accountId) throw new Error('Invalid OpenAI token response.');
  return valid({ type: 'oauth', access: value.access_token, refresh: value.refresh_token,
    expires: Date.now() + value.expires_in * 1000, accountId });
}

export async function maintain(store, refresh = login => token({ grant_type: 'refresh_token', refresh_token: login.refresh })) {
  const login = store.read(); // A storage/decryption error holds the night, never overwrites state.
  if (!login) return { login_required: true, reason: 'Nightly login is missing.' };
  if (login.expires - Date.now() >= REFRESH_BEFORE) return { login };
  try {
    const renewed = await refresh(login);
    store.save(renewed); // No loan until save-back succeeds.
    return { login: renewed };
  } catch (error) {
    if (error instanceof Offline) throw error;
    return { login_required: true, reason: 'Nightly refresh or save-back failed; a new dedicated login is needed.' };
  }
}

async function startLogin(reason) {
  const response = await post('/api/accounts/deviceauth/usercode', { client_id: CLIENT });
  if (!response.ok) throw new Error('Could not start device login; hold tonight.');
  const device = await response.json();
  if (!device.device_auth_id || !device.user_code || !Number.isFinite(Number(device.interval))) throw new Error('Invalid device login response.');
  privateFile(DEVICE, { ...device, deadline: Date.now() + 15 * 60_000 });
  return { login_required: true, reason, url: AUTH + '/codex/device', code: device.user_code,
    instructions: 'Send the owner this link and code with notify_user, then run node scripts/pi-auth-git.mjs login-wait. Do not ask them to run commands.' };
}

async function finishLogin(store) {
  const device = JSON.parse(readFileSync(DEVICE, 'utf8'));
  let interval = Math.max(1, Number(device.interval));
  while (Date.now() < device.deadline) {
    await sleep(interval * 1000);
    const response = await post('/api/accounts/deviceauth/token', { device_auth_id: device.device_auth_id, user_code: device.user_code });
    if (response.status === 403 || response.status === 404) continue;
    const value = await response.json();
    if (!response.ok) {
      const code = value.error?.code ?? value.error;
      if (code === 'deviceauth_authorization_pending') continue;
      if (code === 'slow_down') { interval += 5; continue; }
      throw new Error('Device login failed; hold tonight.');
    }
    const login = await token({ grant_type: 'authorization_code', code: value.authorization_code,
      code_verifier: value.code_verifier, redirect_uri: AUTH + '/deviceauth/callback' });
    store.read(); // New login is independent of the dead token; extend the current branch head.
    store.save(login);
    rmSync(DEVICE, { force: true });
    return login;
  }
  throw new Error('Device code expired; hold tonight. The next night requests another.');
}

// The Git repository that holds the encrypted nightly login on its state branch.
function stateRepository() {
  const url = process.env.VIBES_NIGHTLY_AUTH_REPO;
  if (!url) throw new Error('Set VIBES_NIGHTLY_AUTH_REPO to the Git URL of the repository that holds the nightly login.');
  return url;
}

async function main(command) {
  rmSync(LOAN, { force: true });
  const key = Buffer.from(process.env.VIBES_NIGHTLY_AUTH_KEY ?? '', 'base64');
  if (key.length !== 32) throw new Error('VIBES_NIGHTLY_AUTH_KEY must be a base64-encoded 32-byte key.');
  const branch = process.env.VIBES_NIGHTLY_AUTH_BRANCH || 'vibes-nightly-state';
  if (!/^vibes-nightly-(state|test-[a-zA-Z0-9-]+)$/.test(branch)) throw new Error('Invalid nightly state branch.');
  const store = new GitStore(stateRepository(), branch, key);
  try {
    let result;
    if (command === 'seed') {
      if (store.read()) throw new Error('Already seeded; never reinstall the seed.');
      store.save(valid(JSON.parse(process.env.VIBES_NIGHTLY_PI_AUTH_SEED ?? '{}')['openai-codex']));
      result = { ok: true };
    } else if (command === 'login') {
      result = await startLogin('Dedicated nightly sign-in requested.');
    } else if (command === 'login-wait') {
      result = { login: await finishLogin(store) };
    } else if (command === 'check') {
      result = await maintain(store);
      if (result.login_required) result = await startLogin(result.reason);
    } else throw new Error('Use seed, check, login or login-wait.');
    if (result.login) {
      privateFile(LOAN, { 'openai-codex': { ...result.login, refresh: BORROWED_REFRESH } });
      result = { ok: true, expires: result.login.expires };
    }
    console.log(JSON.stringify(result));
    return result.login_required ? 2 : 0;
  } finally { store.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).then(code => { process.exitCode = code; }).catch(() => {
    console.error('Nightly authentication unavailable; hold tonight. Check Git, the encryption key and OpenAI connectivity. Never use PI_AUTH_JSON.');
    process.exitCode = 1;
  });
}
