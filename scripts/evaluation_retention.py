"""Retention for private, verified normal-bot builds. Caller holds delivery.lock."""
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess

KEEP = 3
NAME = re.compile(r"[0-9a-f]{12}-[a-z0-9_]{8}")


def fingerprint(root):
    """Cover extra files, empty directories and links without following links."""
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("not_private")
    h = hashlib.sha256()

    def visit(folder):
        for entry in sorted(folder.iterdir()):
            s = entry.lstat()
            if s.st_dev != info.st_dev or s.st_uid != info.st_uid or entry.name == ".git":
                raise ValueError("foreign")
            h.update(os.fsencode(entry.relative_to(root)) + b"\0")
            h.update(str(s.st_mode).encode() + b"\0")
            if stat.S_ISDIR(s.st_mode):
                visit(entry)
            elif stat.S_ISLNK(s.st_mode):
                h.update(os.fsencode(os.readlink(entry)) + b"\0")
            elif stat.S_ISREG(s.st_mode) and s.st_nlink == 1:
                with entry.open("rb") as stream:
                    h.update(hashlib.file_digest(stream, "sha256").digest())
            else:
                raise ValueError("unexpected_entry")

    visit(root)
    return h.hexdigest()


def receipt(folder):
    s = folder.lstat()
    return dict(folder=folder.name, device=s.st_dev, inode=s.st_ino,
                sha256=fingerprint(folder))


def history(directory):
    # Incomplete journal information must never shift the retention window.
    seen = set()
    for path in sorted(directory.glob("*.json"), reverse=True):
        if not re.fullmatch(r"[0-9]+\.json", path.name):
            continue
        if path.is_symlink() or path.stat().st_uid != os.getuid():
            raise ValueError("record")
        event = json.loads(path.read_text())
        if not isinstance(event, dict):
            raise ValueError("record")
        if event["result"] != "applied" or "storage" not in event:
            continue
        stamp = event["storage"]
        name = stamp["folder"]
        if (not re.fullmatch("[0-9a-f]{40}", event["target"])
                or not NAME.fullmatch(name) or name in seen or not event["verified"]
                or event["target"] != event["revision"] or not event["target"].startswith(name[:12])
                or not event["backup"] or not event["launched"]):
            raise ValueError("record")
        seen.add(name)
        yield stamp


def open_files():
    result = subprocess.run(["lsof", "-nP", "-Fn"], capture_output=True,
                            timeout=15, check=True)
    if result.stderr or b"\nn/" not in result.stdout:
        raise ValueError("open_files")
    return {os.fsdecode(line[1:]) for line in result.stdout.splitlines()
            if line.startswith(b"n/")}


def prune(directory, protected):
    """Only collect sealed builds. Keep the journal and every unrecognized path."""
    removed = skipped = 0
    try:
        if directory.resolve() != directory or not shutil.rmtree.avoids_symlink_attacks:
            raise ValueError("storage")
        generations = [stamp for stamp in history(directory)
                       if (directory/stamp["folder"]/"before.sqlite").is_file()
                       and (directory/stamp["folder"]/"dist/index.js").is_file()
                       and not (directory/stamp["folder"]).is_symlink()]
        for stamp in generations[KEEP:]:
            folder = directory/stamp["folder"]
            if (folder.is_symlink() or any(p == folder or folder in p.parents for p in protected)
                    or os.path.lexists(folder/"KEEP") or receipt(folder) != stamp):
                skipped += 1
                continue
            paths = open_files()
            if (any(p == str(folder) or p.startswith(str(folder)+"/") for p in paths)
                    or os.path.lexists(folder/"KEEP") or folder.is_symlink()
                    or folder.lstat().st_ino != stamp["inode"]):
                skipped += 1
                continue
            shutil.rmtree(folder)
            removed += 1
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        # Retention is secondary: never retry a successful restart on GC failure.
        return dict(removed=removed, skipped=skipped, pending=True)
    return dict(removed=removed, skipped=skipped, pending=False)
