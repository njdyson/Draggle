# Deploying Draggle

GitHub is the source of truth. Pushes to `main` run **Deploy**, which tests and builds the app before publishing the allowlisted public files to the `vps-release` branch. That branch is generated: do not edit it manually. The VPS pulls the current tested revision over HTTPS; GitHub does not have VPS credentials.

- To check a branch without publishing, run Actions → Deploy with **dry run** on. Only `main` can publish a release.
- A small job on the VPS usually picks up the published build within a minute. Compare [the live revision](https://draggle.app/deploy-version.txt) with the commit on `main`.
- The installer leaves `config.php`, the database, uploads, and backups alone. It preserves previous asset URLs and installs the new index last. If its HTTPS smoke checks fail, it restores the files it just changed.
- To roll back source, revert the bad change on `main` and wait for the new build. In an emergency, an administrator can pause the VPS polling job before changing files manually.
- The production database is backed up on the VPS each night, with an encrypted copy in Google Drive. See [Backups](#backups).

## VPS setup

Install `.github/scripts/deploy_vps.py` outside the web root at `/var/www/vhosts/psybob.uk/draggle.app/bin/deploy-vps.py`, owned by the subscription user. Run it as that user with `python3 ... pull --dry-run` before enabling the polling job. Keep support logs and deployment state outside `public/`.

## Backups

At 03:45 UTC the VPS runs `ops/backup/backup_offsite.py`, installed in the `bin/` folder beside `public/`. It:

1. runs `backup-cli.php`, which writes `backups/draggle-*.sql.gz` (30 days kept on the VPS) and checks the file is complete;
2. packs that dump with `config.php` and the other private settings files, and encrypts the bundle with the passphrase in `backup-offsite.json`;
3. sends the encrypted file to a small Google Apps Script (`ops/backup/google-drive/`), which stores it in the Drive folder "Draggle backups" and keeps 30 days.

The Apps Script emails its owner if the VPS reports a failure. It also checks every morning that a new file arrived, so a VPS that is down or has stopped running backups raises an alert too. Uploaded images are not backed up.

**The passphrase must also be kept somewhere other than the VPS.** Without it the Drive copies cannot be opened.

To set it up: create a script at script.google.com with the two files in `ops/backup/google-drive/`, run `setup` once, and deploy it as a web app (execute as you, access for anyone). On the VPS run `python3 bin/backup_offsite.py init WEB_APP_URL`, which creates the passphrase and pairs with the script, then `python3 bin/backup_offsite.py run`, and schedule `run` in cron. The first sender to contact the web app becomes the only one it accepts; run `resetPairing` in the script to pair again.

To restore, download a `.tar.gz.enc` file from Drive and run:

```
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in FILE.tar.gz.enc -out backup.tar.gz
tar -xzf backup.tar.gz
gunzip -c draggle-*.sql.gz | mysql --default-character-set=utf8mb4 SCRATCH_DATABASE
```

It asks for the passphrase. The dump replaces any tables of the same name, so load it into an empty database first and check it before pointing `config.php` at it.

## The app

- Source is in `app/` (React, TypeScript, Vite). The deploy workflow builds it and uploads `app/dist/` to the web root (`index.html` and `assets/`); `app/` itself is never uploaded. `/next/` (the preview address) redirects to `/`.
- It saves through `sync.php`, which applies small operations under a row lock with revisions. Boards in format 2 (see `app/src/format2.ts`) can only be saved this way; `board.php` refuses whole-board saves to them.
- The old jQuery app is in `legacy/` for reference and is not deployed.

## Widget builds

AI widget builds run in the background: `ai.php` starts itself with `PHP_BINDIR/php ai.php widget-job <id>`, so a build outlives the request and the web server's time limits (up to 15 minutes). There is nothing to install. If the server doesn't allow `exec`, the web process carries on with the build after answering, and PHP-FPM's `request_terminate_timeout` then applies. Set `DRAGGLE_PHP_BIN` in `config.php` if the command-line PHP is somewhere else. Builds are kept, encrypted, in the `ai_jobs` table until they are used or discarded, or for 14 days.

## Tests

The Tests workflow runs on every pull request:

- `tests/sync_test.php`: the sync endpoint against a scratch MySQL database.
- `app`: type check, unit tests (`npm test`) and a build.
- `app/e2e/run.mjs`: the built app in Chromium against PHP and the scratch database (two devices, offline, board switching, shelves, old-app saves, zoom and public boards).

Locally: start MariaDB or MySQL with a database whose name contains `test`, serve the PHP files with `php -S 127.0.0.1:8099` (with `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASS` set), and run `php tests/sync_test.php`. For the app, `cd app && npm run dev` proxies the API to port 8099.
