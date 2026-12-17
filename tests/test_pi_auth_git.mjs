import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitStore, maintain, seal, open, Offline, REFRESH_BEFORE } from '../scripts/pi-auth-git.mjs';

const expired = { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', expires: 1 };
const renewed = { ...expired, access: 'fixture-new-access', refresh: 'fixture-new-refresh', expires: Date.now() + 10 * REFRESH_BEFORE };
function fixture(t) {
  const remote = mkdtempSync(join(tmpdir(), 'auth-test-'));
  execFileSync('git', ['init', '--bare', '-q', remote]);
  const key = randomBytes(32);
  const store = new GitStore(remote, 'vibes-nightly-test', key);
  t.after(() => { store.close(); rmSync(remote, { recursive: true, force: true }); });
  store.read();
  store.save(expired);
  return { store, remote, key };
}

test('encrypted refresh saves by fast-forward and another run reuses it without refresh', async t => {
  const { store, remote, key } = fixture(t);
  const oldHead = store.head;
  assert.deepEqual(await maintain(store, async login => { assert.equal(login.refresh, expired.refresh); return renewed; }), { login: renewed });
  const next = new GitStore(remote, 'vibes-nightly-test', key);
  t.after(() => next.close());
  assert.deepEqual(await maintain(next, () => assert.fail('unexpected refresh')), { login: renewed });
  assert.equal(store.git(['rev-parse', `${store.head}^`]), oldHead);
  const raw = store.git(['show', `${store.head}:pi-auth.enc.json`]);
  assert.ok(!raw.includes(renewed.refresh));
  assert.ok(!raw.includes(renewed.access));
  assert.equal(JSON.parse(raw).expires, renewed.expires);
});

test('wrong key and changed expiry fail authentication', () => {
  const key = randomBytes(32);
  const envelope = seal(renewed, key);
  assert.deepEqual(open(envelope, key), renewed);
  assert.throws(() => open(envelope, randomBytes(32)));
  assert.throws(() => open({ ...envelope, expires: envelope.expires + 1 }, key));
});

test('rejected push after refresh requests login and never returns a loan', async t => {
  const { store, remote } = fixture(t);
  execFileSync('git', ['-C', remote, 'config', 'core.hooksPath', join(remote, 'hooks')]);
  writeFileSync(join(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const result = await maintain(store, async () => renewed);
  assert.equal(result.login_required, true);
  assert.equal(result.login, undefined);
  assert.deepEqual(store.read(), expired);
});

test('rejected refresh requests login; offline refresh holds without changing state', async t => {
  const { store } = fixture(t);
  assert.equal((await maintain(store, async () => { throw new Error('reused'); })).login_required, true);
  await assert.rejects(maintain(store, async () => { throw new Offline('offline'); }), Offline);
  assert.deepEqual(store.read(), expired);
});

test('ordinary push rejects a stale writer rather than overwrite a saved login', t => {
  const { store, remote, key } = fixture(t);
  const stale = new GitStore(remote, 'vibes-nightly-test', key);
  t.after(() => stale.close());
  stale.read();
  store.save(renewed);
  assert.throws(() => stale.save({ ...renewed, access: 'stale-writer' }));
  assert.deepEqual(store.read(), renewed);
});
