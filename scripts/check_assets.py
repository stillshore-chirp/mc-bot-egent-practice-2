"""Offline inventory, publication and output checks. Never fetch game resources."""

import argparse
import datetime as dt
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

LEDGER = "docs/assets/registry.json"
REVIEW = "docs/assets/review.md"
GUIDE = "docs/assets/rights.md"
NOTICE = "Minecraftの非公式ツールです。Mojang・Microsoftの承認や提携はありません。"
ENGLISH = "NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT."
PROJECT = "mc-bot-egent-practice-2"
PAGES = {
    "README.md",
    "NOTICE.md",
    "docs/dashboard.md",
    "docs/ai-player-e2e.md",
    REVIEW,
    GUIDE,
}
VISUAL = {
    "src/minecraft/display-block.ts",
    "src/minecraft/survey.ts",
    "scripts/render-observation.swift",
    "scripts/render-observation.sh",
    "scripts/review-dashboard.mjs",
    "tests/e2e/recording.ts",
}
MEDIA = re.compile(
    r"\.(?:png|apng|bmp|gif|jpe?g|svgz?|webp|avif|ico|tiff?|mp[34]|m4[av]|mov|webm|ogg|opus|wav|flac|woff2?|ttf|otf|eot|gltf|glb|obj|fbx|bbmodel|mtl|dae|hdr|ktx2?|tga|psd|blend|nbt|schem|mcstructure)$",
    re.I,
)
ARCHIVE = re.compile(
    r"\.(?:jar|zip|rar|7z|tar|gz|tgz|br|xz|mcpack|mcaddon|mcworld|mca)$", re.I
)
GAME = re.compile(
    r"assets[/\\]+minecraft[/\\]|(?:textures|resources\.download|libraries)\.minecraft\.net|piston-data\.mojang\.com|\.minecraft[/\\]+(?:assets|versions|resourcepacks)|minecraft[-_](?:assets|jar-extractor)|(?:client|minecraft)\.jar|pack\.mcmeta|minecraft:(?:block|item)/",
    re.I,
)
REMOTE = re.compile(
    r"""(?:!\[[^\]]*\]\(\s*<?|(?<!new )\burl\(\s*['"]?|<(?:img|video|audio|source|script|iframe|link)\b[^>]*?(?:src|href|poster)\s*=\s*['"]?|import\(\s*['"]|\.src\s*=\s*['"]|@import\s+['"])(?:https?:)?//|data:(?:image|font|audio|video|application/octet-stream)/?|\b(?:atob|fromBase64)\s*\(\s*["'][a-z\d+/=]{64}""",
    re.I,
)
CLAIM = re.compile(
    r"\b(?:official|approved|endorsed)\s+minecraft\b|\b(?:endorsed|approved) by (?:mojang|microsoft)\b|(?:minecraft|mojang|microsoft)\s*(?:公認|公式|認定|監修)|公式(?:版|ツール|パートナー)",
    re.I,
)
DEPENDENCY = re.compile(
    r"(?:minecraft[-_](?:assets|textures|skins|models|jar-extractor)|prismarine-viewer|minecraft-viewer)",
    re.I,
)
LICENSES = {
    "MIT",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "BSD",
    "Apache-2.0",
    "MPL-2.0",
    "ISC",
    "0BSD",
    "CC0-1.0",
    "BlueOak-1.0.0",
}
KINDS = {"original", "procedural", "third-party", "test-capture", "ai-assisted"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def visual(path):
    return path.startswith("src/dashboard/") or path in VISUAL


def inventory(root):
    files = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        cwd=root,
    )
    return {
        p
        for p in files.decode().split("\0")
        if p and ((root / p).exists() or (root / p).is_symlink())
    }


def inspect_text(path, text):
    errors = []
    if (
        GAME.search(path)
        or GAME.search(text)
        or DEPENDENCY.search(text)
        and path.startswith(("src/", "scripts/"))
    ):
        errors.append("game resource path or extractor")
    if re.search(
        r"(?i)\b(?:unzip|extractall|extract-zip|adm-zip|zipfile|jar\s+xf)\b", text
    ) and re.search(r"(?i)(?:\.jar|minecraft|textures/)", text):
        errors.append("game archive extraction")
    if path.startswith("src/") and re.search(
        r"""(?:node_modules/|(?:from|require\()\s*['"])[^'"\n]+\.(?:png|svg|ttf|jpg|webp|nbt|schem|glb|ogg)\b""",
        text,
        re.I,
    ):
        errors.append("dependency asset import")
    if (
        REMOTE.search(text)
        or re.search(
            r"""fetch\(\s*["'`][^"'\n]+\.(?:png|jpe?g|svg|ogg|webp|glb|woff2?)\b""",
            text,
            re.I,
        )
        or re.search(r"(?i)<svg\b|@font-face\b|\bnew Audio\(", text)
    ):
        errors.append("unregistered inline or remote asset")
    if (
        path in PAGES
        or path.endswith((".md", ".html"))
        or path.startswith("src/dashboard/")
    ):
        clean = re.sub(r"<!--.*?-->", "", text, flags=re.S)
        if (
            path in PAGES
            or path.endswith(".html")
            or re.search(r"!\[.*?\].*?observation-examples/", clean)
        ):
            top = clean[:520]
            if any(s not in top for s in (NOTICE, ENGLISH, PROJECT)):
                errors.append("prominent bilingual notice or producer missing")
        if path == "src/dashboard/page.ts":
            header = re.search(r"<body>\s*<header>(.*?)</header>", clean, re.S)
            if (
                not header
                or '<p class="independent">' + NOTICE not in header[1]
                or PROJECT not in header[1]
            ):
                errors.append("visible dashboard notice missing")
        if CLAIM.search(clean.replace(ENGLISH, "").replace(NOTICE, "")):
            errors.append("official endorsement claim")
    return errors


def check_entry(path, data, entry, files, root):
    if not isinstance(entry, dict):
        return ["unregistered asset or visual source"]
    errors = []
    if entry.get("sha256") != digest(data):
        errors.append("changed asset: renew provenance and visual review")
    if entry.get("kind") not in KINDS or entry.get("scope") not in {
        "source",
        "documentation",
    }:
        errors.append("invalid asset class or distribution scope")
    for key in ("source", "license", "method"):
        if not isinstance(entry.get(key), str) or entry[key].strip().lower() in {
            "",
            "?",
            "unknown",
            "tbd",
            "不明",
        }:
            errors.append("missing " + key)
    if entry.get("kind") == "third-party":
        notice = entry.get("notice", "")
        if not entry.get("version") or not entry.get("obtained"):
            errors.append("missing source version or acquisition date")
        if not re.match(r"^https://[^/]+/.+", entry.get("source", "")) or entry.get(
            "license"
        ) not in LICENSES - {"BSD"}:
            errors.append("unreviewed external source or license")
        if (
            notice not in files
            or not notice.startswith("docs/assets/licenses/")
            or (root / notice).is_symlink()
            or not (root / notice).is_file()
        ):
            errors.append("third-party notice absent")
        else:
            raw = (root / notice).read_bytes()
            if (
                not raw.strip()
                or entry.get("noticeSha256") != digest(raw)
                or not entry.get("attribution")
                or entry["attribution"].encode() not in raw
            ):
                errors.append("incomplete third-party attribution")
    elif (
        entry.get("license") != "LicenseRef-Project" or entry.get("source") not in files
    ):
        errors.append("missing local authoring source or rights basis")
    if entry.get("kind") == "test-capture" and entry.get("scope") != "documentation":
        errors.append("test media must remain documentation-only")
    if entry.get("kind") == "ai-assisted" and not entry.get("inputsReviewed"):
        errors.append("generation input review missing")
    if path.lower().endswith(".png") and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        errors.append("invalid PNG signature")
    if path.lower().endswith(".webp") and not (
        data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    ):
        errors.append("invalid WebP signature")
    return errors


def check_lock(lock, reviewed):
    errors = []
    for name, package in lock["packages"].items():
        if not name:
            continue
        if DEPENDENCY.search(
            name + " " + package.get("resolved", "") + " " + package.get("name", "")
        ):
            errors.append("asset-bearing dependency: " + name)
        if (
            package.get("license") not in LICENSES
            or not package.get("integrity")
            or not package.get("resolved", "").startswith("https://registry.npmjs.org/")
        ):
            errors.append("dependency provenance: " + name)
    if digest(json.dumps(lock["packages"], sort_keys=True).encode()) != reviewed:
        errors.append(
            "dependency graph changed: review asset contents and license terms"
        )
    return errors


def audit(root, files):
    errors = []
    db = json.loads((root / LEDGER).read_text())
    entries = db["entries"]
    for path in sorted(
        (PAGES | set(entries) | VISUAL | {"src/dashboard/page.ts"}) - files
    ):
        errors.append(path + ": missing registered file")
    for path in sorted(files):
        file = root / path
        if file.is_symlink() or not file.is_file():
            errors.append(path + ": link or nested repository")
            continue
        data = file.read_bytes()
        if (
            ARCHIVE.search(path)
            or data.startswith((b"PK\x03\x04", b"\x1f\x8b"))
            or GAME.search(path)
        ):
            errors.append(path + ": forbidden archive or game asset")
            continue
        try:
            text = data.decode()
        except UnicodeDecodeError:
            text = None
        generated = (
            path.startswith(("src/", "scripts/"))
            and path != "scripts/check_assets.py"
            and text
            and re.search(
                r"createTexture|texImage2D|BufferGeometry|createShader|createImageBitmap|drawImage\(|<canvas",
                text,
            )
        )
        if (
            generated
            or visual(path)
            or MEDIA.search(path)
            or path in entries
            or text is None
            or b"\x00" in data
            or data.lstrip().startswith(b"<svg")
        ):
            errors.extend(
                path + ": " + e
                for e in check_entry(path, data, entries.get(path), files, root)
            )
        if text is not None and path not in {
            LEDGER,
            "scripts/check_assets.py",
            "tests/governance/test_assets.py",
        }:
            errors.extend(path + ": " + e for e in inspect_text(path, text))
    errors += check_lock(
        json.loads((root / "package-lock.json").read_text()), db["dependencyReview"]
    )
    pkg = json.loads((root / "package.json").read_text())
    if (
        pkg.get("private") is not True
        or pkg.get("files") != ["dist", "NOTICE.md"]
        or any(pkg.get(k) for k in ("bundledDependencies", "bundleDependencies"))
    ):
        errors.append("package boundary changed")
    review = (root / REVIEW).read_text()
    for topic in ("独自性", "識別", "透過", "遠景", "FPS", "GPU", "メモリ", "残存"):
        if topic not in review:
            errors.append("review evidence missing: " + topic)
    for path, entry in entries.items():
        if (
            entry.get("review") != REVIEW
            or entry.get("evidence") not in files
            or entries.get(entry.get("evidence"), {}).get("kind") != "test-capture"
        ):
            errors.append(path + ": missing review or sample")
    if (
        db.get("reviewSha256") != digest(review.encode())
        or db.get("reviewedSet") != digest(json.dumps(entries, sort_keys=True).encode())
        or db.get("decision") != "reviewed"
    ):
        errors.append(
            "review required: inspect before/after images, originality and budgets"
        )
    if db.get("reviewedSet") not in review:
        errors.append("record the reviewed inventory digest in the visual review")
    checked = dt.date.fromisoformat(db["termsChecked"])
    if (
        checked > dt.date.today()
        or checked.isoformat() not in (root / GUIDE).read_text()
    ):
        errors.append("invalid terms review date")
    elif (dt.date.today() - checked).days >= 90:
        print("::warning::Revisit EULA, usage guidelines and distribution assumptions.")
    return errors


def dependency_media(root):
    """These inputs are excluded, including testing data and development logos."""
    result = {}
    for f in (root / "node_modules").rglob("*"):
        if f.is_file() and (MEDIA.search(f.name) or ARCHIVE.search(f.name)):
            result[f.relative_to(root).as_posix()] = digest(f.read_bytes())
    return dict(sorted(result.items()))


def fingerprints(root):
    db = json.loads((root / LEDGER).read_text())
    current = {}
    for p, row in db["entries"].items():
        f = root / p
        if (
            not f.is_symlink()
            and f.is_file()
            and digest(f.read_bytes()) != row["sha256"]
        ):
            current[p] = digest(f.read_bytes())
    print(
        json.dumps(
            {
                "changed": current,
                "reviewSha256": digest((root / REVIEW).read_bytes()),
                "reviewedSet": digest(
                    json.dumps(db["entries"], sort_keys=True).encode()
                ),
                "dependencyReview": digest(
                    json.dumps(
                        json.loads((root / "package-lock.json").read_text())[
                            "packages"
                        ],
                        sort_keys=True,
                    ).encode()
                ),
                "changedDependencyAssets": dependency_media(root)
                != db["excludedDependencyAssets"],
            },
            indent=2,
        )
    )


def compiler_outputs(root):
    # Use the same compiler configuration without writing or trusting the output tree.
    code = """
const ts = require("typescript"), crypto = require("node:crypto"), path = require("node:path");
const config = ts.readConfigFile("tsconfig.build.json", ts.sys.readFile);
const {fileNames,options,errors} = ts.parseJsonConfigFileContent(config.config,ts.sys,process.cwd());
if (errors.length) process.exit(1);
const outputs = {};
const program = ts.createProgram(fileNames,options);
const emitted = program.emit(undefined,(file,source)=>{
  outputs[path.relative(process.cwd(),file)] = crypto.createHash("sha256").update(source).digest("hex");
});
if(emitted.emitSkipped || emitted.diagnostics.length) process.exit(1);
console.log(JSON.stringify(outputs));
"""
    return json.loads(
        subprocess.check_output(["node", "-e", code], cwd=root, stderr=subprocess.PIPE)
    )


def compare_outputs(root, expected, packed):
    errors = []
    dist = root / "dist"
    if not dist.is_dir() or dist.is_symlink():
        return ["missing or linked distribution"]
    actual = set()
    for f in dist.rglob("*"):
        key = f.relative_to(root).as_posix()
        if f.is_symlink():
            errors.append(key + ": linked output")
        elif f.is_file():
            actual.add(key)
            if expected.get(key) != digest(f.read_bytes()):
                errors.append(key + ": unexpected or altered build output")
    allowed = set(expected)
    if actual != allowed:
        errors.append("distribution inventory mismatch")
    if packed != allowed | {"README.md", "NOTICE.md", "package.json"}:
        errors.append("package contains extra files or omits required files")
    return errors


def distribution(root):
    if (
        dependency_media(root)
        != json.loads((root / LEDGER).read_text())["excludedDependencyAssets"]
    ):
        return [
            "dependency artifacts changed: inspect installed media, samples and archives"
        ]
    expected = compiler_outputs(root)
    expected["dist/NOTICE.md"] = digest((root / "NOTICE.md").read_bytes())
    expected_paths = {
        "dist/" + p.relative_to(root / "src").with_suffix(suffix).as_posix()
        for p in (root / "src").rglob("*.ts")
        for suffix in (".js", ".js.map", ".d.ts")
    }
    if set(expected) != expected_paths | {"dist/NOTICE.md"}:
        return ["unexpected compiler inputs or output paths"]
    package = json.loads(
        subprocess.check_output(
            ["npm", "pack", "--dry-run", "--ignore-scripts", "--json", "--offline"],
            cwd=root,
            stderr=subprocess.PIPE,
        )
    )[0]
    return compare_outputs(root, expected, {f["path"] for f in package["files"]})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--fingerprints",
        action="store_true",
        help="Show current digests, without approving them",
    )
    parser.add_argument("--dist", action="store_true")
    parser.add_argument(
        "--release",
        action="store_true",
        help="Additional checks for new public distribution",
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    if args.fingerprints:
        fingerprints(root)
        return 0
    errors = audit(root, inventory(root))
    if not errors and (args.dist or args.release):
        errors += distribution(root)
    if args.release:
        db = json.loads((root / LEDGER).read_text())
        if db.get("distribution") != "cleared" or not db.get("contactAssessment"):
            errors.append(
                "release hold: reassess contact, publication scope and terms per docs/assets/rights.md"
            )
        if (dt.date.today() - dt.date.fromisoformat(db["termsChecked"])).days >= 90:
            errors.append("release hold: revisit terms")
    for issue in errors:
        print("asset gate:", issue, file=sys.stderr)
    if errors:
        return 1
    print(
        "Asset inventory and reviewed snapshots match. Review likeness, terms and contact separately."
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError):
        sys.exit(
            "asset gate: invalid inventory or unavailable compiler/package inspection"
        )
