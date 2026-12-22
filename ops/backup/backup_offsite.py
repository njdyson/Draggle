#!/usr/bin/env python3
"""Back up Draggle's database and settings, and send an encrypted copy to Google Drive.

Installed on the VPS as bin/backup_offsite.py. See "Backups" in DEPLOY.md.
"""
import argparse
import base64
import gzip
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
PHP_BIN = os.environ.get("PHP_BIN", "/opt/plesk/php/8.4/bin/php")
CONFIG = BASE / "backup-offsite.json"
SETTINGS = ["public/config.php", "draggle-private.php", "draggle-live-settings.php"]


def write_private(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)


def post(config, payload, attempts=3):
    data = json.dumps({"token": config["token"], **payload}).encode()
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(config["url"], data, {"Content-Type": "application/json"})
            with urllib.request.urlopen(request, timeout=120) as response:
                result = json.loads(response.read())
            break
        except (OSError, ValueError) as e:
            if attempt == attempts - 1:
                raise RuntimeError(f"Google Drive script did not answer properly: {type(e).__name__}") from e
            time.sleep(10 * (attempt + 1))
    if result.get("ok") is not True:
        raise RuntimeError(f"Google Drive script refused: {result.get('error')}")
    return result


def dump_database():
    done = subprocess.run([PHP_BIN, str(BASE / "bin/backup-cli.php")], capture_output=True, text=True, timeout=300)
    (BASE / "backups/.latest-backup.json").write_text(done.stdout)
    try:
        name = json.loads(done.stdout)["file"]
    except (ValueError, KeyError, TypeError):
        raise RuntimeError("The database dump failed") from None
    if done.returncode or not re.fullmatch(r"draggle-\d{8}-\d{6}\.sql\.gz", name):
        raise RuntimeError("The database dump failed")
    path = BASE / "backups" / name
    with gzip.open(path, "rb") as f:
        tail = b""
        while chunk := f.read(1 << 20):
            tail = (tail + chunk)[-100:]
    if not tail.endswith(b"-- End of backup\n"):
        raise RuntimeError("The database dump is incomplete")
    return path


def encrypt(dump, config, folder):
    bundle = folder / "bundle.tar.gz"
    with tarfile.open(bundle, "w:gz") as tar:
        tar.add(dump, dump.name)
        for name in SETTINGS:
            # config.php is required; the other files exist only on some setups.
            if name == SETTINGS[0] or (BASE / name).is_file():
                tar.add(BASE / name, "settings/" + name)
    out = folder / dump.name.replace(".sql.gz", ".tar.gz.enc")
    subprocess.run(["openssl", "enc", "-aes-256-cbc", "-salt", "-pbkdf2", "-iter", "600000", "-md", "sha256",
                    "-in", str(bundle), "-out", str(out), "-pass", "env:BACKUP_PASSPHRASE"],
                   env={**os.environ, "BACKUP_PASSPHRASE": config["passphrase"]}, check=True, timeout=120)
    return out


def run():
    config = json.loads(CONFIG.read_text())
    try:
        dump = dump_database()
        with tempfile.TemporaryDirectory(prefix=".offsite-", dir=BASE / "backups") as temp:
            sealed = encrypt(dump, config, Path(temp))
            data = sealed.read_bytes()
        md5 = hashlib.md5(data).hexdigest()
        result = post(config, {"action": "store", "name": sealed.name, "md5": md5,
                               "data": base64.b64encode(data).decode()})
        if result.get("md5") != md5:
            raise RuntimeError("The copy in Google Drive does not match the backup")
    except Exception as e:
        # Only our own messages go in the email: others could quote settings.
        message = str(e) if isinstance(e, RuntimeError) else type(e).__name__
        post(config, {"action": "failed", "error": message})
        raise
    print(f"Stored {sealed.name} in Google Drive ({len(data)} bytes)")


def init(url):
    if not re.fullmatch(r"https://script\.google\.com/\S+/exec", url):
        sys.exit("That is not an Apps Script web app address ending in /exec")
    if not CONFIG.exists():
        write_private(CONFIG, json.dumps({"url": url, "token": secrets.token_hex(32),
                                          "passphrase": "-".join(secrets.token_hex(4) for _ in range(5))}, indent=2) + "\n")
    config = json.loads(CONFIG.read_text())
    if config["url"] != url:
        sys.exit(f"{CONFIG} already uses another address; edit it by hand")
    post(config, {"action": "pair"})
    print(f"Paired. Keep a copy of the passphrase in {CONFIG} somewhere other than this server.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init").add_argument("url")
    sub.add_parser("run")
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == "init":
        init(args.url)
    else:
        run()


if __name__ == "__main__":
    main()
