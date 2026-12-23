"""Report logical sizes in bytes. Do not open databases or follow directory links."""
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys

GB = 1_000_000_000
LIMIT = 20 * GB
MIN_FREE = 15 * GB
WARN = 15 * GB
WARN_FREE = 30 * GB
BUILD_MARGIN = 128_000_000


def size(path):
    def walk(folder):
        total = 0
        with os.scandir(folder) as entries:
            for item in entries:
                try:
                    info = item.stat(follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        total += walk(item.path)
                    elif stat.S_ISREG(info.st_mode):
                        total += info.st_size
                except FileNotFoundError:
                    # Other tests can finish during the survey.
                    continue
        return total

    try:
        info = path.lstat()
    except FileNotFoundError:
        return 0
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError("storage")
    return walk(path)


def estimate(deps, database):
    wal = Path(str(database)+"-wal")
    try:
        extra = wal.stat().st_size
    except FileNotFoundError:
        extra = 0
    return size(deps) + database.stat().st_size + extra + BUILD_MARGIN


def report(root, additional=0):
    data = root/"data"
    if data.is_symlink():
        raise ValueError("storage")
    evaluation = size(data/"evaluation")
    tests = size(root/"test-results")
    other = 0
    if data.is_dir():
        for child in data.iterdir():
            if child.name != "evaluation" and not child.is_symlink() and child.is_dir():
                other += size(child)
    free = shutil.disk_usage(root).free
    projected = evaluation + tests + additional
    reason = None
    if free - additional < MIN_FREE:
        reason = "storage_free"
    elif projected > LIMIT:
        reason = "storage_budget"
    return dict(evaluation=evaluation, tests=tests, other_data=other, free=free,
                projected=projected, limit=LIMIT, minimum_free=MIN_FREE,
                warning=projected >= WARN or free-additional < WARN_FREE,
                other_data_warning=other >= WARN, hold=reason)


def main():
    try:
        common = subprocess.check_output(["git", "rev-parse", "--git-common-dir"],
                                         stderr=subprocess.DEVNULL, timeout=10)
        directory = Path(os.fsdecode(common).strip()).resolve(strict=True)
        if directory.name != ".git":
            raise ValueError("storage")
        print(json.dumps(report(directory.parent)))
        return 0
    except (OSError, ValueError, subprocess.SubprocessError):
        print('{"hold":"storage_unavailable"}')
        return 1


if __name__ == "__main__":
    sys.exit(main())
