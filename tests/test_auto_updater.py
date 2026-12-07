import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "gui-manager"))
import auto_updater


class AutoUpdaterTests(unittest.TestCase):
    def test_remote_ancestor_does_not_show_update_for_local_ahead_commit(self):
        with patch.object(auto_updater, "_git_commit_contains", return_value=True):
            self.assertFalse(auto_updater._has_newer_remote_commit(Path("."), "local", "remote"))

    def test_equal_or_missing_sha_does_not_show_update(self):
        with patch.object(auto_updater, "_git_commit_contains") as contains:
            self.assertFalse(auto_updater._has_newer_remote_commit(Path("."), "same", "same"))
            self.assertFalse(auto_updater._has_newer_remote_commit(Path("."), "", "remote"))
            contains.assert_not_called()

    def test_remote_not_contained_locally_shows_update(self):
        with patch.object(auto_updater, "_git_commit_contains", return_value=False):
            self.assertTrue(auto_updater._has_newer_remote_commit(Path("."), "local", "remote"))

    def test_commit_contains_uses_git_ancestry(self):
        result = subprocess.CompletedProcess(["git"], 0, "", "")
        with patch.object(auto_updater.subprocess, "run", return_value=result) as run:
            self.assertTrue(auto_updater._git_commit_contains(Path("repo"), "remote-sha"))
        command = run.call_args.args[0]
        self.assertIn("--no-replace-objects", command)
        self.assertEqual(command[-4:], ["merge-base", "--is-ancestor", "remote-sha", "HEAD"])

    def test_fetch_failure_stops_before_merge(self):
        with patch.object(auto_updater, "_clean_v2_head", return_value="a" * 40), \
             patch.object(auto_updater, "_upstream_sha", return_value="b" * 40), \
             patch.object(auto_updater, "_git_output", side_effect=RuntimeError("fetch failed")) as git:
            ok, msg = auto_updater.apply_update_git(Path("repo"))
        self.assertFalse(ok)
        self.assertIn("fetch failed", msg)
        git.assert_called_once()
        self.assertEqual(git.call_args.args[1], "fetch")

    def test_changed_remote_commit_requires_new_confirmation(self):
        with patch.object(auto_updater, "_clean_v2_head", return_value="a" * 40), \
             patch.object(auto_updater, "_upstream_sha", return_value="b" * 40), \
             patch.object(auto_updater, "_git_output") as git:
            ok, _ = auto_updater.apply_update_git(Path("repo"), expected_commit="c" * 40)
        self.assertFalse(ok)
        git.assert_not_called()

    def test_run_git_disables_filemode_noise(self):
        result = subprocess.CompletedProcess(["git"], 0, "", "")
        with patch.object(auto_updater.subprocess, "run", return_value=result) as run:
            auto_updater._run_git(Path("repo"), "status")
        command = run.call_args.args[0]
        self.assertIn("core.filemode=false", command)

    def test_dirty_worktree_error_lists_offending_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            subprocess.run(["git", "init", "-b", auto_updater.BRANCH], cwd=repo, check=True, capture_output=True)
            subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True, capture_output=True)
            subprocess.run(["git", "config", "user.name", "Tester"], cwd=repo, check=True, capture_output=True)
            (repo / "tracked.txt").write_text("base\n", encoding="utf-8")
            subprocess.run(["git", "add", "tracked.txt"], cwd=repo, check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)
            for i in range(7):
                (repo / f"file_{i}.txt").write_text("dirty\n", encoding="utf-8")
            with self.assertRaises(RuntimeError) as ctx:
                auto_updater._clean_v2_head(repo)
        message = str(ctx.exception)
        self.assertIn("?? file_0.txt", message)
        self.assertIn("?? file_4.txt", message)
        self.assertIn("и ещё 2", message)
        self.assertNotIn("file_5.txt", message)

    def test_repo_gitignore_ignores_hub_backup_and_lock_artifacts(self):
        repo_root = Path(__file__).resolve().parent.parent
        ignored_samples = [
            "plugin/dist/server.js.hub-route.bak",
            "plugin/dist/server.js.hub-route.bak.json",
            "plugin/dist/server.js.hub-quota-breaker.bak",
            "plugin/dist/server.js.hub-cloaking.bak",
            "plugin/dist/server.js.hub-gemini4.bak",
            ".hub-plugin-patch-state.json",
            "package-lock.json",
            "bun.lock",
            "bun.lockb",
            ".version",
            "opencode.sha256",
        ]
        result = subprocess.run(
            ["git", "check-ignore", "--", *ignored_samples],
            cwd=repo_root,
            text=True,
            capture_output=True,
            check=True,
        )
        ignored = set(result.stdout.splitlines())
        for sample in ignored_samples:
            self.assertIn(sample, ignored)

    def test_parse_version(self):
        self.assertEqual(auto_updater.parse_version("v2.0.18"), (2, 0, 18, 0))
        self.assertEqual(auto_updater.parse_version("2.0.19.1"), (2, 0, 19, 1))
        self.assertIsNone(auto_updater.parse_version("unknown"))
        self.assertTrue(auto_updater.parse_version("v2.0.19") > auto_updater.parse_version("v2.0.18"))

    def test_check_for_release_update_detects_newer_release(self):
        import io
        import json

        payload = {
            "tag_name": "v2.0.19",
            "name": "AI HUB v2.0.19",
            "draft": False,
            "prerelease": False,
            "assets": [
                {
                    "name": "AntigravityHub-Setup-x64.exe",
                    "browser_download_url": "https://github.com/ZLoBNbIY/Opencode-antigravity-module/releases/download/v2.0.19/AntigravityHub-Setup-x64.exe",
                },
                {
                    "name": "AntigravityHub-Setup-x64.exe.sha256",
                    "browser_download_url": "https://github.com/ZLoBNbIY/Opencode-antigravity-module/releases/download/v2.0.19/AntigravityHub-Setup-x64.exe.sha256",
                },
            ],
        }

        class _FakeResp(io.BytesIO):
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False

        class _FakeOpener:
            def open(self, req, timeout=12):
                return _FakeResp(json.dumps(payload).encode("utf-8"))

        with patch.object(auto_updater, "_direct_opener", return_value=_FakeOpener()):
            info = auto_updater.check_for_release_update("v2.0.18")
        self.assertIsNone(info["error"])
        self.assertTrue(info["has_update"])
        self.assertEqual(info["remote_version"], "v2.0.19")
        self.assertTrue(info["download_url"].endswith("AntigravityHub-Setup-x64.exe"))
        self.assertTrue(info["sha256_url"].endswith("AntigravityHub-Setup-x64.exe.sha256"))

    def test_check_for_release_update_up_to_date(self):
        import io
        import json

        payload = {
            "tag_name": "v2.0.18",
            "draft": False,
            "prerelease": False,
            "assets": [],
        }

        class _FakeResp(io.BytesIO):
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False

        class _FakeOpener:
            def open(self, req, timeout=12):
                return _FakeResp(json.dumps(payload).encode("utf-8"))

        with patch.object(auto_updater, "_direct_opener", return_value=_FakeOpener()):
            info = auto_updater.check_for_release_update("v2.0.18")
        self.assertIsNone(info["error"])
        self.assertFalse(info["has_update"])

    def test_download_and_verify_installer_checks_sha256(self):
        import hashlib
        import io

        exe_bytes = b"MZ-fake-installer-binary"
        good_sha = hashlib.sha256(exe_bytes).hexdigest()
        bad_sha = "0" * 64
        exe_url = "https://github.com/ZLoBNbIY/Opencode-antigravity-module/releases/download/v2.0.19/AntigravityHub-Setup-x64.exe"
        sha_url = exe_url + ".sha256"

        class _FakeResp(io.BytesIO):
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False

        def make_opener(sha_hex):
            class _FakeOpener:
                def open(self, req, timeout=120):
                    if req.full_url.endswith(".sha256"):
                        return _FakeResp(f"{sha_hex}  AntigravityHub-Setup-x64.exe\n".encode("utf-8"))
                    return _FakeResp(exe_bytes)
            return _FakeOpener()

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp)
            with patch.object(auto_updater, "_direct_opener", return_value=make_opener(good_sha)):
                out = auto_updater.download_and_verify_installer(exe_url, sha256_url=sha_url, target_dir=dest)
            self.assertEqual(out.read_bytes(), exe_bytes)

            with patch.object(auto_updater, "_direct_opener", return_value=make_opener(bad_sha)):
                with self.assertRaises(RuntimeError):
                    auto_updater.download_and_verify_installer(exe_url, sha256_url=sha_url, target_dir=dest)
            self.assertFalse((dest / "AntigravityHub-Setup-x64.exe.part").exists())

        with self.assertRaises(ValueError):
            auto_updater.download_and_verify_installer("https://evil.example.com/Setup.exe")

    def test_check_for_release_update_falls_back_to_redirect_on_api_error(self):
        import io
        import urllib.error

        class _RedirectResp(io.BytesIO):
            def geturl(self):
                return "https://github.com/ZLoBNbIY/Opencode-antigravity-module/releases/tag/v2.0.22"
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False

        class _FakeOpener:
            def open(self, req, timeout=12):
                if "api.github.com" in req.full_url:
                    raise urllib.error.HTTPError(req.full_url, 403, "rate limit exceeded", {}, None)
                return _RedirectResp(b"")

        with patch.object(auto_updater, "_direct_opener", return_value=_FakeOpener()):
            info = auto_updater.check_for_release_update("v2.0.20")
        self.assertIsNone(info["error"])
        self.assertTrue(info["has_update"])
        self.assertEqual(info["remote_version"], "v2.0.22")
        self.assertEqual(info["release_tag"], "v2.0.22")
        self.assertTrue(info["download_url"].endswith("/v2.0.22/AntigravityHub-Setup-x64.exe"))


if __name__ == "__main__":
    unittest.main()
