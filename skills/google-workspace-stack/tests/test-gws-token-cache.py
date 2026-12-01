#!/usr/bin/env python3
"""Exercise the gws wrapper without credentials or network access."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

WRAPPER = Path(__file__).resolve().parents[1] / 'scripts/gws'


class TokenCacheTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.env = dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}',
                        HOME=str(self.root), XDG_CACHE_HOME=str(self.root / 'cache'),
                        TEST_ROOT=str(self.root), GOG_ACCOUNT='selected@example.test',
                        GWSTACK_RAW_GWS_BIN=str(self.bin / 'raw'))
        self.script('gog', '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
r = Path(os.environ['TEST_ROOT'])
a = sys.argv[1:]
if a == ['status', '--json']:
    print(json.dumps({'account': {'email': 'wrong@example.test', 'credentials_path': str(r / 'credentials.json')}}))
elif a[:3] == ['auth', 'tokens', 'export']:
    assert a[3] == 'selected@example.test'
    valid = (r / 'refreshed').exists()
    Path(a[a.index('--out') + 1]).write_text(json.dumps({
        'refresh_token': 'fake-refresh', 'access_token': 'fake-access',
        'access_token_expires_at': '2999-01-01T00:00:00Z' if valid else '2000-01-01T00:00:00Z'}))
elif a == ['--account', 'selected@example.test', '--readonly', '--no-input', 'drive', 'ls', '--max', '1', '--json']:
    (r / 'refreshed').touch()
elif a == ['auth', 'doctor', '--json']:
    pass  # Diagnosis does not refresh or persist tokens.
else:
    sys.exit(9)
''')
        self.script('curl', '#!/bin/sh\nexit 10\n')
        self.script('raw', '''#!/bin/sh
[ "$GOOGLE_WORKSPACE_CLI_TOKEN" = fake-access ] || exit 11
printf 'ok\\n'
''')
        (self.root / 'credentials.json').write_text('{"client_id":"public-client"}')

    def script(self, name, content):
        p = self.bin / name
        p.write_text(content)
        p.chmod(0o755)

    def test_expired_public_client_refreshes_selected_account(self):
        result = subprocess.run([str(WRAPPER), '--no-token-cache', 'version'],
                                env=self.env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, 'ok\n')
        self.assertTrue((self.root / 'refreshed').exists())
        self.assertEqual(list((self.root / 'cache/google-workspace-stack').iterdir()), [])

    def test_parallel_cache_writers(self):
        (self.root / 'refreshed').touch()
        # Hold both writers at rename so the old shared .tmp path fails reliably.
        self.script('mv', '''#!/usr/bin/env python3
import os, sys, time
from pathlib import Path
r = Path(os.environ['TEST_ROOT'])
(r / ('ready-' + str(os.getpid()))).touch()
end = time.monotonic() + 10
while len(list(r.glob('ready-*'))) < 2:
    if time.monotonic() > end:
        sys.exit(12)
    time.sleep(.01)
os.rename(sys.argv[1], sys.argv[2])
''')
        processes = [subprocess.Popen([str(WRAPPER), 'version'], env=self.env,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                     for _ in range(2)]
        results = [(p.communicate(timeout=20), p.returncode) for p in processes]
        self.assertTrue(all(code == 0 for _, code in results), results)
        cache = self.root / 'cache/google-workspace-stack'
        files = list(cache.iterdir())
        self.assertEqual(len(files), 1)
        self.assertEqual(json.loads(files[0].read_text())['access_token'], 'fake-access')
        self.assertEqual(files[0].stat().st_mode & 0o777, 0o600)


if __name__ == '__main__':
    unittest.main()
