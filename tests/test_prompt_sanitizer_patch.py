import json
import sys
import tempfile
import shutil
from unittest.mock import patch
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "gui-manager"))
from cloudcode_route_patch import (
    get_identity_fix_status,
    get_prompt_sanitizer_status,
    patch_prompt_sanitizer,
    sync_local_plugin_bundles,
)


PLUGIN_SOURCE = '''function sanitizeRequestPayloadForAntigravity(payload) {
  return payload;
}
function resolveModelWithTier() {
  return getDynamicWireModel("antigravity-gemini-4-hydrogen") || "gemini-4-hydrogen-sonar";
}
function buildRequest(requestPayload) {
        if ("system_instruction" in requestPayload) {
          requestPayload.systemInstruction = requestPayload.system_instruction;
          delete requestPayload.system_instruction;
        }
  return requestPayload;
}
'''


def write_plugin(root: Path, name: str, source: str) -> Path:
    path = root / "node_modules" / "@cortexkit" / "opencode-antigravity-auth" / "dist" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(source)
    return path


class PromptSanitizerPatchTests(unittest.TestCase):
    def test_patches_server_and_index_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            server = write_plugin(root, "server.js", PLUGIN_SOURCE)
            index = write_plugin(root, "index.js", PLUGIN_SOURCE)

            result = patch_prompt_sanitizer(root)

            self.assertTrue(result["ok"])
            self.assertEqual(len(result["changed"]), 2)
            self.assertIn("Перезапустите OpenCode", result["message"])
            for path in (server, index):
                text = path.read_text(encoding="utf-8")
                self.assertIn("function sanitizeAntigravitySystemInstruction(", text)
                self.assertIn("sanitizeAntigravitySystemInstruction(requestPayload);", text)
                self.assertIn('tools["agent"]["$1"]', text)
                self.assertIn("Code Mode", text)
                self.assertTrue(path.with_suffix(".js.hub-prompt.bak").exists())

            second = patch_prompt_sanitizer(root)
            self.assertTrue(second["ok"])
            self.assertEqual(second["changed"], [])
            self.assertEqual(len(second["already"]), 2)
            self.assertIn("уже применён", second["message"])

    def test_reports_changed_plugin_layout_without_corrupting_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = "function buildRequest() {\n  return {};\n}\n"
            server = write_plugin(root, "server.js", source)

            result = patch_prompt_sanitizer(root)

            self.assertFalse(result["ok"])
            self.assertEqual(len(result["missing"]), 1)
            self.assertIn("права записи", result["message"])
            self.assertEqual(server.read_text(encoding="utf-8"), source)
            self.assertFalse(server.with_suffix(".js.hub-prompt.bak").exists())

    def test_preserves_crlf_line_endings(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = PLUGIN_SOURCE.replace("\n", "\r\n")
            server = write_plugin(root, "server.js", source)

            self.assertTrue(patch_prompt_sanitizer(root)["ok"])

            with open(server, "r", encoding="utf-8", newline="") as handle:
                text = handle.read()
            self.assertIn("function sanitizeAntigravitySystemInstruction(", text)
            self.assertIn("\r\n", text)
            self.assertNotIn("\n", text.replace("\r\n", ""))

    def test_missing_plugin_reports_actionable_message(self):
        with tempfile.TemporaryDirectory() as directory:
            result = patch_prompt_sanitizer(Path(directory))

            self.assertFalse(result["ok"])
            self.assertIn("не найден", result["message"])

    def test_status_tracks_pending_and_patched_copies(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write_plugin(root, "server.js", PLUGIN_SOURCE)
            write_plugin(root, "index.js", PLUGIN_SOURCE)

            pending = get_prompt_sanitizer_status(root)
            self.assertEqual(pending["state"], "pending")
            self.assertEqual(pending["pending"], 2)

            patch_prompt_sanitizer(root)

            patched = get_prompt_sanitizer_status(root)
            self.assertEqual(patched["state"], "patched")
            self.assertEqual(patched["patched"], 2)
            self.assertEqual(patched["pending"], 0)

    def test_status_reports_missing_plugin(self):
        with tempfile.TemporaryDirectory() as directory:
            status = get_prompt_sanitizer_status(Path(directory))
            self.assertEqual(status["state"], "missing")
            self.assertEqual(status["found"], 0)

    def test_sync_local_bundle_replaces_stock_cached_bundle(self):
        local_dist = Path(__file__).resolve().parent.parent / "plugin" / "dist"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "node_modules" / "@cortexkit" / "opencode-antigravity-auth" / "dist"
            target.mkdir(parents=True)
            (target.parent / "package.json").write_text('{"version":"3.0.0"}', encoding="utf-8")
            for name in ("cli.js", "server.js", "index.js"):
                (target / name).write_text("stock bundle\n", encoding="utf-8")

            result = sync_local_plugin_bundles(root)

            self.assertTrue(result["ok"])
            self.assertEqual(len(result["copied"]), 3)
            self.assertEqual(
                (target / "server.js").read_bytes(),
                (local_dist / "server.js").read_bytes(),
            )
            second = sync_local_plugin_bundles(root)
            self.assertTrue(second["ok"])
            self.assertEqual(second["copied"], [])

    def test_local_bundle_does_not_make_empty_cache_look_patched(self):
        with tempfile.TemporaryDirectory() as directory:
            status = get_identity_fix_status(Path(directory))
        self.assertEqual(status["state"], "missing")
        self.assertEqual(status["found"], 0)

    def test_frozen_recovery_uses_meipass_and_only_writes_cache(self):
        from package_smoke import check_plugin_recovery
        source = Path(__file__).resolve().parent.parent / "plugin"
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory)
            plugin = bundle / "plugin"
            (plugin / "dist").mkdir(parents=True)
            shutil.copyfile(source / "package.json", plugin / "package.json")
            for name in ("server.js", "index.js", "cli.js"):
                shutil.copyfile(source / "dist" / name, plugin / "dist" / name)
            original = {path: path.read_bytes() for path in (plugin / "dist").iterdir()}
            with patch.object(sys, "frozen", True, create=True), \
                 patch.object(sys, "_MEIPASS", str(bundle), create=True):
                check_plugin_recovery()
            self.assertEqual({path: path.read_bytes() for path in original}, original)
            self.assertFalse(list((plugin / "dist").glob("*.bak")))

    def test_sync_local_bundle_does_not_downgrade_newer_installed_version(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "node_modules" / "@cortexkit" / "opencode-antigravity-auth"
            dist = target / "dist"
            dist.mkdir(parents=True)
            for name in ("cli.js", "server.js", "index.js"):
                (dist / name).write_text("newer stock bundle\n", encoding="utf-8")
            (target / "package.json").write_text(
                json.dumps({"name": "@cortexkit/opencode-antigravity-auth", "version": "3.0.20"}),
                encoding="utf-8",
            )

            result = sync_local_plugin_bundles(root)

            self.assertFalse(result["ok"])
            self.assertEqual(result["copied"], [])
            self.assertEqual(len(result["skipped"]), 1)
            self.assertIn("не перезаписан", result["message"])
            self.assertEqual(
                (dist / "server.js").read_text(encoding="utf-8"),
                "newer stock bundle\n",
            )

    def test_sanitizer_block_strips_9router_identity_patterns_and_upgrades_legacy_table(self):
        from cloudcode_route_patch import (
            LEGACY_PROMPT_FUNCTIONS,
            LEGACY_PROMPT_TABLES,
            PROMPT_FIX_BLOCK,
            PROMPT_FIX_CALL_ANCHOR,
            _plan_prompt_fix,
        )

        self.assertIn("You are Claude Code", PROMPT_FIX_BLOCK)
        self.assertIn("You are Codex", PROMPT_FIX_BLOCK)
        self.assertIn("You are ZCode", PROMPT_FIX_BLOCK)
        self.assertIn("Dual-use security tools", PROMPT_FIX_BLOCK)
        self.assertIn("delete payload.systemInstruction", PROMPT_FIX_BLOCK)

        legacy_bundle = (
            "function sanitizeRequestPayloadForAntigravity(payload) {\n  return payload;\n}\n"
            + LEGACY_PROMPT_TABLES[-1]
            + LEGACY_PROMPT_FUNCTIONS[0]
            + "function buildRequest(requestPayload) {\n"
            + PROMPT_FIX_CALL_ANCHOR
            + "\n  return requestPayload;\n}\n"
        )
        upgraded = _plan_prompt_fix(legacy_bundle)
        self.assertIsNotNone(upgraded)
        self.assertIn("You are Claude Code", upgraded)
        self.assertNotIn(LEGACY_PROMPT_TABLES[-1], upgraded)
        self.assertNotIn(LEGACY_PROMPT_FUNCTIONS[0], upgraded)


if __name__ == "__main__":
    unittest.main()
