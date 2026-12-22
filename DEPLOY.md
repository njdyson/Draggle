# Deploying Draggle

GitHub is the source of truth. Pushes to `main` run **Deploy**, which tests and builds the app before publishing the allowlisted public files to the `vps-release` branch. That branch is generated: do not edit it manually. The VPS pulls the current tested revision over HTTPS; GitHub does not have VPS credentials.

- To check a branch without publishing, run Actions → Deploy with **dry run** on. Only `main` can publish a release.
- A small job on the VPS usually picks up the published build within a minute. Compare [the live revision](https://draggle.app/deploy-version.txt) with the commit on `main`.
- The installer leaves `config.php`, the database, uploads, and backups alone. It preserves previous asset URLs and installs the new index last. If its HTTPS smoke checks fail, it restores the files it just changed.
- To roll back source, revert the bad change on `main` and wait for the new build. In an emergency, an administrator can pause the VPS polling job before changing files manually.
- The production database backup runs directly on the VPS each night. The old shared-host **Database backup** GitHub workflow is not the production backup.

## VPS setup

Install `.github/scripts/deploy_vps.py` outside the web root at `/var/www/vhosts/psybob.uk/draggle.app/bin/deploy-vps.py`, owned by the subscription user. Run it as that user with `python3 ... pull --dry-run` before enabling the polling job. Keep support logs and deployment state outside `public/`.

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
