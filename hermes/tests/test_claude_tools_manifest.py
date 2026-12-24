import importlib.util
import json
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("nacel_tools", ROOT / "hermes" / "plugins" / "nacel-tools" / "__init__.py")
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)


class ClaudeToolsManifestTest(unittest.TestCase):
    def test_manifest_matches_plugin(self):
        manifest = json.loads((ROOT / "claude-agent" / "tools.json").read_text(encoding="utf-8"))
        expected = [{"name": n, "description": d, "inputSchema": p} for n, d, p in plugin._TOOLS]
        self.assertEqual(manifest, expected)


if __name__ == "__main__":
    unittest.main()
