#!/usr/bin/env python3
"""Validate the GitHub build and install it on the Draggle VPS without SSH credentials."""
import argparse
import fcntl
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

PHP = {"ai.php", "auth.php", "backgrounds.php", "board.php", "db.php",
       "sync.php", "sync_lib.php", "upload.php"}
STATIC_ROOT = {"index.html", "admin.html", "favicon.ico", "favicon.svg",
               "manifest.webmanifest", "Draggle Logo.png", "deploy-version.txt"}
STATIC_DIRS = {"Backgrounds", "assets", "app-icons"}
STATIC_SUFFIXES = {".png", ".jpeg", ".jpg", ".webp", ".gif", ".ico", ".svg",
                   ".js", ".css", ".woff", ".woff2", ".json", ".map", ".avif", ".txt"}
ORIGIN = "https://github.com/njdyson/Draggle.git"
BASE = Path("/var/www/vhosts/psybob.uk/draggle.app")
PHP_BIN = "/opt/plesk/php/8.4/bin/php"

def run(argv, **kw):
    if argv[0] == "git":
        kw["env"] = dict(os.environ, GIT_CONFIG_NOSYSTEM="1",
                         GIT_CONFIG_GLOBAL="/dev/null", GIT_TERMINAL_PROMPT="0")
    return subprocess.run(argv, text=True, check=True, **kw)

def validate(root):
    files = []
    for path in sorted(root.rglob("*")):
        rel = path.relative_to(root)
        if path.is_symlink() or any(p.startswith(".") for p in rel.parts):
            raise ValueError(f"Unexpected path: {rel}")
        if path.is_dir():
            if rel.parts[0] not in STATIC_DIRS | {"next"}:
                raise ValueError(f"Unexpected directory: {rel}")
            continue
        if not path.is_file() or not (
            str(rel) in PHP | STATIC_ROOT | {"next/index.html"} or
            len(rel.parts) > 1 and rel.parts[0] in STATIC_DIRS and rel.suffix.lower() in STATIC_SUFFIXES
        ):
            raise ValueError(f"Unexpected file: {rel}")
        files.append(rel)
    required = PHP | {"index.html", "deploy-version.txt", "next/index.html"}
    if not required.issubset({str(p) for p in files}) or not any(p.parts[0] == "assets" for p in files):
        raise ValueError("Missing deployment files")
    revision = (root / "deploy-version.txt").read_text().strip()
    if not re.fullmatch("[a-f0-9]{40}", revision):
        raise ValueError("Invalid source revision")
    refs = re.findall(r"""(?:src|href)=["']/((?:assets/)[^"']+)""", (root / "index.html").read_text())
    if not refs or any(Path(ref) not in files for ref in refs):
        raise ValueError("Index refers to missing build assets")
    return revision, files

def target(public, name):
    dest = public / name
    for path in (dest, *dest.parents):
        if path == public:
            break
        if path.is_symlink():
            raise ValueError(f"Refusing to write through a symlink: {name}")
    return dest

def copy_atomic(source, dest):
    dest.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".deploy-", dir=dest.parent)
    os.close(fd)
    try:
        shutil.copyfile(source, tmp)
        os.chmod(tmp, 0o644)
        os.replace(tmp, dest)
    finally:
        Path(tmp).unlink(missing_ok=True)

def apply(source, public, previous, files, check):
    if not public.is_dir() or public.is_symlink() or not (public / "config.php").is_file():
        raise ValueError("Production document root or local config is missing")
    order = sorted(files, key=lambda p: (str(p) == "deploy-version.txt", str(p) == "index.html",
                                         p.parts[0] not in STATIC_DIRS, str(p)))
    applied = []
    try:
        for rel in order:
            if str(rel) == "deploy-version.txt":
                check()
            dest = target(public, rel)
            saved = previous / rel
            if dest.exists():
                if not dest.is_file():
                    raise ValueError(f"Not a file: {rel}")
                saved.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(dest, saved)
            applied.append(rel)
            copy_atomic(source / rel, dest)
    except Exception:
        for rel in reversed(applied):
            old = previous / rel
            dest = target(public, rel)
            if old.exists():
                copy_atomic(old, dest)
            else:
                dest.unlink(missing_ok=True)
        raise

def health():
    for path, expected in [("/", "200"), ("/auth.php", "405"), ("/sync.php", "400")]:
        actual = run(["curl", "--silent", "--show-error", "--noproxy", "*", "--max-time", "10",
                      "--resolve", "draggle.app:443:185.230.218.116", "-o", "/dev/null",
                      "-w", "%{http_code}", "https://draggle.app" + path],
                     capture_output=True).stdout.strip()
        if actual != expected:
            raise ValueError(f"Unexpected response on {path}: {actual}")

def pull(dry_run):
    public = BASE / "public"
    state = BASE / "deploy-state"
    state.mkdir(mode=0o700, exist_ok=True)
    with (state / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        refs = run(["git", "ls-remote", ORIGIN, "refs/heads/vps-release", "refs/heads/main"],
                   capture_output=True, timeout=30).stdout
        heads = {ref: sha for sha, ref in (line.split() for line in refs.splitlines())}
        feed = heads.get("refs/heads/vps-release")
        if not feed:
            print("No build published yet")
            return
        if (state / "applied").is_file() and (state / "applied").read_text().strip() == feed:
            print("Already current")
            return
        repo = state / "repo.git"
        if not repo.is_dir():
            run(["git", "init", "--bare", str(repo)], stdout=subprocess.DEVNULL)
        run(["git", "-C", str(repo), "fetch", "--quiet", "--depth=1", ORIGIN, "refs/heads/vps-release"], timeout=60)
        fetched = run(["git", "-C", str(repo), "rev-parse", "FETCH_HEAD"],
                      capture_output=True).stdout.strip()
        if fetched != feed:
            raise ValueError("Release feed moved during fetch; retry on the next run")
        tree = run(["git", "-C", str(repo), "ls-tree", "-r", fetched],
                   capture_output=True).stdout
        if any(not line.startswith("100644 blob ") for line in tree.splitlines()):
            raise ValueError("Release includes non-regular files")
        with tempfile.TemporaryDirectory(prefix="work-", dir=state) as temp:
            stage = Path(temp) / "web"
            stage.mkdir()
            archive = Path(temp) / "build.tar"
            run(["git", "-C", str(repo), "archive", "--output=" + str(archive), fetched])
            run(["tar", "--no-same-owner", "--no-same-permissions", "-xf", str(archive), "-C", str(stage)])
            rev, files = validate(stage)
            if rev != heads.get("refs/heads/main"):
                print("Waiting for a tested build of current main")
                return
            for name in PHP:
                run([PHP_BIN, "-l", str(stage / name)], stdout=subprocess.DEVNULL)
            if dry_run:
                print(f"Validated {rev}; no live files changed")
                return
            apply(stage, public, Path(temp) / "previous", files, health)
            marker = state / ".applied-new"
            marker.write_text(feed + "\n")
            os.replace(marker, state / "applied")
            print(f"Deployed {rev}")

def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    validate_cmd = sub.add_parser("validate")
    validate_cmd.add_argument("path", type=Path)
    pull_cmd = sub.add_parser("pull")
    pull_cmd.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.command == "validate":
        rev, files = validate(args.path)
        print(f"Validated {len(files)} files for {rev}")
    else:
        pull(args.dry_run)

if __name__ == "__main__":
    main()
