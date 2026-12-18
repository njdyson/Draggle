# Deploying Draggle

GitHub is the source of truth. Do not upload files by FTP; changes made on the server are overwritten by the next deploy.

## How it works

- **Deploy workflow** (`.github/workflows/deploy.yml`) copies the repo to the Fasthosts web space over SSH with rsync.
  - It deploys to `htdocs/` (draggle.app). There is no staging site; while the rebuild is in progress the new app lives in its own subfolder of the live site.
  - Run it by hand: Actions > Deploy > Run workflow. "Dry run" is on by default and only lists what would change. Untick it to deploy.
  - Pushes to `main` deploy automatically once the `AUTO_DEPLOY` repository variable is set to `true` (Settings > Secrets and variables > Actions > Variables).
  - Files listed in `.deployignore` are never uploaded. rsync does not delete files on the server.
- **Backup workflow** (`.github/workflows/backup.yml`) runs every night at 03:15 UTC (or by hand). It calls `backup.php` with a token from the server's `config.php`; `backup.php` writes a gzipped SQL dump to `~/backups` on the web space (outside the web root) and keeps 30 days. The host blocks SSH tunnels and has no `mysqldump`, which is why the dump runs in PHP.

## Server setup

- `htdocs/` needs a `config.php` (copy `config.sample.php`). It holds the database settings and admin email and is never committed.
- SSH: `ssh.draggle.app`, port 1022. The GitHub deploy key is in the `DEPLOY_SSH_KEY` repository secret; its public half is in `~/.ssh/authorized_keys` on the server, labelled `github-actions-deploy@draggle`.

## Rolling back

Re-run the Deploy workflow on an earlier commit (Actions > Deploy > Run workflow > choose the branch or tag), or revert the commit on `main` and deploy again.

## The new app (`/next/`)

- Source is in `app/` (React, TypeScript, Vite). The deploy workflow builds it and uploads `app/dist/` to `htdocs/next/`; `app/` itself is never uploaded.
- It uses the same logins (the `authToken` in the browser) and the same boards. It saves through `sync.php`, which applies small operations under a row lock with revisions. The old app still saves whole boards through `board.php`; each such save bumps the board revision so the new app reloads the board instead of merging.
- Avoid editing the same board in both apps at the same moment until the switch-over: an old-app save overwrites the whole board.

## Tests

The Tests workflow runs on every pull request:

- `tests/sync_test.php`: the sync endpoint against a scratch MySQL database.
- `app`: type check, unit tests (`npm test`) and a build.
- `app/e2e/run.mjs`: the built app in Chromium against PHP and the scratch database (two devices, offline, board switching, shelves, old-app saves, zoom and public boards).

Locally: start MariaDB or MySQL with a database whose name contains `test`, serve the PHP files with `php -S 127.0.0.1:8099` (with `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASS` set), and run `php tests/sync_test.php`. For the app, `cd app && npm run dev` proxies the API to port 8099.
