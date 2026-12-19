"""Synthetic fixtures only. No downloads, game files, or real users."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts import check_assets as gate


class AssetGate(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def put(self, path, data):
        dest = self.root / path
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_bytes(data)
        return gate.digest(data)

    def test_actual_inventory(self):
        project = Path(__file__).resolve().parents[2]
        self.assertEqual(gate.audit(project, gate.inventory(project)), [])

    def test_local_observation_is_allowed(self):
        for text in (
            'fetch("/api/live")',
            'state.name === "oak_stairs"',
            'const model = "creeper"',
            'copyFile(jar, "server.jar")',
        ):
            self.assertFalse(gate.inspect_text("src/test.ts", text))

    def test_imports_and_extraction(self):
        for text in (
            "unzip client.jar",
            'new ZipFile(sourceJar).read("assets/minecraft/example")',
            'extractAll("minecraft", "textures/")',
            'require("minecraft-assets")',
            'readFile(".minecraft/assets/indexes/fixture")',
            "![synthetic](https://example.invalid/a.png)",
            '<img src="//example.invalid/a">',
            "url(https://example.invalid/font)",
            'fetch("https://example.invalid/a.webp")',
            "data:image/png;base64,AAAA",
            'const icon = "<svg></svg>"',
        ):
            with self.subTest(text=text):
                self.assertTrue(gate.inspect_text("src/test.ts", text))

    def test_brand(self):
        for text in (
            "",
            "<!--" + gate.NOTICE + gate.ENGLISH + gate.PROJECT + "-->",
            gate.NOTICE + gate.ENGLISH + gate.PROJECT + " Approved by Mojang",
            gate.NOTICE + gate.ENGLISH + gate.PROJECT + " Minecraft公認",
        ):
            self.assertTrue(gate.inspect_text("README.md", text))
        self.assertTrue(
            gate.inspect_text(
                "src/dashboard/page.ts", "<footer>" + gate.NOTICE + "</footer>"
            )
        )

    def test_changed_and_unregistered(self):
        data = b"generated test data"
        self.assertTrue(gate.check_entry("tree.obj", data, None, set(), self.root))
        entry = dict(
            kind="procedural",
            license="LicenseRef-Project",
            method="test",
            source="script",
            sha256=gate.digest(data),
            scope="source",
        )
        self.assertFalse(
            gate.check_entry("tree.obj", data, entry, {"script"}, self.root)
        )
        self.assertTrue(
            gate.check_entry("tree.obj", data + b"!", entry, {"script"}, self.root)
        )
        for prop in ("source", "license", "kind", "method", "scope"):
            broken = dict(entry)
            del broken[prop]
            self.assertTrue(
                gate.check_entry("tree.obj", data, broken, {"script"}, self.root)
            )
        self.assertTrue(
            gate.check_entry(
                "tree.obj", data, dict(entry, kind="ai-assisted"), {"script"}, self.root
            )
        )

    def test_third_party_requires_matching_attribution(self):
        notice = "docs/assets/licenses/demo.txt"
        data = b"test geometry"
        entry = dict(
            kind="third-party",
            license="MIT",
            method="test",
            scope="documentation",
            source="https://example.invalid/demo",
            sha256=gate.digest(data),
            attribution="Demo",
            notice=notice,
            version="1",
            obtained="2026-12-19",
        )

        def check():
            return gate.check_entry("test.obj", data, entry, {notice}, self.root)

        self.assertTrue(check())
        entry["noticeSha256"] = self.put(notice, b"Demo license and attribution")
        self.assertFalse(check())
        self.put(notice, b"altered")
        self.assertTrue(check())

    def test_dependency_injection(self):
        p = {
            "node_modules/minecraft-assets": {
                "license": "MIT",
                "resolved": "https://registry.npmjs.org/test",
                "integrity": "mock",
            }
        }
        key = gate.digest(json.dumps(p, sort_keys=True).encode())
        self.assertTrue(gate.check_lock({"packages": p}, key))
        p["node_modules/demo"] = p.pop("node_modules/minecraft-assets")
        self.assertTrue(gate.check_lock({"packages": p}, key))

    def test_dependency_files_are_scanned_even_with_unchanged_lock(self):
        name = "node_modules/demo/examples/test.png"
        checksum = self.put(name, b"mock")
        self.assertEqual(gate.dependency_media(self.root), {name: checksum})
        self.assertTrue(
            gate.inspect_text("src/ui.ts", 'import a from "demo/examples/test.png"')
        )

    def test_injected_distribution_files(self):
        expected = {"dist/main.js": self.put("dist/main.js", b"42")}
        package = set(expected) | {"README.md", "NOTICE.md", "package.json"}

        def check(packed):
            return gate.compare_outputs(self.root, expected, packed)

        self.assertFalse(check(package))
        self.assertTrue(check(package | {"node_modules/demo/image.png"}))
        self.assertTrue(check(package - {"NOTICE.md"}))
        self.put("dist/main.js", b"unexpected")
        self.assertTrue(check(package))
        self.put("dist/main.js", b"42")
        self.put("dist/image.js", b"hidden")
        self.assertTrue(check(package))

    def test_audit_fails_for_renamed_or_stale_files(self):
        project = Path(__file__).resolve().parents[2]
        files = {
            gate.LEDGER,
            gate.GUIDE,
            gate.REVIEW,
            "package.json",
            "package-lock.json",
        }
        for path in files:
            self.put(path, (project / path).read_bytes())
        files.update({"payload.doc", "a.zip", "source.ts", "src/dashboard/new.ts"})
        self.put("payload.doc", b"\0binary")
        self.put("a.zip", b"mock")
        self.put("source.ts", b"PK\x03\x04mock")
        self.put("src/dashboard/new.ts", b"const newCharacter = 1;")
        self.put(gate.REVIEW, b"stale")
        errors = gate.audit(self.root, files)
        for item in (
            "payload.doc: unregistered",
            "a.zip: forbidden",
            "source.ts: forbidden",
            "src/dashboard/new.ts: unregistered",
            "review required:",
        ):
            self.assertTrue(any(item in e for e in errors), item)
