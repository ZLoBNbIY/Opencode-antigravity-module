import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gui-manager'))
import cloudcode_route_patch
import opencode_config


class PlanRouteTests(unittest.TestCase):
    def test_router_preserves_custom_jsonc_and_selection(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'opencode.jsonc'
            path.write_text('{// keep\n"model":"other/test","providers":{"other":{}},}', encoding='utf8')
            opencode_config.add_router_plans(path)
            raw = path.read_text(encoding='utf8')
            self.assertIn('// keep', raw)
            config = opencode_config._parse_config_text(raw)
            self.assertEqual(config['model'], 'other/test')
            self.assertIn('other', config['providers'])
            models = config['providers']['hub-9router']['models']
            self.assertEqual(models['cx-gpt-6.3-astra-1m']['modelID'], 'cx/gpt-6.3-astra[1m]')
            opencode_config.add_router_plans(path)
            self.assertEqual(raw, path.read_text(encoding='utf8'))

    def test_failed_bootstrap_retries_after_five_minutes(self):
        source = (ROOT / 'plugin/dist/server.js').read_text(encoding='utf8')
        patched = cloudcode_route_patch._plan_project_retry(source)
        self.assertEqual(patched, cloudcode_route_patch._plan_project_retry(patched))
        section = patched[patched.index('var PROJECT_CONTEXT_CACHE_TTL_MS'):patched.index('// ../core/dist/quota-manager.js')]
        script = '''
const assert = require('node:assert/strict');
const ANTIGRAVITY_DEFAULT_PROJECT_ID = 'fallback', log3 = {debug(){},warn(){}};
const parseRefreshParts = refreshToken => ({refreshToken}), formatRefreshParts = p => p.refreshToken;
let now = 1, calls = 0;
Date.now = () => now;
''' + section + '''
loadManagedProject = async () => null;
onboardManagedProject = async () => ++calls === 1 ? undefined : 'ready';
(async () => {
  const request = async () => (await ensureProjectContext({access:'test',refresh:'test'})).effectiveProjectId;
  assert.equal(await request(), 'fallback');
  now += 299999;
  assert.equal(await request(), 'fallback');
  now++;
  assert.equal(await request(), 'ready');
  assert.equal(await request(), 'ready');
  assert.equal(calls, 2);
})();'''
        subprocess.run(['node', '-'], input=script, text=True, check=True)
