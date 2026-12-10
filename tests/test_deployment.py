"""Deployment smoke tests: fake CLIs and disposable homes, never a real install."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="hll deployment ")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.repo = self.base / "checkout"
        self.repo.mkdir()
        for name in ("install.sh", "start.sh", "deploy.sh"):
            shutil.copy2(ROOT / name, self.repo / name)
        archive = self.repo / "vendor/deepseek-ai-dsh-0.2.2-rc.5.tgz"
        archive.parent.mkdir()
        archive.write_bytes(b"fixture: never installed")
        shutil.copytree(ROOT / "vendor/qbox-api", self.repo / "vendor/qbox-api")
        for plugin, files in {
            "dsh-hll-superagent": ["lib/index.js", "lib/client.js", "lib/company-runner.js"],
            "dsh-plugin-product-subagents": ["lib/index.js", "client.js"],
        }.items():
            directory = self.repo / "plugins" / plugin
            for file in files:
                target = directory / file
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("// prebuilt fixture\n")
            (directory / "package.json").write_text(json.dumps({"name": plugin}))
            (directory / "cordis.patch.yml").write_text("- insert:\n    - id: fixture\n      config:\n        stateDir: /old/machine\n")
        self.bin = self.base / "bin"
        self.bin.mkdir()
        self.log = self.base / "calls.jsonl"
        self.home = self.base / "dsh home"
        self.env = {**os.environ, "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
                    "DSH_HOME": str(self.home), "HOME": str(self.base / "user home"),
                    "CALL_LOG": str(self.log), "REAL_NODE": shutil.which("node") or ""}
        self.env.pop("PROFILE", None)
        self.env.pop("PLUGIN_HOME", None)
        self.env.pop("STATE_DIR", None)
        self.make_cli("dsh", '''import json, os, pathlib, sys
args = sys.argv[1:]
with open(os.environ["CALL_LOG"], "a") as out:
    out.write(json.dumps({"cli": "dsh", "args": args, "home": os.environ["DSH_HOME"]}) + "\\n")
if args == ["--version"]:
    print(os.environ.get("MOCK_DSH_VERSION", "0.2.2-rc.5"))
elif args[0] == "plugin":
    profile = args[args.index("--profile") + 1]
    target = pathlib.Path(os.environ["DSH_HOME"]) / "profiles" / profile / "package.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        target.write_text('{"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base"]}}}')
''')
        self.make_cli("npm", '''import json, os, sys
with open(os.environ["CALL_LOG"], "a") as out:
    out.write(json.dumps({"cli": "npm", "args": sys.argv[1:]}) + "\\n")
sys.exit(91)  # no test may perform a package installation
''')
        self.make_cli("node", '''import os, sys
if sys.argv[1] == "-e" and "process.versions.node" in sys.argv[2]:
    sys.exit(1 if os.environ.get("MOCK_OLD_NODE") else 0)
os.execv(os.environ["REAL_NODE"], [os.environ["REAL_NODE"], *sys.argv[1:]])
''')

    def make_cli(self, name, code):
        target = self.bin / name
        target.write_text("#!" + sys.executable + "\n" + code)
        target.chmod(0o755)

    def run_script(self, name, *args):
        return subprocess.run(["/bin/bash", str(self.repo / name), *args], env=self.env,
                              cwd=self.repo, capture_output=True, text=True, timeout=20)

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def assert_success(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_fresh_install_web_first_and_three_ui_entries(self):
        self.assert_success(self.run_script("install.sh"))
        adds = [call for call in self.calls() if "add" in call["args"]]
        self.assertEqual(len(adds), 3)
        self.assertEqual(adds[0]["args"], ["plugin", "--profile", "superagent", "add", "@deepseek-ai/dsh-web-app@0.2.2-rc.5"])
        self.assertTrue(all(call["home"] == str(self.home) for call in adds))
        stage = Path(adds[1]["args"][-1])
        self.assertIn("公司服务", self.run_script("install.sh").stdout)
        self.assertIn(json.dumps(str((self.home / "state/hll-superagent").resolve())), (stage / "cordis.patch.yml").read_text())
        self.assertNotIn(str(self.home), (self.repo / "plugins/dsh-hll-superagent/cordis.patch.yml").read_text())
        self.assertFalse(any(call["cli"] == "npm" for call in self.calls()))

    def test_missing_dsh_installs_only_pinned_archive_with_mock_npm(self):
        # Isolate PATH so a host's global dsh cannot be used as a fallback.
        dsh = self.bin / "dsh"
        self.env["MOCK_DSH_SCRIPT"] = dsh.read_text()
        self.assertEqual(dsh.resolve().parent, self.bin.resolve())
        dsh.unlink()
        for command in ("mkdir", "cp", "mktemp"):
            (self.bin / command).symlink_to(shutil.which(command))
        self.env["PATH"] = str(self.bin)
        self.make_cli("npm", '''import json, os, pathlib, sys
with open(os.environ["CALL_LOG"], "a") as out:
    out.write(json.dumps({"cli": "npm", "args": sys.argv[1:]}) + "\\n")
# Simulate installation solely by creating the fake CLI in this disposable bin.
dsh = pathlib.Path(__file__).with_name("dsh")
dsh.write_text(os.environ["MOCK_DSH_SCRIPT"])
dsh.chmod(0o755)
''')
        self.assert_success(self.run_script("install.sh"))
        npm = self.calls()[0]
        self.assertEqual(npm["cli"], "npm")
        self.assertEqual(npm["args"][:2], ["install", "-g"])
        self.assertEqual(Path(npm["args"][2]).name, "deepseek-ai-dsh-0.2.2-rc.5.tgz")
        self.assertEqual(len([c for c in self.calls() if "add" in c["args"]]), 3)

    def test_repeat_install_preserves_profile_and_old_plugin_copy(self):
        profile = self.home / "profiles/superagent"
        profile.mkdir(parents=True)
        manifest = profile / "package.json"
        original = '{"custom":"retain-model-provider-and-bundles"}'
        manifest.write_text(original)
        patch = profile / "cordis.patch.yml"
        patch.write_text("# retain model and custom port\n")
        old = self.home / "plugins/dsh-hll-superagent"
        old.mkdir(parents=True)
        sentinel = old / "my-settings"
        sentinel.write_text("keep")
        for _ in range(2):
            self.assert_success(self.run_script("install.sh"))
        self.assertEqual(manifest.read_text(), original)
        self.assertEqual(patch.read_text(), "# retain model and custom port\n")
        self.assertEqual(sentinel.read_text(), "keep")
        self.assertEqual(len(list((self.home / "plugins").glob("dsh-hll-superagent.*"))), 2)

    def test_state_path_with_quotes_is_safe_yaml_scalar(self):
        state = self.base / 'state "quoted"'
        self.env["STATE_DIR"] = str(state)
        self.assert_success(self.run_script("install.sh"))
        stage = next((self.home / "plugins").glob("dsh-hll-superagent.*"))
        self.assertIn(json.dumps(str(state.resolve())), (stage / "cordis.patch.yml").read_text())

    def test_missing_artifacts_fails_before_cli_or_home_changes(self):
        (self.repo / "plugins/dsh-hll-superagent/lib/client.js").unlink()
        result = self.run_script("install.sh")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Missing release artifact", result.stderr)
        self.assertEqual(self.calls(), [])
        self.assertFalse(self.home.exists())

    def test_wrong_dsh_or_node_version_is_not_replaced(self):
        self.env["MOCK_DSH_VERSION"] = "0.2.0"
        result = self.run_script("install.sh")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Expected DSH", result.stderr)
        self.assertFalse(self.home.exists())
        self.assertEqual(len(self.calls()), 1)
        self.env["MOCK_OLD_NODE"] = "1"
        self.assertIn("Node.js >=24.9.0", self.run_script("install.sh").stderr)
        self.assertEqual(len(self.calls()), 1)

    def test_launcher_uses_same_profile_and_opens_browser_by_default(self):
        self.env["PROFILE"] = "company-custom"
        self.assert_success(self.run_script("install.sh"))
        self.assert_success(self.run_script("start.sh"))
        self.assertEqual(self.calls()[-1]["args"], ["--profile", "company-custom"])
        self.assert_success(self.run_script("start.sh", "--no-open", "--port", "3099"))
        self.assertEqual(self.calls()[-1]["args"], ["--profile", "company-custom", "--no-open", "--port", "3099"])

    def test_launcher_requires_installed_profile_and_rejects_path_profile(self):
        self.assertNotEqual(self.run_script("start.sh").returncode, 0)
        self.assertEqual(self.calls(), [])
        self.env["PROFILE"] = "../outside"
        self.assertNotEqual(self.run_script("install.sh").returncode, 0)
        self.assertNotEqual(self.run_script("start.sh").returncode, 0)
        self.assertEqual(self.calls(), [])


    # ------------------------------------------------------------------
    # deploy.sh: the macOS one-click path
    # ------------------------------------------------------------------
    @unittest.skipUnless(sys.platform == "darwin", "deploy.sh targets macOS")
    def test_deploy_dry_run_changes_nothing(self):
        result = self.run_script("deploy.sh", "--dry-run", "--skip-cli")
        self.assert_success(result)
        self.assertIn("HLL Superagent", result.stdout)
        self.assertIn("[dry-run] nohup dsh", result.stdout)
        self.assertEqual(self.calls(), [])
        self.assertFalse(self.home.exists())
        self.assertFalse((self.base / "user home").exists())

    @unittest.skipUnless(sys.platform == "darwin", "deploy.sh targets macOS")
    def test_deploy_installs_vendored_qbox_gateway(self):
        home = self.base / "user home"
        self.assert_success(self.run_script("deploy.sh", "--skip-cli", "--skip-dsh", "--no-start"))
        gateway = home / ".local/share/qbox-api"
        self.assertTrue((gateway / "cli.mjs").is_file())
        self.assertTrue((gateway / "proto/request.mjs").is_file())
        launcher = home / ".local/bin/qbox-api"
        self.assertTrue(launcher.is_file())
        self.assertTrue(os.access(launcher, os.X_OK))
        config = json.loads((home / ".config/qbox-api/config.json").read_text())
        self.assertEqual(config["port"], 8317)
        self.assertTrue(config["keyFile"].endswith(".config/qbox-api/api-key"))
        self.assertTrue((home / "Library/LaunchAgents/local.qbox-api.plist").is_file())
        self.assertFalse(any(call["cli"] == "npm" for call in self.calls()))

    @unittest.skipUnless(sys.platform == "darwin", "deploy.sh targets macOS")
    def test_deploy_keeps_existing_gateway_config(self):
        home = self.base / "user home"
        config = home / ".config/qbox-api/config.json"
        config.parent.mkdir(parents=True)
        config.write_text('{"port": 9999, "custom": true}')
        self.assert_success(self.run_script("deploy.sh", "--skip-cli", "--skip-dsh", "--no-start"))
        self.assertEqual(json.loads(config.read_text()), {"port": 9999, "custom": True})

    @unittest.skipUnless(sys.platform == "darwin", "deploy.sh targets macOS")
    def test_deploy_skips_clis_already_on_path(self):
        for name in ("hll-sso", "lapi-cli", "monitor-cli", "lone-cli", "dms-cli",
                     "qbox-cli", "jaf-cli", "lark-cli", "glab", "brew"):
            self.make_cli(name, "import sys\nsys.exit(0)\n")
        result = self.run_script("deploy.sh", "--skip-dsh", "--no-start")
        self.assert_success(result)
        self.assertFalse(any(call["cli"] == "npm" for call in self.calls()))
        self.assertNotIn("未完成", result.stdout)

    def test_deploy_rejects_unknown_option(self):
        result = self.run_script("deploy.sh", "--nope")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Unknown option", result.stderr)


if __name__ == "__main__":
    unittest.main()
